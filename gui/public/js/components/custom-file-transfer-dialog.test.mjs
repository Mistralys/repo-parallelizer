/**
 * Unit tests for components/custom-file-transfer-dialog.js.
 *
 * Run individually with:
 *   node --test gui/public/js/components/custom-file-transfer-dialog.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;
globalThis.document = window.document;
globalThis.window = window;
globalThis.HTMLElement = window.HTMLElement;
globalThis.Event = window.Event;
globalThis.KeyboardEvent = window.KeyboardEvent;

const { showCustomFileTransferDialog } = await import('./custom-file-transfer-dialog.js');

const tick = () => new Promise((r) => setTimeout(r, 0));
const FILE = { label: 'Run', directory: 'scripts', fileName: 'run.sh' };
const TARGETS = [
    { value: 'DEV', label: 'DEV', self: true },
    { value: 'TEST', label: 'TEST' },
];

function open(transfer) {
    const promise = showCustomFileTransferDialog({ file: FILE, targetLabel: 'Target workspace', targets: TARGETS, transfer });
    return { promise, q: (sel) => document.body.querySelector(sel) };
}

test('dialog: is a labelled modal; copy offers the own owner, move hides it', async () => {
    const { promise, q } = open(async () => {});
    assert.equal(q('.modal-overlay').getAttribute('role'), 'dialog');
    assert.equal(q('.modal-overlay').getAttribute('aria-modal'), 'true');
    const target = q('select[name="target"]');
    assert.deepEqual([...target.options].map((o) => o.value), ['DEV', 'TEST']);
    assert.match(target.options[0].textContent, /this one/);

    const mode = q('select[name="mode"]');
    mode.value = 'move';
    mode.dispatchEvent(new window.Event('change'));
    assert.deepEqual([...target.options].map((o) => o.value), ['TEST']);
    assert.equal(q('button[type="submit"]').textContent, 'Move');

    q('.modal-actions .btn-secondary').click();
    assert.equal(await promise, null);
    assert.equal(document.body.querySelector('.modal-overlay'), null);
});

test('dialog: submit passes mode, target and edited path; resolves with the mode', async () => {
    let received;
    const { promise, q } = open(async (t) => { received = t; });
    q('select[name="target"]').value = 'TEST';
    q('input[name="directory"]').value = 'bin';
    q('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    assert.equal(await promise, 'copy');
    assert.deepEqual(received, { mode: 'copy', targetId: 'TEST', directory: 'bin', fileName: 'run.sh' });
});

test('dialog: a rejected transfer shows the message in a role="alert" and stays open', async () => {
    const { promise, q } = open(async () => { throw new Error('Another custom file already uses the path "x".'); });
    q('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await tick();
    const alert = q('[role="alert"]');
    assert.equal(alert.hidden, false);
    assert.match(alert.textContent, /already uses the path/);
    assert.equal(q('button[type="submit"]').disabled, false);
    q('.modal-actions .btn-secondary').click();
    assert.equal(await promise, null);
});

test('dialog: move with no other target disables submit and says why', async () => {
    const promise = showCustomFileTransferDialog({
        file: FILE, targetLabel: 'Target workspace', targets: [{ value: 'DEV', label: 'DEV', self: true }], transfer: async () => {},
    });
    const mode = document.body.querySelector('select[name="mode"]');
    mode.value = 'move';
    mode.dispatchEvent(new window.Event('change'));
    assert.equal(document.body.querySelector('button[type="submit"]').disabled, true);
    assert.match(document.body.querySelector('[role="alert"]').textContent, /nothing to move/);
    document.body.querySelector('.modal-actions .btn-secondary').click();
    await promise;
});

test('dialog: the target defaults to the first owner that is not the file\'s own', async () => {
    const promise = showCustomFileTransferDialog({
        file: FILE, targetLabel: 'Target project',
        targets: [{ value: 'a', label: 'a', self: true }, { value: 'b', label: 'b' }], transfer: async () => {},
    });
    assert.equal(document.body.querySelector('select[name="target"]').value, 'b');
    document.body.querySelector('.modal-actions .btn-secondary').click();
    await promise;
});
