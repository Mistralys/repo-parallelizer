/**
 * Unit tests for components/tabs.js — roles, relations, roving tabindex,
 * keyboard navigation and the selection callback.
 *
 * Run individually with:
 *   node --test gui/public/js/components/tabs.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;
globalThis.document = window.document;
globalThis.window = window;
globalThis.HTMLElement = window.HTMLElement;
globalThis.KeyboardEvent = window.KeyboardEvent;

const { buildTabs } = await import('./tabs.js');

const TABS = [{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }, { id: 'c', label: 'Gamma' }];

function mount(options = {}) {
    document.body.replaceChildren();
    const handle = buildTabs({ tabs: TABS, idPrefix: 'demo', ariaLabel: 'Demo sections', ...options });
    document.body.appendChild(handle.nav);
    for (const t of TABS) document.body.appendChild(handle.panels[t.id]);
    return handle;
}

const buttons = (h) => [...h.nav.querySelectorAll('[role="tab"]')];
const key = (el, k) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

test('roles and relations: tablist name, aria-controls on tabs, aria-labelledby on panels', () => {
    const h = mount();
    assert.equal(h.nav.getAttribute('role'), 'tablist');
    assert.equal(h.nav.getAttribute('aria-label'), 'Demo sections');
    for (const [i, t] of TABS.entries()) {
        const btn = buttons(h)[i];
        const panel = h.panels[t.id];
        assert.equal(btn.getAttribute('aria-controls'), panel.id);
        assert.equal(panel.getAttribute('aria-labelledby'), btn.id);
        assert.equal(panel.getAttribute('role'), 'tabpanel');
    }
});

test('the first tab is active by default, an unknown activeId falls back to it', () => {
    for (const activeId of [undefined, 'nope']) {
        const h = mount({ activeId });
        assert.deepEqual(buttons(h).map((b) => b.getAttribute('aria-selected')), ['true', 'false', 'false']);
        assert.ok(h.panels.a.classList.contains('active'));
        assert.ok(!h.panels.b.classList.contains('active'));
    }
});

test('activeId selects that tab; only the active tab is in the Tab order', () => {
    const h = mount({ activeId: 'b' });
    assert.deepEqual(buttons(h).map((b) => b.tabIndex), [-1, 0, -1]);
    assert.ok(h.panels.b.classList.contains('active'));
});

test('clicking a tab switches panel, state and tabindex, and reports the id', () => {
    const picked = [];
    const h = mount({ onSelect: (id) => picked.push(id) });
    buttons(h)[2].click();
    assert.deepEqual(picked, ['c']);
    assert.ok(h.panels.c.classList.contains('active') && !h.panels.a.classList.contains('active'));
    assert.deepEqual(buttons(h).map((b) => b.tabIndex), [-1, -1, 0]);
});

test('arrow keys move and activate with wrap-around; focus follows', () => {
    const picked = [];
    const h = mount({ onSelect: (id) => picked.push(id) });
    key(buttons(h)[0], 'ArrowLeft');
    assert.equal(document.activeElement, buttons(h)[2]);
    key(buttons(h)[2], 'ArrowRight');
    assert.equal(document.activeElement, buttons(h)[0]);
    key(buttons(h)[0], 'ArrowRight');
    assert.deepEqual(picked, ['c', 'a', 'b']);
    assert.ok(h.panels.b.classList.contains('active'));
});

test('Home and End jump to the first and last tab; other keys are ignored', () => {
    const picked = [];
    const h = mount({ activeId: 'b', onSelect: (id) => picked.push(id) });
    key(buttons(h)[1], 'End');
    key(buttons(h)[2], 'Home');
    key(buttons(h)[0], 'x');
    assert.deepEqual(picked, ['c', 'a']);
});

test('select() switches programmatically without calling onSelect or moving focus', () => {
    const picked = [];
    const h = mount({ onSelect: (id) => picked.push(id) });
    h.select('c');
    assert.deepEqual(picked, []);
    assert.ok(h.panels.c.classList.contains('active'));
    assert.notEqual(document.activeElement, buttons(h)[2]);
});

test('hidden panels stay in the DOM with their content', () => {
    const h = mount();
    h.panels.b.appendChild(document.createElement('textarea')).value = 'draft';
    buttons(h)[2].click();
    assert.equal(h.panels.b.querySelector('textarea').value, 'draft');
    assert.ok(h.panels.b.isConnected);
});
