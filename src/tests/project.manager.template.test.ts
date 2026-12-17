import { test } from 'node:test';
import assert from 'node:assert/strict';

import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import type { FileTemplate } from '../models/template/file-template.js';
import { NotFoundError } from '../errors.js';
import { makeTestConfig, createTempDirTracker } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-template-use-test-');

function template(over: Partial<FileTemplate> = {}): FileTemplate {
    return {
        Id: 'tpl-1',
        Directory: 'default-dir',
        FileName: 'default.md',
        Label: 'Notes',
        Description: 'About notes.',
        Content: '# Hi\r\n  keep  \n',
        ListInAgents: true,
        DateModified: '2026-12-17T00:00:00.000Z',
        ...over,
    };
}

function fixture() {
    const config = makeTestConfig(makeTempDir());
    initializeStorage(config);
    const repos = new RepositoryManager(config);
    const pm = new ProjectManager(config, repos);
    const wm = new WorkspaceManager(pm);
    repos.add({ url: 'https://example.com/org/repo-a.git', id: 'repo-a', name: 'Repo A' });
    pm.create('A', ['repo-a'], 'Project A.', 'proj-a');
    wm.create('proj-a', 'DEV', 'Development');
    return { pm };
}

const proj = { kind: 'project', projectId: 'proj-a' } as const;
const dev = { kind: 'workspace', projectId: 'proj-a', workspaceId: 'DEV' } as const;
const path = { directory: 'docs', fileName: 'NOTES.md' };

test('project owner: uses the passed path, template fields verbatim, fresh Id, no provenance', () => {
    const { pm } = fixture();
    const t = template();
    const created = pm.createCustomFileFromTemplate(t, proj, path);
    assert.notEqual(created.Id, t.Id);
    assert.deepEqual(
        [created.Directory, created.FileName, created.Label, created.Description, created.Content, created.ListInAgents],
        ['docs', 'NOTES.md', t.Label, t.Description, t.Content, true],
    );
    assert.deepEqual(Object.keys(created).sort(), ['DateModified', 'Description', 'Directory', 'FileName', 'Id', 'Label', 'ListInAgents', 'Content'].sort());
    assert.equal(pm.listCustomFiles('proj-a').length, 1);
});

test('workspace owner: creates the file on the workspace only', () => {
    const { pm } = fixture();
    const created = pm.createCustomFileFromTemplate(template({ ListInAgents: false }), dev, path);
    assert.equal(created.ListInAgents, false);
    assert.equal(pm.listWorkspaceCustomFiles('proj-a', 'DEV').length, 1);
    assert.equal(pm.listCustomFiles('proj-a').length, 0);
});

test('two uses of one template create independent files with distinct Ids', () => {
    const { pm } = fixture();
    const a = pm.createCustomFileFromTemplate(template(), proj, path);
    const b = pm.createCustomFileFromTemplate(template(), proj, { directory: 'docs', fileName: 'OTHER.md' });
    assert.notEqual(a.Id, b.Id);
});

test('collisions, reserved names and bad paths are reported as for add', () => {
    const { pm } = fixture();
    pm.createCustomFileFromTemplate(template(), proj, path);
    assert.throws(() => pm.createCustomFileFromTemplate(template(), proj, path));
    assert.throws(() => pm.createCustomFileFromTemplate(template(), proj, { directory: '', fileName: 'AGENTS.md' }));
    assert.throws(() => pm.createCustomFileFromTemplate(template(), proj, { directory: '../up', fileName: 'x.md' }));
});

test('missing project or workspace throws NotFoundError', () => {
    const { pm } = fixture();
    assert.throws(() => pm.createCustomFileFromTemplate(template(), { kind: 'project', projectId: 'nope' }, path), NotFoundError);
    assert.throws(
        () => pm.createCustomFileFromTemplate(template(), { kind: 'workspace', projectId: 'proj-a', workspaceId: 'NOPE' }, path),
        NotFoundError,
    );
});
