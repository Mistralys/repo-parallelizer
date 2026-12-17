/**
 * Unit tests for components/custom-file-save-as-template-dialog.js.
 *
 * Run individually with:
 *   node --test gui/public/js/components/custom-file-save-as-template-dialog.test.mjs
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body><button id="opener">More</button></body></html>', { url: 'http://localhost/' });
const { window } = dom;
globalThis.document = window.document;
globalThis.window = window;
globalThis.HTMLElement = window.HTMLElement;
globalThis.Event = window.Event;
globalThis.KeyboardEvent = window.KeyboardEvent;

const { showCustomFileSaveAsTemplateDialog } = await import('./custom-file-save-as-template-dialog.js');

const tick = () => new Promise((r) => setTimeout(r, 0));
const STORES = [
    { value: 'default', label: 'Default (this machine)' },
    { value: 'team', label: 'Team' },
];
const FILE = { label: 'Runner' };

beforeEach(() => {
    document.body.querySelectorAll('.modal-overlay').forEach((e) => e.remove());
});

function open(overrides = {}) {
    document.getElementById('opener').focus();
    const saves = [];
    const promise = showCustomFileSaveAsTemplateDialog({
        file: FILE, path: 'bin/run.sh', stores: STORES, defaultStoreId: 'default',
        save: async (storeId) => { saves.push(storeId); return { Label: 'Runner' }; },
        ...overrides,
    });
    return { promise, saves, q: (sel) => document.body.querySelector(sel) };
}

test('uses modal--form, shows label and path as read-only text, and offers the given stores', async () => {
    const { promise, q } = open();
    assert.ok(q('.modal.modal--form'));
    const text = q('.modal').textContent;
    assert.match(text, /File: Runner/);
    assert.match(text, /Path: bin\/run\.sh/);
    assert.equal(q('.modal input'), null, 'no editable inputs');
    const sel = q('select[name="store"]');
    assert.deepEqual([...sel.options].map((o) => o.textContent), ['Default (this machine)', 'Team']);
    assert.equal(sel.value, 'default');
    q('.modal-actions .btn-secondary').click();
    assert.equal(await promise, null);
});

test('save passes the chosen store, closes, resolves, and returns focus to the trigger', async () => {
    const { promise, saves, q } = open();
    const sel = q('select[name="store"]');
    sel.value = 'team';
    q('.modal-actions .btn-primary').click();
    const result = await promise;
    assert.deepEqual(saves, ['team']);
    assert.equal(result.storeId, 'team');
    assert.equal(result.storeLabel, 'Team');
    assert.deepEqual(result.template, { Label: 'Runner' });
    assert.equal(q('.modal-overlay'), null);
    assert.equal(document.activeElement, document.getElementById('opener'));
});

test('a server error stays inline and the dialog stays open', async () => {
    const { promise, q } = open({ save: async () => { throw new Error('Store is read-only.'); } });
    q('.modal-actions .btn-primary').click();
    await tick();
    const err = q('.form-error[role="alert"]');
    assert.equal(err.hidden, false);
    assert.equal(err.textContent, 'Store is read-only.');
    assert.ok(q('.modal-overlay'));
    assert.equal(q('.modal-actions .btn-primary').disabled, false);
    q('.modal-actions .btn-secondary').click();
    assert.equal(await promise, null);
});

test('no stores: the save button is disabled and a message is shown', async () => {
    const { promise, q } = open({ stores: [] });
    assert.equal(q('.modal-actions .btn-primary').disabled, true);
    assert.match(q('.form-error[role="alert"]').textContent, /No writable store/);
    q('.modal-actions .btn-secondary').click();
    assert.equal(await promise, null);
});
