/**
 * Unit tests for views/settings-storage.js (WP-022).
 *
 * AC: store table (default row read-only; Id, Name, Description, path, status),
 * conflicts/problems list, content-changed banner with "Mark reviewed",
 * per-store actions call the API, disconnect confirm shows the notice,
 * alias table renders/adds/changes/removes and flags dangling aliases.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body><div id="toast-container"></div></body></html>', { url: 'http://localhost/' });
const { window } = dom;
globalThis.document      = window.document;
globalThis.window        = window;
globalThis.location      = window.location;
globalThis.history       = window.history;
globalThis.HTMLElement   = window.HTMLElement;
globalThis.KeyboardEvent = window.KeyboardEvent;
globalThis.MouseEvent    = window.MouseEvent;
globalThis.Event         = window.Event;
globalThis.CSS           = window.CSS ?? { escape: (s) => s.replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, '\\$&') };
globalThis.fetch = async () => ({ status: 200, ok: true, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => ({}) });

const { api } = await import('../api.js');
const { buildStorageTab } = await import('./settings-storage.js');
const { STORE_DISCONNECT_NOTICE } = await import('../components/store-trust-warning.js');

const DEFAULT = { storeId: 'default', kind: 'default', name: 'Default', description: 'Built-in', rootPath: '/storage', status: 'ready', writable: true, problems: [], conflicts: 0, danglingAliases: 0, contentChangedSinceReview: false };
const FOLDER = { storeId: 'team-a', kind: 'folder', name: 'Team A', description: 'Shared', rootPath: '/stores/a', status: 'ready', writable: true, problems: [{ code: 'invalid-project', projectId: 'px', message: 'bad file' }], conflicts: 2, danglingAliases: 1, contentChangedSinceReview: true };

let stores; let calls; let aliases;
api.stores.list = async () => stores.map((s) => ({ ...s }));
for (const m of ['refresh', 'acknowledge', 'disconnect', 'regenerate']) {
    api.stores[m] = async (id) => { calls.push([m, id]); if (m === 'disconnect') stores = stores.filter((s) => s.storeId !== id); return m === 'regenerate' ? { projects: [] } : {}; };
}
api.stores.aliases = {
    list: async () => aliases.map((a) => ({ ...a })),
    set: async (s, src, local) => { calls.push(['alias-set', s, src, local]); aliases = aliases.filter((a) => a.storeRepositoryId !== src).concat([{ storeRepositoryId: src, localRepositoryId: local, dangling: false }]); },
    remove: async (s, src) => { calls.push(['alias-remove', s, src]); aliases = aliases.filter((a) => a.storeRepositoryId !== src); },
};
api.repositories = { list: async () => [{ Id: 'r1', Name: 'R1', Url: 'u' }, { Id: 'r2', Name: 'R2', Url: 'u2' }] };

let tab;
beforeEach(() => {
    stores = [{ ...DEFAULT }, { ...FOLDER }];
    aliases = [{ storeRepositoryId: 'sr1', localRepositoryId: 'r1', dangling: false }, { storeRepositoryId: 'sr2', localRepositoryId: 'gone', dangling: true }];
    calls = [];
    document.body.innerHTML = '<div id="toast-container"></div>';
    tab = buildStorageTab();
    document.body.appendChild(tab.element);
});
const tick = () => new Promise((r) => setTimeout(r, 0));
const row = (id) => document.querySelector('.storage-table tbody tr[data-store-id="' + id + '"]');
const rowBtn = (id, cls) => row(id).querySelector(cls);

test('lists the default store read-only and the folder store with its actions', async () => {
    await tick();
    const heads = [...document.querySelectorAll('.storage-table thead th')].map((t) => t.textContent);
    assert.deepStrictEqual(heads, ['Id', 'Name', 'Description', 'Path', 'Status', 'Actions']);
    const def = row('default');
    assert.ok(def.querySelector('.store-status-badge'));
    assert.strictEqual(def.querySelectorAll('button').length, 0);
    const folder = row('team-a');
    assert.ok(folder.textContent.includes('/stores/a'));
    const labels = [...folder.querySelectorAll('button')].map((b) => b.textContent);
    assert.deepStrictEqual(labels, ['Edit', 'Refresh', 'Materialize', 'Regenerate', 'Aliases', 'Disconnect']);
    assert.ok(document.querySelector('.storage-create-btn') && document.querySelector('.storage-connect-btn'));
});

test('shows conflicts/problems list and the content-changed banner', async () => {
    await tick();
    const problems = document.querySelector('.store-problems').textContent;
    assert.ok(problems.includes('2 project ID(s) in conflict'));
    assert.ok(problems.includes('bad file'));
    assert.ok(problems.includes('1 repository alias'));
    const banner = document.querySelector('.store-banner--changed');
    assert.ok(banner.textContent.includes('Team A'));
    stores[1].contentChangedSinceReview = false;
    banner.querySelector('button').click();
    await tick();
    assert.deepStrictEqual(calls, [['acknowledge', 'team-a']]);
    assert.strictEqual(document.querySelector('.store-banner'), null);
});

test('Refresh and Regenerate call the API', async () => {
    await tick();
    rowBtn('team-a', '.store-refresh-btn').click(); await tick();
    rowBtn('team-a', '.store-regenerate-btn').click(); await tick();
    assert.deepStrictEqual(calls, [['refresh', 'team-a'], ['regenerate', 'team-a']]);
});

test('Disconnect confirm shows the notice; confirming removes the row', async () => {
    await tick();
    rowBtn('team-a', '.store-disconnect-btn').click();
    await tick();
    assert.ok(document.querySelector('.modal-body').textContent === STORE_DISCONNECT_NOTICE);
    [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Confirm').click();
    await tick(); await tick();
    assert.deepStrictEqual(calls, [['disconnect', 'team-a']]);
    assert.strictEqual(row('team-a'), null);
});

test('cancelling the disconnect confirm leaves the store', async () => {
    await tick();
    rowBtn('team-a', '.store-disconnect-btn').click();
    await tick();
    [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Cancel').click();
    await tick(); await tick();
    assert.deepStrictEqual(calls, []);
    assert.ok(row('team-a'));
});

test('alias table renders, flags dangling, adds, changes and removes aliases', async () => {
    await tick();
    rowBtn('team-a', '.store-aliases-btn').click();
    await tick(); await tick();
    const rows = document.querySelectorAll('.store-alias-table tbody tr');
    assert.strictEqual(rows.length, 2);
    assert.ok(document.querySelector('tr[data-store-repository-id="sr2"] .store-status-badge--dangling'));
    assert.strictEqual(document.querySelector('tr[data-store-repository-id="sr1"] .store-status-badge--dangling'), null);

    // change
    const sel = document.querySelector('tr[data-store-repository-id="sr1"] select');
    sel.value = 'r2';
    document.querySelector('tr[data-store-repository-id="sr1"] .alias-change-btn').click();
    await tick(); await tick();
    // add
    const form = document.querySelector('.store-alias-add');
    form.querySelector('[name="storeRepositoryId"]').value = 'sr3';
    form.querySelector('[name="localId"]').value = 'r1';
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick(); await tick();
    // remove
    document.querySelector('tr[data-store-repository-id="sr2"] .alias-remove-btn').click();
    await tick(); await tick();
    assert.deepStrictEqual(calls.filter((c) => c[0].startsWith('alias')), [
        ['alias-set', 'team-a', 'sr1', 'r2'],
        ['alias-set', 'team-a', 'sr3', 'r1'],
        ['alias-remove', 'team-a', 'sr2'],
    ]);
    assert.strictEqual(document.querySelectorAll('.store-alias-table tbody tr').length, 2);
});

test('cleanup stops a pending load from rendering', async () => {
    const fresh = buildStorageTab();
    fresh.cleanup();
    await tick();
    assert.strictEqual(fresh.element.querySelector('.storage-table'), null);
});

// ---------------------------------------------------------------------------
// WP-014: busy state, alias form drafts, 409 on Regenerate (T-25)
// ---------------------------------------------------------------------------

test('the Materialize button is disabled while the dialog opens (T-25)', async () => {
    await tick();
    const original = api.stores.materializePreview;
    api.stores.materializePreview = async () => ({ storeId: 'team-a', projects: [], warnings: [], help: '' });
    const b = rowBtn('team-a', '.store-materialize-btn');
    b.click();
    assert.strictEqual(b.disabled, true);
    await tick();
    assert.ok(document.querySelector('.modal-overlay'));
    [...document.querySelectorAll('.modal button')].find((x) => x.textContent === 'Close').click();
    await tick(); await tick();
    api.stores.materializePreview = original;
});

test('the alias add form keeps typed values after a rejected add and clears them after a successful add (T-25)', async () => {
    await tick();
    rowBtn('team-a', '.store-aliases-btn').click();
    await tick(); await tick();
    const originalSet = api.stores.aliases.set;
    const type = (source, local) => {
        const form = document.querySelector('.store-alias-add');
        const src = form.querySelector('[name="storeRepositoryId"]');
        src.value = source; src.dispatchEvent(new window.Event('input'));
        const sel = form.querySelector('[name="localId"]');
        sel.value = local; sel.dispatchEvent(new window.Event('change'));
        return form;
    };

    api.stores.aliases.set = async () => { throw new Error('Alias rejected.'); };
    let form = type('sr9', 'r2');
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick(); await tick();
    assert.strictEqual(document.querySelector('.store-alias-panel .error-message').textContent, 'Alias rejected.');
    form = document.querySelector('.store-alias-add');
    assert.strictEqual(form.querySelector('[name="storeRepositoryId"]').value, 'sr9');
    assert.strictEqual(form.querySelector('[name="localId"]').value, 'r2');

    api.stores.aliases.set = originalSet;
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick(); await tick(); await tick();
    form = document.querySelector('.store-alias-add');
    assert.strictEqual(form.querySelector('[name="storeRepositoryId"]').value, '');
    assert.strictEqual(form.querySelector('[name="localId"]').value, 'r1');
});

test('a 409 from Regenerate reaches the user as an error toast (T-25)', async () => {
    await tick();
    const original = api.stores.regenerate;
    api.stores.regenerate = async () => { throw new Error('Store "team-a" is unavailable.'); };
    rowBtn('team-a', '.store-regenerate-btn').click();
    await tick(); await tick();
    const toast = document.querySelector('#toast-container').textContent;
    assert.ok(toast.includes('Store "team-a" is unavailable.'), toast);
    api.stores.regenerate = original;
});
