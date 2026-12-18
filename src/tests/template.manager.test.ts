import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import { TemplateManager, type TemplateManagerRegistry } from '../models/template/template.manager.js';
import type { FileTemplateInput } from '../models/template/file-template.js';
import type { CustomFile } from '../models/project/custom-file.js';
import { NotFoundError, StoreReadOnlyError, StoreUnavailableError } from '../errors.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-template-manager-test-');

function input(over: Partial<FileTemplateInput> = {}): FileTemplateInput {
    return {
        Directory: 'docs',
        FileName: 'NOTES.md',
        Label: 'Notes',
        Description: 'About notes.',
        Content: '# Notes\n',
        ListInAgents: true,
        ...over,
    };
}

interface Options {
    /** Skip creating the store root, so the store is unavailable. */
    skipRoot?: boolean;
    marker?: Record<string, unknown>;
}

function setup(options: Options = {}) {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const root = path.join(base, 'team-store');
    if (options.skipRoot !== true) {
        fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
        fs.writeFileSync(
            path.join(root, '.workspace', 'store.json'),
            JSON.stringify(options.marker ?? { Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 1 }),
        );
    }
    config.stores = [{ id: 'team', path: root }];
    const registry = new StoreRegistry(config, { repositories: new RepositoryManager(config) });
    return { registry, manager: new TemplateManager(registry), root };
}

test('list merges the templates of all available stores with store info and flags', () => {
    const { manager } = setup();
    const a = manager.create('default', input({ Label: 'A' }));
    const b = manager.create('team', input({ FileName: 'run.sh', Directory: '', Label: 'B' }));
    const c = manager.create('team', input({ FileName: 'settings.json', Directory: '.vscode', Label: 'C' }));

    const { templates, unavailableStores } = manager.list();
    assert.deepEqual(unavailableStores, []);
    assert.deepEqual(templates.map((t) => t.Id).sort(), [a.Id, b.Id, c.Id].sort());
    assert.deepEqual(templates.filter((t) => t.StoreId === 'default').map((t) => t.Id), [a.Id]);
    const byId = new Map(templates.map((t) => [t.Id, t]));
    assert.equal(byId.get(a.Id)?.StoreName, 'Default store');
    assert.equal(byId.get(b.Id)?.StoreName, 'Team');
    assert.equal(byId.get(b.Id)?.Executable, true);
    assert.equal(byId.get(b.Id)?.AutoExecuting, false);
    assert.equal(byId.get(c.Id)?.AutoExecuting, true);
    assert.equal(byId.get(a.Id)?.Executable, false);
});

test('list skips an unavailable store and names it; direct access throws StoreUnavailableError', () => {
    const { manager } = setup({ skipRoot: true });
    manager.create('default', input());
    const { templates, unavailableStores } = manager.list();
    assert.equal(templates.length, 1);
    assert.deepEqual(unavailableStores.map((s) => s.storeId), ['team']);

    assert.throws(() => manager.create('team', input()), StoreUnavailableError);
    assert.throws(() => manager.get({ storeId: 'team', templateId: 'x' }), StoreUnavailableError);
    assert.throws(
        () => manager.resolveForUse({ storeId: 'team', templateId: 'x' }, 'default'),
        StoreUnavailableError,
    );
    assert.throws(() => manager.get({ storeId: 'nope', templateId: 'x' }), NotFoundError);
});

test('create, get, update and remove persist to the chosen store and keep ID and store', () => {
    const { manager, registry } = setup();
    const created = manager.create('team', input());
    assert.equal(registry.getBackend('team')?.readTemplate(created.Id)?.Label, 'Notes');
    assert.equal(registry.getBackend('default')?.readTemplate(created.Id), undefined);

    const ref = { storeId: 'team', templateId: created.Id };
    assert.deepEqual(manager.get(ref), created);

    const updated = manager.update(ref, input({ Label: 'Changed', Content: 'new' }));
    assert.equal(updated.Id, created.Id);
    assert.equal(manager.get(ref).Label, 'Changed');
    assert.equal(manager.list().templates.length, 1);

    assert.deepEqual(manager.remove(ref).Id, created.Id);
    assert.throws(() => manager.get(ref), NotFoundError);
    assert.throws(() => manager.update(ref, input()), NotFoundError);
    assert.throws(() => manager.remove(ref), NotFoundError);
    assert.equal(typeof (manager as unknown as Record<string, unknown>)['move'], 'undefined');
});

test('invalid input is refused and a read-only store refuses writes', () => {
    const { manager } = setup();
    assert.throws(() => manager.create('default', input({ FileName: '' })));
    assert.equal(manager.list().templates.length, 0);

    const readOnly = setup({ marker: { Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 99 } });
    assert.throws(() => readOnly.manager.create('team', input()), StoreReadOnlyError);
});

test('createFromCustomFile saves the file fields as a template with a fresh ID', () => {
    const { manager } = setup();
    const file: CustomFile = { Id: 'file-1', DateModified: 'x', ...input() };
    const template = manager.createFromCustomFile('default', file);
    assert.notEqual(template.Id, 'file-1');
    assert.equal(template.Content, file.Content);
    assert.equal(template.FileName, file.FileName);
    assert.equal(manager.get({ storeId: 'default', templateId: template.Id }).Label, 'Notes');
});

// ---------------------------------------------------------------------------
// resolveForUse
// ---------------------------------------------------------------------------

test('resolveForUse reads the backend exactly once and uses template defaults', () => {
    const { manager, registry } = setup();
    const created = manager.create('team', input());
    const backend = registry.getBackend('team')!;
    let reads = 0;
    const original = backend.readTemplate.bind(backend);
    backend.readTemplate = (id: string) => { reads += 1; return original(id); };
    const fake: TemplateManagerRegistry = {
        listStores: () => registry.listStores(),
        getBackend: (id) => (id === 'team' ? backend : registry.getBackend(id)),
        runOwnWrite: (id, action) => registry.runOwnWrite(id, action),
    };

    const resolution = new TemplateManager(fake).resolveForUse({ storeId: 'team', templateId: created.Id }, 'team');
    assert.equal(reads, 1);
    assert.equal(resolution.directory, 'docs');
    assert.equal(resolution.fileName, 'NOTES.md');
    assert.equal(resolution.crossStore, false);
    assert.equal(resolution.template.Id, created.Id);
});

test('resolveForUse applies overrides and classifies the overridden path', () => {
    const { manager } = setup();
    const created = manager.create('team', input());
    const ref = { storeId: 'team', templateId: created.Id };

    const plain = manager.resolveForUse(ref, 'default');
    assert.equal(plain.crossStore, true);
    assert.equal(plain.executable, false);
    assert.equal(plain.autoExecuting, false);
    assert.equal(plain.riskAcknowledgementRequired, false);

    const script = manager.resolveForUse(ref, 'default', { directory: '', fileName: 'run.sh' });
    assert.equal(script.directory, '');
    assert.equal(script.fileName, 'run.sh');
    assert.equal(script.executable, true);
    assert.equal(script.riskAcknowledgementRequired, true);

    const config = manager.resolveForUse(ref, 'default', { directory: '.vscode', fileName: 'settings.json' });
    assert.equal(config.autoExecuting, true);
    assert.equal(config.riskAcknowledgementRequired, true);

    assert.throws(() => manager.resolveForUse(ref, 'default', { directory: '../evil' }));
});

test('riskAcknowledgementRequired is never set for a default-store template', () => {
    const { manager } = setup();
    const created = manager.create('default', input({ FileName: 'run.sh', Directory: '', Content: '#!/bin/sh\n' }));
    const resolution = manager.resolveForUse({ storeId: 'default', templateId: created.Id }, 'team');
    assert.equal(resolution.executable, true);
    assert.equal(resolution.crossStore, true);
    assert.equal(resolution.riskAcknowledgementRequired, false);
});

test('resolveForUse propagates a policy rejection unchanged and reads nothing', () => {
    const { registry } = setup();
    const strict = new TemplateManager(registry, 'same-store');
    const created = strict.create('team', input());
    assert.throws(
        () => strict.resolveForUse({ storeId: 'team', templateId: created.Id }, 'default'),
        (err: Error) => err.constructor === Error && /only usable inside their own store/.test(err.message),
    );
    assert.equal(strict.resolveForUse({ storeId: 'team', templateId: created.Id }, 'team').crossStore, false);
    assert.throws(
        () => strict.resolveForUse({ storeId: 'team', templateId: 'missing' }, 'team'),
        NotFoundError,
    );
});

// ---------------------------------------------------------------------------
// Own-write protocol: a user's own template edit never flags the store as changed
// ---------------------------------------------------------------------------

test('own template create, update and delete leave contentChangedSinceReview false; a foreign edit sets it', () => {
    const { manager, registry, root } = setup();
    registry.acknowledge('team');
    const changed = () => registry.listStores().find((st) => st.storeId === 'team')!.contentChangedSinceReview;
    assert.equal(changed(), false);

    const created = manager.create('team', input());
    assert.equal(changed(), false);
    manager.update({ storeId: 'team', templateId: created.Id }, input({ Label: 'Changed', Content: 'new\n' }));
    assert.equal(changed(), false);
    const second = manager.createFromCustomFile('team', {
        Id: 'f1', Directory: '', FileName: 'x.txt', Label: 'X', Description: '', Content: 'x', ListInAgents: false, DateModified: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(changed(), false);
    manager.remove({ storeId: 'team', templateId: created.Id });
    manager.remove({ storeId: 'team', templateId: second.Id });
    assert.equal(changed(), false);

    // Foreign edit: a template file changed behind Paralizer's back.
    const kept = manager.create('team', input({ Label: 'Kept' }));
    assert.equal(changed(), false);
    fs.writeFileSync(path.join(root, '.workspace', 'templates', kept.Id, 'content', 'NOTES.md'), 'tampered\n');
    assert.equal(changed(), true);
});
