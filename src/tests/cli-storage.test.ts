import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { initializeStorage } from '../storage/json-storage.js';
import { ErrorLogManager } from '../error-log/error-log.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import { STORE_DISCONNECT_NOTICE, STORE_TRUST_WARNING } from '../models/store/store-trust.js';
import { StoreOrchestrator } from '../orchestration/store-orchestrator.js';
import { StoreMaterializeOrchestrator } from '../orchestration/store-materialize-orchestrator.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import {
    runStorageCommand,
    createDefaultStorageDeps,
    STORAGE_HELP,
    EXIT_OK,
    EXIT_ERROR,
    EXIT_SYNC_FAILED,
    type StorageCliDeps,
} from '../cli/storage.js';
import { createDefaultRegenerateDeps } from '../cli/regenerate.js';
import { getToolRoot } from '../utils/paths.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';
import { handWriteProject, storeProjectJson } from './fixtures/folder-store-fixture.js';

const makeTempDir = createTempDirTracker('paralizer-cli-storage-test-');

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
    const stores = new StoreOrchestrator({
        registry, projectManager, repositories: repoManager, errorLogManager: errorLog, locations: config,
    });
    const materialize = new StoreMaterializeOrchestrator({
        registry, projectManager, repositoryManager: repoManager, workspaceArtifacts: artifacts,
        errorLogManager: errorLog, locations: config,
    });
    let out = '';
    let err = '';
    const deps: StorageCliDeps = {
        registry, stores, materialize,
        out: (t) => { out += t; },
        err: (t) => { err += t; },
    };
    return {
        base, config, configPath, repoManager, registry, projectManager, stores,
        run: (...args: string[]) => runStorageCommand(args, deps),
        stdout: () => out,
        stderr: () => err,
        reset: () => { out = ''; err = ''; },
        stores_: () => JSON.parse(fs.readFileSync(configPath, 'utf8')).stores as Array<Record<string, unknown>>,
    };
}

type Setup = ReturnType<typeof setup>;

/** Creates a store through the CLI and returns its folder. */
async function newStore(s: Setup, id: string, extra: string[] = []): Promise<string> {
    const root = path.join(s.base, `root-${id}`);
    assert.strictEqual(await s.run('create', root, '--id', id, '--name', `Store ${id}`, ...extra), EXIT_OK, s.stderr());
    return root;
}

/** Writes a store project that references repositories by store-side IDs. */
function writeProject(root: string, id: string, refs: Array<Record<string, unknown>>): void {
    handWriteProject(root, id, storeProjectJson(id, { Repositories: refs }));
}

const ref = (id: string, url: string) => ({ Id: id, Name: `Owner ${id}`, Url: url });

function hashFile(file: string): string {
    return fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : 'absent';
}

// ---------------------------------------------------------------------------
// help / dispatch
// ---------------------------------------------------------------------------

test('help prints the documentation and exits 0; no subcommand prints it and exits 1', async () => {
    const s = setup();
    for (const flag of ['help', '--help', '-h']) {
        s.reset();
        assert.strictEqual(await s.run(flag), EXIT_OK);
        assert.ok(s.stdout().includes(STORAGE_HELP));
    }
    s.reset();
    assert.strictEqual(await s.run(), EXIT_ERROR);
    assert.ok(s.stdout().includes(STORAGE_HELP));
});

test('an unknown subcommand and malformed arguments exit 1', async () => {
    const s = setup();
    assert.strictEqual(await s.run('bogus'), EXIT_ERROR);
    assert.strictEqual(await s.run('list', 'extra'), EXIT_ERROR);
    assert.strictEqual(await s.run('show'), EXIT_ERROR);
    assert.strictEqual(await s.run('list', '--bogus'), EXIT_ERROR);
    assert.strictEqual(await s.run('alias', 'frobnicate'), EXIT_ERROR);
    assert.strictEqual(await s.run('create', path.join(s.base, 'x')), EXIT_ERROR);
    assert.strictEqual(await s.run('edit', 'team'), EXIT_ERROR);
    assert.match(s.stderr(), /Unknown storage subcommand "bogus"/);
});

// ---------------------------------------------------------------------------
// list / show / create / edit
// ---------------------------------------------------------------------------

test('list and show print Id, Name and Description, support --json and never write', async () => {
    const s = setup();
    await newStore(s, 'team', ['--description', 'Shared stuff']);
    const configBefore = hashFile(s.configPath);

    s.reset();
    assert.strictEqual(await s.run('list'), EXIT_OK);
    assert.match(s.stdout(), /^default \[default, ready\]/m);
    assert.match(s.stdout(), /^team \[folder, ready\]/m);
    assert.match(s.stdout(), /Name:\s+Store team/);
    assert.match(s.stdout(), /Description: Shared stuff/);

    s.reset();
    assert.strictEqual(await s.run('list', '--json'), EXIT_OK);
    const json = JSON.parse(s.stdout()) as Array<{ storeId: string; name: string }>;
    assert.deepStrictEqual(json.map((store) => store.storeId), ['default', 'team']);

    s.reset();
    assert.strictEqual(await s.run('show', 'team'), EXIT_OK);
    assert.match(s.stdout(), /Name:\s+Store team/);
    assert.match(s.stdout(), /Aliases:\s+none/);

    s.reset();
    assert.strictEqual(await s.run('show', 'nope'), EXIT_ERROR);
    assert.match(s.stderr(), /does not exist/);
    assert.strictEqual(hashFile(s.configPath), configBefore);
});

test('edit changes name and description; --description "" clears it', async () => {
    const s = setup();
    await newStore(s, 'team', ['--description', 'Old']);

    assert.strictEqual(await s.run('edit', 'team', '--name', 'Renamed'), EXIT_OK);
    s.reset();
    await s.run('show', 'team');
    assert.match(s.stdout(), /Name:\s+Renamed/);
    assert.match(s.stdout(), /Description: Old/);

    assert.strictEqual(await s.run('edit', 'team', '--description', ''), EXIT_OK);
    s.reset();
    await s.run('show', 'team');
    assert.match(s.stdout(), /Description: \(none\)/);
    assert.strictEqual(await s.run('edit', 'nope', '--name', 'x'), EXIT_ERROR);
});

// ---------------------------------------------------------------------------
// connect / disconnect
// ---------------------------------------------------------------------------

test('connect without --trust prints the warning and preview, exits 1 and registers nothing; with --trust it connects', async () => {
    const s = setup();
    const root = await newStore(s, 'team');
    writeProject(root, 'alpha', [ref('app', 'https://example.com/org/app.git')]);
    assert.strictEqual(await s.run('disconnect', 'team', '--yes'), EXIT_OK);
    assert.deepStrictEqual(s.stores_(), []);

    s.reset();
    assert.strictEqual(await s.run('connect', root), EXIT_ERROR);
    assert.ok(s.stderr().includes(STORE_TRUST_WARNING));
    assert.match(s.stdout(), /Store "team"/);
    assert.match(s.stdout(), /alpha/);
    assert.match(s.stdout(), /repository app <- https:\/\/example.com\/org\/app.git/);
    assert.deepStrictEqual(s.stores_(), []);

    s.reset();
    assert.strictEqual(await s.run('connect', root, '--trust'), EXIT_OK, s.stderr());
    assert.strictEqual(s.stores_().length, 1);
});

test('disconnect without --yes lists the vanishing projects and the notice, exits 1; --yes removes only the registration; connect --trust restores', async () => {
    const s = setup();
    const root = await newStore(s, 'team');
    writeProject(root, 'alpha', []);

    s.reset();
    assert.strictEqual(await s.run('disconnect', 'team'), EXIT_ERROR);
    assert.match(s.stdout(), /alpha/);
    assert.ok(s.stdout().includes(STORE_DISCONNECT_NOTICE));
    assert.strictEqual(s.stores_().length, 1);

    assert.strictEqual(await s.run('disconnect', 'team', '--yes'), EXIT_OK);
    assert.deepStrictEqual(s.stores_(), []);
    assert.ok(fs.existsSync(path.join(root, '.workspace', 'projects', 'alpha', 'project.json')));

    assert.strictEqual(await s.run('connect', root, '--trust'), EXIT_OK, s.stderr());
    assert.strictEqual(s.stores_().length, 1);

    assert.strictEqual(await s.run('disconnect', 'default', '--yes'), EXIT_ERROR);
    assert.strictEqual(await s.run('disconnect', 'nope', '--yes'), EXIT_ERROR);
});

test('refresh succeeds for a store and fails for an unknown one', async () => {
    const s = setup();
    await newStore(s, 'team');
    s.reset();
    assert.strictEqual(await s.run('refresh', 'team'), EXIT_OK);
    assert.match(s.stdout(), /Refreshed store "team"/);
    assert.strictEqual(await s.run('refresh', 'nope'), EXIT_ERROR);
});

// ---------------------------------------------------------------------------
// review / move
// ---------------------------------------------------------------------------

test('review requires --trust when the content changed, then clears the flag', async () => {
    const s = setup();
    const root = await newStore(s, 'team');
    s.reset();
    assert.strictEqual(await s.run('review', 'team'), EXIT_OK);
    assert.match(s.stdout(), /no unreviewed changes/);

    writeProject(root, 'foreign', []);
    assert.ok(s.registry.listStores().find((st) => st.storeId === 'team')!.contentChangedSinceReview);

    s.reset();
    assert.strictEqual(await s.run('review', 'team'), EXIT_ERROR);
    assert.ok(s.stderr().includes(STORE_TRUST_WARNING));
    assert.match(s.stdout(), /foreign/);
    assert.ok(s.registry.listStores().find((st) => st.storeId === 'team')!.contentChangedSinceReview);

    assert.strictEqual(await s.run('review', 'team', '--trust'), EXIT_OK);
    assert.ok(!s.registry.listStores().find((st) => st.storeId === 'team')!.contentChangedSinceReview);
});

test('move relocates a project to another store; unknown project or store exits 1', async () => {
    const s = setup();
    const root = await newStore(s, 'team');
    s.projectManager.create('Alpha', [], undefined, 'alpha');

    assert.strictEqual(await s.run('move', 'alpha', 'team'), EXIT_OK, s.stderr());
    assert.ok(fs.existsSync(path.join(root, '.workspace', 'projects', 'alpha', 'project.json')));
    assert.strictEqual(await s.run('move', 'nope', 'team'), EXIT_ERROR);
    assert.strictEqual(await s.run('move', 'alpha', 'nope'), EXIT_ERROR);
    assert.strictEqual(await s.run('move', 'alpha'), EXIT_ERROR);
});

// ---------------------------------------------------------------------------
// alias
// ---------------------------------------------------------------------------

test('alias list, set and remove work; an invalid target exits 1', async () => {
    const s = setup();
    await newStore(s, 'team');
    s.repoManager.add({ url: 'https://example.com/org/local.git', id: 'local' });

    s.reset();
    assert.strictEqual(await s.run('alias', 'list', 'team'), EXIT_OK);
    assert.match(s.stdout(), /No aliases/);

    assert.strictEqual(await s.run('alias', 'set', 'team', 'app', 'local'), EXIT_OK, s.stderr());
    s.reset();
    await s.run('alias', 'list', 'team');
    assert.match(s.stdout(), /app -> local/);

    s.reset();
    assert.strictEqual(await s.run('alias', 'set', 'team', 'app', 'missing'), EXIT_ERROR);
    assert.notStrictEqual(s.stderr(), '');

    assert.strictEqual(await s.run('alias', 'remove', 'team', 'app'), EXIT_OK);
    s.reset();
    await s.run('alias', 'list', 'team');
    assert.match(s.stdout(), /No aliases/);
});

// ---------------------------------------------------------------------------
// materialize
// ---------------------------------------------------------------------------

test('materialize previews by default (writes nothing); --json prints the preview', async () => {
    const s = setup();
    const root = await newStore(s, 'team');
    writeProject(root, 'alpha', [ref('fresh', 'https://example.com/org/fresh.git')]);
    s.registry.refreshSnapshot('team');

    s.reset();
    assert.strictEqual(await s.run('materialize', 'team'), EXIT_OK, s.stderr());
    assert.match(s.stdout(), /fresh: create/);
    assert.match(s.stdout(), /nothing was written/);
    assert.strictEqual(s.repoManager.getById('fresh'), undefined);

    s.reset();
    assert.strictEqual(await s.run('materialize', 'team', '--json'), EXIT_OK);
    assert.strictEqual(JSON.parse(s.stdout()).projects[0].rows[0].status, 'create');

    assert.strictEqual(await s.run('materialize', 'team', '--alias', 'a=b'), EXIT_ERROR, '--alias needs --apply');
    assert.strictEqual(await s.run('materialize', 'nope'), EXIT_ERROR);
});

test('materialize --apply creates, honours --alias and --accept-suggested; an invalid alias exits 1', async () => {
    const s = setup();
    const root = await newStore(s, 'team');
    s.repoManager.add({ url: 'https://example.com/other/fork.git', id: 'fork' });
    s.repoManager.add({ url: 'https://example.com/org/local-a.git', id: 'local-a' });
    writeProject(root, 'alpha', [
        ref('fresh', 'https://example.com/org/fresh.git'),
        ref('fork', 'https://example.com/org/fork.git'),
        ref('mine', 'https://example.com/org/mine.git'),
    ]);
    s.registry.refreshSnapshot('team');

    // Blocked row without a resolution: applied rows are written, exit 1.
    s.reset();
    assert.strictEqual(await s.run('materialize', 'team', '--apply'), EXIT_ERROR);
    assert.ok(s.repoManager.getById('fresh'));
    assert.match(s.stdout(), /fork: blocked/);

    // An invalid alias target is rejected and stays blocked.
    s.reset();
    assert.strictEqual(await s.run('materialize', 'team', '--apply', '--alias', 'fork=missing'), EXIT_ERROR);
    assert.match(s.stdout(), /fork: blocked/);
    assert.strictEqual(await s.run('materialize', 'team', '--apply', '--alias', 'broken'), EXIT_ERROR);
    assert.match(s.stderr(), /Invalid --alias "broken"/);
    assert.strictEqual(await s.run('materialize', 'team', '--apply', '--alias', 'a=b', '--alias', 'a=c'), EXIT_ERROR);

    // An explicit alias resolves the blocked row.
    s.reset();
    assert.strictEqual(await s.run('materialize', 'team', '--apply', '--alias', 'fork=local-a'), EXIT_OK, s.stdout());
    assert.match(s.stdout(), /fork: aliased -> local-a/);
    assert.deepStrictEqual(s.registry.aliasesOf('team').entries().map((a) => [a.storeRepositoryId, a.localRepositoryId]), [['fork', 'local-a']]);
});

test('materialize --apply --accept-suggested takes the first suggestion of blocked rows', async () => {
    const s = setup();
    const root = await newStore(s, 'team');
    s.repoManager.add({ url: 'https://example.com/other/fork.git', id: 'fork' });
    writeProject(root, 'alpha', [ref('fork', 'https://example.com/org/fork.git')]);
    s.registry.refreshSnapshot('team');

    s.reset();
    assert.strictEqual(await s.run('materialize', 'team', '--apply', '--accept-suggested', '--json'), EXIT_OK, s.stdout());
    assert.strictEqual(JSON.parse(s.stdout()).rows[0].outcome, 'created-as');
    assert.ok(s.repoManager.getById('fork-2'));
});

test('materialize --apply exits 2 when the follow-up regeneration failed', async () => {
    const s = setup();
    const root = await newStore(s, 'team');
    writeProject(root, 'alpha', [ref('fresh', 'https://example.com/org/fresh.git')]);
    s.registry.refreshSnapshot('team');
    const failing: StorageCliDeps['materialize'] = {
        previewMaterialize: () => { throw new Error('unused'); },
        applyMaterialize: (storeId) => ({
            storeId,
            rows: [{ storeRepositoryId: 'fresh', status: 'create', outcome: 'created', localId: 'fresh' }],
            regenerate: { projects: [{ projectId: 'alpha', refreshed: [], failed: [{ workspaceId: 'DEV', error: 'boom' }] }] },
            notSetUp: [],
        }),
    };
    let out = '';
    const code = await runStorageCommand(['materialize', 'team', '--apply'], {
        registry: s.registry, stores: s.stores, materialize: failing,
        out: (t) => { out += t; }, err: () => undefined,
    });
    assert.strictEqual(code, EXIT_SYNC_FAILED);
    assert.match(out, /Regeneration failed for alpha\/DEV: boom/);
});

// ---------------------------------------------------------------------------
// default deps honour PARALIZER_CONFIG_PATH
// ---------------------------------------------------------------------------

test('default storage and regenerate deps write only the PARALIZER_CONFIG_PATH file', async () => {
    const base = makeTempDir();
    const storageFolder = path.join(base, 'storage');
    const projectsFolder = path.join(base, 'projects');
    initializeStorage(makeTestConfig(base));
    const configPath = path.join(base, 'cfg', 'config.json');
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ storageFolder, projectsFolder }, null, 2));
    const realConfig = path.join(getToolRoot(), 'config.json');
    const realHash = hashFile(realConfig);

    const previous = process.env['PARALIZER_CONFIG_PATH'];
    process.env['PARALIZER_CONFIG_PATH'] = configPath;
    try {
        let out = '';
        let err = '';
        const deps = createDefaultStorageDeps();
        deps.out = (t) => { out += t; };
        deps.err = (t) => { err += t; };
        const root = path.join(base, 'store-root');
        assert.strictEqual(
            await runStorageCommand(['create', root, '--id', 'team', '--name', 'Team'], deps), EXIT_OK, err,
        );
        const written = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        assert.strictEqual(written.stores.length, 1);
        assert.strictEqual(written.stores[0].id, 'team');

        // The regenerate deps see the same registration (same file) and know the store.
        const regenerateDeps = createDefaultRegenerateDeps();
        assert.deepStrictEqual(regenerateDeps.storeRegenerator.regenerateStore('team'), { projects: [] });
    } finally {
        if (previous === undefined) delete process.env['PARALIZER_CONFIG_PATH'];
        else process.env['PARALIZER_CONFIG_PATH'] = previous;
    }
    assert.strictEqual(hashFile(realConfig), realHash, 'the real tool-root config.json must be untouched');
});
