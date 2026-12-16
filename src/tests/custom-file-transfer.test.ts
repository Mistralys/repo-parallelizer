import { test } from 'node:test';
import assert from 'node:assert/strict';

import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import type { CustomFileInput } from '../models/project/custom-file.js';
import { NotFoundError } from '../errors.js';
import { makeTestConfig, createTempDirTracker } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-custom-file-transfer-test-');

function input(over: Partial<CustomFileInput> = {}): CustomFileInput {
    return { Directory: 'scripts', FileName: 'run.sh', Label: 'Run', Description: 'Runs.', Content: '#!/bin/sh\n', ListInAgents: true, ...over };
}

function fixture() {
    const config = makeTestConfig(makeTempDir());
    initializeStorage(config);
    const repos = new RepositoryManager(config);
    const pm = new ProjectManager(config, repos);
    const wm = new WorkspaceManager(pm);
    repos.add({ url: 'https://example.com/org/repo-a.git', id: 'repo-a', name: 'Repo A' });
    pm.create('A', ['repo-a'], 'Project A.', 'proj-a');
    pm.create('B', ['repo-a'], 'Project B.', 'proj-b');
    wm.create('proj-a', 'DEV', 'Development');
    wm.create('proj-a', 'TEST', 'Testing');
    return { pm };
}

const projA = { kind: 'project', projectId: 'proj-a' } as const;
const projB = { kind: 'project', projectId: 'proj-b' } as const;
const dev = { kind: 'workspace', projectId: 'proj-a', workspaceId: 'DEV' } as const;
const test_ = { kind: 'workspace', projectId: 'proj-a', workspaceId: 'TEST' } as const;

test('transfer: project copy keeps the source, gives the copy a new Id and the same fields', () => {
    const { pm } = fixture();
    const src = pm.addCustomFile('proj-a', input());
    const { created, removed } = pm.transferCustomFile(projA, src.Id, projB, 'copy');
    assert.equal(removed, undefined);
    assert.notEqual(created.Id, src.Id);
    assert.deepEqual([created.Directory, created.FileName, created.Label, created.Content, created.ListInAgents],
        [src.Directory, src.FileName, src.Label, src.Content, src.ListInAgents]);
    assert.equal(pm.listCustomFiles('proj-a').length, 1);
    assert.equal(pm.listCustomFiles('proj-b').length, 1);
});

test('transfer: project move removes the source and returns it', () => {
    const { pm } = fixture();
    const src = pm.addCustomFile('proj-a', input());
    const { created, removed } = pm.transferCustomFile(projA, src.Id, projB, 'move');
    assert.equal(removed?.Id, src.Id);
    assert.deepEqual(pm.listCustomFiles('proj-a'), []);
    assert.deepEqual(pm.listCustomFiles('proj-b').map((f) => f.Id), [created.Id]);
});

test('transfer: workspace copy/move between workspaces of one project', () => {
    const { pm } = fixture();
    const src = pm.addWorkspaceCustomFile('proj-a', 'DEV', input());
    pm.transferCustomFile(dev, src.Id, test_, 'copy');
    assert.equal(pm.listWorkspaceCustomFiles('proj-a', 'DEV').length, 1);
    assert.equal(pm.listWorkspaceCustomFiles('proj-a', 'TEST').length, 1);

    const other = pm.addWorkspaceCustomFile('proj-a', 'DEV', input({ FileName: 'two.sh' }));
    pm.transferCustomFile(dev, other.Id, test_, 'move');
    assert.deepEqual(pm.listWorkspaceCustomFiles('proj-a', 'DEV').map((f) => f.Id), [src.Id]);
    assert.equal(pm.listWorkspaceCustomFiles('proj-a', 'TEST').length, 2);
});

test('transfer: copy into the same owner needs a new path; overrides apply', () => {
    const { pm } = fixture();
    const src = pm.addCustomFile('proj-a', input());
    assert.throws(() => pm.transferCustomFile(projA, src.Id, projA, 'copy'), /already uses the path/);
    const { created } = pm.transferCustomFile(projA, src.Id, projA, 'copy', { FileName: 'run2.sh', Directory: 'bin' });
    assert.equal(created.Directory, 'bin');
    assert.equal(created.FileName, 'run2.sh');
});

test('transfer: rejects cross-level, cross-project workspace and same-owner moves', () => {
    const { pm } = fixture();
    const src = pm.addCustomFile('proj-a', input());
    assert.throws(() => pm.transferCustomFile(projA, src.Id, dev, 'copy'), /within its own level/);
    assert.throws(() => pm.transferCustomFile(projA, src.Id, projA, 'move'), /different target/);
    const ws = pm.addWorkspaceCustomFile('proj-a', 'DEV', input({ FileName: 'w.sh' }));
    assert.throws(
        () => pm.transferCustomFile(dev, ws.Id, { kind: 'workspace', projectId: 'proj-b', workspaceId: 'DEV' }, 'copy'),
        /same project/,
    );
    assert.throws(() => pm.transferCustomFile(projA, src.Id, projB, 'rename' as never), /mode/);
});

test('transfer: a failing validation leaves a moved source untouched', () => {
    const { pm } = fixture();
    const src = pm.addCustomFile('proj-a', input());
    pm.addCustomFile('proj-b', input());
    assert.throws(() => pm.transferCustomFile(projA, src.Id, projB, 'move'), /already uses the path/);
    assert.equal(pm.listCustomFiles('proj-a').length, 1);
});

test('transfer: unknown file or target throws NotFoundError', () => {
    const { pm } = fixture();
    const src = pm.addCustomFile('proj-a', input());
    assert.throws(() => pm.transferCustomFile(projA, 'nope', projB, 'copy'), NotFoundError);
    assert.throws(() => pm.transferCustomFile(projA, src.Id, { kind: 'project', projectId: 'ghost' }, 'copy'), NotFoundError);
});
