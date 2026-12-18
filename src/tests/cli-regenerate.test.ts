import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import {
    runRegenerateCommand,
    REGENERATE_HELP,
    type RegenerateCliDeps,
} from '../cli/regenerate.js';
import { EXIT_OK, EXIT_ERROR, EXIT_SYNC_FAILED } from '../cli/file-command-helpers.js';
import { NotFoundError } from '../errors.js';
import type { StoreRegenerateResult } from '../orchestration/store-materialize-orchestrator.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-cli-regenerate-test-');

interface Harness {
    run: (...args: string[]) => Promise<number>;
    stdout: () => string;
    stderr: () => string;
    calls: string[];
    storeCalls: string[];
    storageSnapshot: () => string;
    workspaceFile: (project: string, ws: string, name: string) => string;
}

function snapshotDir(dir: string): string {
    const entries: string[] = [];
    const walk = (d: string): void => {
        for (const name of fs.readdirSync(d).sort()) {
            const full = path.join(d, name);
            if (fs.statSync(full).isDirectory()) walk(full);
            else entries.push(`${full}\n${fs.readFileSync(full, 'utf8')}`);
        }
    };
    walk(dir);
    return entries.join('\n---\n');
}

/** Two projects (each gets a default STABLE workspace; DEV is added); `failOn` makes the real regeneration throw for "project/ws". */
function makeHarness(failOn: string[] = [], storeResult?: StoreRegenerateResult, renderFailOn: string[] = []): Harness {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const repoManager = new RepositoryManager(config);
    const projectManager = new ProjectManager(config, repoManager);
    repoManager.add({ url: 'https://github.com/user/repo.git' });
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    projectManager.create('Beta', ['repo'], undefined, 'beta');
    for (const [p, w] of [['alpha', 'DEV'], ['alpha', 'STABLE'], ['beta', 'DEV'], ['beta', 'STABLE']]) {
        projectManager.addWorkspace(p, w, { Description: `${p} ${w}`, Notes: '', DateCreated: '2026-01-01T00:00:00.000Z', DateModified: '2026-01-01T00:00:00.000Z' });
        fs.mkdirSync(path.join(config.projectsFolder, p, w), { recursive: true });
    }
    const real = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager);

    const calls: string[] = [];
    const storeCalls: string[] = [];
    let out = '';
    let err = '';
    const deps: RegenerateCliDeps = {
        projectManager,
        artifacts: {
            regenerateWorkspace: (p, w) => {
                calls.push(`${p}/${w}`);
                if (failOn.includes(`${p}/${w}`)) throw new Error('boom');
                const result = real.regenerateWorkspace(p, w);
                if (renderFailOn.includes(`${p}/${w}`)) {
                    result.customFiles.failed.push({ path: 'notes/a.md', issues: [{ kind: 'syntax', message: 'bad command' }] });
                }
                return result;
            },
        },
        storeRegenerator: {
            regenerateStore: (storeId) => {
                storeCalls.push(storeId);
                if (storeId === 'unknown') throw new NotFoundError('Store "unknown" does not exist.');
                return storeResult ?? { projects: [] };
            },
        },
        out: (t) => { out += t; },
        err: (t) => { err += t; },
    };
    return {
        run: (...args) => runRegenerateCommand(args, deps),
        stdout: () => out,
        stderr: () => err,
        calls,
        storeCalls,
        storageSnapshot: () => snapshotDir(config.storageFolder),
        workspaceFile: (p, w, n) => path.join(config.projectsFolder, p, w, n),
    };
}

test('help prints the documentation and exits 0', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('help'), EXIT_OK);
    assert.ok(h.stdout().includes(REGENERATE_HELP));
});

test('no arguments regenerates every workspace of every project', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run(), EXIT_OK);
    assert.deepStrictEqual([...h.calls].sort(), ['alpha/DEV', 'alpha/STABLE', 'beta/DEV', 'beta/STABLE']);
    assert.ok(fs.existsSync(h.workspaceFile('alpha', 'DEV', 'AGENTS.md')));
    assert.match(h.stdout(), /alpha\/DEV: ok/);
});

test('a project ID regenerates that project only', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('alpha'), EXIT_OK);
    assert.deepStrictEqual([...h.calls].sort(), ['alpha/DEV', 'alpha/STABLE']);
});

test('--workspace regenerates that workspace only', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('alpha', '--workspace', 'STABLE'), EXIT_OK);
    assert.deepStrictEqual(h.calls, ['alpha/STABLE']);
});

test('usage errors and unknown project/workspace exit 1 without regenerating', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('nope'), EXIT_ERROR);
    assert.strictEqual(await h.run('alpha', '--workspace', 'NOPE'), EXIT_ERROR);
    assert.strictEqual(await h.run('--workspace', 'DEV'), EXIT_ERROR);
    assert.strictEqual(await h.run('a', 'b'), EXIT_ERROR);
    assert.strictEqual(await h.run('--bogus'), EXIT_ERROR);
    assert.deepStrictEqual(h.calls, []);
    assert.match(h.stderr(), /does not exist/);
});

test('one failing workspace does not stop the others: one line each, exit 2', async () => {
    const h = makeHarness(['alpha/DEV']);
    assert.strictEqual(await h.run(), EXIT_SYNC_FAILED);
    assert.deepStrictEqual([...h.calls].sort(), ['alpha/DEV', 'alpha/STABLE', 'beta/DEV', 'beta/STABLE']);
    const lines = h.stdout().trim().split('\n');
    assert.strictEqual(lines.length, 4);
    assert.ok(lines.includes('alpha/DEV: failed: boom'));
    assert.ok(lines.includes('beta/DEV: ok'));
});

test('T-12: regenerate writes no stored project data', async () => {
    const h = makeHarness();
    const before = h.storageSnapshot();
    assert.strictEqual(await h.run(), EXIT_OK);
    assert.strictEqual(h.storageSnapshot(), before);
});

test('project and workspace regeneration never call the store regenerator', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run(), EXIT_OK);
    assert.strictEqual(await h.run('alpha'), EXIT_OK);
    assert.strictEqual(await h.run('alpha', '--workspace', 'DEV'), EXIT_OK);
    assert.deepStrictEqual(h.storeCalls, []);
});

test('--store regenerates through the store regenerator only and prints one line per workspace', async () => {
    const h = makeHarness([], {
        projects: [{ projectId: 'team-proj', refreshed: ['DEV', 'STABLE'], failed: [], renderFailures: [] }],
    });
    assert.strictEqual(await h.run('--store', 'team'), EXIT_OK);
    assert.deepStrictEqual(h.storeCalls, ['team']);
    assert.deepStrictEqual(h.calls, []);
    assert.deepStrictEqual(h.stdout().trim().split('\n'), ['team-proj/DEV: ok', 'team-proj/STABLE: ok']);
});

test('--store: an empty store reports nothing to regenerate; failures exit 2; an unknown store exits 1', async () => {
    const empty = makeHarness();
    assert.strictEqual(await empty.run('--store', 'team'), EXIT_OK);
    assert.match(empty.stdout(), /No workspaces to regenerate/);

    const failing = makeHarness([], {
        projects: [
            { projectId: 'a', refreshed: ['DEV'], failed: [{ workspaceId: 'STABLE', error: 'boom' }], renderFailures: [] },
            { projectId: 'b', refreshed: [], failed: [{ workspaceId: '*', error: 'unreadable' }], renderFailures: [] },
        ],
    });
    assert.strictEqual(await failing.run('--store', 'team'), EXIT_SYNC_FAILED);
    const lines = failing.stdout().trim().split('\n');
    assert.deepStrictEqual(lines, ['a/DEV: ok', 'a/STABLE: failed: boom', 'b/*: failed: unreadable']);

    const unknown = makeHarness();
    assert.strictEqual(await unknown.run('--store', 'unknown'), EXIT_ERROR);
    assert.match(unknown.stderr(), /does not exist/);
});

test('--store combined with a project ID or --workspace exits 1 without regenerating', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('--store', 'team', 'alpha'), EXIT_ERROR);
    assert.strictEqual(await h.run('--store', 'team', '--workspace', 'DEV'), EXIT_ERROR);
    assert.deepStrictEqual(h.storeCalls, []);
    assert.deepStrictEqual(h.calls, []);
    assert.match(h.stderr(), /--store cannot be combined/);
});

test('--store prints project/workspace IDs and error messages containing ESC escaped', async () => {
    const h = makeHarness([], {
        projects: [
            { projectId: 'p\u001b[2J', refreshed: ['D\u009bEV'], failed: [{ workspaceId: 'S\u001bT', error: 'bo\u001b[31mom' }], renderFailures: [] },
        ],
    });
    assert.strictEqual(await h.run('--store', 'team'), EXIT_SYNC_FAILED);
    assert.ok(!/[\u001b\u009b]/.test(h.stdout()));
    assert.deepStrictEqual(h.stdout().trim().split('\n'), [
        'p\\x1b[2J/D\\x9bEV: ok',
        'p\\x1b[2J/S\\x1bT: failed: bo\\x1b[31mom',
    ]);
});

test('an error message containing ESC is printed escaped on stderr', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('no\u001b[31m-such-project'), EXIT_ERROR);
    assert.ok(!h.stderr().includes('\u001b'));
    assert.match(h.stderr(), /\\x1b/);
});

test('render failures are printed after the workspace line and exit 2 in project and workspace mode', async () => {
    const h = makeHarness([], undefined, ['alpha/DEV']);
    assert.strictEqual(await h.run(), EXIT_SYNC_FAILED);
    const lines = h.stdout().trim().split('\n');
    const i = lines.indexOf('alpha/DEV: ok');
    assert.strictEqual(lines[i + 1], 'alpha/DEV: render failed: notes/a.md: bad command');

    const w = makeHarness([], undefined, ['alpha/DEV']);
    assert.strictEqual(await w.run('alpha', '--workspace', 'DEV'), EXIT_SYNC_FAILED);
    assert.deepStrictEqual(w.stdout().trim().split('\n'), ['alpha/DEV: ok', 'alpha/DEV: render failed: notes/a.md: bad command']);
});

test('--store prints render failures after the workspace line and exits 2', async () => {
    const h = makeHarness([], {
        projects: [{
            projectId: 'p', refreshed: ['DEV', 'STABLE'], failed: [],
            renderFailures: [{ workspaceId: 'DEV', path: 'x.md', message: 'oops' }],
        }],
    });
    assert.strictEqual(await h.run('--store', 'team'), EXIT_SYNC_FAILED);
    assert.deepStrictEqual(h.stdout().trim().split('\n'), ['p/DEV: ok', 'p/DEV: render failed: x.md: oops', 'p/STABLE: ok']);
});

test('REGENERATE_HELP names render failures in its exit-code line', () => {
    assert.match(REGENERATE_HELP, /Exit codes:[^\n]*render/);
});
