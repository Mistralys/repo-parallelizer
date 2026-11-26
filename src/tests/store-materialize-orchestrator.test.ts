import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { initializeStorage } from '../storage/json-storage.js';
import { ErrorLogManager } from '../error-log/error-log.manager.js';
import { NotFoundError } from '../errors.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import { STORE_AUDIT_SOURCE, StoreOrchestrator } from '../orchestration/store-orchestrator.js';
import {
    MATERIALIZE_URL_LIMIT_HELP,
    StoreMaterializeOrchestrator,
    type MaterializeResolution,
    type StoreMaterializeOrchestratorDeps,
} from '../orchestration/store-materialize-orchestrator.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';
import { handWriteProject, storeProjectJson } from './fixtures/folder-store-fixture.js';

const makeTempDir = createTempDirTracker('paralizer-store-materialize-test-');

const ref = (id: string, url: string, extra: Record<string, unknown> = {}) => ({ Id: id, Name: `Owner ${id}`, Url: url, ...extra });

function setup() {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const configPath = path.join(base, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ stores: [] }, null, 2));
    const repoManager = new RepositoryManager(config);
    const registry = new StoreRegistry(config, { configPath, repositories: repoManager, warn: () => undefined });
    const projectManager = new ProjectManager(config, repoManager, registry);
    const errorLog = new ErrorLogManager(config);
    const artifacts = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager);
    const lifecycle = new StoreOrchestrator({
        registry, projectManager, repositories: repoManager, errorLogManager: errorLog, locations: config,
    });
    const deps: StoreMaterializeOrchestratorDeps = {
        registry,
        projectManager,
        repositoryManager: repoManager,
        workspaceArtifacts: artifacts,
        errorLogManager: errorLog,
        locations: config,
    };
    const orchestrator = new StoreMaterializeOrchestrator(deps);

    const root = path.join(base, 'root-team');
    lifecycle.createStore({ path: root, id: 'team', name: 'Team' });
    return { base, config, repoManager, registry, projectManager, errorLog, artifacts, lifecycle, orchestrator, root, deps };
}

type Setup = ReturnType<typeof setup>;

/** Writes a store project by hand (store-side IDs) and refreshes the registry snapshot. */
function ownerProject(s: Setup, id: string, refs: Array<Record<string, unknown>>): void {
    handWriteProject(s.root, id, storeProjectJson(id, {
        Repositories: refs,
        Workspaces: {
            STABLE: { Description: 'Stable', DateCreated: '2026-01-01T00:00:00.000Z', DateModified: '2026-01-01T00:00:00.000Z' },
            DEV: { Description: 'Dev', DateCreated: '2026-01-01T00:00:00.000Z', DateModified: '2026-01-01T00:00:00.000Z' },
        },
    }));
}

const statuses = (s: Setup, projectId = 'alpha') =>
    Object.fromEntries(s.orchestrator.previewMaterialize('team').projects
        .find((p) => p.projectId === projectId)!.rows.map((r) => [r.storeRepositoryId, r.status]));

const resolution = (storeRepositoryId: string, action: 'alias' | 'create-as', localId: string): MaterializeResolution =>
    ({ storeRepositoryId, action, localId });

// ---------------------------------------------------------------------------
// previewMaterialize / applyMaterialize: the six outcomes
// ---------------------------------------------------------------------------

test('previewMaterialize classifies all six outcomes and states the SCP-versus-https limit; writes nothing', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://example.com/org/same.git', id: 'same' });
    s.repoManager.add({ url: 'https://example.com/org/local-a.git', id: 'local-a' });
    s.repoManager.add({ url: 'https://example.com/other/fork.git', id: 'fork' });
    s.repoManager.add({ url: 'https://example.com/org/dup.git', id: 'dup-local' });
    s.registry.localStateOf('team').setRepositoryAliases({ 'aliased-id': 'local-a' });
    ownerProject(s, 'alpha', [
        ref('same', 'https://example.com/org/same.git'),
        ref('aliased-id', 'https://example.com/different/url.git'),
        ref('fresh', 'https://example.com/org/fresh.git'),
        ref('fork', 'https://example.com/org/fork.git'),
        ref('dup-store', 'https://example.com/org/dup.git'),
        ref('nourl', ''),
    ]);
    s.registry.refreshSnapshot('team');

    const reposBefore = s.repoManager.list();
    const preview = s.orchestrator.previewMaterialize('team');
    assert.equal(preview.help, MATERIALIZE_URL_LIMIT_HELP);
    assert.match(preview.help, /SCP/);
    assert.match(preview.help, /https/);
    assert.deepEqual(statuses(s), {
        same: 'match',
        'aliased-id': 'aliased',
        fresh: 'create',
        fork: 'blocked-id-conflict',
        'dup-store': 'blocked-url-conflict',
        nourl: 'unresolvable',
    });
    const fork = preview.projects[0].rows.find((r) => r.storeRepositoryId === 'fork')!;
    assert.deepEqual(fork.suggestions[0], { action: 'create-as', localId: 'fork-2' });
    // The alias target's URL differs: a warning row.
    assert.ok(preview.warnings.some((w) => w.code === 'alias-url-differs' && w.storeRepositoryId === 'aliased-id'));
    assert.deepEqual(s.repoManager.list(), reposBefore, 'preview must not write');
});

test('applyMaterialize: create registers store Id/Name/Description/Url, no credential; blocked rows untouched', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://example.com/other/fork.git', id: 'fork' });
    s.repoManager.add({ url: 'https://example.com/org/dup.git', id: 'dup-local' });
    ownerProject(s, 'alpha', [
        ref('fresh', 'https://example.com/org/fresh.git', { Description: 'Fresh one' }),
        ref('fork', 'https://example.com/org/fork.git'),
        ref('dup-store', 'https://example.com/org/dup.git'),
        ref('nourl', ''),
    ]);
    s.registry.refreshSnapshot('team');
    const before = JSON.stringify([s.repoManager.getById('fork'), s.repoManager.getById('dup-local')]);

    const result = s.orchestrator.applyMaterialize('team');
    const byId = Object.fromEntries(result.rows.map((r) => [r.storeRepositoryId, r]));
    assert.equal(byId.fresh.outcome, 'created');
    const created = s.repoManager.getById('fresh');
    assert.deepEqual(created, {
        Id: 'fresh', Name: 'Owner fresh', Url: 'https://example.com/org/fresh.git', Description: 'Fresh one',
    });
    assert.equal('CredentialId' in (created ?? {}), false);
    for (const id of ['fork', 'dup-store', 'nourl']) assert.equal(byId[id].outcome, 'blocked', id);
    assert.equal(
        JSON.stringify([s.repoManager.getById('fork'), s.repoManager.getById('dup-local')]), before,
        'existing local repositories are never modified',
    );
    assert.deepEqual(s.registry.aliasesOf('team').entries(), []);
    assert.ok(s.errorLog.list({ source: STORE_AUDIT_SOURCE }).entries.some((e) => e.Operation === 'materialize-store'));
});

test('applyMaterialize: same URL under another local ID and same ID for another remote, end to end', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://example.com/org/api.git', id: 'my-api' });
    s.repoManager.add({ url: 'https://example.com/other/web.git', id: 'web' });
    ownerProject(s, 'alpha', [
        ref('owner-api', 'https://example.com/org/api.git'),
        ref('web', 'https://example.com/org/web.git'),
    ]);
    s.registry.refreshSnapshot('team');
    assert.deepEqual(statuses(s), { 'owner-api': 'blocked-url-conflict', web: 'blocked-id-conflict' });

    const result = s.orchestrator.applyMaterialize('team', [
        resolution('owner-api', 'alias', 'my-api'),
        resolution('web', 'create-as', 'web-2'),
    ]);
    assert.deepEqual(result.rows.map((r) => [r.storeRepositoryId, r.outcome, r.localId]), [
        ['owner-api', 'aliased', 'my-api'],
        ['web', 'created-as', 'web-2'],
    ]);
    assert.equal(s.repoManager.getById('web')?.Url, 'https://example.com/other/web.git', 'the local "web" is untouched');
    assert.equal(s.repoManager.getById('web-2')?.Url, 'https://example.com/org/web.git');

    // The project now resolves with local IDs and regenerated.
    assert.deepEqual(s.projectManager.getById('alpha')?.Repositories, ['my-api', 'web-2']);
    assert.deepEqual(result.regenerate?.projects[0].refreshed.sort(), ['DEV', 'STABLE']);
    assert.deepEqual(result.regenerate?.projects[0].failed, []);
    assert.deepEqual(statuses(s), { 'owner-api': 'aliased', web: 'aliased' });
    // Not cloned yet: both workspaces are listed.
    assert.deepEqual(result.notSetUp.map((w) => w.workspaceId).sort(), ['DEV', 'STABLE']);
    assert.deepEqual(result.notSetUp[0].missingRepositoryIds, ['my-api', 'web-2']);
});

test('applyMaterialize: invalid resolutions are rejected and the row stays blocked', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://example.com/org/api.git', id: 'my-api' });
    s.repoManager.add({ url: 'https://example.com/org/other.git', id: 'other' });
    s.repoManager.add({ url: 'https://example.com/other/web.git', id: 'web' });
    ownerProject(s, 'alpha', [
        ref('owner-api', 'https://example.com/org/api.git'),
        ref('owner-api2', 'https://example.com/org/api.git'),
        ref('web', 'https://example.com/org/web.git'),
        ref('nourl', ''),
    ]);
    s.registry.refreshSnapshot('team');

    const result = s.orchestrator.applyMaterialize('team', [
        resolution('owner-api', 'alias', 'my-api'),         // valid
        resolution('owner-api2', 'alias', 'my-api'),        // non-injective
        resolution('web', 'create-as', 'web'),              // non-free local ID
        resolution('nourl', 'alias', 'missing-target'),     // missing target
        resolution('ghost', 'alias', 'other'),              // unknown reference
    ]);
    const byId = Object.fromEntries(result.rows.map((r) => [r.storeRepositoryId, r]));
    assert.equal(byId['owner-api'].outcome, 'aliased');
    for (const id of ['owner-api2', 'web', 'nourl']) {
        assert.equal(byId[id].outcome, 'blocked', id);
        assert.ok(byId[id].reason, id);
    }
    assert.match(byId['owner-api2'].reason!, /already the target/);
    assert.equal(byId.ghost.outcome, 'blocked');
    assert.deepEqual(s.registry.aliasesOf('team').entries(), [{ storeRepositoryId: 'owner-api', localRepositoryId: 'my-api' }]);
});

test('applyMaterialize: create-as is rejected for an already registered URL', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://example.com/org/api.git', id: 'my-api' });
    s.repoManager.add({ url: 'https://example.com/other/fork.git', id: 'fork' });
    ownerProject(s, 'alpha', [
        ref('owner-api', 'https://example.com/org/api.git'),
        ref('fork', 'https://example.com/org/fork.git'),
    ]);
    s.registry.refreshSnapshot('team');
    const countBefore = s.repoManager.list().length;

    const result = s.orchestrator.applyMaterialize('team', [
        resolution('owner-api', 'create-as', 'api-copy'),
        resolution('fork', 'create-as', 'fork-2'),
    ]);
    const byId = Object.fromEntries(result.rows.map((r) => [r.storeRepositoryId, r]));
    assert.equal(byId['owner-api'].outcome, 'blocked');
    assert.equal(byId.fork.outcome, 'created-as', JSON.stringify(result.rows));
    assert.equal(s.repoManager.list().length, countBefore + 1, 'only the valid create-as registered a repository');
});

test('applyMaterialize: an alias on a create row replaces the registration (SCP versus https)', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://example.com/org/api.git', id: 'my-api' });
    ownerProject(s, 'alpha', [ref('owner-api', 'git@example.com:org/api.git')]);
    s.registry.refreshSnapshot('team');
    assert.deepEqual(statuses(s), { 'owner-api': 'create' });

    const result = s.orchestrator.applyMaterialize('team', [resolution('owner-api', 'alias', 'my-api')]);
    assert.equal(result.rows[0].outcome, 'aliased');
    assert.equal(s.repoManager.getById('owner-api'), undefined);
    assert.equal(s.repoManager.list().length, 1);
});

test('the default store has nothing to materialize; an unknown store is NotFound', () => {
    const s = setup();
    assert.deepEqual(s.orchestrator.previewMaterialize('default').projects, []);
    assert.throws(() => s.orchestrator.previewMaterialize('nope'), NotFoundError);
    assert.throws(() => s.orchestrator.applyMaterialize('nope'), NotFoundError);
    assert.throws(() => s.orchestrator.regenerateStore('nope'), NotFoundError);
});

// ---------------------------------------------------------------------------
// regenerateStore
// ---------------------------------------------------------------------------

test('regenerateStore: a failing workspace does not stop the others; a failing project is reported with "*"', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://example.com/org/api.git', id: 'api' });
    ownerProject(s, 'alpha', [ref('api', 'https://example.com/org/api.git')]);
    ownerProject(s, 'beta', [ref('api', 'https://example.com/org/api.git')]);
    ownerProject(s, 'gamma', [ref('api', 'https://example.com/org/api.git')]);
    s.registry.refreshSnapshot('team');

    const realRegenerate = s.artifacts.regenerateWorkspace.bind(s.artifacts);
    s.artifacts.regenerateWorkspace = (projectId, workspaceId, overrides) => {
        if (projectId === 'alpha' && workspaceId === 'DEV') throw new Error('disk full');
        return realRegenerate(projectId, workspaceId, overrides);
    };
    const realGetById = s.projectManager.getById.bind(s.projectManager);
    s.projectManager.getById = (id: string) => {
        if (id === 'beta') throw new Error('unreadable');
        return realGetById(id);
    };

    const result = s.orchestrator.regenerateStore('team');
    const byId = Object.fromEntries(result.projects.map((p) => [p.projectId, p]));
    assert.deepEqual(byId.alpha.refreshed, ['STABLE']);
    assert.deepEqual(byId.alpha.failed, [{ workspaceId: 'DEV', error: 'disk full' }]);
    assert.deepEqual(byId.beta.refreshed, []);
    assert.deepEqual(byId.beta.failed, [{ workspaceId: '*', error: 'unreadable' }]);
    assert.deepEqual(byId.gamma.refreshed.sort(), ['DEV', 'STABLE']);
    assert.deepEqual(byId.gamma.failed, []);
    assert.ok(s.errorLog.list({ source: 'store-regenerate' }).entries.length >= 2);
});

test('regenerateStore of an empty store returns an empty result', () => {
    const s = setup();
    assert.deepEqual(s.orchestrator.regenerateStore('team'), { projects: [] });
});
