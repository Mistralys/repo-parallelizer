/**
 * Unit tests for the Templates view (views/templates.js).
 *
 * Run individually with:
 *   node --test gui/public/js/views/templates.test.mjs
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM(
    '<!DOCTYPE html><html><body><div id="toast-container"></div><div id="app"></div></body></html>',
    { url: 'http://localhost/' },
);
const { window } = dom;
globalThis.document      = window.document;
globalThis.window        = window;
globalThis.location      = window.location;
globalThis.HTMLElement   = window.HTMLElement;
globalThis.KeyboardEvent = window.KeyboardEvent;
globalThis.MouseEvent    = window.MouseEvent;
globalThis.Event         = window.Event;
globalThis.CSS           = window.CSS ?? { escape: (s) => s };
globalThis.fetch = async () => ({ status: 200, ok: true, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => ({}) });

const { api } = await import('../api.js');
const { renderTemplates } = await import('./templates.js');

const container = document.getElementById('app');

let listResult;
let deleteCalls;
const tpl = (over) => ({
    Id: 't1', StoreId: 'default', StoreName: 'Default', Directory: 'scripts', FileName: 'a.sh',
    Label: 'Start', Description: '', ListInAgents: false, ...over,
});

beforeEach(() => {
    container.replaceChildren();
    document.body.querySelectorAll('.modal-overlay').forEach((n) => n.remove());
    deleteCalls = [];
    listResult = { templates: [], unavailableStores: [] };
    api.templates.list = async () => listResult;
    api.templates.get = async (_s, id) => tpl({ Id: id, Content: 'echo hi' });
    api.templates.delete = async (s, id) => { deleteCalls.push([s, id]); return {}; };
    api.stores.list = async () => [
        { storeId: 'default', name: 'Default', kind: 'default', status: 'ready', writable: true },
        { storeId: 'team', name: 'Team Store', kind: 'folder', status: 'ready', writable: true },
        { storeId: 'ro', name: 'Read only', kind: 'folder', status: 'ready', writable: false },
    ];
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
async function render() {
    const cleanup = renderTemplates(container, {});
    await tick();
    return cleanup;
}
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
const btn = (text, root = document) => [...root.querySelectorAll('button')].find((b) => b.textContent === text);

test('renderTemplates returns a synchronous cleanup function', () => {
    const cleanup = renderTemplates(container, {});
    assert.equal(typeof cleanup, 'function');
    cleanup();
});

test('empty state offers a New template button', async () => {
    await render();
    const empty = container.querySelector('.empty-state');
    assert.ok(empty);
    assert.ok(btn('New template', empty));
});

test('table has a Store column: default store and folder store labels', async () => {
    listResult = {
        templates: [tpl({}), tpl({ Id: 't2', StoreId: 'team', StoreName: 'Team Store' })],
        unavailableStores: [],
    };
    await render();
    const headers = [...container.querySelectorAll('th')].map((th) => th.textContent);
    assert.ok(headers.includes('Store'));
    const cells = [...container.querySelectorAll('tbody tr')].map((tr) => tr.children[2].textContent);
    assert.deepEqual(cells, ['Default (this machine)', 'Team Store']);
    assert.equal(container.querySelector('.empty-state'), null);
});

test('unavailable stores are named in a notice', async () => {
    listResult = { templates: [tpl({})], unavailableStores: [{ id: 'gone', name: 'Gone Store' }] };
    await render();
    const notice = container.querySelector('.templates-notice');
    assert.ok(notice);
    assert.match(notice.textContent, /Gone Store/);
});

test('label and path cells carry the wrapping class', async () => {
    listResult = { templates: [tpl({})], unavailableStores: [] };
    await render();
    const row = container.querySelector('tbody tr');
    assert.ok(row.children[0].classList.contains('wrap-anywhere'));
    assert.ok(row.children[1].classList.contains('wrap-anywhere'));
});

test('create form offers a store select with writable stores only', async () => {
    await render();
    click(btn('New template', container.querySelector('.empty-state')));
    await tick();
    const select = container.querySelector('select[name="storeId"]');
    assert.ok(select);
    assert.deepEqual([...select.options].map((o) => o.value), ['default', 'team']);
    assert.equal([...select.options][0].textContent, 'Default (this machine)');
    assert.match(container.querySelector('form h4').textContent, /New Template/);
});

test('edit form shows the store as read-only text and no select', async () => {
    listResult = { templates: [tpl({ StoreId: 'team', StoreName: 'Team Store' })], unavailableStores: [] };
    await render();
    click(btn('Edit', container.querySelector('tbody')));
    await tick();
    assert.ok(container.querySelector('form'));
    assert.equal(container.querySelector('select[name="storeId"]'), null);
    assert.match(container.querySelector('.template-store-readonly').textContent, /Team Store/);
    assert.equal(container.querySelector('textarea[name="content"]').value, 'echo hi');
});

test('delete happens only after confirmation', async () => {
    listResult = { templates: [tpl({})], unavailableStores: [] };
    await render();

    click(btn('Delete', container.querySelector('tbody')));
    await tick();
    assert.equal(deleteCalls.length, 0);
    click(btn('Cancel', document.body.querySelector('.modal-overlay')));
    await tick();
    assert.equal(deleteCalls.length, 0);

    click(btn('Delete', container.querySelector('tbody')));
    await tick();
    click(btn('Confirm', document.body.querySelector('.modal-overlay')));
    await tick();
    assert.deepEqual(deleteCalls, [['default', 't1']]);
});

test('a late list result after cleanup does not touch the DOM', async () => {
    let release;
    api.templates.list = () => new Promise((resolve) => { release = resolve; });
    const cleanup = renderTemplates(container, {});
    cleanup();
    release({ templates: [tpl({})], unavailableStores: [] });
    await tick();
    assert.equal(container.querySelector('table'), null);
});

test('template editor shows no "custom file" wording and sends lineEnding', async () => {
    await render();
    click(btn('New template', container.querySelector('.empty-state')));
    await tick();
    const form = container.querySelector('form');
    assert.doesNotMatch(form.querySelector('h4').textContent, /custom file/i);
    assert.ok(form.querySelector('select[name="lineEnding"]'));
});

test('template editor offers the Variables help but no Preview', async () => {
    await render();
    click(btn('New template', container.querySelector('.empty-state')));
    await tick();
    const form = container.querySelector('form');
    assert.equal(form.querySelector('details > summary').textContent, 'Variables');
    assert.equal([...form.querySelectorAll('button')].some((b) => b.textContent === 'Preview'), false);
    assert.equal(form.querySelector('select[name="previewWorkspace"]'), null);
});
