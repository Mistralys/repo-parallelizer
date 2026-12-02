/**
 * Unit tests for the tab layout of the workspace detail view: four tabs, one
 * panel per section, hidden panels kept alive, and the last tab remembered per workspace.
 *
 * Run individually with:
 *   node --test gui/public/js/views/workspace-detail.tabs.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body><div id="toast-container"></div><div id="app"></div></body></html>', {
    url: 'http://localhost/',
});
const { window } = dom;
globalThis.document = window.document;
globalThis.window = window;
globalThis.location = window.location;
globalThis.HTMLElement = window.HTMLElement;
globalThis.Event = window.Event;
globalThis.KeyboardEvent = window.KeyboardEvent;
globalThis.CSS = window.CSS ?? { escape: (s) => s.replace(/["\\]/g, '\\$&') };
globalThis.setInterval = () => 1;
globalThis.clearInterval = () => {};
globalThis.fetch = async () => ({
    status: 200, ok: true, statusText: 'OK',
    headers: { get: () => 'application/json' }, json: async () => ({}),
});

const { api } = await import('../api.js');

api.workspaces.health = async () => ({ healthy: true, issues: [] });
api.projects.get = async () => ({ Id: 'my-project', Repositories: ['repo-a'] });
api.status.refresh = async () => ({
    'repo-a': { currentBranch: 'main', localCommits: 0, unfetchedCommits: 0, modifiedFiles: 0, lastActivity: null, hasConflicts: false },
});
api.status.get = api.status.refresh;
if (!api.config) api.config = {};
if (!api.config.polling) api.config.polling = {};
api.config.polling.get = async () => ({ gitPollingIntervalSeconds: 60 });
if (!api.config.webserverUrl) api.config.webserverUrl = {};
api.config.webserverUrl.get = async () => ({ webserverUrl: '' });
api.workspaces.get = async () => ({ Id: 'DEV', Description: '', Initialized: true, FolderPath: '/tmp/dev', Notes: '' });

const { renderWorkspaceDetail } = await import('./workspace-detail.js');

const container = document.getElementById('app');
const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async () => { for (let i = 0; i < 8; i++) await tick(); };

api.workspaces.directives.list = async () => [];
api.workspaces.customFiles.list = async () => [];

const tabs = () => [...container.querySelectorAll('.tab-btn')];
const selected = () => tabs().filter((b) => b.getAttribute('aria-selected') === 'true').map((b) => b.textContent);

async function render(wid = 'DEV') {
    renderWorkspaceDetail(container, { id: 'my-project', wid });
    await flush();
}

test('the sections are organised in four tabs, Repositories first and selected', async () => {
    await render();
    assert.deepEqual(tabs().map((b) => b.textContent), ['Repositories', 'Notes', 'Directives', 'Custom Files']);
    assert.deepEqual(selected(), ['Repositories']);
    assert.equal(container.querySelector('[role="tablist"]').getAttribute('aria-label'), 'Workspace sections');
});

test('each section lives in its own panel; the header stays outside the tabs', async () => {
    await render();
    const panel = (id) => container.querySelector(`#workspace-tab-panel-${id}`);
    assert.ok(panel('repositories').querySelector('.workspace-status-section, .empty-state-inline, p'));
    assert.ok(panel('notes').querySelector('.workspace-description-section'));
    assert.ok(panel('notes').querySelector('.workspace-notes-section'));
    assert.ok(panel('directives').querySelector('.workspace-directives-section'));
    assert.ok(panel('custom-files').querySelector('.workspace-custom-files-section'));
    for (const header of container.querySelectorAll('.workspace-header, h1')) {
        assert.equal(header.closest('[role="tabpanel"]'), null);
    }
});

test('only the selected panel is active; switching keeps the other panels in the DOM', async () => {
    await render();
    tabs()[1].click();
    const active = [...container.querySelectorAll('.tab-panel.active')].map((p) => p.id);
    assert.deepEqual(active, ['workspace-tab-panel-notes']);
    assert.equal(container.querySelectorAll('[role="tabpanel"]').length, 4);
});

test('a typed note survives a tab switch (panels are hidden, not rebuilt)', async () => {
    await render();
    tabs()[1].click();
    const ta = container.querySelector('.workspace-notes-textarea');
    ta.value = 'unsaved draft';
    tabs()[2].click();
    tabs()[1].click();
    assert.equal(container.querySelector('.workspace-notes-textarea').value, 'unsaved draft');
});

test('the last tab is restored when the same workspace is rendered again, not for another workspace', async () => {
    await render('DEV');
    tabs()[3].click();
    await render('DEV');
    assert.deepEqual(selected(), ['Custom Files']);
    await render('QA');
    assert.deepEqual(selected(), ['Repositories']);
});
