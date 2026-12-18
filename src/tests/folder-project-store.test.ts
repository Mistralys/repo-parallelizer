import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { NotFoundError, StoreReadOnlyError } from '../errors.js';
import { STORE_MAX_PROJECTS } from '../models/store/store-project-file.js';
import { FolderProjectStore } from '../models/store/folder-project-store.js';
import type { StoreMarker } from '../models/store/store.types.js';
import {
    STORE_ID, customFile, handWriteProject, makeFixture, projectDir, repo, sampleProject, storeProjectJson, tree,
} from './fixtures/folder-store-fixture.js';

// The `import * as fs` namespace is read-only; the CJS module object is mockable.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const realFs: typeof fs = require('node:fs');

const projectJsonPath = (root: string, id: string) => path.join(projectDir(root, id), 'project.json');

// ---------------------------------------------------------------------------
// Layout, write order, orphans
// ---------------------------------------------------------------------------

test('write: layout is project.json plus custom-files/{id}/{FileName}', () => {
    const { store, root } = makeFixture();
    store.write(sampleProject('alpha', { CustomFiles: [customFile('cf1', 'run.sh', '#!/bin/sh\n', 'scripts')] }));
    assert.deepEqual(tree(projectDir(root, 'alpha')), ['custom-files/cf1/run.sh', 'project.json']);
    assert.equal(fs.readFileSync(path.join(projectDir(root, 'alpha'), 'custom-files/cf1/run.sh'), 'utf8'), '#!/bin/sh\n');
    assert.equal(store.has('alpha'), true);
});

test('write then read round-trips and list returns sorted entries', () => {
    const { store } = makeFixture();
    store.write(sampleProject('bravo'));
    store.write(sampleProject('alpha', { CustomFiles: [customFile('cf1', 'a.txt', 'hello')] }));
    const read = store.read('alpha');
    assert.equal(read?.CustomFiles?.[0].Content, 'hello');
    assert.deepEqual(store.list().entries.map((e) => e.Id), ['alpha', 'bravo']);
    assert.equal(store.read('missing'), undefined);
    assert.equal(store.read('Not Valid'), undefined);
});

test('write order: content files first, project.json last, then orphan removal', () => {
    const { store, root } = makeFixture();
    store.write(sampleProject('alpha', { CustomFiles: [customFile('old', 'old.txt', 'x'), customFile('keep', 'keep.txt', 'k')] }));

    const order: string[] = [];
    const original = realFs.renameSync;
    const spy = mock.method(realFs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
        order.push(path.relative(projectDir(root, 'alpha'), String(to)));
        return original(from, to);
    });
    try {
        store.write(sampleProject('alpha', { CustomFiles: [customFile('keep', 'keep.txt', 'k2'), customFile('new', 'new.txt', 'n')] }));
    } finally {
        spy.mock.restore();
    }
    assert.deepEqual(order, ['custom-files/keep/keep.txt', 'custom-files/new/new.txt', 'project.json']);
    assert.deepEqual(tree(projectDir(root, 'alpha')), ['custom-files/keep/keep.txt', 'custom-files/new/new.txt', 'project.json']);
    assert.equal(fs.existsSync(path.join(projectDir(root, 'alpha'), 'custom-files/old')), false);
});

test('write: an interrupted write leaves the old project.json and no temp file', () => {
    const { store, root } = makeFixture();
    store.write(sampleProject('alpha', { Name: 'Old name' }));
    const before = fs.readFileSync(projectJsonPath(root, 'alpha'), 'utf8');

    const original = realFs.renameSync;
    const spy = mock.method(realFs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
        if (String(to).endsWith('project.json')) throw new Error('disk full');
        return original(from, to);
    });
    try {
        assert.throws(() => store.write(sampleProject('alpha', { Name: 'New name' })), /disk full/);
    } finally {
        spy.mock.restore();
    }
    assert.equal(fs.readFileSync(projectJsonPath(root, 'alpha'), 'utf8'), before);
    assert.deepEqual(tree(projectDir(root, 'alpha')), ['project.json']);
});

test('write: rejects an invalid project ID', () => {
    const { store } = makeFixture();
    assert.throws(() => store.write(sampleProject('../evil')), /invalid project ID/);
});

// ---------------------------------------------------------------------------
// Validated reads, machine-local composition
// ---------------------------------------------------------------------------

test('read: an invalid project is a problem and is excluded; valid ones stay', () => {
    const { store, root } = makeFixture();
    store.write(sampleProject('good'));
    handWriteProject(root, 'bad', { ...storeProjectJson('bad'), Name: 42 });
    handWriteProject(root, 'mismatch', storeProjectJson('other'));

    const { entries, problems } = store.list();
    assert.deepEqual(entries.map((e) => e.Id), ['good']);
    assert.ok(problems.some((p) => p.projectId === 'bad' && p.code === 'invalid-project'));
    assert.ok(problems.some((p) => p.projectId === 'mismatch'));
    assert.equal(store.read('bad'), undefined);
    // The directory still reserves the ID.
    assert.equal(store.has('bad'), true);
});

test('read: composes LastActivity and Notes from the local state; write never stores them', () => {
    const { store, root, localState } = makeFixture();
    store.write(sampleProject('alpha', {
        LastActivity: '2030-01-01T00:00:00.000Z',
        Workspaces: {
            STABLE: { Description: 's', DateCreated: 'a', DateModified: 'b', Notes: 'secret note' },
        },
    }));
    const text = fs.readFileSync(projectJsonPath(root, 'alpha'), 'utf8');
    assert.ok(!text.includes('secret note'));
    assert.ok(!text.includes('LastActivity'));
    assert.ok(!text.includes('Notes'));

    store.writeLocalState('alpha', { LastActivity: '2031-01-01T00:00:00.000Z', Notes: { STABLE: 'local note', GONE: 'orphan' } });
    const read = store.read('alpha');
    assert.equal(read?.LastActivity, '2031-01-01T00:00:00.000Z');
    assert.equal(read?.Workspaces.STABLE.Notes, 'local note');
    assert.equal(Object.keys(read?.Workspaces ?? {}).includes('GONE'), false);
    assert.deepEqual({ ...store.readLocalState('alpha') }, { ...localState.readProject('alpha') });
    // Local state never touches the store tree.
    assert.ok(!fs.readFileSync(projectJsonPath(root, 'alpha'), 'utf8').includes('local note'));
});

test('writeLocalState: unknown project is silent, invalid ID throws, null deletes a note', () => {
    const { store } = makeFixture();
    store.writeLocalState('nothing', { Notes: { STABLE: 'x' } });
    assert.deepEqual(Object.keys(store.readLocalState('nothing').Notes), []);
    assert.throws(() => store.writeLocalState('../x', {}), /invalid project ID/);
    store.write(sampleProject('alpha'));
    store.writeLocalState('alpha', { Notes: { STABLE: 'x' } });
    store.writeLocalState('alpha', { Notes: { STABLE: null } });
    assert.deepEqual(Object.keys(store.readLocalState('alpha').Notes), []);
});

// ---------------------------------------------------------------------------
// Status, read-only, guards
// ---------------------------------------------------------------------------

test('describe: ready, unavailable, invalid-marker, unsupported-version, mismatched marker Id', () => {
    assert.equal(makeFixture().store.describe().status, 'ready');
    assert.equal(makeFixture().store.describe().writable, true);
    assert.equal(makeFixture({ missingRoot: true }).store.describe().status, 'unavailable');
    assert.equal(makeFixture({ marker: null }).store.describe().status, 'invalid-marker');
    assert.equal(makeFixture({ marker: { Kind: 'paralizer-store', Id: 'other', Name: 'X', SchemaVersion: 1 } }).store.describe().status, 'invalid-marker');
    const newer = makeFixture({ marker: { Kind: 'paralizer-store', Id: STORE_ID, Name: 'X', SchemaVersion: 99 } });
    assert.equal(newer.store.describe().status, 'unsupported-version');
    assert.equal(newer.store.describe().writable, false);
});

test('writes throw StoreReadOnlyError unless ready; reads and local state keep working', () => {
    const fixture = makeFixture({ marker: { Kind: 'paralizer-store', Id: STORE_ID, Name: 'X', SchemaVersion: 99 } });
    handWriteProject(fixture.root, 'alpha', storeProjectJson('alpha'));
    const { store } = fixture;
    assert.throws(() => store.write(sampleProject('beta')), StoreReadOnlyError);
    assert.throws(() => store.remove('alpha'), StoreReadOnlyError);
    assert.throws(() => store.rename('alpha', sampleProject('gamma')), StoreReadOnlyError);
    assert.deepEqual(store.list().entries.map((e) => e.Id), ['alpha']);
    assert.ok(store.read('alpha'));
    store.writeLocalState('alpha', { Notes: { STABLE: 'still writable' } });
    assert.equal(store.read('alpha')?.Workspaces.STABLE.Notes, 'still writable');
    assert.equal(fs.existsSync(projectDir(fixture.root, 'beta')), false);
});

test('an unavailable store lists nothing and refuses writes', () => {
    const { store } = makeFixture({ missingRoot: true });
    assert.deepEqual(store.list(), { entries: [], problems: [] });
    assert.equal(store.has('alpha'), false);
    assert.throws(() => store.write(sampleProject('alpha')), StoreReadOnlyError);
});

test('a store root overlapping storageFolder or projectsFolder is path-conflict', () => {
    const base = makeFixture();
    const config = { storageFolder: base.root, projectsFolder: path.join(base.base, 'projects') };
    const store = new FolderProjectStore({ id: STORE_ID, path: base.root }, base.localState, base.lookup, config);
    assert.equal(store.describe().status, 'path-conflict');
    assert.throws(() => store.write(sampleProject('alpha')), StoreReadOnlyError);

    const inside = { storageFolder: path.join(base.base, 'storage'), projectsFolder: path.join(base.root, 'sub') };
    assert.equal(new FolderProjectStore({ id: STORE_ID, path: base.root }, base.localState, base.lookup, inside).describe().status, 'path-conflict');
    const around = { storageFolder: path.join(base.base, 'storage'), projectsFolder: base.base };
    assert.equal(new FolderProjectStore({ id: STORE_ID, path: base.root }, base.localState, base.lookup, around).describe().status, 'path-conflict');
});

test('a symlinked .workspace folder is refused', () => {
    const fixture = makeFixture({ marker: null });
    const elsewhere = path.join(fixture.base, 'elsewhere');
    fs.mkdirSync(path.join(elsewhere, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(elsewhere, 'store.json'), JSON.stringify({ Kind: 'paralizer-store', Id: STORE_ID, Name: 'X', SchemaVersion: 1 }));
    fs.symlinkSync(elsewhere, path.join(fixture.root, '.workspace'));
    assert.equal(fixture.store.describe().status, 'invalid-marker');
    assert.equal(fixture.store.describe().problems[0].code, 'path-refused');
    assert.throws(() => fixture.store.write(sampleProject('alpha')), StoreReadOnlyError);
    assert.throws(() => fixture.store.writeMarker({ Kind: 'paralizer-store', Id: STORE_ID, Name: 'X', SchemaVersion: 1 }), StoreReadOnlyError);
    assert.deepEqual(tree(elsewhere), ['store.json']);
});

test('a symlinked projects folder or project directory is refused', () => {
    const fixture = makeFixture();
    const elsewhere = path.join(fixture.base, 'elsewhere');
    handWriteProject(elsewhere, 'ghost', storeProjectJson('ghost'));

    // Symlinked project directory: not listed, not readable, not writable.
    fs.symlinkSync(projectDir(elsewhere, 'ghost'), projectDir(fixture.root, 'ghost'));
    const { entries, problems } = fixture.store.list();
    assert.deepEqual(entries, []);
    assert.ok(problems.some((p) => p.projectId === 'ghost' && p.code === 'path-refused'));
    assert.equal(fixture.store.read('ghost'), undefined);
    assert.equal(fixture.store.has('ghost'), false);
    assert.throws(() => fixture.store.write(sampleProject('ghost')), StoreReadOnlyError);

    // Symlinked projects folder.
    fs.rmSync(path.join(fixture.root, '.workspace', 'projects'), { recursive: true });
    fs.symlinkSync(path.join(elsewhere, '.workspace', 'projects'), path.join(fixture.root, '.workspace', 'projects'));
    assert.deepEqual(fixture.store.list().entries, []);
    assert.throws(() => fixture.store.write(sampleProject('other')), StoreReadOnlyError);
    assert.deepEqual(tree(path.join(elsewhere, '.workspace', 'projects')), ['ghost/project.json']);
});

test('hostile content: symlinked content file, symlinked content dir and traversal names make the project invalid', () => {
    const fixture = makeFixture();
    const secret = path.join(fixture.base, 'secret.txt');
    fs.writeFileSync(secret, 'top secret');
    const cf = (id: string, fileName: string) => ({
        Id: id, Directory: '', FileName: fileName, Label: 'L', Description: '', ListInAgents: false, DateModified: 'x',
    });

    handWriteProject(fixture.root, 'linkfile', storeProjectJson('linkfile', { CustomFiles: [cf('c1', 'a.txt')] }));
    fs.mkdirSync(path.join(projectDir(fixture.root, 'linkfile'), 'custom-files', 'c1'), { recursive: true });
    fs.symlinkSync(secret, path.join(projectDir(fixture.root, 'linkfile'), 'custom-files', 'c1', 'a.txt'));

    handWriteProject(fixture.root, 'linkdir', storeProjectJson('linkdir', { CustomFiles: [cf('c1', 'a.txt')] }));
    fs.mkdirSync(path.join(projectDir(fixture.root, 'linkdir'), 'custom-files'), { recursive: true });
    fs.mkdirSync(path.join(fixture.base, 'outside'));
    fs.writeFileSync(path.join(fixture.base, 'outside', 'a.txt'), 'outside');
    fs.symlinkSync(path.join(fixture.base, 'outside'), path.join(projectDir(fixture.root, 'linkdir'), 'custom-files', 'c1'));

    handWriteProject(fixture.root, 'traverse', storeProjectJson('traverse', { CustomFiles: [cf('c1', '..')] }));

    const { entries, problems } = fixture.store.list();
    assert.deepEqual(entries, []);
    for (const id of ['linkfile', 'linkdir', 'traverse']) {
        assert.ok(problems.some((p) => p.projectId === id), `problem for ${id}`);
        assert.equal(fixture.store.read(id), undefined);
    }
});

test('hostile content: oversized project.json is refused without being read', () => {
    const fixture = makeFixture();
    handWriteProject(fixture.root, 'huge', storeProjectJson('huge'));
    fs.writeFileSync(projectJsonPath(fixture.root, 'huge'), ' '.repeat(1024 * 1024 + 1));
    assert.equal(fixture.store.read('huge'), undefined);
    assert.ok(fixture.store.list().problems.some((p) => p.projectId === 'huge'));
});

// ---------------------------------------------------------------------------
// remove, rename, writeMarker
// ---------------------------------------------------------------------------

test('remove: deletes the project directory and its local-state entries only', () => {
    const { store, root, localState } = makeFixture();
    store.write(sampleProject('alpha', { CustomFiles: [customFile('cf', 'a.txt', 'x')] }));
    store.write(sampleProject('beta'));
    store.writeLocalState('alpha', { LastActivity: '2030-01-01T00:00:00.000Z', Notes: { STABLE: 'n' } });
    store.writeLocalState('beta', { Notes: { STABLE: 'keep' } });

    store.remove('alpha');
    assert.equal(fs.existsSync(projectDir(root, 'alpha')), false);
    assert.equal(store.has('alpha'), false);
    assert.deepEqual(Object.keys(localState.readProject('alpha').Notes), []);
    assert.equal(localState.readProject('beta').Notes.STABLE, 'keep');
    assert.throws(() => store.remove('alpha'), NotFoundError);
    assert.throws(() => store.remove('../x'), /invalid project ID/);
});

test('rename: writes the new directory, removes the old one and re-keys local state', () => {
    const { store, root, localState } = makeFixture();
    store.write(sampleProject('alpha', { CustomFiles: [customFile('cf', 'a.txt', 'x')] }));
    store.writeLocalState('alpha', { LastActivity: '2030-01-01T00:00:00.000Z', Notes: { STABLE: 'n' } });

    store.rename('alpha', sampleProject('omega', { CustomFiles: [customFile('cf', 'a.txt', 'x')] }));
    assert.equal(fs.existsSync(projectDir(root, 'alpha')), false);
    assert.deepEqual(tree(projectDir(root, 'omega')), ['custom-files/cf/a.txt', 'project.json']);
    assert.deepEqual(Object.keys(localState.readProject('alpha').Notes), []);
    const moved = store.read('omega');
    assert.equal(moved?.Workspaces.STABLE.Notes, 'n');
    assert.equal(moved?.LastActivity, '2030-01-01T00:00:00.000Z');
});

test('rename: unknown source, existing target and invalid IDs are rejected', () => {
    const { store } = makeFixture();
    store.write(sampleProject('alpha'));
    store.write(sampleProject('beta'));
    assert.throws(() => store.rename('ghost', sampleProject('x')), NotFoundError);
    assert.throws(() => store.rename('alpha', sampleProject('beta')), /already exists/);
    assert.throws(() => store.rename('alpha', sampleProject('Bad Id')), /invalid project ID/);
});

test('writeMarker: writes store.json atomically on a new root; refuses a newer-schema store', () => {
    const fixture = makeFixture({ marker: null });
    const marker: StoreMarker = { Kind: 'paralizer-store', Id: STORE_ID, Name: 'Team', Description: 'Shared', SchemaVersion: 1 };
    fixture.store.writeMarker(marker);
    const markerPath = path.join(fixture.root, '.workspace', 'store.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(markerPath, 'utf8')), marker);
    assert.equal(fixture.store.describe().status, 'ready');
    fixture.store.writeMarker({ ...marker, Name: 'Renamed' });
    assert.equal(JSON.parse(fs.readFileSync(markerPath, 'utf8')).Name, 'Renamed');
    assert.deepEqual(fs.readdirSync(path.dirname(markerPath)).filter((n) => n.endsWith('.tmp')), []);

    fs.writeFileSync(markerPath, JSON.stringify({ ...marker, SchemaVersion: 99 }));
    assert.throws(() => fixture.store.writeMarker(marker), StoreReadOnlyError);
    assert.throws(() => fixture.store.writeMarker({ ...marker, Name: '' }), /Name/);
});

test('references: write embeds credential-stripped references built from the lookup', () => {
    const { store, root } = makeFixture({ repos: [repo('api', 'https://user:token@example.com/org/api.git')] });
    store.write(sampleProject('alpha', { Repositories: ['api'] }));
    const json = JSON.parse(fs.readFileSync(projectJsonPath(root, 'alpha'), 'utf8'));
    assert.deepEqual(json.Repositories, [{ Id: 'api', Name: 'Repo api', Url: 'https://example.com/org/api.git' }]);
    assert.ok(!JSON.stringify(json).includes('token'));
});

// ---------------------------------------------------------------------------
// Project count cap (T-05)
// ---------------------------------------------------------------------------

test('list: exactly STORE_MAX_PROJECTS projects pass, one more yields one too-many-projects problem', () => {
    const { store, root } = makeFixture();
    const idOf = (i: number) => `p-${String(i).padStart(4, '0')}`;
    for (let i = 0; i < STORE_MAX_PROJECTS; i++) handWriteProject(root, idOf(i), storeProjectJson(idOf(i)));
    const atCap = store.list();
    assert.equal(atCap.entries.length, STORE_MAX_PROJECTS);
    assert.deepEqual(atCap.problems, []);
    const fingerprintAtCap = store.computeContentFingerprint();

    handWriteProject(root, idOf(STORE_MAX_PROJECTS), storeProjectJson(idOf(STORE_MAX_PROJECTS)));
    const over = store.list();
    assert.equal(over.entries.length, STORE_MAX_PROJECTS);
    assert.deepEqual(over.problems.map((p) => p.code), ['too-many-projects']);
    assert.equal(over.problems[0].projectId, idOf(STORE_MAX_PROJECTS));
    assert.ok(over.problems[0].message.includes(String(STORE_MAX_PROJECTS)));
    // The fingerprint stops at the same limit, so the extra project does not contribute.
    assert.equal(store.computeContentFingerprint(), fingerprintAtCap);
});

test('list: a trailing invalid directory after STORE_MAX_PROJECTS valid projects is not a too-many-projects problem', () => {
    const { store, root } = makeFixture();
    const idOf = (i: number) => `p-${String(i).padStart(4, '0')}`;
    for (let i = 0; i < STORE_MAX_PROJECTS; i++) handWriteProject(root, idOf(i), storeProjectJson(idOf(i)));
    handWriteProject(root, 'zz-Not_Valid', storeProjectJson('zz-Not_Valid'));
    const result = store.list();
    assert.equal(result.entries.length, STORE_MAX_PROJECTS);
    assert.ok(!result.problems.some((p) => p.code === 'too-many-projects'));
    assert.deepEqual(result.problems.map((p) => p.code), ['invalid-project']);
});

test('FolderProjectStore requires the locations argument (compile-time check)', () => {
    const base = makeFixture();
    // @ts-expect-error `locations` is a required constructor argument.
    const construct = () => new FolderProjectStore({ id: STORE_ID, path: base.root }, base.localState, base.lookup);
    assert.equal(typeof construct, 'function');
});

test('write: workspace custom files live under workspace-files/{WS}/{id}/ and orphans are removed', () => {
    const { store, root } = makeFixture();
    const withFile = (files: ReturnType<typeof customFile>[]) => {
        const data = sampleProject('alpha');
        data.Workspaces['DEV'] = { Description: 'Dev', DateCreated: data.DateCreated, DateModified: data.DateModified, CustomFiles: files };
        return data;
    };

    store.write(withFile([customFile('w1', 'MARKER', 'dev'), customFile('w2', 'old.txt', 'x')]));
    assert.deepEqual(
        tree(projectDir(root, 'alpha')),
        ['project.json', 'workspace-files/DEV/w1/MARKER', 'workspace-files/DEV/w2/old.txt'],
    );
    assert.equal(store.read('alpha')?.Workspaces['DEV'].CustomFiles?.[0].Content, 'dev');

    store.write(withFile([customFile('w1', 'MARKER', 'dev2')]));
    assert.deepEqual(tree(projectDir(root, 'alpha')), ['project.json', 'workspace-files/DEV/w1/MARKER']);

    store.write(sampleProject('alpha'));
    assert.deepEqual(tree(projectDir(root, 'alpha')), ['project.json']);
});

test('read: stored content containing a bad variable command still loads (validation is save-time only)', () => {
    const { store } = makeFixture();
    const bad = '{showvar: $CUSTOM_X} {showvar: $NOPE} {showvar';
    store.write(sampleProject('alpha', { CustomFiles: [customFile('cf1', 'a.txt', bad)] }));
    const read = store.read('alpha');
    assert.equal(read?.CustomFiles?.[0].Content, bad);
    assert.deepEqual(store.list().problems, []);
});
