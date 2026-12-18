/**
 * Unit tests for views/workspace-custom-files.js — the "Workspace custom files"
 * section of the workspace detail view. It reuses the project section's list
 * and editor but must talk to the workspace endpoints (`api.workspaces.customFiles`)
 * with the workspace ID, never the project ones.
 *
 * Run individually with:
 *   node --test gui/public/js/views/workspace-custom-files.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body><div id="toast-container"></div></body></html>', {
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
globalThis.fetch = async () => ({
    status: 200, ok: true, statusText: 'OK',
    headers: { get: () => 'application/json' }, json: async () => ({}),
});

const { api } = await import('../api.js');
const { buildWorkspaceCustomFilesSection } = await import('./workspace-custom-files.js');

const calls = [];
let stored = [];
let listError = null;

api.workspaces.customFiles.list = async (pid, wid) => {
    calls.push({ op: 'list', pid, wid });
    if (listError) throw new Error(listError);
    return stored;
};
api.workspaces.customFiles.create = async (pid, wid, data) => { calls.push({ op: 'create', pid, wid, data }); return {}; };
api.workspaces.customFiles.update = async (pid, wid, fid, data) => { calls.push({ op: 'update', pid, wid, fid, data }); return {}; };
api.workspaces.customFiles.remove = async (pid, wid, fid) => { calls.push({ op: 'remove', pid, wid, fid }); };
// A project-level call would be a bug: make it loud.
for (const op of ['list', 'create', 'update', 'remove']) {
    api.projects.customFiles[op] = async () => { throw new Error(`project endpoint "${op}" must not be used`); };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function mount() {
    calls.length = 0;
    document.body.querySelector('.workspace-custom-files-section')?.remove();
    const section = buildWorkspaceCustomFilesSection('proj-a', 'DEV');
    document.body.appendChild(section);
    await tick();
    return section;
}

test('loads the list for the workspace and shows the empty state', async () => {
    stored = [];
    const section = await mount();
    assert.deepEqual(calls, [{ op: 'list', pid: 'proj-a', wid: 'DEV' }]);
    assert.equal(section.querySelector('h3').textContent, 'Workspace custom files');
    assert.match(section.textContent, /DEV workspace only/);
    assert.match(section.textContent, /No custom files yet/);
});

test('lists the workspace files with accessible action names', async () => {
    stored = [{ Id: 'f1', Directory: '', FileName: 'DEV-WORKSPACE', Label: 'Dev marker', Description: 'Marks dev', Content: 'dev', ListInAgents: true }];
    const section = await mount();
    assert.equal(section.querySelector('table').getAttribute('aria-label') ?? section.querySelector('caption').textContent, 'Custom files of the DEV workspace');
    assert.match(section.textContent, /DEV-WORKSPACE/);
    assert.ok(section.querySelector('button[aria-label="Edit Dev marker"]'));
    assert.ok(section.querySelector('button[aria-label="Delete Dev marker"]'));
});

test('create posts to the workspace endpoint with the workspace id, then re-reads the list', async () => {
    stored = [];
    const section = await mount();
    const add = [...section.querySelectorAll('button')].find((b) => b.textContent.includes('Add Custom File'));
    add.click();
    const form = section.querySelector('form');
    const inputs = form.querySelectorAll('input[type="text"], input:not([type])');
    inputs[0].value = 'Marker'; inputs[0].dispatchEvent(new window.Event('input', { bubbles: true }));
    const fileName = [...inputs].find((i) => /start\.sh/.test(i.placeholder));
    fileName.value = 'DEV-WORKSPACE'; fileName.dispatchEvent(new window.Event('input', { bubbles: true }));
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick(); await tick();

    const create = calls.find((c) => c.op === 'create');
    assert.ok(create, 'create was called');
    assert.equal(create.pid, 'proj-a');
    assert.equal(create.wid, 'DEV');
    assert.equal(create.data.fileName, 'DEV-WORKSPACE');
    assert.equal(create.data.label, 'Marker');
    assert.equal(calls.filter((c) => c.op === 'list').length, 2, 'list re-read after the save');
});

test('a load failure is shown as an alert instead of the list', async () => {
    listError = 'Workspace not found.';
    const section = await mount();
    listError = null;
    const alert = section.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.equal(alert.textContent, 'Workspace not found.');
});

test('New from template: lists templates, resolves per project, and posts to the workspace endpoint', async () => {
    stored = [];
    const tpl = { Id: 't1', StoreId: 'default', StoreName: 'Default', Label: 'Notes', Directory: 'docs', FileName: 'notes.md' };
    api.templates.list = async () => ({ templates: [tpl], unavailableStores: [] });
    api.templates.get = async () => ({ ...tpl, Content: 'hello' });
    api.templates.resolve = async (sid, tid, data) => {
        calls.push({ op: 'resolve', sid, tid, data });
        return { directory: 'docs', fileName: 'notes.md', notices: { executable: false, autoExecuting: false, crossStore: false }, riskAcknowledgementRequired: false };
    };
    api.workspaces.customFiles.fromTemplate = async (pid, wid, data) => { calls.push({ op: 'fromTemplate', pid, wid, data }); return { Id: 'n1' }; };
    const section = await mount();
    const btn = [...section.querySelectorAll('button')].find((b) => b.textContent === 'New from template');
    assert.ok(btn, 'button rendered');
    btn.click();
    await tick(); await tick();
    const overlay = document.body.querySelector('.modal-overlay');
    assert.ok(overlay, 'dialog open');
    assert.match(overlay.textContent, /Workspace "DEV"/);
    assert.equal(calls.find((c) => c.op === 'resolve').data.projectId, 'proj-a');
    overlay.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await tick(); await tick();
    const call = calls.find((c) => c.op === 'fromTemplate');
    assert.equal(call.pid, 'proj-a');
    assert.equal(call.wid, 'DEV');
    assert.equal(call.data.templateId, 't1');
    assert.equal(call.data.templateStoreId, 'default');
    assert.equal(document.body.querySelector('.modal-overlay'), null);
    assert.equal(calls.filter((c) => c.op === 'list').length >= 2, true, 'list re-read after the copy');
});

test('row menu "Save as template" sends project, workspace and file ids', async () => {
    document.body.querySelectorAll('.modal-overlay').forEach((e) => e.remove());
    api.stores.list = async () => [{ storeId: 'default', name: 'Default', status: 'ready', writable: true }];
    const saved = [];
    api.templates.fromCustomFile = async (storeId, data) => { saved.push({ storeId, data }); return { Label: 'Marker tpl' }; };
    stored = [{ Id: 'f9', Directory: '', FileName: 'DEV-WORKSPACE', Label: 'Dev marker', Content: 'dev' }];
    const section = await mount();
    const item = [...section.querySelectorAll('.row-actions-panel button')].find((b) => b.textContent === 'Save as template');
    assert.ok(item, 'menu item present');
    item.click();
    await tick();
    document.querySelector('.modal-actions .btn-primary').click();
    await tick();
    await tick();
    assert.deepEqual(saved, [{ storeId: 'default', data: { projectId: 'proj-a', workspaceId: 'DEV', fileId: 'f9' } }]);
    assert.equal(document.querySelector('.modal-overlay'), null);
});

test('Preview renders for this workspace through the workspace preview endpoint', async () => {
    stored = [];
    api.workspaces.customFiles.previewWorkspaceCustomFile = async (pid, wid, data) => {
        calls.push({ op: 'preview', pid, wid, data });
        return { ok: true, content: 'rendered', executable: false, lineEnding: 'lf' };
    };
    const section = await mount();
    [...section.querySelectorAll('button')].find((b) => b.textContent.includes('Add Custom File')).click();
    const form = section.querySelector('form');
    assert.equal(form.querySelector('select[name="previewWorkspace"]'), null, 'no workspace select at workspace level');
    const fileName = form.querySelector('input[name="fileName"]');
    fileName.value = 'a.txt'; fileName.dispatchEvent(new window.Event('input', { bubbles: true }));
    [...form.querySelectorAll('button')].find((b) => b.textContent === 'Preview').click();
    await tick();
    const call = calls.find((c) => c.op === 'preview');
    assert.equal(call.pid, 'proj-a');
    assert.equal(call.wid, 'DEV');
    assert.equal(call.data.fileName, 'a.txt');
    assert.equal(form.querySelector('.custom-file-preview-region').getAttribute('aria-label'), 'Rendered preview for workspace DEV');
});
