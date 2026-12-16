/**
 * Unit tests for components/copy-button.js — WP-011.
 *   node --test gui/public/js/components/copy-button.test.mjs
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;
globalThis.document = window.document;
globalThis.window = window;
globalThis.HTMLElement = window.HTMLElement;
globalThis.MouseEvent = window.MouseEvent;

const { createCopyButton, COPIED_TEXT, COPY_HINT_TEXT } = await import('./copy-button.js');

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setClipboard(value) {
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: value }, configurable: true, writable: true });
}

beforeEach(() => {
    document.body.innerHTML = '';
});

test('copies via navigator.clipboard.writeText and shows "Copied"', async () => {
    const written = [];
    setClipboard({ writeText: async (t) => { written.push(t); } });
    const messages = [];
    const { element, button, status } = createCopyButton('ssh -T git@example.com', { onStatus: (m) => messages.push(m) });
    document.body.appendChild(element);

    button.click();
    await tick();

    assert.deepEqual(written, ['ssh -T git@example.com']);
    assert.equal(status.textContent, COPIED_TEXT);
    assert.equal(status.textContent, 'Copied');
    assert.deepEqual(messages, ['Copied']);
});

test('without a clipboard API, selects the text and shows the keyboard hint', async () => {
    setClipboard(undefined);
    const { element, button, status } = createCopyButton('some text', { label: 'Copy command' });
    document.body.appendChild(element);

    button.click();
    await tick();

    const field = element.querySelector('input');
    assert.ok(field);
    assert.equal(field.value, 'some text');
    assert.equal(document.activeElement, field);
    assert.equal(field.selectionStart, 0);
    assert.equal(field.selectionEnd, 'some text'.length);
    assert.equal(status.textContent, COPY_HINT_TEXT);
    assert.equal(status.textContent, 'Press Ctrl+C / Cmd+C to copy');
});

test('falls back to the hint when the clipboard write is rejected', async () => {
    setClipboard({ writeText: async () => { throw new Error('denied'); } });
    const { element, button, status } = createCopyButton('x');
    document.body.appendChild(element);

    button.click();
    await tick();

    assert.equal(status.textContent, COPY_HINT_TEXT);
});

test('button carries the accessible label and the status has no aria-live', () => {
    setClipboard(undefined);
    const { button, status } = createCopyButton('x', { label: 'Copy ssh command' });
    assert.equal(button.getAttribute('aria-label'), 'Copy ssh command');
    assert.equal(status.hasAttribute('aria-live'), false);
});
