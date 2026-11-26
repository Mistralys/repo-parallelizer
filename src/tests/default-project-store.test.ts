import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { DefaultProjectStore } from '../models/store/default-project-store.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { initializeStorage } from '../storage/json-storage.js';
import { NotFoundError } from '../errors.js';
import type { ProjectData } from '../models/project/project.types.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';

// The `import * as fs` namespace is read-only; the CJS module object is mockable.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const realFs: typeof fs = require('node:fs');

const makeTempDir = createTempDirTracker('paralizer-default-store-test-');

function setup() {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const store = new DefaultProjectStore(config);
    const manager = new ProjectManager(config, new RepositoryManager(config));
    const indexPath = path.join(config.storageFolder, 'projects-index.json');
    const file = (id: string) => path.join(config.storageFolder, 'projects', `${id}.json`);
    return { config, store, manager, indexPath, file, base };
}

function sample(id: string, name = 'Sample'): ProjectData {
    return {
        Id: id,
        Name: name,
        Description: '',
        DateCreated: '2026-01-01T00:00:00.000Z',
        DateModified: '2026-01-01T00:00:00.000Z',
        Repositories: [],
        Workspaces: {
            STABLE: { Description: 'Stable workspace', DateCreated: 'a', DateModified: 'b' },
            DEV: { Description: 'Dev', DateCreated: 'a', DateModified: 'b' },
        },
        SchemaVersion: 1,
    };
}

test('describe: default kind, storage folder root, writable', () => {
    const { store, config } = setup();
    const d = store.describe();
    assert.equal(store.kind, 'default');
    assert.equal(d.kind, 'default');
    assert.equal(d.storeId, 'default');
    assert.equal(d.rootPath, config.storageFolder);
    assert.equal(d.writable, true);
    assert.equal(d.status, 'ready');
});

test('write: produces the same bytes and index as ProjectManager.create', () => {
    const a = setup();
    const created = a.manager.create('My Project', []);
    const b = setup();
    b.store.write(created);
    assert.equal(fs.readFileSync(b.file('my-project'), 'utf8'), fs.readFileSync(a.file('my-project'), 'utf8'));
    assert.equal(fs.readFileSync(b.indexPath, 'utf8'), fs.readFileSync(a.indexPath, 'utf8'));
    assert.deepEqual(b.store.read('my-project'), created);
    assert.deepEqual(b.store.list().entries, [{ Id: 'my-project', Name: 'My Project' }]);
});

test('write: existing project syncs a changed Name into the index, order kept', () => {
    const { store } = setup();
    store.write(sample('one', 'One'));
    store.write(sample('two', 'Two'));
    store.write(sample('one', 'Uno'));
    assert.deepEqual(store.list().entries, [{ Id: 'one', Name: 'Uno' }, { Id: 'two', Name: 'Two' }]);
});

test('list on empty storage is empty; has/read for unknown IDs', () => {
    const { store } = setup();
    assert.deepEqual(store.list().entries, []);
    assert.equal(store.has('nope'), false);
    assert.equal(store.read('nope'), undefined);
});

test('rename: matches ProjectManager.rename bytes and index', () => {
    const a = setup();
    a.manager.create('Alpha', []);
    const renamed = a.manager.rename('alpha', 'beta');
    const b = setup();
    b.store.write(sample('alpha', 'Alpha'));
    b.store.rename('alpha', { ...sample('alpha', 'Alpha'), Id: 'beta' });
    assert.equal(fs.existsSync(b.file('alpha')), false);
    assert.equal(fs.existsSync(b.file('beta')), true);
    assert.deepEqual(b.store.list().entries, [{ Id: 'beta', Name: 'Alpha' }]);
    assert.deepEqual(a.manager.list(), [{ Id: 'beta', Name: 'Alpha', StoreId: 'default' }]);
    assert.equal(renamed.Id, 'beta');
});

test('rename: unknown source and existing target are refused', () => {
    const { store } = setup();
    store.write(sample('one'));
    store.write(sample('two'));
    assert.throws(() => store.rename('missing', sample('x')), NotFoundError);
    assert.throws(() => store.rename('one', sample('two')), /already exists/);
});

test('remove: deletes file and index entry; unknown ID throws NotFoundError', () => {
    const { store, file } = setup();
    store.write(sample('one'));
    store.write(sample('two'));
    store.remove('one');
    assert.equal(fs.existsSync(file('one')), false);
    assert.deepEqual(store.list().entries, [{ Id: 'two', Name: 'Sample' }]);
    assert.throws(() => store.remove('one'), NotFoundError);
});

test('invalid IDs: reads report not found, mutators throw before touching the filesystem', () => {
    const { store, config, base } = setup();
    const outside = path.join(config.storageFolder, 'repositories.json');
    fs.writeFileSync(outside, '{"x":1}\n');
    const before = fs.readFileSync(outside, 'utf8');
    for (const bad of ['../repositories', 'a/b', 'UPPER', '', '..', 'a\\b']) {
        assert.equal(store.has(bad), false, bad);
        assert.equal(store.read(bad), undefined, bad);
        assert.deepEqual(store.readLocalState(bad), { Notes: {} }, bad);
        assert.throws(() => store.write({ ...sample('x'), Id: bad }), /invalid project ID/, bad);
        assert.throws(() => store.remove(bad), /invalid project ID/, bad);
        assert.throws(() => store.rename(bad, sample('x')), /invalid project ID/, bad);
        store.write(sample('good'));
        assert.throws(() => store.rename('good', { ...sample('x'), Id: bad }), /invalid project ID/, bad);
        assert.throws(() => store.writeLocalState(bad, { LastActivity: 'z' }), /invalid project ID/, bad);
        store.remove('good');
    }
    assert.equal(fs.readFileSync(outside, 'utf8'), before);
    assert.equal(fs.existsSync(path.join(config.storageFolder, 'projects', '..json')), false);
    assert.deepEqual(store.list().entries, []);
    assert.ok(base);
});

test('kebab IDs are unaffected by validation', () => {
    const { store } = setup();
    store.write(sample('a-b-1'));
    assert.equal(store.has('a-b-1'), true);
    assert.equal(store.read('a-b-1')?.Id, 'a-b-1');
});

test('writeLocalState LastActivity: matches updateLastActivity bytes, no date touched', () => {
    const a = setup();
    a.manager.create('Act', []);
    const b = setup();
    b.store.write(a.manager.getById('act')!);
    a.manager.updateLastActivity('act', '2026-02-02T00:00:00.000Z');
    b.store.writeLocalState('act', { LastActivity: '2026-02-02T00:00:00.000Z' });
    assert.equal(fs.readFileSync(b.file('act'), 'utf8'), fs.readFileSync(a.file('act'), 'utf8'));
    assert.equal(b.store.readLocalState('act').LastActivity, '2026-02-02T00:00:00.000Z');
});

test('writeLocalState: unchanged LastActivity writes nothing (bytes and mtime)', () => {
    const { store, file } = setup();
    store.write(sample('one'));
    store.writeLocalState('one', { LastActivity: 'v1' });
    const old = new Date(2020, 0, 1);
    fs.utimesSync(file('one'), old, old);
    const bytes = fs.readFileSync(file('one'), 'utf8');
    store.writeLocalState('one', { LastActivity: 'v1' });
    store.writeLocalState('one', {});
    store.writeLocalState('one', { Notes: {} });
    assert.equal(fs.readFileSync(file('one'), 'utf8'), bytes);
    assert.equal(fs.statSync(file('one')).mtimeMs, old.getTime());
});

test('writeLocalState: unknown project is silent', () => {
    const { store, file } = setup();
    store.writeLocalState('ghost', { LastActivity: 'x' });
    assert.equal(fs.existsSync(file('ghost')), false);
});

test('writeLocalState Notes: set (empty string included), absent unchanged, null deletes one key', () => {
    const { store } = setup();
    store.write(sample('one'));
    store.writeLocalState('one', { Notes: { DEV: 'dev note', STABLE: '' } });
    assert.deepEqual(store.readLocalState('one').Notes, { DEV: 'dev note', STABLE: '' });
    assert.equal(store.read('one')!.Workspaces.STABLE.Notes, '');

    store.writeLocalState('one', { Notes: { DEV: 'changed' } });
    assert.deepEqual(store.readLocalState('one').Notes, { DEV: 'changed', STABLE: '' });

    store.writeLocalState('one', { Notes: { DEV: null } });
    const p = store.read('one')!;
    assert.equal('Notes' in p.Workspaces.DEV, false);
    assert.equal(p.Workspaces.STABLE.Notes, '');
    assert.equal(p.DateModified, '2026-01-01T00:00:00.000Z');
    assert.equal(p.Workspaces.DEV.DateModified, 'b');
});

test('writeLocalState Notes: re-key patch applies in one write', () => {
    const { store, file } = setup();
    store.write(sample('one'));
    store.writeLocalState('one', { Notes: { DEV: 'text' } });
    const spy = mock.method(realFs, 'writeFileSync');
    try {
        // Re-key onto STABLE (an existing workspace) in a single patch.
        store.writeLocalState('one', { Notes: { DEV: null, STABLE: 'text' } });
    } finally {
        spy.mock.restore();
    }
    const writes = spy.mock.calls.map((c) => String(c.arguments[0]));
    assert.deepEqual(writes, [file('one')]);
    assert.deepEqual(store.readLocalState('one').Notes, { STABLE: 'text' });
});

test('writeLocalState Notes: inherited / unknown workspace keys are ignored', () => {
    const { store, file } = setup();
    store.write(sample('one'));
    const bytes = fs.readFileSync(file('one'), 'utf8');
    store.writeLocalState('one', { Notes: { ['__proto__']: 'x', constructor: 'y', NOPE: 'z' } });
    assert.equal(fs.readFileSync(file('one'), 'utf8'), bytes);
});
