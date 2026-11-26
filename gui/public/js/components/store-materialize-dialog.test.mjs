/**
 * Unit tests for components/store-materialize-dialog.js (WP-022).
 *
 * AC: shows the six outcomes, explains blocked rows, prefills resolution
 * controls with the suggestion and sends the chosen resolutions on apply.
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
const { showStoreMaterializeDialog, MATERIALIZE_STATUS_TEXT } = await import('./store-materialize-dialog.js');

const ref = (id) => ({ Id: id, Name: id, Url: 'https://example.com/' + id + '.git' });
const row = (id, status, extra = {}) => ({
    storeRepositoryId: id, reference: ref(id), status, allowedActions: [], suggestions: [], ...extra,
});
const PREVIEW = {
    storeId: 's', warnings: [{ storeRepositoryId: 'al', code: 'alias-url-differs', message: 'URL differs' }], help: 'SCP vs https help',
    projects: [{ projectId: 'p1', rows: [
        row('m', 'match', { localId: 'm' }),
        row('al', 'aliased', { localId: 'x', urlDiffers: true }),
        row('cr', 'create', { allowedActions: ['alias', 'create-as'] }),
        row('bid', 'blocked-id-conflict', { allowedActions: ['alias', 'create-as'], suggestions: [{ action: 'create-as', localId: 'bid-2' }] }),
        row('burl', 'blocked-url-conflict', { allowedActions: ['alias', 'create-as'], suggestions: [{ action: 'alias', localId: 'other' }] }),
        row('un', 'unresolvable', { allowedActions: ['alias'] }),
    ] }],
};

let applyCalls = [];
api.stores.materializePreview = async () => PREVIEW;
api.stores.materializeApply = async (id, res) => {
    applyCalls.push([id, res]);
    return { storeId: id, rows: [{ storeRepositoryId: 'bid', status: 'blocked-id-conflict', outcome: 'created-as', localId: 'bid-2' }], notSetUp: [{ projectId: 'p1', workspaceId: 'AB', missingRepositoryIds: ['bid'] }] };
};

beforeEach(() => {
    applyCalls = [];
    document.body.querySelectorAll('.modal-overlay').forEach((e) => e.remove());
});
const tick = () => new Promise((r) => setTimeout(r, 0));
const btn = (text) => [...document.querySelectorAll('.modal button')].find((b) => b.textContent === text);

test('renders all six statuses with explanations and prefilled resolution controls', async () => {
    const p = showStoreMaterializeDialog({ store: { id: 's', name: 'S' } });
    await tick();
    const statuses = [...document.querySelectorAll('tr[data-status]')].map((r) => r.dataset.status);
    assert.deepStrictEqual(statuses, ['match', 'aliased', 'create', 'blocked-id-conflict', 'blocked-url-conflict', 'unresolvable']);
    for (const s of statuses) {
        assert.ok(document.querySelector('tr[data-status="' + s + '"]').textContent.includes(MATERIALIZE_STATUS_TEXT[s]), s);
    }
    assert.ok(document.querySelector('.modal').textContent.includes('SCP vs https help'));
    assert.ok(document.querySelector('.modal').textContent.includes('URL differs'));

    const bid = document.querySelector('tr[data-store-repository-id="bid"]');
    assert.strictEqual(bid.querySelector('.store-resolution-action').value, 'create-as');
    assert.strictEqual(bid.querySelector('.store-resolution-local').value, 'bid-2');
    const burl = document.querySelector('tr[data-store-repository-id="burl"]');
    assert.strictEqual(burl.querySelector('.store-resolution-action').value, 'alias');
    assert.strictEqual(burl.querySelector('.store-resolution-local').value, 'other');
    const cr = document.querySelector('tr[data-store-repository-id="cr"]');
    assert.strictEqual(cr.querySelector('.store-resolution-action').value, '');
    assert.strictEqual(document.querySelector('tr[data-store-repository-id="m"] .store-resolution'), null);

    btn('Close').click();
    assert.strictEqual(await p, null);
});

test('apply sends the chosen resolutions only and shows the result', async () => {
    const p = showStoreMaterializeDialog({ store: { id: 's', name: 'S' } });
    await tick();
    // Override the create row, leave the unresolvable row unresolved.
    const cr = document.querySelector('tr[data-store-repository-id="cr"]');
    const sel = cr.querySelector('.store-resolution-action');
    sel.value = 'create-as'; sel.dispatchEvent(new window.Event('change'));
    cr.querySelector('.store-resolution-local').value = ' cr-local ';
    btn('Apply').click();
    await tick();
    assert.deepStrictEqual(applyCalls, [['s', [
        { storeRepositoryId: 'cr', action: 'create-as', localId: 'cr-local' },
        { storeRepositoryId: 'bid', action: 'create-as', localId: 'bid-2' },
        { storeRepositoryId: 'burl', action: 'alias', localId: 'other' },
    ]]]);
    assert.ok(document.querySelector('.store-materialize-result'));
    assert.ok(document.querySelector('.store-materialize-notsetup').textContent.includes('p1/AB'));
    btn('Close').click();
    const result = await p;
    assert.strictEqual(result.storeId, 's');
});
