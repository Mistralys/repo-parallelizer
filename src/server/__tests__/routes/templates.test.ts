/**
 * Route tests for the file-template routes. Real registry, managers and
 * stores over a temp storage tree; only the HTTP layer is mocked.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { Router } from '../../router.js';
import { registerTemplateRoutes } from '../../routes/templates.js';
import { registerProjectRoutes } from '../../routes/projects.js';
import { registerWorkspaceRoutes } from '../../routes/workspaces.js';
import { initializeStorage } from '../../../storage/json-storage.js';
import { ProjectManager } from '../../../models/project/project.manager.js';
import { RepositoryManager } from '../../../models/repository/repository.manager.js';
import { WorkspaceManager } from '../../../models/workspace/workspace.manager.js';
import { StoreRegistry } from '../../../models/store/store-registry.js';
import { TemplateManager } from '../../../models/template/template.manager.js';
import { createTempDirTracker, makeTestConfig } from '../../../tests/test-helpers.js';
import { mockRequest, mockResponse, flushAsync } from '../helpers/mock-http.js';

const makeTempDir = createTempDirTracker('paralizer-template-routes-test-');

function setup() {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const root = path.join(base, 'team-store');
    fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 1 }),
    );
    config.stores = [{ id: 'team', path: root }];

    const repos = new RepositoryManager(config);
    const registry = new StoreRegistry(config, { repositories: repos, warn: () => undefined });
    const pm = new ProjectManager(config, repos, registry);
    const wm = new WorkspaceManager(pm);
    repos.add({ url: 'https://example.com/org/repo-a.git', id: 'repo-a', name: 'Repo A' });
    pm.create('A', ['repo-a'], 'Project A.', 'proj-a');
    wm.create('proj-a', 'DEV', 'Development');

    const templates = new TemplateManager(registry);
    const router = new Router();
    registerTemplateRoutes(router, templates, pm);
    return { base, root, registry, pm, templates, router };
}

type Setup = ReturnType<typeof setup>;

async function call(
    s: Setup,
    method: string,
    url: string,
    body?: unknown,
): Promise<{ status: number | undefined; json: any }> {
    const mock = mockResponse();
    s.router.handle(mockRequest(method, url, body), mock.res);
    await flushAsync();
    await flushAsync();
    return { status: mock.statusCode, json: mock.body === '' ? undefined : JSON.parse(mock.body) };
}

const body = (over: Record<string, unknown> = {}) => ({
    directory: 'docs',
    fileName: 'NOTES.md',
    label: 'Notes',
    description: 'About notes.',
    content: '# Notes\n',
    listInAgents: true,
    ...over,
});

for (const storeId of ['default', 'team']) {
    test(`CRUD against the ${storeId} store`, async () => {
        const s = setup();
        const created = await call(s, 'POST', `/api/stores/${storeId}/templates`, body());
        assert.equal(created.status, 201);
        const id = created.json.Id as string;
        assert.equal(created.json.Content, '# Notes\n');

        const got = await call(s, 'GET', `/api/stores/${storeId}/templates/${id}`);
        assert.equal(got.status, 200);
        assert.equal(got.json.Label, 'Notes');

        const listed = await call(s, 'GET', `/api/stores/${storeId}/templates`);
        assert.equal(listed.status, 200);
        assert.deepEqual(listed.json.map((t: { Id: string }) => t.Id), [id]);
        assert.equal('Content' in listed.json[0], false);

        const updated = await call(s, 'PUT', `/api/stores/${storeId}/templates/${id}`, body({ label: 'Renamed' }));
        assert.equal(updated.status, 200);
        assert.equal(updated.json.Id, id);
        assert.equal(updated.json.Label, 'Renamed');

        const removed = await call(s, 'DELETE', `/api/stores/${storeId}/templates/${id}`);
        assert.equal(removed.status, 200);
        assert.equal((await call(s, 'GET', `/api/stores/${storeId}/templates/${id}`)).status, 404);
        assert.equal((await call(s, 'PUT', `/api/stores/${storeId}/templates/${id}`, body())).status, 404);
        assert.equal((await call(s, 'DELETE', `/api/stores/${storeId}/templates/${id}`)).status, 404);
    });
}

test('invalid input is rejected with 400 and nothing is written', async () => {
    const s = setup();
    assert.equal((await call(s, 'POST', '/api/stores/default/templates', { label: 'x' })).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/default/templates', [1])).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/default/templates', body({ listInAgents: 'yes' }))).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/default/templates', body({ directory: '../escape' }))).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/team/templates', body({ fileName: 'a/b.md' }))).status, 400);

    const ok = await call(s, 'POST', '/api/stores/default/templates', body());
    assert.equal((await call(s, 'PUT', `/api/stores/default/templates/${ok.json.Id}`, body({ label: '' }))).status, 400);
    assert.equal((await call(s, 'GET', `/api/stores/default/templates/${ok.json.Id}`)).json.Label, 'Notes');

    assert.equal(s.templates.list().templates.length, 1);
});

test('unknown store answers 404', async () => {
    const s = setup();
    assert.equal((await call(s, 'GET', '/api/stores/nope/templates')).status, 404);
    assert.equal((await call(s, 'POST', '/api/stores/nope/templates', body())).status, 404);
});

test('merged list has no content, carries flags, and names unavailable stores', async () => {
    const s = setup();
    await call(s, 'POST', '/api/stores/default/templates', body());
    await call(s, 'POST', '/api/stores/team/templates', body({ directory: '', fileName: 'run.sh', content: '#!/bin/sh\n' }));

    const res = await call(s, 'GET', '/api/templates');
    assert.equal(res.status, 200);
    assert.equal(res.json.templates.length, 2);
    assert.deepEqual(res.json.unavailableStores, []);
    for (const t of res.json.templates) assert.equal('Content' in t, false);
    assert.equal(res.json.templates.find((t: { FileName: string }) => t.FileName === 'run.sh').Executable, true);

    const tplId = res.json.templates.find((t: { StoreId: string }) => t.StoreId === 'team').Id;
    fs.rmSync(s.root, { recursive: true, force: true });
    const after = await call(s, 'GET', '/api/templates');
    assert.equal(after.status, 200);
    assert.deepEqual(after.json.unavailableStores, [{ id: 'team', name: 'team' }]);
    assert.equal(after.json.templates.length, 1);

    assert.equal((await call(s, 'GET', `/api/stores/team/templates/${tplId}`)).status, 409);
    assert.equal((await call(s, 'GET', '/api/stores/team/templates')).status, 409);
    assert.equal((await call(s, 'POST', '/api/stores/team/templates', body())).status, 409);
    assert.equal((await call(s, 'DELETE', `/api/stores/team/templates/${tplId}`)).status, 409);
    assert.equal(
        (await call(s, 'POST', `/api/stores/team/templates/${tplId}/resolve`, { projectId: 'proj-a' })).status,
        409,
    );
});

test('from-custom-file saves a project-level and a workspace-level file', async () => {
    const s = setup();
    const pf = s.pm.addCustomFile('proj-a', {
        Directory: 'docs', FileName: 'P.md', Label: 'P', Description: 'd', Content: 'proj', ListInAgents: true,
    });
    const wf = s.pm.addWorkspaceCustomFile('proj-a', 'DEV', {
        Directory: '', FileName: 'W.md', Label: 'W', Description: '', Content: 'ws', ListInAgents: false,
    });

    const a = await call(s, 'POST', '/api/stores/default/templates/from-custom-file', { projectId: 'proj-a', fileId: pf.Id });
    assert.equal(a.status, 201);
    assert.equal(a.json.Content, 'proj');
    assert.notEqual(a.json.Id, pf.Id);

    const b = await call(s, 'POST', '/api/stores/team/templates/from-custom-file', {
        projectId: 'proj-a', workspaceId: 'DEV', fileId: wf.Id,
    });
    assert.equal(b.status, 201);
    assert.equal(b.json.Content, 'ws');
    assert.equal(b.json.ListInAgents, false);
    assert.equal(s.templates.get({ storeId: 'team', templateId: b.json.Id }).FileName, 'W.md');

    assert.equal((await call(s, 'POST', '/api/stores/default/templates/from-custom-file', { projectId: 'proj-a' })).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/default/templates/from-custom-file', { projectId: 'proj-a', fileId: 'nope' })).status, 404);
    assert.equal((await call(s, 'POST', '/api/stores/default/templates/from-custom-file', { projectId: 'nope', fileId: pf.Id })).status, 404);
    assert.equal((await call(s, 'POST', '/api/stores/default/templates/from-custom-file', { projectId: 'proj-a', workspaceId: 'NOPE', fileId: wf.Id })).status, 404);
    assert.equal((await call(s, 'POST', '/api/stores/nope/templates/from-custom-file', { projectId: 'proj-a', fileId: pf.Id })).status, 404);
});

test('a template with Id "from-custom-file" does not shadow the static route', async () => {
    const s = setup();
    const created = s.templates.create('default', {
        Directory: '', FileName: 'x.md', Label: 'X', Description: '', Content: 'x', ListInAgents: false,
    });
    // Force the colliding Id by rewriting the stored template.
    const backend = s.registry.getBackend('default')!;
    backend.removeTemplate(created.Id);
    backend.writeTemplate({ ...created, Id: 'from-custom-file' });

    const pf = s.pm.addCustomFile('proj-a', {
        Directory: '', FileName: 'P.md', Label: 'P', Description: '', Content: 'p', ListInAgents: false,
    });
    const res = await call(s, 'POST', '/api/stores/default/templates/from-custom-file', { projectId: 'proj-a', fileId: pf.Id });
    assert.equal(res.status, 201);
    assert.notEqual(res.json.Id, 'from-custom-file');
    assert.equal(res.json.Content, 'p');
});

test('resolve: default and overridden paths, never content, writes nothing', async () => {
    const s = setup();
    const t = (await call(s, 'POST', '/api/stores/team/templates', body({
        directory: '', fileName: 'run.sh', content: '#!/bin/sh\necho secret\n',
    }))).json;
    const clean = (await call(s, 'POST', '/api/stores/team/templates', body())).json;
    const d = (await call(s, 'POST', '/api/stores/default/templates', body({ fileName: 'run.sh', content: '#!/bin/sh\n' }))).json;

    const before = JSON.stringify(s.pm.listCustomFiles('proj-a'));
    const writes: string[] = [];
    const listBefore = JSON.stringify(s.templates.list());
    for (const method of ['create', 'update', 'remove', 'createFromCustomFile'] as const) {
        (s.templates as any)[method] = () => { writes.push(method); throw new Error('write attempted'); };
    }
    const origAdd = s.pm.addCustomFile.bind(s.pm);
    s.pm.addCustomFile = ((...a: Parameters<typeof origAdd>) => { writes.push('addCustomFile'); return origAdd(...a); }) as typeof origAdd;

    const url = `/api/stores/team/templates/${t.Id}/resolve`;
    const plain = await call(s, 'POST', url, { projectId: 'proj-a' });
    assert.equal(plain.status, 200);
    assert.deepEqual(plain.json, {
        directory: '',
        fileName: 'run.sh',
        notices: { executable: true, autoExecuting: false, crossStore: true },
        riskAcknowledgementRequired: true,
    });
    assert.equal(JSON.stringify(plain.json).includes('secret'), false);

    const over = await call(s, 'POST', url, { projectId: 'proj-a', directory: '.vscode', fileName: 'settings.json' });
    assert.equal(over.status, 200);
    assert.equal(over.json.directory, '.vscode');
    assert.equal(over.json.fileName, 'settings.json');
    assert.equal(over.json.notices.autoExecuting, true);
    assert.equal(over.json.riskAcknowledgementRequired, true);

    // A clean content on a clean path needs no acknowledgement.
    const cr = await call(s, 'POST', `/api/stores/team/templates/${clean.Id}/resolve`, { projectId: 'proj-a' });
    assert.equal(cr.json.riskAcknowledgementRequired, false);

    // Default-store template never requires acknowledgement.
    const dr = await call(s, 'POST', `/api/stores/default/templates/${d.Id}/resolve`, { projectId: 'proj-a' });
    assert.equal(dr.json.notices.executable, true);
    assert.equal(dr.json.riskAcknowledgementRequired, false);

    assert.deepEqual(writes, []);
    assert.equal(JSON.stringify(s.templates.list()), listBefore);
    assert.equal(JSON.stringify(s.pm.listCustomFiles('proj-a')), before);
});

test('resolve error mapping: 400 / 404 / 409', async () => {
    const s = setup();
    const t = (await call(s, 'POST', '/api/stores/default/templates', body())).json;
    const url = `/api/stores/default/templates/${t.Id}/resolve`;
    assert.equal((await call(s, 'POST', url, {})).status, 400);
    assert.equal((await call(s, 'POST', url, { projectId: 5 })).status, 400);
    assert.equal((await call(s, 'POST', url, { projectId: 'proj-a', directory: 5 })).status, 400);
    assert.equal((await call(s, 'POST', url, { projectId: 'proj-a', directory: '../x' })).status, 400);
    assert.equal((await call(s, 'POST', url, { projectId: 'proj-a', fileName: '' })).status, 400);
    assert.equal((await call(s, 'POST', url, { projectId: 'missing' })).status, 404);
    assert.equal((await call(s, 'POST', '/api/stores/default/templates/nope/resolve', { projectId: 'proj-a' })).status, 404);
    assert.equal((await call(s, 'POST', '/api/stores/nope/templates/x/resolve', { projectId: 'proj-a' })).status, 404);
});

// ---------------------------------------------------------------------------
// from-template routes (project and workspace level)
// ---------------------------------------------------------------------------

function setupFromTemplate(opts: { failRegeneration?: boolean; templates?: (real: TemplateManager) => TemplateManager } = {}) {
    const s = setup();
    s.pm.create('B', ['repo-a'], 'Project B.', 'proj-b', 'team');
    const regenerated: string[] = [];
    const warnings: any[] = [];
    const fail = (): void => { if (opts.failRegeneration) throw new Error('regen boom'); };
    const artifacts = {
        regenerateProject: (p: string) => { regenerated.push(`project:${p}`); fail(); },
        regenerateWorkspace: (p: string, w: string) => { regenerated.push(`ws:${p}/${w}`); fail(); },
    };
    const errorLog = { append: (e: unknown) => { warnings.push(e); } };
    const tm = opts.templates ? opts.templates(s.templates) : s.templates;
    registerProjectRoutes(s.router, s.pm, artifacts as never, {} as never, errorLog as never, {} as never, tm);
    registerWorkspaceRoutes(s.router, {} as never, {} as never, {} as never, s.pm, errorLog as never, artifacts as never, undefined, undefined, tm);
    return { ...s, regenerated, warnings };
}

const P_URL = (id = 'proj-a') => `/api/projects/${id}/custom-files/from-template`;
const W_URL = (id = 'proj-a', w = 'DEV') => `/api/projects/${id}/workspaces/${w}/custom-files/from-template`;

test('from-template copies verbatim at project and workspace level with notices', async () => {
    const s = setupFromTemplate();
    const t = s.templates.create('default', {
        Directory: 'docs', FileName: 'NOTES.md', Label: 'Notes', Description: 'About.', Content: '# Notes\r\n  verbatim\n', ListInAgents: true,
    });
    const ref = { templateStoreId: 'default', templateId: t.Id };

    const p = await call(s, 'POST', P_URL(), ref);
    assert.equal(p.status, 201);
    assert.equal(p.json.Content, t.Content);
    assert.equal(p.json.Directory, 'docs');
    assert.notEqual(p.json.Id, t.Id);
    assert.equal(p.json.TemplateId, undefined);
    assert.deepEqual(p.json.notices, { executable: false, autoExecuting: false, crossStore: false });
    assert.deepEqual(s.pm.listCustomFiles('proj-a').map((f) => f.Id), [p.json.Id]);
    assert.deepEqual(s.regenerated, ['project:proj-a']);

    const w = await call(s, 'POST', W_URL(), { ...ref, fileName: 'OTHER.md' });
    assert.equal(w.status, 201);
    assert.equal(w.json.FileName, 'OTHER.md');
    assert.equal(w.json.Content, t.Content);
    assert.deepEqual(s.pm.listWorkspaceCustomFiles('proj-a', 'DEV').map((f) => f.Id), [w.json.Id]);
    assert.deepEqual(s.regenerated, ['project:proj-a', 'ws:proj-a/DEV']);

    // Same path again: collision is reported as for add.
    assert.equal((await call(s, 'POST', P_URL(), ref)).status, 400);
    // Reserved name / invalid path.
    assert.equal((await call(s, 'POST', P_URL(), { ...ref, directory: '../x' })).status, 400);
});

test('from-template: cross-store copies succeed and flag crossStore', async () => {
    const s = setupFromTemplate();
    const d = s.templates.create('default', { Directory: '', FileName: 'D.md', Label: 'D', Description: '', Content: 'd', ListInAgents: false });
    const tt = s.templates.create('team', { Directory: '', FileName: 'T.md', Label: 'T', Description: '', Content: 't', ListInAgents: false });

    const a = await call(s, 'POST', P_URL('proj-b'), { templateStoreId: 'default', templateId: d.Id });
    assert.equal(a.status, 201);
    assert.equal(a.json.notices.crossStore, true);
    const b = await call(s, 'POST', P_URL('proj-a'), { templateStoreId: 'team', templateId: tt.Id });
    assert.equal(b.status, 201);
    assert.equal(b.json.notices.crossStore, true);
    const c = await call(s, 'POST', P_URL('proj-b'), { templateStoreId: 'team', templateId: tt.Id });
    assert.equal(c.json.notices.crossStore, false);
});

test('from-template: risk gate on the final path, folder stores only', async () => {
    const s = setupFromTemplate();
    const script = s.templates.create('team', { Directory: '', FileName: 'run.sh', Label: 'R', Description: '', Content: '#!/bin/sh\n', ListInAgents: false });
    const plain = s.templates.create('team', { Directory: '', FileName: 'plain.md', Label: 'P', Description: '', Content: 'x', ListInAgents: false });
    const dscript = s.templates.create('default', { Directory: '', FileName: 'run.sh', Label: 'R', Description: '', Content: '#!/bin/sh\n', ListInAgents: false });
    const ref = (id: string) => ({ templateStoreId: 'team', templateId: id });

    const refused = await call(s, 'POST', P_URL(), ref(script.Id));
    assert.equal(refused.status, 400);
    assert.equal(s.pm.listCustomFiles('proj-a').length, 0);
    assert.deepEqual(s.regenerated, []);
    assert.equal((await call(s, 'POST', W_URL(), ref(script.Id))).status, 400);
    assert.equal((await call(s, 'POST', P_URL(), { ...ref(script.Id), acknowledgeRisk: 'yes' })).status, 400);

    const ok = await call(s, 'POST', P_URL(), { ...ref(script.Id), acknowledgeRisk: true });
    assert.equal(ok.status, 201);
    assert.equal(ok.json.notices.executable, true);

    // Unflagged template needs none; override makes it flagged (final path).
    assert.equal((await call(s, 'POST', P_URL(), ref(plain.Id))).status, 201);
    assert.equal((await call(s, 'POST', P_URL(), { ...ref(plain.Id), fileName: 'plain.sh' })).status, 400);
    // A shebang stays flagged on any path; an extension-only flag is lifted by a plain override.
    assert.equal((await call(s, 'POST', W_URL(), { ...ref(script.Id), fileName: 'script.md' })).status, 400);
    const ext = s.templates.create('team', { Directory: '', FileName: 'ext.sh', Label: 'E', Description: '', Content: 'x', ListInAgents: false });
    assert.equal((await call(s, 'POST', W_URL(), ref(ext.Id))).status, 400);
    assert.equal((await call(s, 'POST', W_URL(), { ...ref(ext.Id), fileName: 'ext.md' })).status, 201);
    // Default store never requires acknowledgement.
    const d = await call(s, 'POST', W_URL(), { templateStoreId: 'default', templateId: dscript.Id, fileName: 'd.sh' });
    assert.equal(d.status, 201);
    assert.equal(d.json.notices.executable, true);
});

test('from-template: resolves once and copies the resolved template', async () => {
    let resolveCalls = 0;
    const resolved = {
        Id: 'fake', Directory: 'x', FileName: 'f.md', Label: 'Resolved', Description: 'rd', Content: 'RESOLVED', ListInAgents: true, DateModified: 'now',
    };
    const s = setupFromTemplate({
        templates: () => ({
            resolveForUse: () => {
                resolveCalls += 1;
                return {
                    template: resolved, directory: 'final', fileName: 'final.md',
                    crossStore: true, executable: true, autoExecuting: false, riskAcknowledgementRequired: false,
                };
            },
            get: () => { throw new Error('must not read again'); },
        }) as never,
    });
    const r = await call(s, 'POST', P_URL(), { templateStoreId: 'default', templateId: 'whatever' });
    assert.equal(r.status, 201);
    assert.equal(resolveCalls, 1);
    assert.equal(r.json.Content, 'RESOLVED');
    assert.equal(r.json.Label, 'Resolved');
    assert.equal(r.json.Directory, 'final');
    assert.equal(r.json.FileName, 'final.md');
    assert.deepEqual(r.json.notices, { executable: true, autoExecuting: false, crossStore: true });
});

test('from-template: regeneration failure is a warning, only the target is regenerated', async () => {
    const s = setupFromTemplate({ failRegeneration: true });
    const t = s.templates.create('default', { Directory: '', FileName: 'A.md', Label: 'A', Description: '', Content: 'a', ListInAgents: false });
    const ref = { templateStoreId: 'default', templateId: t.Id };
    const w = await call(s, 'POST', W_URL(), ref);
    assert.equal(w.status, 201);
    assert.equal(s.pm.listWorkspaceCustomFiles('proj-a', 'DEV').length, 1);
    assert.deepEqual(s.regenerated, ['ws:proj-a/DEV']);
    assert.equal(s.warnings.length, 1);
    assert.equal(s.warnings[0].Severity, 'warning');

    const p = await call(s, 'POST', P_URL(), { ...ref, fileName: 'B.md' });
    assert.equal(p.status, 201);
    assert.equal(s.warnings.length, 2);
});

test('from-template: error mapping and shape validation', async () => {
    const s = setupFromTemplate();
    const t = s.templates.create('default', { Directory: '', FileName: 'A.md', Label: 'A', Description: '', Content: 'a', ListInAgents: false });
    const ref = { templateStoreId: 'default', templateId: t.Id };
    for (const url of [P_URL(), W_URL()]) {
        assert.equal((await call(s, 'POST', url, {})).status, 400);
        assert.equal((await call(s, 'POST', url, { templateStoreId: 'default' })).status, 400);
        assert.equal((await call(s, 'POST', url, { ...ref, directory: 5 })).status, 400);
        assert.equal((await call(s, 'POST', url, { ...ref, fileName: 5 })).status, 400);
        assert.equal((await call(s, 'POST', url, { templateStoreId: 'default', templateId: 'nope' })).status, 404);
        assert.equal((await call(s, 'POST', url, { templateStoreId: 'nope', templateId: 'x' })).status, 404);
    }
    assert.equal((await call(s, 'POST', P_URL('missing'), ref)).status, 404);
    assert.equal((await call(s, 'POST', W_URL('missing'), ref)).status, 404);
    assert.equal((await call(s, 'POST', W_URL('proj-a', 'NOPE'), ref)).status, 404);
    assert.equal(s.pm.listCustomFiles('proj-a').length, 0);
});

// ---------------------------------------------------------------------------
// lineEnding, coded errors, 409s, auto-executing gate, malformed JSON
// ---------------------------------------------------------------------------

test('lineEnding round-trips through create, update and get; absent stays default; invalid is 400', async () => {
    const s = setup();
    const created = await call(s, 'POST', '/api/stores/default/templates', body({ fileName: 'run.bat', lineEnding: 'lf' }));
    assert.equal(created.status, 201);
    assert.equal(created.json.LineEnding, 'lf');
    const id = created.json.Id as string;
    assert.equal((await call(s, 'GET', `/api/stores/default/templates/${id}`)).json.LineEnding, 'lf');
    const updated = await call(s, 'PUT', `/api/stores/default/templates/${id}`, body({ fileName: 'run.bat', lineEnding: 'crlf' }));
    assert.equal(updated.json.LineEnding, 'crlf');
    assert.equal((await call(s, 'GET', '/api/stores/default/templates')).json[0].LineEnding, 'crlf');

    assert.equal((await call(s, 'POST', '/api/stores/default/templates', body({ lineEnding: 'cr' }))).status, 400);
    assert.equal((await call(s, 'PUT', `/api/stores/default/templates/${id}`, body({ lineEnding: 5 }))).status, 400);
});

test('a variable-usage failure answers 400 with code and issues for create and update', async () => {
    const s = setup();
    const bad = body({ content: '{showvar: $NOPE.THING}' });
    const res = await call(s, 'POST', '/api/stores/default/templates', bad);
    assert.equal(res.status, 400);
    assert.equal(res.json.code, 'variable-usage');
    assert.ok(Array.isArray(res.json.issues) && res.json.issues.length > 0);

    const ok = await call(s, 'POST', '/api/stores/default/templates', body());
    const upd = await call(s, 'PUT', `/api/stores/default/templates/${ok.json.Id}`, bad);
    assert.equal(upd.status, 400);
    assert.equal(upd.json.code, 'variable-usage');
});

test('from-custom-file: malformed JSON answers 400 and a missing file 404', async () => {
    const s = setup();
    const mock = mockResponse();
    s.router.handle(mockRequest('POST', '/api/stores/default/templates/from-custom-file'), mock.res);
    await flushAsync();
    await flushAsync();
    assert.equal(mock.statusCode, 400);
    assert.match(JSON.parse(mock.body).error, /Invalid JSON/);
    assert.equal((await call(s, 'POST', '/api/stores/default/templates/from-custom-file', { projectId: 'proj-a', fileId: 'nope' })).status, 404);
});

test('an unavailable store answers 409 on PUT, from-custom-file and the from-template routes', async () => {
    const s = setupFromTemplate();
    const tpl = s.templates.create('team', { Directory: '', FileName: 'T.md', Label: 'T', Description: '', Content: 't', ListInAgents: false });
    const file = s.pm.addCustomFile('proj-a', { Directory: '', FileName: 'P.md', Label: 'P', Description: '', Content: 'p', ListInAgents: false });
    fs.rmSync(s.root, { recursive: true, force: true });

    assert.equal((await call(s, 'PUT', `/api/stores/team/templates/${tpl.Id}`, body())).status, 409);
    assert.equal((await call(s, 'POST', '/api/stores/team/templates/from-custom-file', { projectId: 'proj-a', fileId: file.Id })).status, 409);
    const ref = { templateStoreId: 'team', templateId: tpl.Id };
    assert.equal((await call(s, 'POST', P_URL(), ref)).status, 409);
    assert.equal((await call(s, 'POST', W_URL(), ref)).status, 409);
    assert.equal(s.pm.listCustomFiles('proj-a').length, 1, 'nothing was copied');
});

test('from-template: an auto-executing path is gated with the risk code on a folder store', async () => {
    const s = setupFromTemplate();
    const t = s.templates.create('team', { Directory: '', FileName: 'plain.md', Label: 'P', Description: '', Content: 'x', ListInAgents: false });
    const ref = { templateStoreId: 'team', templateId: t.Id, directory: '.vscode', fileName: 'tasks.json' };

    for (const url of [P_URL(), W_URL()]) {
        const refused = await call(s, 'POST', url, ref);
        assert.equal(refused.status, 400);
        assert.equal(refused.json.code, 'risk-acknowledgement-required');
    }
    assert.equal(s.pm.listCustomFiles('proj-a').length, 0);
    const ok = await call(s, 'POST', P_URL(), { ...ref, acknowledgeRisk: true });
    assert.equal(ok.status, 201);
    assert.equal(ok.json.notices.autoExecuting, true);
});

test('from-template: a variable-usage failure answers 400 with code and issues', async () => {
    const bad = {
        Id: 'fake', Directory: '', FileName: 'f.md', Label: 'F', Description: '', Content: '{showvar: $NOPE.THING}', ListInAgents: false, DateModified: 'now',
    };
    const s = setupFromTemplate({
        templates: () => ({
            resolveForUse: () => ({
                template: bad, directory: '', fileName: 'f.md',
                crossStore: false, executable: false, autoExecuting: false, riskAcknowledgementRequired: false,
            }),
        }) as never,
    });
    for (const url of [P_URL(), W_URL()]) {
        const res = await call(s, 'POST', url, { templateStoreId: 'default', templateId: 'x' });
        assert.equal(res.status, 400);
        assert.equal(res.json.code, 'variable-usage');
        assert.ok(res.json.issues.length > 0);
    }
});
