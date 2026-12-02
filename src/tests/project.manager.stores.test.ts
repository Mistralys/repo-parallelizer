import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import {
    NotFoundError,
    StoreConflictError,
    StoreReadOnlyError,
    StoreUnavailableError,
} from '../errors.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-pm-stores-test-');

const REPO_URL = 'https://github.com/user/repo.git';

interface Options {
    /** Marker overrides; `null` skips the marker (invalid store). */
    marker?: Record<string, unknown> | null;
    skipRoot?: boolean;
}

function makeSetup(options: Options = {}) {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const root = path.join(base, 'team-store');
    if (options.skipRoot !== true) {
        fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
        if (options.marker !== null) {
            fs.writeFileSync(
                path.join(root, '.workspace', 'store.json'),
                JSON.stringify(options.marker ?? { Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 1 }),
            );
        }
    }
    config.stores = [{ id: 'team', path: root }];
    const repoManager = new RepositoryManager(config);
    const projectManager = new ProjectManager(config, repoManager);
    repoManager.add({ url: REPO_URL });
    return { base, config, root, repoManager, projectManager };
}

test('constructor with two arguments works and an explicit registry is accepted', () => {
    const { config, repoManager } = makeSetup();
    const registry = new StoreRegistry(config, { repositories: repoManager });
    const pm = new ProjectManager(config, repoManager, registry);
    assert.deepStrictEqual(pm.list(), []);
});

test('create uses the default store when storeId is omitted', () => {
    const { projectManager } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    assert.strictEqual(projectManager.getStoreIdOf('alpha'), 'default');
});

test('create in a folder store persists, lists with StoreId and round-trips', () => {
    const { projectManager, root, config } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    projectManager.create('Team One', ['repo'], 'desc', 'team-one', 'team');

    assert.ok(fs.existsSync(path.join(root, '.workspace', 'projects', 'team-one', 'project.json')));
    assert.ok(!fs.existsSync(path.join(config.storageFolder, 'projects', 'team-one.json')));
    assert.strictEqual(projectManager.getStoreIdOf('team-one'), 'team');
    assert.strictEqual(projectManager.getById('team-one')?.Description, 'desc');

    const entries = projectManager.list();
    assert.deepStrictEqual(
        entries.map((e) => [e.Id, e.StoreId]).sort(),
        [['alpha', 'default'], ['team-one', 'team']],
    );
});

test('create rejects an unknown store, an unavailable store and a read-only store', () => {
    assert.throws(() => makeSetup().projectManager.create('X', ['repo'], undefined, 'x', 'nope'), NotFoundError);

    const unavailable = makeSetup({ skipRoot: true });
    assert.throws(() => unavailable.projectManager.create('X', ['repo'], undefined, 'x', 'team'), StoreUnavailableError);

    const readOnly = makeSetup({
        marker: { Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 99 },
    });
    assert.throws(() => readOnly.projectManager.create('X', ['repo'], undefined, 'x', 'team'), StoreReadOnlyError);
});

test('create and rename reject an ID owned by another store, naming it', () => {
    const { projectManager } = makeSetup();
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');

    assert.throws(
        () => projectManager.create('Dup', ['repo'], undefined, 'team-one'),
        (err: Error) => err.constructor === Error && /already exists in store "team"/.test(err.message),
    );
    assert.throws(
        () => projectManager.rename('alpha', 'team-one'),
        (err: Error) => err.constructor === Error && /already exists in store "team"/.test(err.message),
    );
    assert.ok(projectManager.getById('alpha'));
});

test('assertIdFree: an orphaned workspace folder blocks create and rename-to, writes nothing and is left alone', () => {
    const { projectManager, config } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    const orphan = path.join(config.projectsFolder, 'ghost');
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, 'keep.txt'), 'x');
    const indexBefore = fs.readFileSync(path.join(config.storageFolder, 'projects-index.json'), 'utf-8');

    const orphanError = (err: Error): boolean =>
        err.constructor === Error && err.message.includes(orphan) && /orphaned workspace folder/.test(err.message);
    assert.throws(() => projectManager.create('Ghost', ['repo'], undefined, 'ghost'), orphanError);
    assert.throws(() => projectManager.assertIdFree('ghost'), orphanError);
    assert.throws(() => projectManager.rename('alpha', 'ghost'), orphanError);

    assert.strictEqual(fs.readFileSync(path.join(config.storageFolder, 'projects-index.json'), 'utf-8'), indexBefore);
    assert.ok(!fs.existsSync(path.join(config.storageFolder, 'projects', 'ghost.json')));
    assert.ok(fs.existsSync(path.join(orphan, 'keep.txt')));

    fs.rmSync(orphan, { recursive: true });
    assert.doesNotThrow(() => projectManager.create('Ghost', ['repo'], undefined, 'ghost'));
});

test('assertIdFree: a visible project own folder does not block rename-away', () => {
    const { projectManager, config } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    fs.mkdirSync(path.join(config.projectsFolder, 'alpha'), { recursive: true });
    assert.doesNotThrow(() => projectManager.rename('alpha', 'beta'));
    assert.ok(projectManager.getById('beta'));
});

test('assertIdFree rejects an invalid ID without touching the filesystem', () => {
    const { projectManager } = makeSetup();
    assert.throws(() => projectManager.assertIdFree('../x'), /Invalid project ID/);
});

test('assertWritable: unknown, unavailable, read-only and writable projects', () => {
    const { projectManager, root } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');
    assert.throws(() => projectManager.assertWritable('missing'), NotFoundError);
    assert.doesNotThrow(() => projectManager.assertWritable('alpha'));
    assert.doesNotThrow(() => projectManager.assertWritable('team-one'));

    const marker = path.join(root, '.workspace', 'store.json');
    const original = fs.readFileSync(marker, 'utf-8');
    fs.writeFileSync(marker, JSON.stringify({ Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 99 }));
    assert.throws(() => projectManager.assertWritable('team-one'), StoreReadOnlyError);
    fs.writeFileSync(marker, original);

    fs.renameSync(root, `${root}-gone`);
    assert.throws(() => projectManager.assertWritable('team-one'), StoreUnavailableError);
});

test('unavailable store: getById throws, list omits, updateLastActivity is silent, remove throws', () => {
    const { projectManager, root } = makeSetup();
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');
    fs.renameSync(root, `${root}-gone`);

    assert.throws(() => projectManager.getById('team-one'), StoreUnavailableError);
    assert.deepStrictEqual(projectManager.list(), []);
    assert.doesNotThrow(() => projectManager.updateLastActivity('team-one', '2026-01-01T00:00:00.000Z'));
    assert.throws(() => projectManager.remove('team-one'), StoreUnavailableError);
    assert.strictEqual(projectManager.getStoreIdOf('team-one'), 'team');
});

test('updateLastActivity on a folder-store project is machine-local and never written into the store', () => {
    const { projectManager, root } = makeSetup();
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');
    const file = path.join(root, '.workspace', 'projects', 'team-one', 'project.json');
    const before = fs.readFileSync(file, 'utf-8');

    projectManager.updateLastActivity('team-one', '2026-02-02T00:00:00.000Z');
    assert.strictEqual(projectManager.getById('team-one')?.LastActivity, '2026-02-02T00:00:00.000Z');
    assert.strictEqual(fs.readFileSync(file, 'utf-8'), before);
});

test('mutators persist for a folder-store project; rename and remove go through the owning backend', () => {
    const { projectManager, repoManager, root } = makeSetup();
    repoManager.add({ url: 'https://github.com/user/other.git' });
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');

    projectManager.update('team-one', { Name: 'Renamed Team', Description: 'd' });
    projectManager.addRepository('team-one', 'other');
    projectManager.setRepositoryRole('team-one', 'other', 'Docs');
    projectManager.addDirective('team-one', { kind: 'project' }, { Text: 'Be nice.' });
    projectManager.addCustomFile('team-one', {
        Directory: '', FileName: 'a.txt', Label: 'A', Description: '', Content: 'hi', ListInAgents: false,
    } as never);
    projectManager.addWorkspace('team-one', 'DEV', {
        Description: 'Dev', DateCreated: '2026-01-01T00:00:00.000Z', DateModified: '2026-01-01T00:00:00.000Z',
    });

    const loaded = projectManager.getById('team-one');
    assert.strictEqual(loaded?.Name, 'Renamed Team');
    assert.deepStrictEqual(loaded?.Repositories, ['repo', 'other']);
    assert.strictEqual(loaded?.RepositoryRoles?.other, 'Docs');
    assert.strictEqual(loaded?.Directives?.length, 1);
    assert.strictEqual(loaded?.CustomFiles?.length, 1);
    assert.ok(loaded?.Workspaces['DEV']);

    projectManager.removeRepository('team-one', 'other');
    projectManager.removeWorkspace('team-one', 'DEV');

    projectManager.rename('team-one', 'team-two');
    assert.strictEqual(projectManager.getById('team-one'), undefined);
    assert.strictEqual(projectManager.getById('team-two')?.Id, 'team-two');
    assert.strictEqual(projectManager.getStoreIdOf('team-two'), 'team');
    assert.ok(fs.existsSync(path.join(root, '.workspace', 'projects', 'team-two')));
    assert.ok(!fs.existsSync(path.join(root, '.workspace', 'projects', 'team-one')));

    projectManager.remove('team-two');
    assert.strictEqual(projectManager.getById('team-two'), undefined);
    assert.throws(() => projectManager.remove('team-two'), NotFoundError);
});

test('getStoreIdOf throws NotFoundError for an unknown project', () => {
    assert.throws(() => makeSetup().projectManager.getStoreIdOf('missing'), NotFoundError);
});

test('adding a local repository whose ID equals an alias source throws StoreConflictError', () => {
    const { projectManager, repoManager, config } = makeSetup();
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');

    // Alias: the store's "shared" repository is this machine's "repo"; the local ID "shared" is then claimed.
    const registry = new StoreRegistry(config, { repositories: repoManager });
    registry.localStateOf('team').setRepositoryAliases({ shared: 'repo' });
    repoManager.add({ url: 'https://github.com/user/shared.git' });
    assert.throws(() => projectManager.addRepository('team-one', 'shared'), StoreConflictError);
});

// ---------------------------------------------------------------------------
// WP-014: machine-local Notes routing and moveToStore
// ---------------------------------------------------------------------------

function pjPath(root: string, id: string): string {
    return path.join(root, '.workspace', 'projects', id, 'project.json');
}

function overlayPath(config: { storageFolder: string }): string {
    return path.join(config.storageFolder, 'stores-state', 'team.json');
}

function addDev(pm: ProjectManager, projectId: string): void {
    const now = '2026-01-01T00:00:00.000Z';
    pm.addWorkspace(projectId, 'DEV', { Description: 'dev', DateCreated: now, DateModified: now });
}

test('setWorkspaceNotes on a folder-store project writes only the overlay and bumps nothing', () => {
    const { projectManager, root, config } = makeSetup();
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');
    addDev(projectManager, 'team-one');
    const before = fs.readFileSync(pjPath(root, 'team-one'), 'utf-8');
    const projBefore = projectManager.getById('team-one')!;

    const result = projectManager.setWorkspaceNotes('team-one', 'DEV', 'hello');

    assert.strictEqual(result.Workspaces.DEV.Notes, 'hello');
    assert.strictEqual(fs.readFileSync(pjPath(root, 'team-one'), 'utf-8'), before);
    assert.strictEqual(fs.readFileSync(pjPath(root, 'team-one'), 'utf-8').includes('hello'), false);
    assert.ok(fs.readFileSync(overlayPath(config), 'utf-8').includes('hello'));
    const after = projectManager.getById('team-one')!;
    assert.strictEqual(after.DateModified, projBefore.DateModified);
    assert.strictEqual(after.Workspaces.DEV.DateModified, projBefore.Workspaces.DEV.DateModified);
    assert.strictEqual(after.Workspaces.DEV.Notes, 'hello');
});

test('setWorkspaceNotes on a default-store project stores inline and bumps both dates', () => {
    const { projectManager, config } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    addDev(projectManager, 'alpha');
    const before = projectManager.getById('alpha')!;
    const end = Date.now() + 5;
    while (Date.now() < end) { /* ensure a distinct timestamp */ }

    projectManager.setWorkspaceNotes('alpha', 'DEV', 'inline');

    const after = projectManager.getById('alpha')!;
    assert.strictEqual(after.Workspaces.DEV.Notes, 'inline');
    assert.notStrictEqual(after.DateModified, before.DateModified);
    assert.notStrictEqual(after.Workspaces.DEV.DateModified, before.Workspaces.DEV.DateModified);
    assert.ok(JSON.parse(fs.readFileSync(path.join(config.storageFolder, 'projects', 'alpha.json'), 'utf-8')).Workspaces.DEV.Notes === 'inline');
});

test('setWorkspaceNotes throws NotFoundError for unknown or inherited workspace IDs and unknown projects', () => {
    const { projectManager } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    assert.throws(() => projectManager.setWorkspaceNotes('alpha', 'NOPE', 'x'), NotFoundError);
    assert.throws(() => projectManager.setWorkspaceNotes('alpha', 'constructor', 'x'), NotFoundError);
    assert.throws(() => projectManager.setWorkspaceNotes('alpha', '__proto__', 'x'), NotFoundError);
    assert.throws(() => projectManager.setWorkspaceNotes('ghost', 'DEV', 'x'), NotFoundError);
});

test('updateWorkspace on a folder store writes Description shared (dates bumped) and Notes to the overlay only', () => {
    const { projectManager, root } = makeSetup();
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');
    addDev(projectManager, 'team-one');
    const before = projectManager.getById('team-one')!;

    projectManager.updateWorkspace('team-one', 'DEV', {
        Description: 'new desc',
        Notes: 'private',
        DateModified: '2030-01-01T00:00:00.000Z',
    });

    const text = fs.readFileSync(pjPath(root, 'team-one'), 'utf-8');
    assert.ok(text.includes('new desc'));
    assert.ok(!text.includes('private'));
    const after = projectManager.getById('team-one')!;
    assert.strictEqual(after.Workspaces.DEV.Notes, 'private');
    assert.strictEqual(after.Workspaces.DEV.Description, 'new desc');
    assert.strictEqual(after.Workspaces.DEV.DateModified, '2030-01-01T00:00:00.000Z');
    assert.notStrictEqual(after.DateModified, before.DateModified);
});

test('renameWorkspace re-keys the overlay note; removeWorkspace clears it', () => {
    const { projectManager, config } = makeSetup();
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');
    addDev(projectManager, 'team-one');
    projectManager.setWorkspaceNotes('team-one', 'DEV', 'keep me');

    projectManager.renameWorkspace('team-one', 'DEV', 'QA', '2030-01-01T00:00:00.000Z');
    const overlay = JSON.parse(fs.readFileSync(overlayPath(config), 'utf-8'));
    assert.deepStrictEqual(overlay.Notes['team-one'], { QA: 'keep me' });
    assert.strictEqual(projectManager.getById('team-one')!.Workspaces.QA.Notes, 'keep me');

    projectManager.removeWorkspace('team-one', 'QA');
    assert.strictEqual(projectManager.getById('team-one')!.Workspaces.QA, undefined);
    const after = JSON.parse(fs.readFileSync(overlayPath(config), 'utf-8'));
    assert.strictEqual(after.Notes?.['team-one']?.QA, undefined);
});

test('moveToStore default -> folder moves inline notes to the overlay; folder -> default restores them inline', () => {
    const { projectManager, root, config } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    addDev(projectManager, 'alpha');
    projectManager.setWorkspaceNotes('alpha', 'DEV', 'my note');
    projectManager.updateLastActivity('alpha', '2026-02-02T00:00:00.000Z');

    projectManager.moveToStore('alpha', 'team');
    assert.strictEqual(projectManager.getStoreIdOf('alpha'), 'team');
    assert.ok(!fs.existsSync(path.join(config.storageFolder, 'projects', 'alpha.json')));
    assert.ok(!fs.readFileSync(pjPath(root, 'alpha'), 'utf-8').includes('my note'));
    const moved = projectManager.getById('alpha')!;
    assert.strictEqual(moved.Workspaces.DEV.Notes, 'my note');
    assert.strictEqual(moved.LastActivity, '2026-02-02T00:00:00.000Z');

    projectManager.moveToStore('alpha', 'default');
    assert.strictEqual(projectManager.getStoreIdOf('alpha'), 'default');
    assert.ok(!fs.existsSync(path.join(root, '.workspace', 'projects', 'alpha')));
    const back = JSON.parse(fs.readFileSync(path.join(config.storageFolder, 'projects', 'alpha.json'), 'utf-8'));
    assert.strictEqual(back.Workspaces.DEV.Notes, 'my note');
    assert.strictEqual(back.LastActivity, '2026-02-02T00:00:00.000Z');
    const overlay = JSON.parse(fs.readFileSync(overlayPath(config), 'utf-8'));
    assert.strictEqual(overlay.Notes?.alpha?.DEV, undefined);
});

test('moveToStore refuses the same store and an unknown or non-ready target', () => {
    const { projectManager, base } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    assert.throws(() => projectManager.moveToStore('alpha', 'default'), /already lives/);
    assert.throws(() => projectManager.moveToStore('alpha', 'nope'), NotFoundError);
    assert.throws(() => projectManager.moveToStore('ghost', 'default'), NotFoundError);

    const gone = makeSetup({ skipRoot: true });
    gone.projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    assert.throws(() => gone.projectManager.moveToStore('alpha', 'team'), StoreUnavailableError);

    const ro = makeSetup({ marker: { Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 99 } });
    ro.projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    assert.throws(() => ro.projectManager.moveToStore('alpha', 'team'), StoreReadOnlyError);
    assert.ok(base);
});

test('moveToStore leaves workspace folders untouched and a resume after a partial move completes it', () => {
    const { projectManager, config, root } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    addDev(projectManager, 'alpha');
    projectManager.setWorkspaceNotes('alpha', 'DEV', 'n');
    const wsFolder = path.join(config.projectsFolder, 'alpha', 'DEV');
    fs.mkdirSync(wsFolder, { recursive: true });
    fs.writeFileSync(path.join(wsFolder, 'keep.txt'), 'x');

    // Simulate an interrupted move: the copy exists in the target, the source is still there.
    const registry = new StoreRegistry(config, { repositories: new RepositoryManager(config) });
    const target = registry.getBackend('team')!;
    target.write(projectManager.getById('alpha')!);
    assert.ok(fs.existsSync(pjPath(root, 'alpha')));
    assert.ok(fs.existsSync(path.join(config.storageFolder, 'projects', 'alpha.json')));

    projectManager.moveToStore('alpha', 'team');
    assert.strictEqual(projectManager.getStoreIdOf('alpha'), 'team');
    assert.ok(!fs.existsSync(path.join(config.storageFolder, 'projects', 'alpha.json')));
    assert.strictEqual(projectManager.getById('alpha')!.Workspaces.DEV.Notes, 'n');
    assert.ok(fs.existsSync(path.join(wsFolder, 'keep.txt')));
});

test('moveToStore aborts on an alias write collision before deleting anything', () => {
    const { projectManager, config, root, repoManager } = makeSetup();
    projectManager.create('Alpha', ['repo'], undefined, 'alpha');
    // Make the store's alias map claim the ID "repo" for another local repository.
    repoManager.add({ url: 'https://github.com/user/other.git' });
    const other = repoManager.list().find((r) => r.Id !== 'repo')!;
    const registry = new StoreRegistry(config, { repositories: repoManager });
    registry.localStateOf('team').setRepositoryAliases({ repo: other.Id });
    const pm = new ProjectManager(config, repoManager, registry);

    assert.throws(() => pm.moveToStore('alpha', 'team'), StoreConflictError);
    assert.strictEqual(pm.getStoreIdOf('alpha'), 'default');
    assert.ok(fs.existsSync(path.join(config.storageFolder, 'projects', 'alpha.json')));
    assert.ok(!fs.existsSync(path.join(root, '.workspace', 'projects', 'alpha')));
});

test('unavailable store: assertWritable, rename and remove throw StoreUnavailableError; invalid-marker counts as unavailable', () => {
    const { projectManager, root } = makeSetup();
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');

    const marker = path.join(root, '.workspace', 'store.json');
    fs.writeFileSync(marker, '{ not json');
    assert.throws(() => projectManager.assertWritable('team-one'), StoreUnavailableError);
    assert.throws(() => projectManager.rename('team-one', 'team-two'), StoreUnavailableError);
    assert.throws(() => projectManager.remove('team-one'), StoreUnavailableError);
    assert.throws(() => projectManager.getById('team-one'), StoreUnavailableError);
    assert.deepStrictEqual(projectManager.listUnavailableStores().map((s) => s.storeId), ['team']);

    fs.rmSync(root, { recursive: true, force: true });
    assert.throws(() => projectManager.rename('team-one', 'team-two'), StoreUnavailableError);
    assert.strictEqual(projectManager.getById('unknown-project'), undefined);
});

test('rename resolves the owning backend with a single registry.locate call', () => {
    const { config, repoManager } = makeSetup();
    const registry = new StoreRegistry(config, { repositories: repoManager });
    const pm = new ProjectManager(config, repoManager, registry);
    pm.create('Team One', ['repo'], undefined, 'team-one', 'team');

    const original = registry.locate.bind(registry);
    const located: string[] = [];
    registry.locate = (id: string) => {
        located.push(id);
        return original(id);
    };
    pm.rename('team-one', 'team-two');
    assert.strictEqual(located.filter((id) => id === 'team-one').length, 1);
    assert.strictEqual(pm.getById('team-two')!.Id, 'team-two');
});

test('renameWorkspace rejects an invalid new workspace ID and writes nothing', () => {
    const { projectManager } = makeSetup();
    projectManager.create('Team One', ['repo'], undefined, 'team-one', 'team');
    addDev(projectManager, 'team-one');
    const before = JSON.stringify(projectManager.getById('team-one'));

    for (const bad of ['dev', 'D', '../X', 'TOOLONGWORKSPACE', '']) {
        assert.throws(() => projectManager.renameWorkspace('team-one', 'DEV', bad, '2030-01-01T00:00:00.000Z'), /invalid workspace ID/);
    }
    assert.strictEqual(JSON.stringify(projectManager.getById('team-one')), before);
});
