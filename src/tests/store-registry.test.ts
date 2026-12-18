import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { StoreRegistrationConfig } from '../config/config.types.js';
import { NotFoundError, StoreUnavailableError } from '../errors.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import type { LocalRepositoryLookup } from '../models/store/store.types.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';
import { handWriteProject, storeProjectJson, tree } from './fixtures/folder-store-fixture.js';

const makeTempDir = createTempDirTracker('paralizer-store-registry-test-');

function makeStoreFolder(base: string, folder: string, id: string, name = `Store ${id}`, extra: Record<string, unknown> = {}): string {
    const root = path.join(base, folder);
    fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: id, Name: name, SchemaVersion: 1, ...extra }),
    );
    return root;
}

interface Setup {
    base: string;
    config: ReturnType<typeof makeTestConfig>;
    configPath: string;
    registry: StoreRegistry;
    warnings: string[];
    roots: Record<string, string>;
}

/** Builds a registry over folder stores `ids` (priority = order), registered in a temp config.json. */
function setup(ids: string[], options: { withConfigPath?: boolean; repositories?: LocalRepositoryLookup } = {}): Setup {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    fs.mkdirSync(config.storageFolder, { recursive: true });
    const roots: Record<string, string> = {};
    const stores: StoreRegistrationConfig[] = ids.map((id) => {
        roots[id] = makeStoreFolder(base, `root-${id}`, id);
        return { id, path: roots[id] };
    });
    config.stores = stores;
    const configPath = path.join(base, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ stores, _instructions: 'keep me' }, null, 2));
    const warnings: string[] = [];
    const registry = new StoreRegistry(config, {
        ...(options.withConfigPath === false ? {} : { configPath }),
        ...(options.repositories !== undefined ? { repositories: options.repositories } : {}),
        warn: (m) => warnings.push(m),
    });
    return { base, config, configPath, registry, warnings, roots };
}

function stateFiles(storageFolder: string): Record<string, string> {
    const dir = path.join(storageFolder, 'stores-state');
    const out: Record<string, string> = {};
    for (const rel of tree(dir)) out[rel] = fs.readFileSync(path.join(dir, rel), 'utf8');
    return out;
}

function writeDefaultProject(config: { storageFolder: string }, id: string): void {
    const dir = path.join(config.storageFolder, 'projects');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(config.storageFolder, 'projects-index.json'), JSON.stringify({
        SchemaVersion: 1,
        Projects: [{ Id: id, Name: `Project ${id}` }],
    }));
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(storeProjectJson(id)));
}

test('priority order: default store first, then config order; merged list carries StoreId', () => {
    const { registry, roots, config } = setup(['alpha-store', 'beta-store']);
    writeDefaultProject(config, 'proj-d');
    handWriteProject(roots['alpha-store'], 'proj-a', storeProjectJson('proj-a'));
    handWriteProject(roots['beta-store'], 'proj-b', storeProjectJson('proj-b'));

    assert.deepEqual(registry.listStores().map((s) => s.storeId), ['default', 'alpha-store', 'beta-store']);
    const { entries, conflicts } = registry.listAllProjects();
    assert.deepEqual(entries.map((e) => [e.Id, e.StoreId]), [
        ['proj-d', 'default'], ['proj-a', 'alpha-store'], ['proj-b', 'beta-store'],
    ]);
    assert.deepEqual(conflicts, []);
    assert.equal(registry.backendOf('proj-b')?.storeId, 'beta-store');
    assert.equal(registry.locate('nope'), undefined);
});

test('shadowing: first store in priority wins, later copy is reported and never located', () => {
    const { registry, roots, config } = setup(['alpha-store', 'beta-store']);
    writeDefaultProject(config, 'dup');
    handWriteProject(roots['alpha-store'], 'dup', storeProjectJson('dup'));
    handWriteProject(roots['beta-store'], 'dup', storeProjectJson('dup'));
    handWriteProject(roots['beta-store'], 'solo', storeProjectJson('solo'));

    const { entries } = registry.listAllProjects();
    assert.deepEqual(entries.filter((e) => e.Id === 'dup').map((e) => e.StoreId), ['default']);
    assert.deepEqual(registry.findConflicts(), [
        { projectId: 'dup', ownerStoreId: 'default', shadowedStoreIds: ['alpha-store', 'beta-store'] },
    ]);
    assert.equal(registry.backendOf('dup')?.storeId, 'default');
    const summaries = Object.fromEntries(registry.listStores().map((s) => [s.storeId, s.conflicts]));
    assert.deepEqual(summaries, { default: 1, 'alpha-store': 1, 'beta-store': 1 });
});

test('status: missing, invalid marker, unsupported version, overlap and duplicate real path', () => {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    fs.mkdirSync(config.storageFolder, { recursive: true });
    const ok = makeStoreFolder(base, 'ok', 'ok-store');
    const bad = path.join(base, 'bad');
    fs.mkdirSync(path.join(bad, '.workspace'), { recursive: true });
    fs.writeFileSync(path.join(bad, '.workspace', 'store.json'), '{not json');
    const newer = makeStoreFolder(base, 'newer', 'newer-store', 'Newer', { SchemaVersion: 99 });
    const inside = path.join(config.storageFolder, 'inside');
    fs.mkdirSync(inside, { recursive: true });
    const dupLink = path.join(base, 'ok-link');
    fs.symlinkSync(ok, dupLink);

    config.stores = [
        { id: 'ok-store', path: ok },
        { id: 'missing-store', path: path.join(base, 'gone') },
        { id: 'bad-store', path: bad },
        { id: 'newer-store', path: newer },
        { id: 'inside-store', path: inside },
        { id: 'dup-store', path: dupLink },
    ];
    const registry = new StoreRegistry(config, { warn: () => undefined });
    const status = Object.fromEntries(registry.listStores().map((s) => [s.storeId, s.status]));
    assert.deepEqual(status, {
        default: 'ready',
        'ok-store': 'ready',
        'missing-store': 'unavailable',
        'bad-store': 'invalid-marker',
        'newer-store': 'unsupported-version',
        'inside-store': 'path-conflict',
        'dup-store': 'path-conflict',
    });
    assert.equal(registry.describe('dup-store').writable, false);
    assert.equal(registry.describe('ok-store').writable, true);
    assert.throws(() => registry.describe('nope'), NotFoundError);
});

test('summary carries name and description (marker wins over the registration mirror), and zeroed counters', () => {
    const { registry, config, roots } = setup(['alpha-store'], { withConfigPath: false });
    config.stores![0].description = 'local mirror';
    assert.equal(registry.describe('alpha-store').name, 'Store alpha-store');
    assert.equal(registry.describe('alpha-store').description, 'local mirror');

    fs.writeFileSync(
        path.join(roots['alpha-store'], '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: 'alpha-store', Name: 'Renamed', Description: 'shared', SchemaVersion: 1 }),
    );
    assert.equal(registry.describe('alpha-store').name, 'Renamed');
    assert.equal(registry.describe('alpha-store').description, 'shared');
    assert.equal(registry.describe('default').kind, 'default');
    assert.equal(registry.describe('alpha-store').contentChangedSinceReview, false);
    assert.equal(registry.describe('alpha-store').danglingAliases, 0);
});

test('config re-read: an external config.json edit is picked up without restart', () => {
    const { registry, configPath, base } = setup(['alpha-store']);
    const extraRoot = makeStoreFolder(base, 'root-extra', 'extra-store');
    assert.deepEqual(registry.listStores().map((s) => s.storeId), ['default', 'alpha-store']);

    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    raw.stores.push({ id: 'extra-store', path: extraRoot });
    fs.writeFileSync(configPath, JSON.stringify(raw));
    assert.deepEqual(registry.listStores().map((s) => s.storeId), ['default', 'alpha-store', 'extra-store']);

    raw.stores = [];
    fs.writeFileSync(configPath, JSON.stringify(raw));
    assert.deepEqual(registry.listStores().map((s) => s.storeId), ['default']);
});

test('config re-read: an unreadable or invalid file falls back to the startup list with one warning per distinct error', () => {
    const { registry, configPath, warnings } = setup(['alpha-store']);
    fs.writeFileSync(configPath, '{broken');
    for (let i = 0; i < 3; i++) {
        assert.deepEqual(registry.listStores().map((s) => s.storeId), ['default', 'alpha-store']);
    }
    assert.equal(warnings.length, 1);

    fs.writeFileSync(configPath, JSON.stringify({ stores: [{ id: 'default', path: '/x' }] }));
    registry.listStores();
    registry.listStores();
    assert.equal(warnings.length, 2);

    fs.rmSync(configPath);
    registry.listStores();
    assert.equal(warnings.length, 3);
    assert.deepEqual(registry.listStores().map((s) => s.storeId), ['default', 'alpha-store']);
});

test('mutations with configPath persist to that file (other keys kept) and update config.stores in place', () => {
    const { registry, configPath, config, base } = setup(['alpha-store']);
    const holder = config.stores;
    const newRoot = makeStoreFolder(base, 'root-new', 'new-store');

    registry.registerStore({ id: 'new-store', path: newRoot, description: ' hello ' });
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(raw._instructions, 'keep me');
    assert.deepEqual(raw.stores.map((s: StoreRegistrationConfig) => s.id), ['alpha-store', 'new-store']);
    assert.equal(raw.stores[1].description, 'hello');
    assert.equal(raw.stores[1].git, undefined);
    assert.deepEqual(config.stores?.map((s) => s.id), ['alpha-store', 'new-store']);
    assert.notEqual(holder, undefined);

    registry.updateRegistration('new-store', { description: undefined, path: newRoot });
    assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).stores[1].description, undefined);
    assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).stores[1].git, undefined);

    const removed = registry.unregisterStore('alpha-store');
    assert.equal(removed.id, 'alpha-store');
    assert.deepEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')).stores.map((s: StoreRegistrationConfig) => s.id), ['new-store']);
    assert.throws(() => registry.unregisterStore('alpha-store'), NotFoundError);
    assert.throws(() => registry.updateRegistration('nope', { path: newRoot }), NotFoundError);
    assert.throws(() => registry.registerStore({ id: 'new-store', path: newRoot }), /duplicate/);
});

test('mutations without configPath change only the in-memory config.stores and write no file', () => {
    const { registry, configPath, config, base } = setup(['alpha-store'], { withConfigPath: false });
    const before = fs.readFileSync(configPath, 'utf8');
    const newRoot = makeStoreFolder(base, 'root-new', 'new-store');

    registry.registerStore({ id: 'new-store', path: newRoot });
    assert.deepEqual(config.stores?.map((s) => s.id), ['alpha-store', 'new-store']);
    assert.deepEqual(registry.listStores().map((s) => s.storeId), ['default', 'alpha-store', 'new-store']);
    registry.unregisterStore('alpha-store');
    assert.deepEqual(config.stores?.map((s) => s.id), ['new-store']);
    assert.equal(fs.readFileSync(configPath, 'utf8'), before);
});

test('injected repositories lookup is the only repository source (dangling aliases, summary)', () => {
    const lookup = {
        list: () => [{ Id: 'api', Name: 'Api', Url: 'https://example.com/a.git' }],
        getById: (id: string) => (id === 'api' ? { Id: 'api', Name: 'Api', Url: 'https://example.com/a.git' } : undefined),
    } as unknown as LocalRepositoryLookup;
    const { registry } = setup(['alpha-store'], { repositories: lookup });
    registry.localStateOf('alpha-store').setRepositoryAliases({ 'owner-api': 'api', 'owner-web': 'web' });

    const summary = registry.describe('alpha-store');
    assert.equal(summary.danglingAliases, 1);
    assert.ok(summary.problems.some((p) => p.code === 'dangling-alias'));
});

test('without the repositories option the registry uses a RepositoryManager over the same config', () => {
    const { registry, config } = setup(['alpha-store']);
    fs.writeFileSync(path.join(config.storageFolder, 'repositories.json'), JSON.stringify({
        SchemaVersion: 1,
        Repositories: [{ Id: 'api', Name: 'Api', Url: 'https://example.com/a.git' }],
    }));
    registry.localStateOf('alpha-store').setRepositoryAliases({ 'owner-api': 'api', 'owner-web': 'web' });
    assert.equal(registry.describe('alpha-store').danglingAliases, 1);
});

test('listing stores and projects leaves every stores-state file byte-identical; no snapshot is written', () => {
    const { registry, roots, config } = setup(['alpha-store']);
    handWriteProject(roots['alpha-store'], 'proj-a', storeProjectJson('proj-a'));
    registry.localStateOf('alpha-store').applyProjectPatch('proj-a', { LastActivity: '2026-01-01T00:00:00.000Z' });
    const before = stateFiles(config.storageFolder);

    registry.listStores();
    registry.describe('alpha-store');
    registry.listAllProjects();
    registry.findConflicts();
    registry.locate('proj-a');
    registry.isIdTaken('proj-a');
    registry.backendOf('proj-a');
    registry.aliasesOf('alpha-store');

    assert.deepEqual(stateFiles(config.storageFolder), before);
    assert.equal(registry.localStateOf('alpha-store').getKnownProjects(), undefined);
});

test('refreshSnapshot writes the known projects; a state-less store is untouched until then', () => {
    const { registry, roots, config } = setup(['alpha-store']);
    handWriteProject(roots['alpha-store'], 'proj-a', storeProjectJson('proj-a'));
    assert.deepEqual(stateFiles(config.storageFolder), {});

    registry.refreshSnapshot('alpha-store');
    assert.deepEqual(registry.localStateOf('alpha-store').getKnownProjects(), [{ Id: 'proj-a', Name: 'Project proj-a' }]);
    registry.refreshSnapshot('default');
    assert.throws(() => registry.refreshSnapshot('nope'), NotFoundError);
});

test('unavailable store: IDs stay reserved from the snapshot, locate reports it, list omits it', () => {
    const { registry, roots } = setup(['alpha-store']);
    handWriteProject(roots['alpha-store'], 'proj-a', storeProjectJson('proj-a'));
    registry.refreshSnapshot('alpha-store');

    const moved = `${roots['alpha-store']}-away`;
    fs.renameSync(roots['alpha-store'], moved);

    assert.equal(registry.describe('alpha-store').status, 'unavailable');
    assert.deepEqual(registry.listAllProjects().entries, []);
    assert.equal(registry.backendOf('proj-a'), undefined);
    const location = registry.locate('proj-a');
    assert.equal(location?.kind, 'unavailable');
    assert.equal(location?.storeId, 'alpha-store');
    assert.equal(registry.isIdTaken('proj-a'), true);
    assert.equal(registry.findIdOwner('proj-a'), 'alpha-store');
    assert.equal(registry.isIdTaken('other'), false);
    assert.throws(() => registry.refreshSnapshot('alpha-store'), StoreUnavailableError);

    fs.renameSync(moved, roots['alpha-store']);
    assert.equal(registry.locate('proj-a')?.kind, 'visible');
    assert.equal(registry.listAllProjects().entries.length, 1);
});

test('unavailable store keeps its notes, activity and aliases; they reappear when the folder returns', () => {
    const { registry, roots } = setup(['alpha-store']);
    handWriteProject(roots['alpha-store'], 'proj-a', storeProjectJson('proj-a'));
    const state = registry.localStateOf('alpha-store');
    state.applyProjectPatch('proj-a', { LastActivity: '2026-02-02T00:00:00.000Z', Notes: { STABLE: 'remember' } });
    state.setRepositoryAliases({ 'owner-api': 'api' });

    const moved = `${roots['alpha-store']}-away`;
    fs.renameSync(roots['alpha-store'], moved);
    assert.equal(registry.backendOf('proj-a'), undefined);
    fs.renameSync(moved, roots['alpha-store']);

    const data = registry.backendOf('proj-a')?.read('proj-a');
    assert.equal(data?.LastActivity, '2026-02-02T00:00:00.000Z');
    assert.equal(data?.Workspaces['STABLE'].Notes, 'remember');
    assert.deepEqual(registry.aliasesOf('alpha-store').toRecord(), { 'owner-api': 'api' });
});

test('a disconnected store reserves nothing; its local state stays on disk', () => {
    const { registry, roots, config } = setup(['alpha-store']);
    handWriteProject(roots['alpha-store'], 'proj-a', storeProjectJson('proj-a'));
    registry.refreshSnapshot('alpha-store');
    assert.equal(registry.isIdTaken('proj-a'), true);

    registry.unregisterStore('alpha-store');
    assert.equal(registry.isIdTaken('proj-a'), false);
    assert.equal(registry.locate('proj-a'), undefined);
    assert.ok(fs.existsSync(path.join(config.storageFolder, 'stores-state', 'alpha-store.json')));
});

test('aliasesOf and localStateOf: default store has an empty alias map and no local state file', () => {
    const { registry } = setup(['alpha-store']);
    assert.equal(registry.aliasesOf('default').size, 0);
    assert.throws(() => registry.localStateOf('default'), NotFoundError);
    assert.throws(() => registry.aliasesOf('nope'), NotFoundError);
    assert.equal(registry.localStateOf('alpha-store').getFilePath().endsWith(path.join('stores-state', 'alpha-store.json')), true);
});

test('summary: localStateQuarantinePath is reported when a corrupt state file was preserved', () => {
    const { registry, config } = setup(['alpha-store']);
    const dir = path.join(config.storageFolder, 'stores-state');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'alpha-store.json'), '{corrupt');
    assert.ok(registry.describe('alpha-store').problems.some((p) => p.code === 'local-state-unreadable'));

    registry.localStateOf('alpha-store').applyProjectPatch('x', { LastActivity: 'now' });
    const summary = registry.describe('alpha-store');
    assert.ok(summary.localStateQuarantinePath?.includes('alpha-store.json.corrupt-'));
});

test('review state: external change raises the flag, own write advances it only if it matched before', () => {
    const { registry, roots } = setup(['alpha-store']);
    const root = roots['alpha-store'];
    handWriteProject(root, 'proj-a', storeProjectJson('proj-a'));
    registry.acknowledge('alpha-store');
    assert.equal(registry.describe('alpha-store').contentChangedSinceReview, false);

    // Notes / activity never raise the flag.
    registry.localStateOf('alpha-store').applyProjectPatch('proj-a', { Notes: { STABLE: 'n' }, LastActivity: 'x' });
    assert.equal(registry.describe('alpha-store').contentChangedSinceReview, false);

    // Own write: matched before -> advanced.
    const before = registry.fingerprintOf('alpha-store');
    const backend = registry.backendOf('proj-a');
    const data = backend!.read('proj-a')!;
    data.Name = 'Renamed by me';
    backend!.write(data);
    assert.equal(registry.describe('alpha-store').contentChangedSinceReview, true);
    registry.refreshSnapshot('alpha-store', { fingerprintBefore: before });
    assert.equal(registry.describe('alpha-store').contentChangedSinceReview, false);

    // Foreign change, then own write: stays flagged.
    handWriteProject(root, 'proj-b', storeProjectJson('proj-b', { Directives: [] }), {});
    const projB = JSON.parse(fs.readFileSync(path.join(root, '.workspace', 'projects', 'proj-b', 'project.json'), 'utf8'));
    projB.Name = 'Foreign';
    fs.writeFileSync(path.join(root, '.workspace', 'projects', 'proj-b', 'project.json'), JSON.stringify(projB));
    assert.equal(registry.describe('alpha-store').contentChangedSinceReview, true);
    const before2 = registry.fingerprintOf('alpha-store');
    const again = registry.backendOf('proj-a')!.read('proj-a')!;
    again.Name = 'Renamed again';
    registry.backendOf('proj-a')!.write(again);
    registry.refreshSnapshot('alpha-store', { fingerprintBefore: before2 });
    assert.equal(registry.describe('alpha-store').contentChangedSinceReview, true);

    registry.acknowledge('alpha-store');
    assert.equal(registry.describe('alpha-store').contentChangedSinceReview, false);
    assert.throws(() => registry.acknowledge('default'), NotFoundError);
});

test('a legacy "git" key on a registration is dropped from config.json on the next registerStore/updateRegistration', () => {
    const { registry, configPath, config, base } = setup(['alpha-store']);
    const legacy = [{ ...config.stores![0], git: { remote: 'x' } }];
    fs.writeFileSync(configPath, JSON.stringify({ stores: legacy, _instructions: 'keep me' }, null, 2));
    config.stores = legacy as StoreRegistrationConfig[];

    const newRoot = makeStoreFolder(base, 'root-new', 'new-store');
    registry.registerStore({ id: 'new-store', path: newRoot });
    for (const entry of JSON.parse(fs.readFileSync(configPath, 'utf8')).stores) {
        assert.equal(Object.prototype.hasOwnProperty.call(entry, 'git'), false);
    }

    fs.writeFileSync(configPath, JSON.stringify({ stores: legacy, _instructions: 'keep me' }, null, 2));
    config.stores = legacy as StoreRegistrationConfig[];
    registry.updateRegistration('alpha-store', { description: 'changed' });
    const [entry] = JSON.parse(fs.readFileSync(configPath, 'utf8')).stores;
    assert.equal(entry.description, 'changed');
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'git'), false);
});

test('runOwnWrite returns the action result, advances the reviewed fingerprint for folder stores and is a plain call for the default store', () => {
    const { registry, roots } = setup(['alpha-store']);
    registry.acknowledge('alpha-store');
    const changed = () => registry.listStores().find((st) => st.storeId === 'alpha-store')!.contentChangedSinceReview;

    const result = registry.runOwnWrite('alpha-store', () => {
        handWriteProject(roots['alpha-store'], 'proj-own', storeProjectJson('proj-own'));
        return 42;
    });
    assert.equal(result, 42);
    assert.equal(changed(), false);

    handWriteProject(roots['alpha-store'], 'proj-foreign', storeProjectJson('proj-foreign'));
    assert.equal(changed(), true);

    assert.equal(registry.runOwnWrite('default', () => 'ok'), 'ok');
    assert.throws(() => registry.runOwnWrite('nope', () => 1), NotFoundError);
});
