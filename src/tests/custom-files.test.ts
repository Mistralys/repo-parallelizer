import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    validateCustomFileInput,
    validateFileLocation,
    isExecutableFile,
    applyLineEndingPolicy,
    type CustomFile,
    type CustomFileInput,
} from '../models/project/custom-file.js';
import { writeCustomFiles, removeCustomFileCopy, MANAGED_REPO_FILES_NAME } from '../orchestration/custom-files.js';
import { renderWorkspaceAgents, renderWorkspaceReadme, type WorkspaceIndexContext } from '../orchestration/workspace-index.js';
import { createTempDirTracker } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-custom-files-test-');

/** A lookup that knows no variable. */
const noVars = (): string | undefined => undefined;

function input(overrides?: Partial<CustomFileInput>): CustomFileInput {
    return {
        Directory: 'scripts',
        FileName: 'run.sh',
        Label: 'Run',
        Description: 'Runs things.',
        Content: '#!/bin/sh\necho hi\n',
        ListInAgents: false,
        ...overrides,
    };
}

function file(overrides?: Partial<CustomFile>): CustomFile {
    return { Id: 'id-1', DateModified: '2026-11-18T00:00:00.000Z', ...input(), ...overrides };
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

test('validate: normalises directory separators and trims', () => {
    const v = validateCustomFileInput(input({ Directory: ' .\\docs\\notes\\ ', FileName: ' a.md ' }), []);
    assert.equal(v.Directory, 'docs/notes');
    assert.equal(v.FileName, 'a.md');
});

test('validate: empty directory targets the workspace root', () => {
    assert.equal(validateCustomFileInput(input({ Directory: '' }), []).Directory, '');
});

for (const bad of ['../x', 'a/../../x', '/etc', 'C:/x', 'a//b', 'a/./b', 'a/b.', 'con', 'a/b:c']) {
    test(`validate: rejects directory "${bad}"`, () => {
        assert.throws(() => validateCustomFileInput(input({ Directory: bad }), []));
    });
}

for (const bad of ['a/b.sh', 'a\\b.sh', '..', '.', 'x?.sh', '']) {
    test(`validate: rejects file name "${bad}"`, () => {
        assert.throws(() => validateCustomFileInput(input({ FileName: bad }), []));
    });
}

test('validateFileLocation: normalises and trims like validateCustomFileInput', () => {
    assert.deepEqual(validateFileLocation(' a.md ', ' .\\docs\\notes\\ '), { fileName: 'a.md', directory: 'docs/notes' });
    assert.deepEqual(validateFileLocation('a.md', ''), { fileName: 'a.md', directory: '' });
});

for (const bad of ['../x', 'a/../../x', '/etc', 'C:/x', 'a//b', 'a/./b', 'a/b.', 'con', 'a/b:c']) {
    test(`validateFileLocation: rejects directory "${bad}" exactly as validateCustomFileInput does`, () => {
        assert.throws(() => validateFileLocation('a.md', bad));
        assert.throws(() => validateCustomFileInput(input({ Directory: bad }), []));
    });
}

for (const bad of ['a/b.sh', 'a\\b.sh', '..', '.', 'x?.sh', '']) {
    test(`validateFileLocation: rejects file name "${bad}" exactly as validateCustomFileInput does`, () => {
        assert.throws(() => validateFileLocation(bad, ''));
        assert.throws(() => validateCustomFileInput(input({ FileName: bad }), []));
    });
}

test('validateFileLocation: does not apply the reserved-name rule', () => {
    assert.deepEqual(validateFileLocation('AGENTS.md', ''), { fileName: 'AGENTS.md', directory: '' });
});

test('validate: rejects reserved generated root files, case-insensitively', () => {
    assert.throws(() => validateCustomFileInput(input({ Directory: '', FileName: 'agents.md' }), []), /generated/);
    // …but the same name in a sub-folder is fine.
    validateCustomFileInput(input({ Directory: 'docs', FileName: 'AGENTS.md' }), []);
});

test('validate: allows a path inside a repository folder', () => {
    const v = validateCustomFileInput(input({ Directory: 'Repo-A/scripts' }), []);
    assert.equal(v.Directory, 'Repo-A/scripts');
});

test('validate: rejects duplicate path case-insensitively, allows the same name elsewhere', () => {
    assert.throws(() => validateCustomFileInput(input({ FileName: 'RUN.SH' }), [file()]), /already uses/);
    validateCustomFileInput(input({ Directory: 'other' }), [file()]);
});

test('validate: rejects oversized and NUL-containing content, requires a label', () => {
    assert.throws(() => validateCustomFileInput(input({ Content: 'x'.repeat(300 * 1024) }), []), /size/);
    assert.throws(() => validateCustomFileInput(input({ Content: 'a\u0000b' }), []), /plain text/);
    assert.throws(() => validateCustomFileInput(input({ Label: '  ' }), []), /Label/);
});

// ---------------------------------------------------------------------------
// Executable + line endings
// ---------------------------------------------------------------------------

test('isExecutableFile: shell extensions and shebang, not Windows scripts or docs', () => {
    assert.equal(isExecutableFile('a.sh', ''), true);
    assert.equal(isExecutableFile('A.COMMAND', ''), true);
    assert.equal(isExecutableFile('tool', '#!/usr/bin/env node\n'), true);
    assert.equal(isExecutableFile('a.bat', '@echo off'), false);
    assert.equal(isExecutableFile('a.md', '# hi'), false);
});

test('applyLineEndingPolicy: CRLF for batch, LF for shell, untouched otherwise', () => {
    assert.equal(applyLineEndingPolicy('a.bat', 'a\nb\r\nc'), 'a\r\nb\r\nc');
    assert.equal(applyLineEndingPolicy('a.sh', 'a\r\nb'), 'a\nb');
    assert.equal(applyLineEndingPolicy('a.md', 'a\r\nb\n'), 'a\r\nb\n');
});

// ---------------------------------------------------------------------------
// Writer / remover
// ---------------------------------------------------------------------------

function makeWorkspace(): { root: string; ws: string } {
    const root = makeTempDir();
    const ws = path.join(root, 'proj', 'DEV');
    fs.mkdirSync(ws, { recursive: true });
    return { root, ws };
}

test('write: creates directories, overwrites local edits, sets mode', () => {
    const { root, ws } = makeWorkspace();
    const f = file();
    const res = writeCustomFiles(root, 'proj', 'DEV', [f], [], noVars);
    assert.deepEqual(res.written, ['scripts/run.sh']);

    const target = path.join(ws, 'scripts', 'run.sh');
    fs.writeFileSync(target, 'local edit');
    writeCustomFiles(root, 'proj', 'DEV', [f], [], noVars);
    assert.equal(fs.readFileSync(target, 'utf8'), f.Content);

    if (process.platform !== 'win32') {
        assert.equal(fs.statSync(target).mode & 0o111, 0o111);
        writeCustomFiles(root, 'proj', 'DEV', [file({ FileName: 'notes.md', Content: '# n' })], [], noVars);
        assert.equal(fs.statSync(path.join(ws, 'scripts', 'notes.md')).mode & 0o111, 0);
    }
});

test('write: no-op when the workspace folder does not exist', () => {
    const root = makeTempDir();
    const res = writeCustomFiles(root, 'proj', 'NOPE', [file()], [], noVars);
    assert.deepEqual(res, { written: [], skipped: [], failed: [] });
    assert.equal(fs.existsSync(path.join(root, 'proj')), false);
});

test('write: skips reserved root targets', () => {
    const { root, ws } = makeWorkspace();
    const res = writeCustomFiles(root, 'proj', 'DEV', [file({ Id: 'b', Directory: '', FileName: 'AGENTS.md' })], ['repo-a'], noVars);
    assert.deepEqual(res, { written: [], skipped: ['AGENTS.md'], failed: [] });
    assert.equal(fs.existsSync(path.join(ws, 'AGENTS.md')), false);
});

test('write: a repository-folder file Paralizer created stays overwritable; one it did not create is never overwritten', () => {
    const { root, ws } = makeWorkspace();
    fs.mkdirSync(path.join(ws, 'repo-a'));
    const marker = file({ Id: 'm', Directory: 'repo-a', FileName: '.dev-marker', Content: 'dev\n' });
    const target = path.join(ws, 'repo-a', '.dev-marker');

    const first = writeCustomFiles(root, 'proj', 'DEV', [marker], ['Repo-A'], noVars);
    assert.deepEqual(first.written, ['repo-a/.dev-marker']);
    assert.equal(fs.readFileSync(target, 'utf8'), 'dev\n');

    // Ours: updated content and local edits are overwritten like any other copy.
    writeCustomFiles(root, 'proj', 'DEV', [{ ...marker, Content: 'dev v2\n' }], ['repo-a'], noVars);
    assert.equal(fs.readFileSync(target, 'utf8'), 'dev v2\n');

    // Not ours: a file that pre-existed is left alone and not claimed.
    fs.writeFileSync(path.join(ws, 'repo-a', 'owned.txt'), 'repo owned');
    const owned = file({ Id: 'o', Directory: 'repo-a', FileName: 'owned.txt', Content: 'ours' });
    assert.deepEqual(writeCustomFiles(root, 'proj', 'DEV', [owned], ['repo-a'], noVars), { written: [], skipped: [], failed: [] });
    assert.equal(fs.readFileSync(path.join(ws, 'repo-a', 'owned.txt'), 'utf8'), 'repo owned');
    assert.equal(removeCustomFileCopy(root, 'proj', 'DEV', owned, ['repo-a']), false);
    assert.equal(fs.existsSync(path.join(ws, 'repo-a', 'owned.txt')), true);
});

test('write: an unreadable managed-files record is treated as empty (nothing overwritten)', () => {
    const { root, ws } = makeWorkspace();
    fs.mkdirSync(path.join(ws, 'repo-a'));
    fs.writeFileSync(path.join(ws, MANAGED_REPO_FILES_NAME), '{ not json');
    fs.writeFileSync(path.join(ws, 'repo-a', 'x.txt'), 'repo owned');
    writeCustomFiles(root, 'proj', 'DEV', [file({ Directory: 'repo-a', FileName: 'x.txt', Content: 'ours' })], ['repo-a'], noVars);
    assert.equal(fs.readFileSync(path.join(ws, 'repo-a', 'x.txt'), 'utf8'), 'repo owned');
});

test('remove: a Paralizer-created repository-folder file is deleted with its definition; the repository folder is never pruned', () => {
    const { root, ws } = makeWorkspace();
    fs.mkdirSync(path.join(ws, 'repo-a'));
    const marker = file({ Id: 'm', Directory: 'repo-a/conf', FileName: 'dev.flag', Content: 'dev\n' });
    const target = path.join(ws, 'repo-a', 'conf', 'dev.flag');

    writeCustomFiles(root, 'proj', 'DEV', [marker], ['repo-a'], noVars);
    assert.equal(removeCustomFileCopy(root, 'proj', 'DEV', marker, ['repo-a']), true);
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.existsSync(path.join(ws, 'repo-a', 'conf')), false, 'emptied sub-folder is pruned');
    assert.equal(fs.existsSync(path.join(ws, 'repo-a')), true, 'the repository folder itself is never pruned');
    assert.equal(fs.existsSync(path.join(ws, MANAGED_REPO_FILES_NAME)), false, 'record is dropped when empty');
});

test('write: a traversal that bypassed validation is still skipped', () => {
    const { root } = makeWorkspace();
    const res = writeCustomFiles(root, 'proj', 'DEV', [file({ Directory: '../..', FileName: 'pwn.txt' })], [], noVars);
    assert.deepEqual(res.written, []);
    assert.equal(fs.existsSync(path.join(root, 'pwn.txt')), false);
});

test('write: a symlinked sub-folder pointing outside the workspace is skipped', { skip: process.platform === 'win32' }, () => {
    const { root, ws } = makeWorkspace();
    const outside = makeTempDir();
    fs.symlinkSync(outside, path.join(ws, 'scripts'));
    const res = writeCustomFiles(root, 'proj', 'DEV', [file()], [], noVars);
    assert.deepEqual(res.written, []);
    assert.equal(fs.readdirSync(outside).length, 0);
});

test('remove: deletes the copy and prunes now-empty directories, keeps non-empty ones', () => {
    const { root, ws } = makeWorkspace();
    const f = file({ Directory: 'a/b' });
    writeCustomFiles(root, 'proj', 'DEV', [f], [], noVars);
    assert.equal(removeCustomFileCopy(root, 'proj', 'DEV', f), true);
    assert.equal(fs.existsSync(path.join(ws, 'a')), false);
    assert.equal(fs.existsSync(ws), true);

    writeCustomFiles(root, 'proj', 'DEV', [f], [], noVars);
    fs.writeFileSync(path.join(ws, 'a', 'keep.txt'), 'x');
    removeCustomFileCopy(root, 'proj', 'DEV', f);
    assert.equal(fs.existsSync(path.join(ws, 'a', 'keep.txt')), true);
    assert.equal(fs.existsSync(path.join(ws, 'a', 'b')), false);
});

test('remove: missing file / workspace is a silent no-op and a directory is never deleted', () => {
    const { root, ws } = makeWorkspace();
    assert.equal(removeCustomFileCopy(root, 'proj', 'DEV', file()), false);
    assert.equal(removeCustomFileCopy(root, 'proj', 'GONE', file()), false);
    fs.mkdirSync(path.join(ws, 'scripts', 'run.sh'), { recursive: true });
    assert.equal(removeCustomFileCopy(root, 'proj', 'DEV', file()), false);
    assert.equal(fs.existsSync(path.join(ws, 'scripts', 'run.sh')), true);
});

// ---------------------------------------------------------------------------
// AGENTS.md rendering
// ---------------------------------------------------------------------------

function ctx(customFiles?: WorkspaceIndexContext['customFiles']): WorkspaceIndexContext {
    return {
        projectsFolder: '/x', projectId: 'p', projectName: 'P', projectDescription: '',
        workspaceId: 'DEV', workspaceDescription: '', workspaceNotes: '', repositories: [],
        customFiles, guiUrl: 'http://localhost/', toolVersion: '1', toolRoot: '/opt/paralizer', generatedAt: 't',
    };
}

test('render: AGENTS.md lists flagged custom files, escaped, before the directives; README does not', () => {
    const agents = renderWorkspaceAgents(ctx([
        { path: 'scripts/run.sh', label: 'Run | all', description: 'Line1\nLine2' },
    ]));
    assert.match(agents, /## Custom Files/);
    assert.match(agents, /\| `scripts\/run\.sh` \| Run \\\| all \| Line1 Line2 \|/);
    assert.ok(agents.indexOf('## Custom Files') < agents.indexOf('## Agent Directives'));
    assert.doesNotMatch(renderWorkspaceReadme(ctx([{ path: 'a', label: 'b', description: '' }])), /Custom Files/);
});

test('render: no section when nothing is listed', () => {
    assert.doesNotMatch(renderWorkspaceAgents(ctx([])), /Custom Files/);
    assert.doesNotMatch(renderWorkspaceAgents(ctx(undefined)), /Custom Files/);
});

// ---------------------------------------------------------------------------
// Rendering in the write path
// ---------------------------------------------------------------------------

const known = (name: string): string | undefined => (name === 'WORKSPACE.ID' ? 'DEV' : undefined);

test('write renders variables per workspace; stored content is untouched', () => {
    const root = makeTempDir();
    fs.mkdirSync(path.join(root, 'proj', 'DEV'), { recursive: true });
    const f: CustomFile = { ...file(), Directory: '', FileName: 'id.txt', Content: 'ws={showvar: $WORKSPACE.ID}\n' };
    const res = writeCustomFiles(root, 'proj', 'DEV', [f], [], known);
    assert.deepEqual(res.failed, []);
    assert.equal(fs.readFileSync(path.join(root, 'proj', 'DEV', 'id.txt'), 'utf8'), 'ws=DEV\n');
    assert.equal(f.Content, 'ws={showvar: $WORKSPACE.ID}\n');
});

test('write: a render failure skips the file, keeps the existing copy and reports line and variable', () => {
    const root = makeTempDir();
    fs.mkdirSync(path.join(root, 'proj', 'DEV'), { recursive: true });
    const target = path.join(root, 'proj', 'DEV', 'id.txt');
    fs.writeFileSync(target, 'old copy');
    const f: CustomFile = { ...file(), Directory: '', FileName: 'id.txt', Content: 'a\n{showvar: $NOPE}\n' };
    const res = writeCustomFiles(root, 'proj', 'DEV', [f], [], known);
    assert.deepEqual(res.written, []);
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].path, 'id.txt');
    assert.equal(res.failed[0].issues[0].line, 2);
    assert.equal(res.failed[0].issues[0].variable, 'NOPE');
    assert.equal(fs.readFileSync(target, 'utf8'), 'old copy');
});

test('write: output over the size limit fails', () => {
    const root = makeTempDir();
    fs.mkdirSync(path.join(root, 'proj', 'DEV'), { recursive: true });
    const big = 'x'.repeat(200 * 1024);
    const f: CustomFile = { ...file(), Directory: '', FileName: 'big.txt', Content: `{showvar: $WORKSPACE.ID}${big}` };
    const lookup = (): string => 'y'.repeat(100 * 1024);
    const res = writeCustomFiles(root, 'proj', 'DEV', [f], [], lookup);
    assert.equal(res.failed[0]?.issues[0].kind, 'too-large');
    assert.equal(fs.existsSync(path.join(root, 'proj', 'DEV', 'big.txt')), false);
});

test('write: line endings follow the setting and the executable bit follows the rendered content', () => {
    const root = makeTempDir();
    fs.mkdirSync(path.join(root, 'proj', 'DEV'), { recursive: true });
    const crlf: CustomFile = { ...file(), Directory: '', FileName: 'a.txt', Content: 'a\nb\r\nc\n', LineEnding: 'crlf' };
    const lf: CustomFile = { ...file(), Id: 'lf', Directory: '', FileName: 'b.txt', Content: 'a\r\nb\n', LineEnding: 'lf' };
    const shebang: CustomFile = { ...file(), Id: 'sb', Directory: '', FileName: 'tool', Content: '{showvar: $WORKSPACE.ID}\necho\n' };
    const lookup = (name: string): string | undefined => (name === 'WORKSPACE.ID' ? '#!/bin/sh' : undefined);
    writeCustomFiles(root, 'proj', 'DEV', [crlf, lf, shebang], [], lookup);
    const read = (n: string): string => fs.readFileSync(path.join(root, 'proj', 'DEV', n), 'utf8');
    assert.equal(read('a.txt'), 'a\r\nb\r\nc\r\n');
    assert.equal(read('b.txt'), 'a\nb\n');
    if (process.platform !== 'win32') {
        assert.equal(fs.statSync(path.join(root, 'proj', 'DEV', 'tool')).mode & 0o777, 0o755);
        assert.equal(fs.statSync(path.join(root, 'proj', 'DEV', 'a.txt')).mode & 0o777, 0o644);
    }
});
