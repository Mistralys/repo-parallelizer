import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';

import { initializeStorage } from '../storage/json-storage.js';
import { ErrorLogManager } from '../error-log/error-log.manager.js';
import { ConflictError, NotFoundError, StoreConflictError, StoreReadOnlyError } from '../errors.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import { STORE_DISCONNECT_NOTICE, STORE_TRUST_WARNING } from '../models/store/store-trust.js';
import { StoreOrchestrator, StoreTrustRequiredError, STORE_AUDIT_SOURCE, type StoreOrchestratorDeps } from '../orchestration/store-orchestrator.js';
import { TemplateManager } from '../models/template/template.manager.js';
import { createTemplateAuditListener } from '../orchestration/template-audit.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';
import { handWriteProject, storeProjectJson, tree } from './fixtures/folder-store-fixture.js';

const makeTempDir = createTempDirTracker('paralizer-store-orchestrator-test-');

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
    const deps: StoreOrchestratorDeps = {
        registry,
        projectManager,
        repositories: repoManager,
        errorLogManager: errorLog,
        locations: config,
    };
    const orchestrator = new StoreOrchestrator(deps);
    return { base, config, configPath, repoManager, registry, projectManager, errorLog, orchestrator };
}

type Setup = ReturnType<typeof setup>;

function auditEntries(s: Setup, operation?: string) {
    return s.errorLog.list({ source: STORE_AUDIT_SOURCE }).entries
        .filter((entry) => operation === undefined || entry.Operation === operation);
}

function readConfigStores(s: Setup): Array<Record<string, unknown>> {
    return JSON.parse(fs.readFileSync(s.configPath, 'utf8')).stores;
}

/** Hashes every file below `dir` (path + content). */
function hashTree(dir: string): string {
    const hash = createHash('sha256');
    for (const rel of tree(dir)) {
        hash.update(rel).update(fs.readFileSync(path.join(dir, rel)));
    }
    return hash.digest('hex');
}

/** Creates a store through the orchestrator and returns its folder. */
function newStore(s: Setup, id: string, name = `Store ${id}`): string {
    const root = path.join(s.base, `root-${id}`);
    s.orchestrator.createStore({ path: root, id, name });
    return root;
}

// ---------------------------------------------------------------------------
// previewStore
// ---------------------------------------------------------------------------

test('previewStore lists projects, executable flag, conflicts and local state; registers nothing', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://github.com/org/repo.git' });
    const root = newStore(s, 'team', 'Team');
    s.projectManager.create('Alpha', ['repo'], undefined, 'alpha', 'team');
    s.projectManager.addDirective('alpha', { kind: 'project' }, { Text: 'Be nice.' });
    s.projectManager.addCustomFile('alpha', {
        Directory: '', FileName: 'run.sh', Label: 'Runner', Description: '', Content: '#!/bin/sh\necho hi\n', ListInAgents: false,
    });
    s.projectManager.addCustomFile('alpha', {
        Directory: '', FileName: 'notes.txt', Label: 'Notes', Description: '', Content: 'plain', ListInAgents: false,
    });
    s.orchestrator.disconnectStore('team');
    s.projectManager.create('Alpha', [], undefined, 'alpha'); // The same ID, elsewhere.

    const storesBefore = JSON.stringify(readConfigStores(s));
    const preview = s.orchestrator.previewStore(root);

    assert.strictEqual(preview.marker.id, 'team');
    assert.strictEqual(preview.marker.name, 'Team');
    assert.strictEqual(preview.status, 'ready');
    assert.strictEqual(preview.projects.length, 1);
    const alpha = preview.projects[0];
    assert.deepStrictEqual(alpha.directives, { project: 1, workspaces: 0 });
    const byPath = Object.fromEntries(alpha.customFiles.map((file) => [file.path, file.executable]));
    assert.deepStrictEqual(byPath, { 'run.sh': true, 'notes.txt': false });
    assert.deepStrictEqual(alpha.repositories.map((r) => r.url), ['https://github.com/org/repo.git']);
    assert.deepStrictEqual(preview.conflicts, [{ projectId: 'alpha', ownerStoreId: 'default' }]);
    assert.strictEqual(preview.idRegistered, false);
    assert.strictEqual(preview.hasLocalState, true); // Left behind by the disconnect.
    assert.strictEqual(JSON.stringify(readConfigStores(s)), storesBefore);
});

test('previewStore lists the store templates with executable and auto-executing flags', () => {
    const s = setup();
    const root = newStore(s, 'team', 'Team');
    const backend = s.registry.getBackend('team')!;
    const base = { Description: '', ListInAgents: false, DateModified: '2026-12-17T00:00:00.000Z' };
    backend.writeTemplate({ Id: 'tpl-a', Directory: '', FileName: 'run.sh', Label: 'Runner', Content: '#!/bin/sh\n', ...base });
    backend.writeTemplate({ Id: 'tpl-b', Directory: '.vscode', FileName: 'tasks.json', Label: 'Tasks', Content: '{}', ...base });
    backend.writeTemplate({ Id: 'tpl-c', Directory: 'docs', FileName: 'n.md', Label: 'Notes', Content: 'x', ...base });

    const { templates } = s.orchestrator.previewStore(root);
    const byId = Object.fromEntries(templates.map((t) => [t.id, t]));
    assert.deepStrictEqual(templates.map((t) => t.path).sort(), ['.vscode/tasks.json', 'docs/n.md', 'run.sh']);
    assert.strictEqual(byId['tpl-a'].executable, true);
    assert.strictEqual(byId['tpl-b'].autoExecuting, true);
    assert.deepStrictEqual([byId['tpl-c'].executable, byId['tpl-c'].autoExecuting], [false, false]);
});

test('template mutations in a folder store write store-audit entries; the default store writes none', () => {
    const s = setup();
    newStore(s, 'team', 'Team');
    const manager = new TemplateManager(s.registry, undefined, createTemplateAuditListener(s.errorLog));
    const input = { Directory: '', FileName: 'a.txt', Label: 'A', Description: '', Content: 'x', ListInAgents: false };

    const created = manager.create('team', input);
    manager.update({ storeId: 'team', templateId: created.Id }, { ...input, Label: 'B' });
    manager.remove({ storeId: 'team', templateId: created.Id });
    assert.deepStrictEqual(
        auditEntries(s).filter((e) => e.Operation.endsWith('-template')).map((e) => e.Operation).sort(),
        ['create-template', 'delete-template', 'update-template'],
    );
    assert.strictEqual(JSON.parse(auditEntries(s, 'create-template')[0].Details ?? '{}').StoreId, 'team');

    const before = auditEntries(s).length;
    const local = manager.create('default', input);
    manager.remove({ storeId: 'default', templateId: local.Id });
    assert.strictEqual(auditEntries(s).length, before);
});

test('previewStore reports no local state for a fresh store and rejects a folder without a marker', () => {
    const s = setup();
    const root = path.join(s.base, 'hand-made');
    fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: 'hand', Name: 'Hand', Description: 'Made by hand', SchemaVersion: 1 }),
    );
    const preview = s.orchestrator.previewStore(root);
    assert.strictEqual(preview.hasLocalState, false);
    assert.strictEqual(preview.marker.description, 'Made by hand');
    assert.deepStrictEqual(s.registry.registrations(), []);
    assert.ok(!fs.existsSync(path.join(s.config.storageFolder, 'stores-state')));

    const empty = path.join(s.base, 'empty');
    fs.mkdirSync(empty);
    assert.throws(() => s.orchestrator.previewStore(empty), /not a project store/);
});

test('previewStore gives the unchanged messages for a missing and an unparsable marker', () => {
    const s = setup();
    const empty = path.join(s.base, 'no-marker');
    fs.mkdirSync(empty);
    assert.throws(
        () => s.orchestrator.previewStore(empty),
        (err: unknown) => err instanceof Error && err.message.startsWith(`"${path.resolve(empty)}" is not a project store: `),
    );

    const broken = path.join(s.base, 'broken-marker');
    fs.mkdirSync(path.join(broken, '.workspace'), { recursive: true });
    fs.writeFileSync(path.join(broken, '.workspace', 'store.json'), '{ nope');
    assert.throws(
        () => s.orchestrator.previewStore(broken),
        (err: unknown) => err instanceof Error && err.message.startsWith(`"${path.resolve(broken)}" is not a usable project store: `),
    );
});

test('previewStore refuses a store whose .workspace folder is a symlink', () => {
    const s = setup();
    const real = path.join(s.base, 'real-store');
    fs.mkdirSync(path.join(real, '.workspace', 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(real, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: 'linked', Name: 'Linked', SchemaVersion: 1 }),
    );
    const linked = path.join(s.base, 'linked-store');
    fs.mkdirSync(linked);
    fs.symlinkSync(path.join(real, '.workspace'), path.join(linked, '.workspace'));
    assert.throws(() => s.orchestrator.previewStore(linked), /not a project store.*(resolves outside the store|symbolic link)/);
});

// ---------------------------------------------------------------------------
// createStore
// ---------------------------------------------------------------------------

test('createStore writes marker and projects folder, registers, reviews and audits', () => {
    const s = setup();
    const root = path.join(s.base, 'new-store');
    const summary = s.orchestrator.createStore({ path: root, id: 'team', name: '  Team  ', description: ' Shared ' });

    const marker = JSON.parse(fs.readFileSync(path.join(root, '.workspace', 'store.json'), 'utf8'));
    assert.deepStrictEqual(marker, {
        Kind: 'paralizer-store', Id: 'team', Name: 'Team', Description: 'Shared', SchemaVersion: 1,
    });
    assert.ok(fs.statSync(path.join(root, '.workspace', 'projects')).isDirectory());
    assert.strictEqual(summary.status, 'ready');
    assert.strictEqual(summary.name, 'Team');
    assert.strictEqual(summary.contentChangedSinceReview, false);
    assert.strictEqual(readConfigStores(s)[0].description, 'Shared');
    assert.strictEqual(auditEntries(s, 'create-store').length, 1);
});

test('createStore accepts an existing empty folder and omits an empty description', () => {
    const s = setup();
    const root = path.join(s.base, 'empty-folder');
    fs.mkdirSync(root);
    s.orchestrator.createStore({ path: root, id: 'team', name: 'Team', description: '   ' });
    const marker = JSON.parse(fs.readFileSync(path.join(root, '.workspace', 'store.json'), 'utf8'));
    assert.ok(!('Description' in marker));
});

test('createStore refuses a non-empty folder, a folder that is already a store, and writes nothing', () => {
    const s = setup();
    const root = path.join(s.base, 'busy');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'file.txt'), 'x');
    assert.throws(() => s.orchestrator.createStore({ path: root, id: 'team', name: 'Team' }), /not empty/);
    assert.deepStrictEqual(tree(root), ['file.txt']);

    const existing = newStore(s, 'other');
    assert.throws(() => s.orchestrator.createStore({ path: existing, id: 'third', name: 'Third' }), /not empty|already registered/);
    assert.strictEqual(s.registry.registrations().length, 1);
});

test('createStore refuses paths overlapping the storage or projects folder', () => {
    const s = setup();
    for (const bad of [s.config.storageFolder, path.join(s.config.storageFolder, 'sub'), s.config.projectsFolder, s.base + '/projects/inner']) {
        assert.throws(() => s.orchestrator.createStore({ path: bad, id: 'team', name: 'Team' }), /overlaps/, bad);
    }
    assert.deepStrictEqual(s.registry.registrations(), []);
});

test('createStore refuses an ID with existing stores-state file and writes nothing', () => {
    const s = setup();
    fs.mkdirSync(path.join(s.config.storageFolder, 'stores-state'), { recursive: true });
    fs.writeFileSync(path.join(s.config.storageFolder, 'stores-state', 'team.json'), '{}');
    const root = path.join(s.base, 'new-store');
    assert.throws(() => s.orchestrator.createStore({ path: root, id: 'team', name: 'Team' }), StoreConflictError);
    assert.ok(!fs.existsSync(root));
    assert.deepStrictEqual(s.registry.registrations(), []);
});

test('createStore validates id, name and description before writing', () => {
    const s = setup();
    const root = path.join(s.base, 'new-store');
    assert.throws(() => s.orchestrator.createStore({ path: root, id: 'Bad ID', name: 'X' }), /kebab-case/);
    assert.throws(() => s.orchestrator.createStore({ path: root, id: 'default', name: 'X' }), /reserved/);
    assert.throws(() => s.orchestrator.createStore({ path: root, id: 'team', name: '   ' }), /Store name/);
    assert.throws(() => s.orchestrator.createStore({ path: root, id: 'team', name: 'X', description: 'y'.repeat(501) }), /maximum length/);
    assert.ok(!fs.existsSync(root));
});

test('two stores with the same Name coexist while a duplicate ID is rejected', () => {
    const s = setup();
    newStore(s, 'one', 'Same Name');
    newStore(s, 'two', 'Same Name');
    assert.deepStrictEqual(s.registry.listStores().map((st) => st.name), ['Default store', 'Same Name', 'Same Name']);
    assert.throws(
        () => s.orchestrator.createStore({ path: path.join(s.base, 'dup'), id: 'one', name: 'Other' }),
        StoreConflictError,
    );
    assert.ok(!fs.existsSync(path.join(s.base, 'dup')));
});

// ---------------------------------------------------------------------------
// connectStore
// ---------------------------------------------------------------------------

function handStore(s: Setup, folder: string, id: string, projectIds: string[] = []): string {
    const root = path.join(s.base, folder);
    fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: id, Name: `Store ${id}`, Description: 'From marker', SchemaVersion: 1 }),
    );
    for (const projectId of projectIds) handWriteProject(root, projectId, storeProjectJson(projectId));
    return root;
}

test('connectStore requires trustAcknowledged === true and registers nothing without it', () => {
    const s = setup();
    const root = handStore(s, 'incoming', 'team', ['alpha']);
    for (const value of [false, undefined, 'true', 1] as unknown[]) {
        assert.throws(
            () => s.orchestrator.connectStore(root, value as boolean),
            (error: Error) => error.message.includes(STORE_TRUST_WARNING),
        );
    }
    assert.deepStrictEqual(s.registry.registrations(), []);
    assert.strictEqual(auditEntries(s).length, 0);
});

test('connectStore registers, mirrors the description, sets the reviewed fingerprint and audits', () => {
    const s = setup();
    const root = handStore(s, 'incoming', 'team', ['alpha']);
    const summary = s.orchestrator.connectStore(root, true);

    assert.strictEqual(summary.storeId, 'team');
    assert.strictEqual(summary.name, 'Store team');
    assert.strictEqual(summary.contentChangedSinceReview, false);
    assert.deepStrictEqual(readConfigStores(s), [{ id: 'team', path: root, description: 'From marker' }]);
    assert.strictEqual(s.projectManager.getStoreIdOf('alpha'), 'team');
    const entries = auditEntries(s, 'connect-store');
    assert.strictEqual(entries.length, 1);
    assert.match(entries[0].Details ?? '', /"StoreId":"team"/);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(s.config.storageFolder, 'stores-state', 'team.json'), 'utf8')).KnownProjects.length, 1);
});

test('connectStore rejects every ID conflict with owners and connects nothing', () => {
    const s = setup();
    s.projectManager.create('Alpha', [], undefined, 'alpha');
    newStore(s, 'first');
    s.projectManager.create('Beta', [], undefined, 'beta', 'first');
    const root = handStore(s, 'incoming', 'team', ['alpha', 'beta', 'gamma']);
    const beforeState = fs.existsSync(path.join(s.config.storageFolder, 'stores-state', 'team.json'));

    assert.throws(
        () => s.orchestrator.connectStore(root, true),
        (error: Error) => error instanceof StoreConflictError
            && error.message.includes('"alpha" (held by store "default")')
            && error.message.includes('"beta" (held by store "first")')
            && !error.message.includes('gamma'),
    );
    assert.deepStrictEqual(s.registry.registrations().map((r) => r.id), ['first']);
    assert.strictEqual(fs.existsSync(path.join(s.config.storageFolder, 'stores-state', 'team.json')), beforeState);
    assert.strictEqual(auditEntries(s, 'connect-store').length, 0);
});

test('connectStore rejects an already registered ID or folder', () => {
    const s = setup();
    const root = newStore(s, 'team');
    assert.throws(() => s.orchestrator.connectStore(root, true), StoreConflictError);
    const other = handStore(s, 'second-folder', 'team');
    assert.throws(() => s.orchestrator.connectStore(other, true), StoreConflictError);
    assert.strictEqual(s.registry.registrations().length, 1);
});

// ---------------------------------------------------------------------------
// editStore
// ---------------------------------------------------------------------------

test('editStore writes the marker and then the registration mirror', () => {
    const s = setup();
    const root = newStore(s, 'team', 'Team');
    const summary = s.orchestrator.editStore('team', { name: ' Renamed ', description: ' New text ' });

    assert.strictEqual(summary.name, 'Renamed');
    assert.strictEqual(summary.description, 'New text');
    const marker = JSON.parse(fs.readFileSync(path.join(root, '.workspace', 'store.json'), 'utf8'));
    assert.strictEqual(marker.Name, 'Renamed');
    assert.strictEqual(marker.Description, 'New text');
    assert.strictEqual(readConfigStores(s)[0].description, 'New text');

    s.orchestrator.editStore('team', { description: '' });
    assert.ok(!('Description' in JSON.parse(fs.readFileSync(path.join(root, '.workspace', 'store.json'), 'utf8'))));
    assert.ok(!('description' in readConfigStores(s)[0]));
    assert.strictEqual(auditEntries(s, 'edit-store').length, 2);
});

test('editStore validates before any write', () => {
    const s = setup();
    const root = newStore(s, 'team', 'Team');
    const before = hashTree(root);
    const configBefore = fs.readFileSync(s.configPath, 'utf8');
    assert.throws(() => s.orchestrator.editStore('team', { name: 'x'.repeat(121) }), /Store name/);
    assert.throws(() => s.orchestrator.editStore('team', { name: 'Ok', description: 'y'.repeat(501) }), /maximum length/);
    assert.strictEqual(hashTree(root), before);
    assert.strictEqual(fs.readFileSync(s.configPath, 'utf8'), configBefore);
});

test('editStore rejects a non-writable store and leaves the mirror untouched', () => {
    const s = setup();
    const root = newStore(s, 'team', 'Team');
    const configBefore = fs.readFileSync(s.configPath, 'utf8');
    fs.chmodSync(path.join(root, '.workspace'), 0o555);
    try {
        if (process.getuid?.() === 0) return; // root ignores permission bits
        assert.throws(() => s.orchestrator.editStore('team', { name: 'Nope' }), StoreReadOnlyError);
        assert.strictEqual(fs.readFileSync(s.configPath, 'utf8'), configBefore);
    } finally {
        fs.chmodSync(path.join(root, '.workspace'), 0o755);
    }
});

test('editStore rejects the default store and an unknown store', () => {
    const s = setup();
    assert.throws(() => s.orchestrator.editStore('default', { name: 'X' }), StoreReadOnlyError);
    assert.throws(() => s.orchestrator.editStore('nope', { name: 'X' }), NotFoundError);
});

test('editStore path re-pointing validates marker ID equality and conflicts', () => {
    const s = setup();
    const root = newStore(s, 'team', 'Team');
    s.projectManager.create('Mine', [], undefined, 'mine', 'team');

    // Another folder with a different marker ID is refused.
    const wrongId = handStore(s, 'wrong-id', 'someone-else');
    assert.throws(() => s.orchestrator.editStore('team', { path: wrongId }), /has the ID "someone-else"/);

    // A folder with the right ID whose project collides with another store is refused.
    s.projectManager.create('Taken', [], undefined, 'taken');
    const colliding = handStore(s, 'colliding', 'team', ['taken']);
    assert.throws(() => s.orchestrator.editStore('team', { path: colliding }), StoreConflictError);
    assert.strictEqual(readConfigStores(s)[0].path, root);

    // A valid new location is accepted (the folder was moved).
    const moved = path.join(s.base, 'moved');
    fs.renameSync(root, moved);
    const summary = s.orchestrator.editStore('team', { path: moved, trustAcknowledged: true });
    assert.strictEqual(summary.status, 'ready');
    assert.strictEqual(readConfigStores(s)[0].path, moved);
    assert.strictEqual(s.projectManager.getById('mine')?.Name, 'Mine');
});

// ---------------------------------------------------------------------------
// disconnectStore / reconnect
// ---------------------------------------------------------------------------

test('disconnectStore removes only the registration and leaves every file untouched', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://github.com/org/repo.git' });
    const root = newStore(s, 'team');
    s.projectManager.create('Alpha', ['repo'], undefined, 'alpha', 'team');
    s.projectManager.setWorkspaceNotes('alpha', 'STABLE', 'my notes');
    s.orchestrator.setAlias('team', 'their-repo', 'repo');
    const workspaceFolder = path.join(s.config.projectsFolder, 'alpha', 'STABLE');
    fs.mkdirSync(workspaceFolder, { recursive: true });
    fs.writeFileSync(path.join(workspaceFolder, 'AGENTS.md'), 'generated');

    const hashes = () => [root, path.join(s.config.storageFolder, 'stores-state'), s.config.projectsFolder].map(hashTree);
    const before = hashes();
    const configBefore = JSON.parse(fs.readFileSync(s.configPath, 'utf8'));

    const result = s.orchestrator.disconnectStore('team');

    assert.deepStrictEqual(hashes(), before);
    const configAfter = JSON.parse(fs.readFileSync(s.configPath, 'utf8'));
    assert.deepStrictEqual(configAfter.stores, []);
    assert.strictEqual(configAfter.keepMe, configBefore.keepMe);
    assert.deepStrictEqual(result.vanishedProjectIds, ['alpha']);
    assert.strictEqual(result.notice, STORE_DISCONNECT_NOTICE);
    assert.strictEqual(s.registry.isIdTaken('alpha'), false);
    assert.strictEqual(auditEntries(s, 'disconnect-store').length, 1);
});

test('disconnectStore rejects the default store and an unknown store', () => {
    const s = setup();
    assert.throws(() => s.orchestrator.disconnectStore('default'), StoreReadOnlyError);
    assert.throws(() => s.orchestrator.disconnectStore('nope'), NotFoundError);
});

test('reconnecting requires trust again and restores projects, notes, activity and aliases', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://github.com/org/repo.git' });
    const root = newStore(s, 'team');
    s.projectManager.create('Alpha', ['repo'], undefined, 'alpha', 'team');
    s.projectManager.setWorkspaceNotes('alpha', 'STABLE', 'my notes');
    s.projectManager.updateLastActivity('alpha', '2026-02-02T00:00:00.000Z');
    s.orchestrator.setAlias('team', 'their-repo', 'repo');
    s.orchestrator.disconnectStore('team');
    assert.strictEqual(s.projectManager.getById('alpha'), undefined);

    assert.throws(() => s.orchestrator.connectStore(root, false), /trust acknowledgement/);
    const summary = s.orchestrator.connectStore(root, true);

    assert.strictEqual(summary.contentChangedSinceReview, false);
    const alpha = s.projectManager.getById('alpha');
    assert.strictEqual(alpha?.Workspaces['STABLE'].Notes, 'my notes');
    assert.strictEqual(alpha?.LastActivity, '2026-02-02T00:00:00.000Z');
    assert.deepStrictEqual(
        s.orchestrator.listAliases('team').map((a) => [a.storeRepositoryId, a.localRepositoryId]),
        [['their-repo', 'repo']],
    );
});

test('reconnect resets the reviewed fingerprint to the current content', () => {
    const s = setup();
    const root = newStore(s, 'team');
    s.orchestrator.disconnectStore('team');
    handWriteProject(root, 'edited-meanwhile', storeProjectJson('edited-meanwhile'));
    const summary = s.orchestrator.connectStore(root, true);
    assert.strictEqual(summary.contentChangedSinceReview, false);
});

test('reconnect is rejected when a vanished ID was reused elsewhere; overlay is not applied to the other project', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://github.com/org/repo.git' });
    const root = newStore(s, 'team');
    s.projectManager.create('Alpha', ['repo'], undefined, 'alpha', 'team');
    s.projectManager.setWorkspaceNotes('alpha', 'STABLE', 'team notes');
    s.orchestrator.disconnectStore('team');

    s.projectManager.create('Alpha Two', [], undefined, 'alpha'); // Reuses the vanished ID in the default store.
    assert.throws(() => s.orchestrator.connectStore(root, true), StoreConflictError);
    assert.deepStrictEqual(s.registry.registrations(), []);
    assert.strictEqual(s.projectManager.getStoreIdOf('alpha'), 'default');
    assert.strictEqual(s.projectManager.getById('alpha')?.Workspaces['STABLE'].Notes ?? '', '');
});

// ---------------------------------------------------------------------------
// Aliases
// ---------------------------------------------------------------------------

test('aliases are validated, persisted only in stores-state and audited', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://github.com/org/repo.git' });
    const root = newStore(s, 'team');
    const treeBefore = hashTree(root);

    const list = s.orchestrator.setAlias('team', 'their-repo', 'repo');
    assert.deepStrictEqual(list, [{ storeRepositoryId: 'their-repo', localRepositoryId: 'repo', dangling: false }]);
    assert.strictEqual(hashTree(root), treeBefore);
    const state = JSON.parse(fs.readFileSync(path.join(s.config.storageFolder, 'stores-state', 'team.json'), 'utf8'));
    assert.deepStrictEqual(state.RepositoryAliases, { 'their-repo': 'repo' });

    assert.throws(() => s.orchestrator.setAlias('team', 'x', 'unknown-repo'), /not registered/);
    assert.throws(() => s.orchestrator.setAlias('team', 'Bad Id', 'repo'), /kebab-case/);
    assert.throws(() => s.orchestrator.setAlias('team', 'other', 'repo'), /already the target/);
    assert.throws(() => s.orchestrator.setAlias('default', 'x', 'repo'), NotFoundError);
    assert.throws(() => s.orchestrator.setAlias('nope', 'x', 'repo'), NotFoundError);

    assert.strictEqual(auditEntries(s, 'set-alias').length, 1);
    assert.deepStrictEqual(s.orchestrator.removeAlias('team', 'their-repo'), []);
    assert.strictEqual(auditEntries(s, 'remove-alias').length, 1);
    assert.throws(() => s.orchestrator.removeAlias('team', 'their-repo'), NotFoundError);
});

test('a dangling alias is reported after the repository is deleted', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://github.com/org/repo.git' });
    newStore(s, 'team');
    s.orchestrator.setAlias('team', 'their-repo', 'repo');
    s.repoManager.remove('repo');
    assert.deepStrictEqual(s.orchestrator.listAliases('team'), [
        { storeRepositoryId: 'their-repo', localRepositoryId: 'repo', dangling: true },
    ]);
    assert.strictEqual(s.registry.describe('team').danglingAliases, 1);
});

test('two stores can hold different aliases for the same repository', () => {
    const s = setup();
    s.repoManager.add({ url: 'https://github.com/org/repo.git' });
    newStore(s, 'one');
    newStore(s, 'two');
    s.orchestrator.setAlias('one', 'alias-a', 'repo');
    s.orchestrator.setAlias('two', 'alias-b', 'repo');
    assert.deepStrictEqual(s.orchestrator.listAliases('one').map((a) => a.storeRepositoryId), ['alias-a']);
    assert.deepStrictEqual(s.orchestrator.listAliases('two').map((a) => a.storeRepositoryId), ['alias-b']);
});

// ---------------------------------------------------------------------------
// Review, refresh, move
// ---------------------------------------------------------------------------

test('content-changed flag: own write does not set it, external edit does, acknowledge clears it and audits', () => {
    const s = setup();
    const root = newStore(s, 'team');

    s.projectManager.create('Own', [], undefined, 'own', 'team');
    s.projectManager.addDirective('own', { kind: 'project' }, { Text: 'Own rule.' });
    assert.strictEqual(s.registry.describe('team').contentChangedSinceReview, false);

    handWriteProject(root, 'foreign', storeProjectJson('foreign'));
    assert.strictEqual(s.registry.describe('team').contentChangedSinceReview, true);

    const summary = s.orchestrator.acknowledgeStore('team');
    assert.strictEqual(summary.contentChangedSinceReview, false);
    const entries = auditEntries(s, 'acknowledge-store');
    assert.strictEqual(entries.length, 1);
    const fingerprint = s.registry.fingerprintOf('team');
    assert.ok(fingerprint);
    assert.ok(entries[0].Message.includes('"team"'));
    assert.strictEqual(JSON.parse(entries[0].Details ?? '{}').Fingerprint, fingerprint);
    assert.strictEqual(JSON.parse(entries[0].Details ?? '{}').StoreId, 'team');
    assert.throws(() => s.orchestrator.acknowledgeStore('default'), NotFoundError);
});

test('refreshStore refreshes the snapshot and the description mirror', () => {
    const s = setup();
    const root = newStore(s, 'team');
    handWriteProject(root, 'foreign', storeProjectJson('foreign'));
    fs.writeFileSync(
        path.join(root, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: 'team', Name: 'Team', Description: 'Edited by a teammate', SchemaVersion: 1 }),
    );

    const summary = s.orchestrator.refreshStore('team');

    assert.strictEqual(summary.description, 'Edited by a teammate');
    assert.strictEqual(readConfigStores(s)[0].description, 'Edited by a teammate');
    const state = JSON.parse(fs.readFileSync(path.join(s.config.storageFolder, 'stores-state', 'team.json'), 'utf8'));
    assert.deepStrictEqual(state.KnownProjects.map((p: { Id: string }) => p.Id), ['foreign']);
    assert.doesNotThrow(() => s.orchestrator.refreshStore('default'));
    assert.throws(() => s.orchestrator.refreshStore('nope'), NotFoundError);
});

test('moveProject delegates to ProjectManager.moveToStore and surfaces its errors', () => {
    const s = setup();
    newStore(s, 'team');
    s.projectManager.create('Alpha', [], undefined, 'alpha');
    const moved = s.orchestrator.moveProject('alpha', 'team');
    assert.strictEqual(moved.Id, 'alpha');
    assert.strictEqual(s.projectManager.getStoreIdOf('alpha'), 'team');

    assert.throws(() => s.orchestrator.moveProject('alpha', 'nope'), NotFoundError);
    assert.throws(() => s.orchestrator.moveProject('missing', 'team'), NotFoundError);
    assert.throws(() => s.orchestrator.moveProject('alpha', 'team'), /already/);
});

// ---------------------------------------------------------------------------
// Re-point trust gate (T-15), auto-executing flag (T-14), move audit (T-16)
// ---------------------------------------------------------------------------

test('previewStore flags auto-executing config files without rejecting them (T-14)', () => {
    const s = setup();
    const root = newStore(s, 'team');
    s.projectManager.create('Alpha', [], undefined, 'alpha', 'team');
    const add = (Directory: string, FileName: string) => s.projectManager.addCustomFile('alpha', {
        Directory, FileName, Label: FileName, Description: '', Content: '{}', ListInAgents: false,
    });
    add('.vscode', 'tasks.json');
    add('docs', 'tasks.json');
    add('', '.envrc');

    const files = Object.fromEntries(
        s.orchestrator.previewStore(root).projects[0].customFiles.map((file) => [file.path, file.autoExecuting]),
    );
    assert.deepStrictEqual(files, { '.vscode/tasks.json': true, 'docs/tasks.json': false, '.envrc': true });
});

function repointSetup() {
    const s = setup();
    const root = newStore(s, 'team', 'Team');
    s.projectManager.create('Mine', [], undefined, 'mine', 'team');
    const moved = path.join(s.base, 'moved');
    fs.renameSync(root, moved);
    return { s, root, moved };
}

test('editStore re-point without trustAcknowledged throws StoreTrustRequiredError and changes nothing (T-15)', () => {
    const { s, root, moved } = repointSetup();
    const stateBefore = JSON.stringify(s.registry.describe('team'));
    const configBefore = fs.readFileSync(s.configPath, 'utf8');

    for (const input of [{ path: moved }, { path: moved, trustAcknowledged: false }]) {
        let caught: unknown;
        try {
            s.orchestrator.editStore('team', input);
        } catch (error) {
            caught = error;
        }
        assert.ok(caught instanceof StoreTrustRequiredError);
        assert.ok(!(caught instanceof ConflictError));
        assert.strictEqual(caught.warning, STORE_TRUST_WARNING);
        assert.strictEqual(caught.preview.path, moved);
        assert.strictEqual(caught.message, `Re-pointing store "team" requires an explicit trust acknowledgement. ${STORE_TRUST_WARNING}`);
    }
    assert.strictEqual(fs.readFileSync(s.configPath, 'utf8'), configBefore);
    assert.strictEqual(readConfigStores(s)[0].path, root);
    assert.strictEqual(JSON.stringify(s.registry.describe('team')).length, stateBefore.length);
    assert.strictEqual(auditEntries(s, 'edit-store').length, 0);
});

test('editStore re-point with trustAcknowledged re-points, marks reviewed and audits (T-15)', () => {
    const { s, moved } = repointSetup();
    fs.writeFileSync(path.join(s.base, 'unrelated'), 'x');

    const summary = s.orchestrator.editStore('team', { path: moved, trustAcknowledged: true });

    assert.strictEqual(readConfigStores(s)[0].path, moved);
    assert.strictEqual(summary.contentChangedSinceReview, false);
    const entries = auditEntries(s, 'edit-store');
    assert.strictEqual(entries.length, 1);
    const details = JSON.parse(entries[0].Details ?? '{}');
    assert.strictEqual(details.TrustAcknowledged, true);
    assert.strictEqual(details.Path, moved);
});

test('editStore needs no acknowledgement for a name-only edit or a path resolving to the current folder (T-15)', () => {
    const s = setup();
    const root = newStore(s, 'team', 'Team');

    assert.doesNotThrow(() => s.orchestrator.editStore('team', { name: 'Renamed' }));
    assert.doesNotThrow(() => s.orchestrator.editStore('team', { path: root }));
    assert.doesNotThrow(() => s.orchestrator.editStore('team', { path: `${root}${path.sep}.` }));
    assert.doesNotThrow(() => s.orchestrator.editStore('team', { path: `${root}${path.sep}` }));
    assert.strictEqual(readConfigStores(s)[0].path, root);
    assert.strictEqual(auditEntries(s, 'edit-store').every((entry) => JSON.parse(entry.Details ?? '{}').TrustAcknowledged === undefined), true);
});

test('moveProject writes exactly one move-project audit entry with source and target (T-16)', () => {
    const s = setup();
    newStore(s, 'team');
    s.projectManager.create('Alpha', [], undefined, 'alpha');

    s.orchestrator.moveProject('alpha', 'team');

    const entries = auditEntries(s, 'move-project');
    assert.strictEqual(entries.length, 1);
    const details = JSON.parse(entries[0].Details ?? '{}');
    assert.strictEqual(details.ProjectId, 'alpha');
    assert.strictEqual(details.SourceStoreId, 'default');
    assert.strictEqual(details.TargetStoreId, 'team');

    assert.throws(() => s.orchestrator.moveProject('alpha', 'team'), /already/);
    assert.strictEqual(auditEntries(s, 'move-project').length, 1);
});

test('editStore treats a symlinked spelling of the current store folder as a re-point and requires trust', (t) => {
    const s = setup();
    const root = newStore(s, 'team', 'Team');
    const link = path.join(s.base, 'link-to-team');
    try {
        fs.symlinkSync(root, link, 'dir');
    } catch (error) {
        t.skip(`symlinks are not permitted here: ${(error as Error).message}`);
        return;
    }
    const configBefore = fs.readFileSync(s.configPath, 'utf8');

    assert.throws(() => s.orchestrator.editStore('team', { path: link }), StoreTrustRequiredError);
    assert.strictEqual(fs.readFileSync(s.configPath, 'utf8'), configBefore);
    assert.strictEqual(readConfigStores(s)[0].path, root);
    assert.strictEqual(auditEntries(s, 'edit-store').length, 0);
});
