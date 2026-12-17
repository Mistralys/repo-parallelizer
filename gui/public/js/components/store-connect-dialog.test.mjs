/**
 * Unit tests for components/store-connect-dialog.js (WP-022).
 *
 * AC: the connect button stays disabled until "I trust this store" is ticked;
 * flow path -> preview -> acknowledgement -> connect; a conflict error is shown.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';

const dom = new JSDOM('<!DOCTYPE html><html><body><div id="toast-container"></div></body></html>', { url: 'http://localhost/' });
const { window } = dom;
globalThis.document      = window.document;
globalThis.window        = window;
globalThis.location      = window.location;
globalThis.history       = window.history;
globalThis.HTMLElement   = window.HTMLElement;
globalThis.KeyboardEvent = window.KeyboardEvent;
globalThis.MouseEvent    = window.MouseEvent;
globalThis.Event         = window.Event;
globalThis.CSS           = window.CSS ?? { escape: (s) => s.replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, '\\$&') };
globalThis.fetch = async () => ({ status: 200, ok: true, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => ({}) });

const { api } = await import('../api.js');
const { showStoreConnectDialog } = await import('./store-connect-dialog.js');
const { STORE_TRUST_WARNING } = await import('./store-trust-warning.js');

const PREVIEW = {
    path: '/tmp/s',
    marker: { id: 'team-a', name: 'Team A', description: 'Shared setups' },
    status: 'ready', problems: [], conflicts: [{ projectId: 'p2', ownerStoreId: 'other' }],
    idRegistered: false, hasLocalState: false,
    projects: [{
        id: 'p1', name: 'Project One', directives: { project: 2, workspaces: 3 },
        customFiles: [{ path: 'run.sh', label: 'Runner', executable: true, autoExecuting: false }, { path: 'a.md', label: 'Doc', executable: false, autoExecuting: false }, { path: '.husky/pre-commit', label: 'Hook', executable: true, autoExecuting: true }],
        repositories: [{ id: 'r1', name: 'Repo One', url: 'https://example.com/r1.git' }],
    }],
};

let previewCalls = [];
let connectCalls = [];
let connectImpl;
api.stores.preview = async (p) => { previewCalls.push(p); return PREVIEW; };
api.stores.connect = async (p, t) => { connectCalls.push([p, t]); return connectImpl(); };

beforeEach(() => {
    previewCalls = []; connectCalls = [];
    connectImpl = async () => ({ storeId: 'team-a' });
    document.body.querySelectorAll('.modal-overlay').forEach((e) => e.remove());
});
const tick = () => new Promise((r) => setTimeout(r, 0));
const btn = (text) => [...document.querySelectorAll('.modal button')].find((b) => b.textContent === text);

async function toPreview() {
    document.querySelector('[name="path"]').value = ' /tmp/s ';
    btn('Preview').click();
    await tick();
}

test('trust warning is hidden until previewed; connect disabled until acknowledged', async () => {
    const p = showStoreConnectDialog();
    assert.strictEqual(document.querySelector('.store-trust-warning').hidden, true);
    assert.strictEqual(btn('Connect').disabled, true);
    await toPreview();
    assert.deepStrictEqual(previewCalls, ['/tmp/s']);
    assert.strictEqual(document.querySelector('.store-trust-warning').hidden, false);
    assert.ok(document.querySelector('.store-trust-warning').textContent.includes(STORE_TRUST_WARNING));
    assert.strictEqual(btn('Connect').disabled, true);
    const box = document.querySelector('[name="trustAcknowledged"]');
    box.checked = true; box.dispatchEvent(new window.Event('change'));
    assert.strictEqual(btn('Connect').disabled, false);
    box.checked = false; box.dispatchEvent(new window.Event('change'));
    assert.strictEqual(btn('Connect').disabled, true);
    btn('Cancel').click();
    await assert.rejects(p, /User cancelled/);
});

test('preview shows name, description, directive counts, executables, repository URLs and local-state notice', async () => {
    const p = showStoreConnectDialog();
    await toPreview();
    const text = document.querySelector('.store-preview').textContent;
    for (const s of ['Team A', 'Shared setups', '2 project-wide, 3 across workspaces', 'run.sh', 'https://example.com/r1.git', 'stay on this machine', 'p2 is already held by store "other"']) {
        assert.ok(text.includes(s), s);
    }
    assert.ok(!text.includes('a.md'), 'non-executable files are not listed');
    btn('Cancel').click();
    await assert.rejects(p, /User cancelled/);
});

test('acknowledged connect sends trustAcknowledged true and resolves with the summary', async () => {
    const p = showStoreConnectDialog();
    await toPreview();
    const box = document.querySelector('[name="trustAcknowledged"]');
    box.checked = true; box.dispatchEvent(new window.Event('change'));
    document.querySelector('.modal form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    assert.deepStrictEqual(connectCalls, [['/tmp/s', true]]);
    assert.deepStrictEqual(await p, { storeId: 'team-a' });
});

test('a connect conflict error is shown inside the dialog', async () => {
    connectImpl = async () => { throw new Error('Project ID "p2" is already held by store "other".'); };
    const p = showStoreConnectDialog();
    await toPreview();
    const box = document.querySelector('[name="trustAcknowledged"]');
    box.checked = true; box.dispatchEvent(new window.Event('change'));
    document.querySelector('.modal form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await tick();
    const err = document.querySelector('.modal .error-message');
    assert.strictEqual(err.hidden, false);
    assert.ok(err.textContent.includes('already held'));
    btn('Cancel').click();
    await assert.rejects(p, /User cancelled/);
});

test('changing the path after a preview resets the acknowledgement', async () => {
    const p = showStoreConnectDialog();
    await toPreview();
    const box = document.querySelector('[name="trustAcknowledged"]');
    box.checked = true; box.dispatchEvent(new window.Event('change'));
    const input = document.querySelector('[name="path"]');
    input.value = '/other'; input.dispatchEvent(new window.Event('input'));
    assert.strictEqual(btn('Connect').disabled, true);
    assert.strictEqual(box.checked, false);
    btn('Cancel').click();
    await assert.rejects(p, /User cancelled/);
});

test('an autoExecuting custom file shows the auto-runs badge as a text node (T-27)', async () => {
    const p = showStoreConnectDialog();
    await toPreview();
    const badge = document.querySelector('.store-preview .store-status-badge--auto-runs');
    assert.ok(badge);
    assert.strictEqual(badge.textContent, 'auto-runs');
    assert.strictEqual(badge.children.length, 0, 'badge holds a text node only');
    const list = document.querySelector('.store-preview-auto-runs');
    assert.ok(list.textContent.includes('.husky/pre-commit'));
    assert.ok(!list.textContent.includes('run.sh'));
    btn('Cancel').click();
    await assert.rejects(p, /User cancelled/);
});

test('preview templates render through the same list and auto-runs badge markup', async () => {
    const saved = PREVIEW.templates;
    PREVIEW.templates = [
        { id: 't1', path: 'docs/notes.md', label: 'Notes', executable: false, autoExecuting: false },
        { id: 't2', path: '.husky/pre-commit', label: 'Hook', executable: true, autoExecuting: true },
    ];
    try {
        const p = showStoreConnectDialog();
        await toPreview();
        const titles = [...document.querySelectorAll('.store-preview .store-preview-list-title')].map((e) => e.textContent);
        assert.ok(titles.includes('Templates'));
        const tplTitle = [...document.querySelectorAll('.store-preview-list-title')].find((e) => e.textContent === 'Templates');
        const items = [...tplTitle.parentElement.querySelectorAll('ul.store-preview-list > li')].map((li) => li.textContent);
        assert.deepEqual(items, ['docs/notes.md (Notes)', '.husky/pre-commit (Hook)']);
        const autoLists = [...document.querySelectorAll('.store-preview-auto-runs')];
        const tplAuto = autoLists.find((l) => l.textContent.includes('Hook'));
        assert.ok(tplAuto.querySelector('.store-status-badge.store-status-badge--auto-runs'));
        btn('Cancel').click();
        await assert.rejects(p, /User cancelled/);
    } finally {
        PREVIEW.templates = saved;
    }
});

test('a preview without templates renders no Templates block', async () => {
    const p = showStoreConnectDialog();
    await toPreview();
    const titles = [...document.querySelectorAll('.store-preview-list-title')].map((e) => e.textContent);
    assert.ok(!titles.includes('Templates'));
    btn('Cancel').click();
    await assert.rejects(p, /User cancelled/);
});

test('styles.css styles the auto-runs badge as a warning and gives the preview list a warning left border', () => {
    const css = readFileSync(new URL('../../css/styles.css', import.meta.url), 'utf8');
    const badgeRule = css.match(/([^{}]*\.store-status-badge--auto-runs[^{}]*)\{([^}]*)\}/);
    assert.ok(badgeRule, 'badge rule exists');
    assert.ok(badgeRule[2].includes('var(--badge-modified)'));
    assert.ok(badgeRule[2].includes('var(--badge-modified-bg)'));
    const listRule = css.match(/\.store-preview-auto-runs\s*\{([^}]*)\}/);
    assert.ok(listRule, 'list rule exists');
    assert.match(listRule[1], /border-left:[^;]*var\(--color-warning\)/);
});
