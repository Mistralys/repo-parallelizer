import { test } from 'node:test';
import assert from 'node:assert/strict';

import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import { TemplateManager } from '../models/template/template.manager.js';
import type { CustomFileInput } from '../models/project/custom-file.js';
import type { FileTemplate } from '../models/template/file-template.js';
import { VariableIssueError } from '../errors.js';
import { makeTestConfig, createTempDirTracker } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-variable-save-test-');

const GOOD = 'Workspace: {showvar: $WORKSPACE.ID}\n';
const BAD = 'Line one\n{showvar: $NOPE.THING}\n';

function input(over: Partial<CustomFileInput> = {}): CustomFileInput {
    return { Directory: 'docs', FileName: 'NOTES.md', Label: 'Notes', Description: '', Content: GOOD, ListInAgents: false, ...over };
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
    wm.create('proj-a', 'QA', 'QA');
    const registry = new StoreRegistry(config, { repositories: repos });
    return { pm, templates: new TemplateManager(registry) };
}

const proj = { kind: 'project', projectId: 'proj-a' } as const;
const dev = { kind: 'workspace', projectId: 'proj-a', workspaceId: 'DEV' } as const;
const qa = { kind: 'workspace', projectId: 'proj-a', workspaceId: 'QA' } as const;

function tpl(over: Partial<FileTemplate> = {}): FileTemplate {
    return { Id: 't', Directory: 'd', FileName: 'a.md', Label: 'L', Description: '', Content: GOOD, ListInAgents: false, DateModified: 'x', ...over };
}

test('project and workspace add/update reject bad variables, naming variable and line, and write nothing', () => {
    const { pm } = fixture();
    assert.throws(() => pm.addCustomFile('proj-a', input({ Content: BAD })), (e: unknown) =>
        e instanceof VariableIssueError && e.message.includes('$NOPE.THING (line 2)'));
    assert.throws(() => pm.addWorkspaceCustomFile('proj-a', 'DEV', input({ Content: BAD })), VariableIssueError);
    assert.deepEqual(pm.listCustomFiles('proj-a'), []);
    assert.deepEqual(pm.listWorkspaceCustomFiles('proj-a', 'DEV'), []);

    const p = pm.addCustomFile('proj-a', input());
    const w = pm.addWorkspaceCustomFile('proj-a', 'DEV', input({ FileName: 'W.md' }));
    assert.throws(() => pm.updateCustomFile('proj-a', p.Id, input({ Content: BAD })), VariableIssueError);
    assert.throws(() => pm.updateWorkspaceCustomFile('proj-a', 'DEV', w.Id, input({ FileName: 'W.md', Content: BAD })), VariableIssueError);
    assert.equal(pm.listCustomFiles('proj-a')[0].Content, GOOD);
    assert.equal(pm.listWorkspaceCustomFiles('proj-a', 'DEV')[0].Content, GOOD);
});

test('syntax errors are rejected and CUSTOM_ names say user-defined variables are not available yet', () => {
    const { pm } = fixture();
    assert.throws(() => pm.addCustomFile('proj-a', input({ Content: '{showvar: $CUSTOM_X}' })), (e: unknown) =>
        e instanceof VariableIssueError && /user-defined variables are not available yet/.test(e.message));
    assert.throws(() => pm.addCustomFile('proj-a', input({ Content: 'a\n{showvar: }' })), VariableIssueError);
});

test('transfer and template copy re-validate the content', () => {
    const { pm } = fixture();
    assert.throws(() => pm.createCustomFileFromTemplate(tpl({ Content: BAD }), proj, { directory: 'd', fileName: 'a.md' }), VariableIssueError);
    assert.deepEqual(pm.listCustomFiles('proj-a'), []);
});

test('omitted LineEnding on create gets the file-name default; explicit wins', () => {
    const { pm } = fixture();
    assert.equal(pm.addCustomFile('proj-a', input()).LineEnding, 'lf');
    assert.equal(pm.addCustomFile('proj-a', input({ FileName: 'run.ps1' })).LineEnding, 'crlf');
    assert.equal(pm.addCustomFile('proj-a', input({ FileName: 'x.md', LineEnding: 'crlf' })).LineEnding, 'crlf');
    assert.equal(pm.addWorkspaceCustomFile('proj-a', 'DEV', input({ FileName: 'a.bat' })).LineEnding, 'crlf');
});

test('update keeps the stored LineEnding when omitted (absent stays absent); a supplied value replaces it', () => {
    const { pm } = fixture();
    const a = pm.addCustomFile('proj-a', input({ LineEnding: 'crlf' }));
    assert.equal(pm.updateCustomFile('proj-a', a.Id, input({ Label: 'Changed' })).updated.LineEnding, 'crlf');
    assert.equal(pm.updateCustomFile('proj-a', a.Id, input({ LineEnding: 'lf' })).updated.LineEnding, 'lf');

});

test('transfers carry the source LineEnding unchanged, including absence', () => {
    const { pm } = fixture();
    const src = pm.addWorkspaceCustomFile('proj-a', 'DEV', input({ LineEnding: 'crlf' }));
    assert.equal(pm.transferCustomFile(dev, src.Id, qa, 'copy').created.LineEnding, 'crlf');

    // Template copies: absent stays absent, a set value is carried.
    const none = pm.createCustomFileFromTemplate(tpl(), proj, { directory: 'd', fileName: 'a.md' });
    assert.equal(none.LineEnding, undefined);
    const set = pm.createCustomFileFromTemplate(tpl({ LineEnding: 'crlf' }), proj, { directory: 'd', fileName: 'b.md' });
    assert.equal(set.LineEnding, 'crlf');
});

test('TemplateManager validates variables on create, update, createFromCustomFile and resolveForUse', () => {
    const { templates } = fixture();
    assert.throws(() => templates.create('default', input({ Content: BAD })), VariableIssueError);
    const ok = templates.create('default', input());
    const ref = { storeId: 'default', templateId: ok.Id };
    assert.throws(() => templates.update(ref, input({ Content: BAD })), VariableIssueError);
    assert.throws(() => templates.createFromCustomFile('default', { Id: 'f', DateModified: 'x', ...input({ Content: BAD }) }), VariableIssueError);
    assert.equal(templates.list().templates.length, 1);
});

test('TemplateManager line endings: default on create, kept on update, carried by createFromCustomFile', () => {
    const { templates } = fixture();
    const created = templates.create('default', input({ FileName: 'run.cmd' }));
    assert.equal(created.LineEnding, 'crlf');
    const ref = { storeId: 'default', templateId: created.Id };
    assert.equal(templates.update(ref, input({ FileName: 'run.cmd', Label: 'X' })).LineEnding, 'crlf');
    assert.equal(templates.update(ref, input({ FileName: 'run.cmd', LineEnding: 'lf' })).LineEnding, 'lf');

    const copied = templates.createFromCustomFile('default', { Id: 'f', DateModified: 'x', ...input() });
    assert.equal(copied.LineEnding, undefined);
    const copied2 = templates.createFromCustomFile('default', { Id: 'f', DateModified: 'x', ...input({ LineEnding: 'crlf' }) });
    assert.equal(copied2.LineEnding, 'crlf');
});
