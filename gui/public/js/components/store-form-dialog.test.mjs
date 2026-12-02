/**
 * Unit tests for components/store-form-dialog.js (WP-022).
 *
 * AC: ID, Name and Description fields; trimmed description is sent; server
 * validation message is shown; duplicate names are not blocked client-side.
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
const { showStoreFormDialog } = await import('./store-form-dialog.js');

let createCalls = [];
let updateCalls = [];
let createImpl;

api.stores.create = async (d) => { createCalls.push(d); return createImpl(d); };
api.stores.update = async (id, d) => { updateCalls.push({ id, ...d }); return { storeId: id }; };

beforeEach(() => {
    createCalls = []; updateCalls = [];
    createImpl = async (d) => ({ storeId: d.id });
    document.body.querySelectorAll('.modal-overlay').forEach((e) => e.remove());
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const set = (name, v) => { document.querySelector('[name="' + name + '"]').value = v; };
const submit = async () => {
    document.querySelector('.modal form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
};

test('create mode has path, ID, Name and Description fields and sends the trimmed description', async () => {
    const p = showStoreFormDialog({ mode: 'create' });
    for (const n of ['path', 'id', 'name', 'description']) assert.ok(document.querySelector('[name="' + n + '"]'), n);
    set('path', ' /tmp/s '); set('id', 'team-a'); set('name', 'Team A'); set('description', '  Shared  ');
    await submit();
    assert.deepStrictEqual(createCalls, [{ path: '/tmp/s', id: 'team-a', name: 'Team A', description: 'Shared' }]);
    assert.deepStrictEqual(await p, { storeId: 'team-a' });
    assert.strictEqual(document.querySelector('.modal-overlay'), null);
});

test('create omits an empty description and does not block duplicate names', async () => {
    const p = showStoreFormDialog({ mode: 'create' });
    set('path', '/tmp/s'); set('id', 'b'); set('name', 'Same Name'); set('description', '   ');
    await submit();
    assert.strictEqual('description' in createCalls[0], false);
    await p;
});

test('server validation message is shown and the dialog stays open', async () => {
    createImpl = async () => { throw new Error('Store ID "x" is reserved.'); };
    const p = showStoreFormDialog({ mode: 'create' });
    set('path', '/tmp/s'); set('id', 'x'); set('name', 'N');
    await submit();
    const err = document.querySelector('.modal .error-message');
    assert.strictEqual(err.hidden, false);
    assert.strictEqual(err.textContent, 'Store ID "x" is reserved.');
    assert.ok(document.querySelector('.modal-overlay'));
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    await assert.rejects(p, /User cancelled/);
});

test('edit mode disables the ID, sends name and trimmed description (empty clears)', async () => {
    const p = showStoreFormDialog({ mode: 'edit', store: { id: 'team-a', name: 'Old', description: 'D' } });
    assert.strictEqual(document.querySelector('[name="id"]').disabled, true);
    assert.strictEqual(document.querySelector('[name="path"]'), null);
    set('name', ' New '); set('description', ' ');
    await submit();
    assert.deepStrictEqual(updateCalls, [{ id: 'team-a', name: 'New', description: '' }]);
    assert.strictEqual('path' in updateCalls[0], false);
    assert.strictEqual('trustAcknowledged' in updateCalls[0], false);
    await p;
});

test('required fields block submit', async () => {
    const p = showStoreFormDialog({ mode: 'create' });
    await submit();
    assert.strictEqual(createCalls.length, 0);
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    await assert.rejects(p, /User cancelled/);
});

test('create mode blocks a non-kebab-case ID with an inline message and submits team-a', async () => {
    const p = showStoreFormDialog({ mode: 'create' });
    set('path', '/tmp/s'); set('id', 'Team_A'); set('name', 'Team A');
    await submit();
    assert.deepStrictEqual(createCalls, []);
    const msg = document.querySelector('[name="id"]').closest('.form-group').querySelector('.field-error');
    assert.strictEqual(msg.hidden, false);
    assert.ok(msg.textContent.length > 0);
    set('id', 'team-a');
    await submit();
    assert.strictEqual(createCalls.length, 1);
    assert.strictEqual(createCalls[0].id, 'team-a');
    await p;
});
