/**
 * Inputs for the MS03 pre-change oracles (`ms03-oracles.ts`): the folder-store
 * fixture and the custom files fed to `writeCustomFiles`. Shared by the one-off
 * capture helper and the pinning tests so both build byte-identical inputs.
 * None of the records carries a `LineEnding`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { customFile, handWriteProject, makeFixture, storeProjectJson } from './folder-store-fixture.js';
import type { CustomFile } from '../../models/project/custom-file.js';
import type { FileTemplate } from '../../models/template/file-template.js';
import { createTempDirTracker } from '../test-helpers.js';

const FILE_RECORD = {
    Directory: 'scripts',
    Label: 'Build script',
    Description: 'Builds things',
    ListInAgents: true,
    DateModified: '2026-01-01T00:00:00.000Z',
};

function template(id: string, fileName: string, content: string): FileTemplate {
    return {
        Id: id,
        Directory: 'docs',
        FileName: fileName,
        Label: `Template ${id}`,
        Description: 'A template',
        Content: content,
        ListInAgents: false,
        DateModified: '2026-12-17T00:00:00.000Z',
    };
}

/** Folder store with project- and workspace-level custom files and two templates. */
export function buildFolderStoreWithFilesFixture() {
    const fixture = makeFixture();
    process.on('exit', () => {
        fs.rmSync(fixture.base, { recursive: true, force: true });
    });
    handWriteProject(
        fixture.root,
        'alpha',
        storeProjectJson('alpha', {
            CustomFiles: [
                { Id: 'pf1', FileName: 'build.sh', ...FILE_RECORD },
                { Id: 'pf2', FileName: 'config.json', ...FILE_RECORD, ListInAgents: false },
            ],
            Workspaces: {
                STABLE: {
                    Description: 'Stable',
                    DateCreated: '2026-01-01T00:00:00.000Z',
                    DateModified: '2026-01-01T00:00:00.000Z',
                    CustomFiles: [{ Id: 'wf1', FileName: 'notes.md', ...FILE_RECORD, Directory: 'docs', ListInAgents: false }],
                },
            },
        }),
        {
            'custom-files/pf1/build.sh': '#!/bin/sh\necho build\n',
            'custom-files/pf2/config.json': '{\n  "a": {"b": 1}\n}\n',
            'workspace-files/STABLE/wf1/notes.md': '# Notes\r\nline {two}\n',
        },
    );
    fixture.store.writeTemplate(template('tpl-1', 'NOTES.md', '# Notes\r\n  trailing  \n'));
    fixture.store.writeTemplate(template('tpl-2', 'run.sh', '#!/bin/sh\necho "${HOME} \\{x}"\n'));
    return fixture;
}

/** The nine file kinds of the write golden, in a fixed order. */
export const WRITE_GOLDEN_INPUTS: ReadonlyArray<{ key: string; file: CustomFile }> = [
    { key: 'bat', file: customFile('g1', 'run.bat', '@echo off\r\necho %1\r\n', 'win') },
    { key: 'cmd', file: customFile('g2', 'run.cmd', '@echo off\necho hi\n', 'win') },
    { key: 'sh', file: customFile('g3', 'run.sh', '#!/bin/bash\necho "$1"\r\n', 'bin') },
    { key: 'shebang-no-ext', file: customFile('g4', 'runner', '#!/usr/bin/env node\nconsole.log(1);\n', 'bin') },
    { key: 'plain-crlf', file: customFile('g5', 'crlf.txt', 'one\r\ntwo\r\n', 'text') },
    { key: 'plain-lf', file: customFile('g6', 'lf.txt', 'one\ntwo\n', 'text') },
    { key: 'json-braces', file: customFile('g7', 'data.json', '{\n  "a": {"b": [1, 2]},\n  "c": "{x}"\n}\n', 'data') },
    { key: 'shell-escaped-brace', file: customFile('g8', 'esc.sh', '#!/bin/sh\necho \\{literal} ${VAR}\n', 'bin') },
    { key: 'latex', file: customFile('g9', 'doc.tex', '\\documentclass{article}\n\\begin{document}\n\\textbf{Hi} \\{x\\}\n\\end{document}\n', 'tex') },
];

const makeTempDir = createTempDirTracker('paralizer-ms03-oracle-');

export interface WriteGoldenEntry {
    path: string;
    base64: string;
    mode: number | null;
}

/** Runs the current `writeCustomFiles` over {@link WRITE_GOLDEN_INPUTS} and reads back bytes and POSIX modes. */
export async function renderWriteGolden(): Promise<WriteGoldenEntry[]> {
    const { writeCustomFiles } = await import('../../orchestration/custom-files.js');
    const { builtinLookup } = await import('../../models/variables/builtin-variables.js');
    const projects = makeTempDir();
    fs.mkdirSync(path.join(projects, 'p', 'W'), { recursive: true });
    const result = writeCustomFiles(projects, 'p', 'W', WRITE_GOLDEN_INPUTS.map((i) => i.file), [], builtinLookup({ projectsFolder: projects, projectId: 'p', workspaceId: 'W' }));
    if (result.skipped.length > 0) throw new Error(`write golden skipped: ${result.skipped.join(', ')}`);
    return WRITE_GOLDEN_INPUTS.map(({ file }) => {
        const rel = `${file.Directory}/${file.FileName}`;
        const target = path.join(projects, 'p', 'W', rel);
        return {
            path: rel,
            base64: fs.readFileSync(target).toString('base64'),
            mode: process.platform === 'win32' ? null : fs.statSync(target).mode & 0o777,
        };
    });
}
