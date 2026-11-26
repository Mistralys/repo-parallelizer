/**
 * Unit tests for views/project-storage-section.js (WP-023).
 *
 * Run: node --test gui/public/js/views/project-storage-section.test.mjs
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

// ---------------------------------------------------------------------------
// jsdom setup — install globals before any module is imported
// ---------------------------------------------------------------------------

const dom = new JSDOM('<!DOCTYPE html><html><body><div id="toast-container"></div></body></html>', {
    url: 'http://localhost/',
});

const { window } = dom;

globalThis.document    = window.document;
globalThis.window      = window;
globalThis.location    = window.location;
globalThis.HTMLElement = window.HTMLElement;
globalThis.MouseEvent  = window.MouseEvent;
globalThis.CSS = window.CSS ?? { escape: (s) => s.replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, '\\$&') };

// ---------------------------------------------------------------------------
// Minimal fetch mock (required by api.js)
// ---------------------------------------------------------------------------

globalThis.fetch = async () => ({
    status: 200,
    ok: true,
    statusText: 'OK',
    headers: { get: () => 'application/json' },
    json: async () => ({}),
});

const { api } = await import('../api.js');
const { buildProjectStorageSection } = await import('./project-storage-section.js');

const DEFAULT_STORE = { storeId: 'default', kind: 'default', name: 'Default', status: 'ready' };
const TEAM = { storeId: 'team', kind: 'folder', name: 'Team', status: 'ready' };
const BROKEN = { storeId: 'broken', kind: 'folder', name: 'Broken', status: 'unavailable' };

test('hidden (null) when only the default store exists', () => {
    assert.equal(buildProjectStorageSection({ project: { id: 'p' }, stores: [DEFAULT_STORE] }), null);
    assert.equal(buildProjectStorageSection({ project: { id: 'p' }, stores: [] }), null);
});

test('shows the current store, ready move targets only, and the settings link', () => {
    const el = buildProjectStorageSection({ project: { id: 'p', storeId: '' }, stores: [DEFAULT_STORE, TEAM, BROKEN] });
    assert.ok(el.textContent.includes('Default'));
    const values = Array.from(el.querySelectorAll('option')).map((o) => o.value);
    assert.deepEqual(values, ['team']);
    assert.equal(el.querySelector('a').getAttribute('href'), '#/settings/storage');
});

test('Move calls api.projects.moveToStore then onMoved', async () => {
    const calls = [];
    api.projects.moveToStore = async (id, storeId) => { calls.push([id, storeId]); return {}; };
    let moved = 0;
    const el = buildProjectStorageSection({ project: { id: 'p', storeId: 'default' }, stores: [DEFAULT_STORE, TEAM], onMoved: () => { moved++; } });
    el.querySelector('.project-storage-move-btn').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(calls, [['p', 'team']]);
    assert.equal(moved, 1);
});

test('a failed move re-enables the button and does not call onMoved', async () => {
    api.projects.moveToStore = async () => { throw new Error('nope'); };
    let moved = 0;
    const el = buildProjectStorageSection({ project: { id: 'p' }, stores: [DEFAULT_STORE, TEAM], onMoved: () => { moved++; } });
    const btn = el.querySelector('.project-storage-move-btn');
    btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(moved, 0);
    assert.equal(btn.disabled, false);
});
