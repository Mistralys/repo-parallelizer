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

// ---------------------------------------------------------------------------
// WP-014: local ID validation and 409 handling (T-24)
// ---------------------------------------------------------------------------

function setResolution(id, action, localId) {
    const r = document.querySelector('tr[data-store-repository-id="' + id + '"]');
    const sel = r.querySelector('.store-resolution-action');
    sel.value = action; sel.dispatchEvent(new window.Event('change'));
    const input = r.querySelector('.store-resolution-local');
    input.value = localId; input.dispatchEvent(new window.Event('input'));
    return r;
}

test('an invalid local ID shows an inline error and disables Apply; a valid one re-enables it (T-24)', async () => {
    const p = showStoreMaterializeDialog({ store: { id: 's', name: 'S' } });
    await tick();
    assert.strictEqual(btn('Apply').disabled, false);

    const r = setResolution('cr', 'create-as', 'Bad ID!');
    const error = r.querySelector('.store-resolution-error');
    assert.strictEqual(error.hidden, false);
    assert.ok(error.textContent.length > 0);
    assert.strictEqual(btn('Apply').disabled, true);
    btn('Apply').click();
    await tick();
    assert.deepStrictEqual(applyCalls, []);

    setResolution('cr', 'create-as', 'good-id');
    assert.strictEqual(error.hidden, true);
    assert.strictEqual(btn('Apply').disabled, false);

    // An invalid value on a row left on its default action does not block Apply.
    setResolution('cr', '', 'Bad ID!');
    assert.strictEqual(btn('Apply').disabled, false);
    btn('Close').click();
    await p;
});

test('a 409 from the materialize apply or preview request shows the server message in the dialog (T-24)', async () => {
    const originalApply = api.stores.materializeApply;
    api.stores.materializeApply = async () => { throw new Error('Store "s" is unavailable.'); };
    const p = showStoreMaterializeDialog({ store: { id: 's', name: 'S' } });
    await tick();
    btn('Apply').click();
    await tick();
    const errorEl = document.querySelector('.modal .error-message:not(.store-resolution-error)');
    assert.strictEqual(errorEl.hidden, false);
    assert.strictEqual(errorEl.textContent, 'Store "s" is unavailable.');
    assert.strictEqual(btn('Apply').disabled, false);
    api.stores.materializeApply = originalApply;
    btn('Close').click();
    await p;

    const originalPreview = api.stores.materializePreview;
    api.stores.materializePreview = async () => { throw new Error('Store "s" is unavailable.'); };
    const p2 = showStoreMaterializeDialog({ store: { id: 's', name: 'S' } });
    await tick();
    const previewError = document.querySelector('.modal .error-message');
    assert.strictEqual(previewError.hidden, false);
    assert.strictEqual(previewError.textContent, 'Store "s" is unavailable.');
    assert.strictEqual(btn('Apply').disabled, true);
    api.stores.materializePreview = originalPreview;
    btn('Close').click();
    await p2;
});
