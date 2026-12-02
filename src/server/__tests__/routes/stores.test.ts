/**
 * Route tests for `/api/stores/*`. Real registry, project manager and both
 * store orchestrators over a temp storage tree and a temp `configPath`; only
 * the HTTP layer is mocked. The real `getConfigPath()` file is hashed before
 * and after to prove no test touched it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { Router } from '../../router.js';
import { registerStoreRoutes } from '../../routes/stores.js';
import { registerConfigRoutes } from '../../routes/config.js';
import { initializeStorage } from '../../../storage/json-storage.js';
import { ErrorLogManager } from '../../../error-log/error-log.manager.js';
import { ProjectManager } from '../../../models/project/project.manager.js';
import { RepositoryManager } from '../../../models/repository/repository.manager.js';
import { StoreRegistry } from '../../../models/store/store-registry.js';
import { STORE_DISCONNECT_NOTICE, STORE_TRUST_WARNING } from '../../../models/store/store-trust.js';
import { StoreOrchestrator } from '../../../orchestration/store-orchestrator.js';
import { StoreMaterializeOrchestrator } from '../../../orchestration/store-materialize-orchestrator.js';
import { WorkspaceArtifactsOrchestrator } from '../../../orchestration/workspace-artifacts.js';
import { getConfigPath } from '../../../utils/paths.js';
import { createTempDirTracker, makeTestConfig } from '../../../tests/test-helpers.js';
import { handWriteProject, storeProjectJson } from '../../../tests/fixtures/folder-store-fixture.js';
import { mockRequest, mockResponse, flushAsync } from '../helpers/mock-http.js';
import { makeMockErrorLogManager } from '../helpers/mock-error-log-manager.js';

const makeTempDir = createTempDirTracker('paralizer-store-routes-test-');

function hashRealConfig(): string {
    const real = getConfigPath();
    return fs.existsSync(real) ? createHash('sha256').update(fs.readFileSync(real)).digest('hex') : 'absent';
}
const realConfigHashAtLoad = hashRealConfig();

function setup() {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const configPath = path.join(base, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ keepMe: true, stores: [] }, null, 2));

    const repoManager = new RepositoryManager(config);
    const registry = new StoreRegistry(config, { configPath, repositories: repoManager, warn: () => undefined });
    const projectManager = new ProjectManager(config, repoManager, registry);
    const errorLog = new ErrorLogManager(config);
    const artifacts = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager);
    const lifecycle = new StoreOrchestrator({
        registry, projectManager, repositories: repoManager, errorLogManager: errorLog, locations: config,
    });
    const materialize = new StoreMaterializeOrchestrator({
        registry,
        projectManager,
        repositoryManager: repoManager,
        workspaceArtifacts: artifacts,
        errorLogManager: errorLog,
        locations: config,
    });
    const router = new Router();
    registerStoreRoutes(router, lifecycle, materialize, registry);
    return { base, config, configPath, repoManager, registry, projectManager, errorLog, router };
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

const readStores = (s: Setup): Array<Record<string, unknown>> =>
    JSON.parse(fs.readFileSync(s.configPath, 'utf8')).stores;

async function createTeam(s: Setup, id = 'team'): Promise<string> {
    const root = path.join(s.base, `root-${id}`);
    const res = await call(s, 'POST', '/api/stores/create', { path: root, id, name: 'Team', description: 'Shared' });
    assert.equal(res.status, 201);
    return root;
}

// ---------------------------------------------------------------------------

test('GET /api/stores lists the default store first', async () => {
    const s = setup();
    const res = await call(s, 'GET', '/api/stores');
    assert.equal(res.status, 200);
    assert.equal(res.json[0].storeId, 'default');
    assert.equal(res.json.length, 1);
});

test('create: 201 summary, config written to the temp file only; duplicate Name accepted', async () => {
    const s = setup();
    await createTeam(s, 'team');
    assert.deepEqual(readStores(s).map((r) => r['id']), ['team']);
    assert.equal(JSON.parse(fs.readFileSync(s.configPath, 'utf8')).keepMe, true);

    // A second store with the same Name is fine.
    const second = await call(s, 'POST', '/api/stores/create', {
        path: path.join(s.base, 'root-two'), id: 'two', name: 'Team',
    });
    assert.equal(second.status, 201);
    assert.equal(second.json.name, 'Team');

    const list = await call(s, 'GET', '/api/stores');
    assert.deepEqual(list.json.map((x: { storeId: string }) => x.storeId), ['default', 'team', 'two']);
});

test('create: validation 400, registered ID 409', async () => {
    const s = setup();
    const root = path.join(s.base, 'r');
    assert.equal((await call(s, 'POST', '/api/stores/create', { id: 'a', name: 'A' })).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/create', { path: root, id: 'Bad ID', name: 'A' })).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/create', { path: root, id: 'a', name: '' })).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/create', { path: root, id: 'a', name: 'A', description: 5 })).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/create', {
        path: root, id: 'a', name: 'A', description: 'x'.repeat(5000),
    })).status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/create', [1])).status, 400);

    await createTeam(s, 'team');
    const dup = await call(s, 'POST', '/api/stores/create', { path: path.join(s.base, 'other'), id: 'team', name: 'T' });
    assert.ok(dup.status === 400 || dup.status === 409, `duplicate ID answered ${dup.status}`);
    assert.deepEqual(readStores(s).map((r) => r['id']), ['team']);
});

test('preview: 200 shape; non-store folder 400; missing path 400', async () => {
    const s = setup();
    const root = await createTeam(s, 'team');
    handWriteProject(root, 'alpha', storeProjectJson('alpha'));

    const ok = await call(s, 'POST', '/api/stores/preview', { path: root });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.marker.id, 'team');
    assert.deepEqual(ok.json.projects.map((p: { id: string }) => p.id), ['alpha']);
    assert.equal(ok.json.idRegistered, true);

    const bad = await call(s, 'POST', '/api/stores/preview', { path: path.join(s.base, 'nowhere') });
    assert.equal(bad.status, 400);
    assert.equal((await call(s, 'POST', '/api/stores/preview', {})).status, 400);
});

test('connect: without trustAcknowledged 400 with the warning and the preview; nothing registered', async () => {
    const s = setup();
    const root = await createTeam(s, 'team');
    await call(s, 'DELETE', '/api/stores/team');
    assert.deepEqual(readStores(s), []);

    for (const body of [{ path: root }, { path: root, trustAcknowledged: 'true' }, { path: root, trustAcknowledged: false }]) {
        const res = await call(s, 'POST', '/api/stores/connect', body);
        assert.equal(res.status, 400);
        assert.ok(res.json.error.includes(STORE_TRUST_WARNING));
        assert.equal(res.json.trustWarning, STORE_TRUST_WARNING);
        assert.equal(res.json.preview.marker.id, 'team');
    }
    assert.deepEqual(readStores(s), []);

    const unpreviewable = await call(s, 'POST', '/api/stores/connect', { path: path.join(s.base, 'nowhere') });
    assert.equal(unpreviewable.status, 400);
    assert.equal(unpreviewable.json.preview, null);

    const ok = await call(s, 'POST', '/api/stores/connect', { path: root, trustAcknowledged: true });
    assert.equal(ok.status, 201);
    assert.equal(ok.json.storeId, 'team');
    assert.deepEqual(readStores(s).map((r) => r['id']), ['team']);
});

test('connect: an already registered store and a project ID conflict answer 409', async () => {
    const s = setup();
    const root = await createTeam(s, 'team');
    const again = await call(s, 'POST', '/api/stores/connect', { path: root, trustAcknowledged: true });
    assert.equal(again.status, 409);

    // A second store whose project ID collides with a default-store project.
    s.projectManager.create('Clash', [], undefined, 'clash');
    const otherRoot = path.join(s.base, 'root-other');
    const created = await call(s, 'POST', '/api/stores/create', { path: otherRoot, id: 'other', name: 'Other' });
    assert.equal(created.status, 201);
    await call(s, 'DELETE', '/api/stores/other');
    handWriteProject(otherRoot, 'clash', storeProjectJson('clash'));
    const conflict = await call(s, 'POST', '/api/stores/connect', { path: otherRoot, trustAcknowledged: true });
    assert.equal(conflict.status, 409);
    assert.match(conflict.json.error, /clash/);
});

test('update: name/description/path validation; description 400; clear with empty; unknown 404; default 409', async () => {
    const s = setup();
    await createTeam(s, 'team');

    const edited = await call(s, 'PUT', '/api/stores/team', { name: 'Renamed', description: 'New text' });
    assert.equal(edited.status, 200);
    assert.equal(edited.json.name, 'Renamed');
    assert.equal(edited.json.description, 'New text');

    const cleared = await call(s, 'PUT', '/api/stores/team', { description: '' });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.json.description, undefined);

    assert.equal((await call(s, 'PUT', '/api/stores/team', {})).status, 400);
    assert.equal((await call(s, 'PUT', '/api/stores/team', { description: 7 })).status, 400);
    assert.equal((await call(s, 'PUT', '/api/stores/team', { description: 'x'.repeat(5000) })).status, 400);
    assert.equal((await call(s, 'PUT', '/api/stores/team', { name: '' })).status, 400);
    assert.equal((await call(s, 'PUT', '/api/stores/ghost', { name: 'X' })).status, 404);
    assert.equal((await call(s, 'PUT', '/api/stores/default', { name: 'X' })).status, 409);
});

test('delete: returns the vanished project IDs and the left-untouched notice; folder untouched; unknown 404', async () => {
    const s = setup();
    const root = await createTeam(s, 'team');
    handWriteProject(root, 'alpha', storeProjectJson('alpha'));
    await call(s, 'POST', '/api/stores/team/refresh');

    const res = await call(s, 'DELETE', '/api/stores/team');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.vanishedProjectIds, ['alpha']);
    assert.equal(res.json.notice, STORE_DISCONNECT_NOTICE);
    assert.ok(fs.existsSync(path.join(root, '.workspace', 'projects', 'alpha', 'project.json')));
    assert.deepEqual(readStores(s), []);

    assert.equal((await call(s, 'DELETE', '/api/stores/team')).status, 404);
    assert.equal((await call(s, 'DELETE', '/api/stores/default')).status, 409);
});

test('refresh and acknowledge: 200 summaries, unknown 404, default acknowledge 404', async () => {
    const s = setup();
    await createTeam(s, 'team');
    assert.equal((await call(s, 'POST', '/api/stores/team/refresh')).status, 200);
    const ack = await call(s, 'POST', '/api/stores/team/acknowledge');
    assert.equal(ack.status, 200);
    assert.equal(ack.json.contentChangedSinceReview, false);
    assert.equal((await call(s, 'POST', '/api/stores/ghost/refresh')).status, 404);
    assert.equal((await call(s, 'POST', '/api/stores/ghost/acknowledge')).status, 404);
});

test('refresh of an unavailable store answers 409', async () => {
    const s = setup();
    const root = await createTeam(s, 'team');
    fs.rmSync(root, { recursive: true, force: true });
    const res = await call(s, 'POST', '/api/stores/team/refresh');
    assert.equal(res.status, 409);
    assert.equal(typeof res.json.error, 'string');
});

test('aliases: list/put/delete with validation 400 and unknown store 404', async () => {
    const s = setup();
    await createTeam(s, 'team');
    s.repoManager.add({ url: 'https://example.com/org/local-a.git', id: 'local-a' });

    assert.deepEqual((await call(s, 'GET', '/api/stores/team/aliases')).json, []);
    const put = await call(s, 'PUT', '/api/stores/team/aliases/owner-a', { localId: 'local-a' });
    assert.equal(put.status, 200);
    assert.equal(put.json[0].storeRepositoryId, 'owner-a');
    assert.equal(put.json[0].dangling, false);

    assert.equal((await call(s, 'PUT', '/api/stores/team/aliases/owner-b', {})).status, 400);
    assert.equal((await call(s, 'PUT', '/api/stores/team/aliases/owner-b', { localId: 5 })).status, 400);
    assert.equal((await call(s, 'PUT', '/api/stores/team/aliases/owner-b', { localId: 'missing-repo' })).status, 400);
    assert.equal((await call(s, 'PUT', '/api/stores/ghost/aliases/owner-b', { localId: 'local-a' })).status, 404);
    assert.equal((await call(s, 'GET', '/api/stores/ghost/aliases')).status, 404);

    assert.equal((await call(s, 'DELETE', '/api/stores/team/aliases/nope')).status, 404);
    const del = await call(s, 'DELETE', '/api/stores/team/aliases/owner-a');
    assert.equal(del.status, 200);
    assert.deepEqual(del.json, []);
    assert.equal((await call(s, 'DELETE', '/api/stores/ghost/aliases/owner-a')).status, 404);
});

test('materialize: preview, apply with resolutions, regenerate; unknown store 404; bad body 400', async () => {
    const s = setup();
    const root = await createTeam(s, 'team');
    handWriteProject(root, 'alpha', storeProjectJson('alpha', {
        Repositories: [{ Id: 'fresh', Name: 'Fresh', Url: 'https://example.com/org/fresh.git' }],
    }));
    await call(s, 'POST', '/api/stores/team/refresh');

    const preview = await call(s, 'GET', '/api/stores/team/materialize');
    assert.equal(preview.status, 200);
    assert.equal(preview.json.projects[0].rows[0].status, 'create');
    assert.equal(s.repoManager.list().length, 0, 'preview writes nothing');

    assert.equal((await call(s, 'POST', '/api/stores/team/materialize', { resolutions: 'x' })).status, 400);
    const applied = await call(s, 'POST', '/api/stores/team/materialize', { resolutions: [] });
    assert.equal(applied.status, 200);
    assert.equal(applied.json.rows[0].outcome, 'created');
    assert.equal(s.repoManager.list().length, 1);

    const regenerated = await call(s, 'POST', '/api/stores/team/regenerate');
    assert.equal(regenerated.status, 200);
    assert.equal(regenerated.json.projects[0].projectId, 'alpha');

    assert.equal((await call(s, 'GET', '/api/stores/ghost/materialize')).status, 404);
    assert.equal((await call(s, 'POST', '/api/stores/ghost/materialize', {})).status, 404);
    assert.equal((await call(s, 'POST', '/api/stores/ghost/regenerate')).status, 404);
});

test('materialize POST: malformed resolutions elements answer 400 with the parser message (T-17)', async () => {
    const s = setup();
    await createTeam(s);
    const bad: Array<[unknown, string]> = [
        [['x'], 'resolutions[0] must be an object.'],
        [[{ storeRepositoryId: 1, action: 'alias', localId: 'a' }], 'resolutions[0].storeRepositoryId must be a string.'],
        [[{ storeRepositoryId: 'r', action: 'nope', localId: 'a' }], 'resolutions[0].action must be one of: alias, create-as.'],
        [[{ storeRepositoryId: 'r', action: 'alias', localId: 5 }], 'resolutions[0].localId must be a string.'],
    ];
    for (const [resolutions, message] of bad) {
        const res = await call(s, 'POST', '/api/stores/team/materialize', { resolutions });
        assert.equal(res.status, 400);
        assert.equal(res.json.error, message);
    }
});

test('materialize/regenerate answer 409 for an unavailable store (T-17)', async () => {
    const s = setup();
    const root = await createTeam(s);
    fs.rmSync(root, { recursive: true, force: true });
    s.registry.listStores();
    for (const [method, url] of [
        ['GET', '/api/stores/team/materialize'],
        ['POST', '/api/stores/team/materialize'],
        ['POST', '/api/stores/team/regenerate'],
    ] as const) {
        const res = await call(s, method, url, method === 'POST' ? {} : undefined);
        assert.equal(res.status, 409, `${method} ${url}`);
    }
});

test('materialize/regenerate answer 409 for a registered store whose marker became invalid (T-17)', async () => {
    const s = setup();
    const root = await createTeam(s);
    fs.writeFileSync(path.join(root, '.workspace', 'store.json'), '{ not json');
    s.registry.listStores();
    for (const [method, url] of [
        ['GET', '/api/stores/team/materialize'],
        ['POST', '/api/stores/team/materialize'],
        ['POST', '/api/stores/team/regenerate'],
    ] as const) {
        const res = await call(s, method, url, method === 'POST' ? {} : undefined);
        assert.equal(res.status, 409, `${method} ${url}`);
    }
});

test('edit: re-point needs trust acknowledgement; same path and other fields do not (T-17)', async () => {
    const s = setup();
    const root = await createTeam(s);
    const other = path.join(s.base, 'other-root');
    fs.cpSync(root, other, { recursive: true });

    // Same path, no acknowledgement: allowed.
    const same = await call(s, 'PUT', '/api/stores/team', { path: root, name: 'Renamed' });
    assert.equal(same.status, 200);
    assert.equal(same.json.name, 'Renamed');

    // New path, no acknowledgement: 400 with the trust shape.
    const denied = await call(s, 'PUT', '/api/stores/team', { path: other });
    assert.equal(denied.status, 400);
    assert.equal(denied.json.trustWarning, STORE_TRUST_WARNING);
    assert.notEqual(denied.json.preview, null);
    assert.equal(typeof denied.json.error, 'string');
    assert.equal(readStores(s)[0]['path'], root);

    // Non-boolean acknowledgement: 400 validation.
    const typed = await call(s, 'PUT', '/api/stores/team', { path: other, trustAcknowledged: 'yes' });
    assert.equal(typed.status, 400);
    assert.equal(typed.json.trustWarning, undefined);

    // Acknowledged: 200.
    const ok = await call(s, 'PUT', '/api/stores/team', { path: other, trustAcknowledged: true });
    assert.equal(ok.status, 200);
    assert.equal(readStores(s)[0]['path'], other);

    // Other errors keep their mapping: unknown store 404, default store 409.
    assert.equal((await call(s, 'PUT', '/api/stores/ghost', { name: 'X' })).status, 404);
    assert.equal((await call(s, 'PUT', '/api/stores/default', { name: 'X' })).status, 409);
});

test('Store*Error thrown by an orchestrator is mapped to 409 on every materialize route', async () => {
    const { StoreConflictError } = await import('../../../errors.js');
    const throwing = () => { throw new StoreConflictError('Conflict!'); };
    const router = new Router();
    registerStoreRoutes(
        router,
        {} as never,
        { previewMaterialize: throwing, applyMaterialize: throwing, regenerateStore: throwing } as never,
        {} as never,
    );
    for (const [method, url] of [
        ['GET', '/api/stores/t/materialize'],
        ['POST', '/api/stores/t/materialize'],
        ['POST', '/api/stores/t/regenerate'],
    ] as const) {
        const mock = mockResponse();
        router.handle(mockRequest(method, url, method === 'POST' ? {} : undefined), mock.res);
        await flushAsync();
        assert.equal(mock.statusCode, 409, `${method} ${url}`);
        assert.equal(JSON.parse(mock.body).error, 'Conflict!');
    }
});

test('config routes with the same temp configPath write that file, never the real config.json', async () => {
    const s = setup();
    await createTeam(s, 'team');
    const router = new Router();
    registerConfigRoutes({
        router,
        appConfig: s.config,
        configPath: s.configPath,
        pollingManager: { restart: () => undefined } as never,
        errorLogManager: makeMockErrorLogManager(),
    });
    const mock = mockResponse();
    router.handle(mockRequest('PUT', '/api/config/polling', { seconds: 77 }), mock.res);
    await flushAsync();
    await flushAsync();
    assert.equal(mock.statusCode, 200, mock.body);
    const saved = JSON.parse(fs.readFileSync(s.configPath, 'utf8'));
    assert.equal(saved.gitPollingIntervalSeconds, 77);
    // The store registered through the REST routes lives in the very same temp file.
    assert.deepEqual((saved.stores as Array<{ id: string }>).map((r) => r.id), ['team']);
});

test('the real config.json was not touched by any test of this file', () => {
    assert.equal(hashRealConfig(), realConfigHashAtLoad);
});
