/**
 * Unit tests for views/project-detail.js — store-aware delete confirm, roles/custom files via normaliseProject, Storage section mount (WP-023).
 *
 * Run: node --test gui/public/js/views/project-detail.delete-store.test.mjs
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

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { api } = await import('../api.js');

let mockProject;
let mockStores;
let storesRejects = false;

api.projects.get      = async () => mockProject;
api.workspaces.list   = async () => [];
api.repositories.list = async () => [{ Id: 'my-repo', Name: 'My Repo', Url: 'https://example.com/r.git' }];
api.stores.list       = async () => { if (storesRejects) throw new Error('boom'); return mockStores; };

const { renderProjectDetail } = await import('./project-detail.js');

const FOLDER_STORE = { storeId: 'team', kind: 'folder', name: 'Team Store', status: 'ready' };
const DEFAULT_STORE = { storeId: 'default', kind: 'default', name: 'Default', status: 'ready' };

beforeEach(() => {
    mockProject = { Id: 'proj-a', Name: 'Project A', Description: '', Repositories: ['my-repo'] };
    mockStores = [DEFAULT_STORE, FOLDER_STORE];
    storesRejects = false;
});

async function renderAndWait() {
    const container = document.createElement('div');
    container.id = 'app';
    document.body.appendChild(container);
    renderProjectDetail(container, { id: 'proj-a' });
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
    return container;
}

function cleanup() {
    document.body.querySelectorAll('#app').forEach((el) => el.remove());
    document.body.querySelectorAll('.modal-overlay').forEach((el) => el.remove());
}

function click(el) {
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
}

async function deleteConfirmText(container) {
    const btn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Delete Project…');
    click(btn);
    return document.body.querySelector('#confirm-dialog-body').textContent;
}

test('delete confirm names the store for a folder-store project', async () => {
    mockProject.StoreId = 'team';
    const container = await renderAndWait();
    try {
        const text = await deleteConfirmText(container);
        assert.ok(text.includes('It is also removed from store "Team Store" (team), which others may share.'));
    } finally { cleanup(); }
});

test('delete confirm falls back to the store ID when the store is not listed', async () => {
    mockProject.StoreId = 'ghost';
    const container = await renderAndWait();
    try {
        const text = await deleteConfirmText(container);
        assert.ok(text.includes('from store "ghost" (ghost)'));
    } finally { cleanup(); }
});

test('delete confirm is unchanged for a default-store project', async () => {
    mockProject.StoreId = 'default';
    const container = await renderAndWait();
    try {
        const text = await deleteConfirmText(container);
        assert.ok(!text.includes('store'));
        assert.ok(text.endsWith('This action cannot be undone.'));
    } finally { cleanup(); }
});

test('a rejecting api.stores.list still renders the page', async () => {
    storesRejects = true;
    mockProject.StoreId = 'team';
    const container = await renderAndWait();
    try {
        assert.ok(container.querySelector('.tab-nav'));
        assert.equal(container.querySelector('.project-storage-section'), null);
        const text = await deleteConfirmText(container);
        assert.ok(text.includes('from store "team" (team)'));
    } finally { cleanup(); }
});

test('Storage section is mounted only when a folder store exists', async () => {
    let container = await renderAndWait();
    try {
        assert.ok(container.querySelector('#tab-panel-storage .project-storage-section'));
        assert.ok(container.querySelector('.tab-btn[data-tab="storage"]'));
    } finally { cleanup(); }
    mockStores = [DEFAULT_STORE];
    container = await renderAndWait();
    try {
        assert.equal(container.querySelector('.project-storage-section'), null);
        assert.equal(container.querySelector('.tab-btn[data-tab="storage"]'), null);
    } finally { cleanup(); }
});

test('repository roles and custom files are read through normaliseProject', async () => {
    mockProject.RepositoryRoles = { 'my-repo': 'Backend API' };
    mockProject.CustomFiles = [{ id: 'f1', path: 'scripts/run.sh', label: 'Run script', description: '', content: 'x', executable: false }];
    const container = await renderAndWait();
    try {
        assert.ok(container.textContent.includes('Backend API'));
        assert.ok(container.textContent.includes('scripts/run.sh') || container.textContent.includes('Run script'));
    } finally { cleanup(); }
});
