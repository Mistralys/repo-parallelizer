/**
 * Unit tests for components/clone-results-table.js — WP-011.
 *   node --test gui/public/js/components/clone-results-table.test.mjs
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
globalThis.fetch = async () => ({ status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => ({}) });

const { api } = await import('../api.js');
const { renderCloneResults, summariseCloneResults } = await import('./clone-results-table.js');

const tick = async () => { for (let i = 0; i < 3; i += 1) await new Promise((r) => setTimeout(r, 0)); };

const MAIN = { kind: 'main' };
const WS = { kind: 'workspace', projectId: 'proj', workspaceId: 'DEV' };

function res(target, outcome, extra = {}) {
    return { target, location: 'x', outcome, oldUrl: null, newUrl: null, ...extra };
}

let repointCalls;
let repointImpl;

beforeEach(() => {
    document.body.innerHTML = '';
    repointCalls = [];
    repointImpl = async () => res(WS, 'updated');
    api.repositories.repoint = async (id, opts) => { repointCalls.push({ id, opts }); return repointImpl(id, opts); };
});

test('renders one row per result with location, plain-text status and summary', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const results = [
        res(MAIN, 'updated'), res(WS, 'updated'), res({ ...WS, workspaceId: 'STABLE' }, 'updated'),
        res({ ...WS, workspaceId: 'X' }, 'failed', { error: 'boom' }),
    ];
    const table = renderCloneResults({ repositoryId: 'r', results, container });

    const rows = table.element.querySelectorAll('tbody tr');
    assert.equal(rows.length, 4);
    assert.equal(rows[0].cells[0].textContent, 'Main folder');
    assert.equal(rows[1].cells[0].textContent, 'proj / DEV');
    assert.equal(rows[0].cells[1].textContent, 'Updated');
    assert.equal(rows[3].cells[1].textContent, 'Failed: boom');
    assert.equal(table.element.querySelector('.clone-results-summary').textContent, '3 of 4 clones updated, 1 failed');
    assert.equal(table.element.querySelectorAll('[aria-live]').length, 0);
    assert.ok(container.contains(table.element));
});

test('summary mentions unchanged clones', () => {
    assert.equal(summariseCloneResults([res(MAIN, 'updated'), res(WS, 'unchanged')]), '1 of 2 clones updated, 1 unchanged');
});

test('Retry posts repoint with the row target, is disabled while pending, then replaces the row status', async () => {
    let release;
    repointImpl = () => new Promise((resolve) => { release = () => resolve(res(WS, 'updated')); });
    const announced = [];
    const table = renderCloneResults({
        repositoryId: 'r', results: [res(WS, 'failed', { error: 'nope' })], announce: (m) => announced.push(m),
    });
    document.body.appendChild(table.element);

    const btn = table.element.querySelector('button');
    assert.equal(btn.getAttribute('aria-label'), 'Retry proj / DEV');
    btn.click();

    assert.deepEqual(repointCalls, [{ id: 'r', opts: { target: WS } }]);
    assert.equal(btn.disabled, true);
    assert.equal(btn.textContent, 'Updating…');

    release();
    await tick();

    assert.equal(table.element.querySelector('button'), null);
    assert.equal(table.element.querySelector('tbody tr').cells[1].textContent, 'Updated');
    assert.deepEqual(announced, ['proj / DEV: Updated']);
});

test('a failing retry goes to alert, not announce', async () => {
    repointImpl = async () => res(WS, 'failed', { error: 'still broken' });
    const announced = [];
    const alerts = [];
    const table = renderCloneResults({
        repositoryId: 'r', results: [res(WS, 'failed', { error: 'nope' })],
        announce: (m) => announced.push(m), alert: (m) => alerts.push(m),
    });
    document.body.appendChild(table.element);

    table.element.querySelector('button').click();
    await tick();

    assert.deepEqual(announced, []);
    assert.deepEqual(alerts, ['proj / DEV: Failed: still broken']);
    assert.ok(table.element.querySelector('button'));
});

test('a rejected retry request is reported through alert', async () => {
    repointImpl = async () => { throw new Error('network down'); };
    const alerts = [];
    const table = renderCloneResults({ repositoryId: 'r', results: [res(WS, 'failed', { error: 'x' })], alert: (m) => alerts.push(m) });
    document.body.appendChild(table.element);

    table.element.querySelector('button').click();
    await tick();

    assert.equal(alerts.length, 1);
    assert.match(alerts[0], /network down/);
});

test('update(results) re-renders', () => {
    const table = renderCloneResults({ repositoryId: 'r', results: [res(WS, 'failed', { error: 'e' })] });
    table.update([res(WS, 'updated'), res(MAIN, 'updated')]);
    assert.equal(table.element.querySelectorAll('tbody tr').length, 2);
    assert.equal(table.element.querySelector('button'), null);
    assert.equal(table.element.querySelector('.clone-results-summary').textContent, '2 of 2 clones updated');
});
