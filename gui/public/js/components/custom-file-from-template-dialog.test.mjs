/**
 * Unit tests for components/custom-file-from-template-dialog.js.
 *
 * Run individually with:
 *   node --test gui/public/js/components/custom-file-from-template-dialog.test.mjs
 */

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body><button id="opener">New from template</button></body></html>', { url: 'http://localhost/' });
const { window } = dom;
globalThis.document = window.document;
globalThis.window = window;
globalThis.HTMLElement = window.HTMLElement;
globalThis.Event = window.Event;
globalThis.KeyboardEvent = window.KeyboardEvent;

const { showCustomFileFromTemplateDialog } = await import('./custom-file-from-template-dialog.js');

const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const TEMPLATES = [
    { id: 't1', storeId: 'default', storeLabel: 'Default (this machine)', label: 'Notes', directory: 'docs', fileName: 'notes.md' },
    { id: 't2', storeId: 'team', storeLabel: 'Team', label: 'Run', directory: 'bin', fileName: 'run.sh' },
];
const PLAIN = { directory: 'docs', fileName: 'notes.md', notices: { executable: false, autoExecuting: false, crossStore: false }, riskAcknowledgementRequired: false };
const RISKY = { directory: 'bin', fileName: 'run.sh', notices: { executable: true, autoExecuting: false, crossStore: true }, riskAcknowledgementRequired: true };

function open(overrides = {}) {
    const resolveCalls = [];
    const opts = {
        contextLabel: 'Project "demo"',
        templates: TEMPLATES,
        unavailableStores: [],
        debounceMs: 10,
        resolve: async (t, o) => { resolveCalls.push({ id: t.id, o }); return t.id === 't2' ? RISKY : PLAIN; },
        loadContent: async (t) => `content of ${t.id}`,
        submit: async (p) => ({ ...p }),
        ...overrides,
    };
    const promise = showCustomFileFromTemplateDialog(opts);
    return { promise, resolveCalls, q: (sel) => document.body.querySelector(sel) };
}

function choose(q, id) {
    const sel = q('select[name="template"]');
    sel.value = [...sel.options].find((o) => o.value.endsWith(`\u0000${id}`)).value;
    sel.dispatchEvent(new window.Event('change'));
}

async function close(promise, q) {
    q('.modal-actions .btn-secondary').click();
    await promise;
}

test('dialog: wide modal, context line, and DOM order select, path, notices, preview, checkbox, actions', async () => {
    const { promise, q } = open();
    await tick();
    assert.ok(q('.modal').classList.contains('modal--wide'));
    assert.match(q('#custom-file-from-template-body').textContent, /Project "demo"/);
    const order = ['select[name="template"]', 'input[name="directory"]', 'input[name="fileName"]', '.template-notices', '.template-preview', 'input[name="acknowledgeRisk"]', '.modal-actions'];
    const nodes = order.map((s) => q(s));
    nodes.forEach((n) => assert.ok(n, 'present'));
    for (let i = 1; i < nodes.length; i++) {
        assert.ok(nodes[i - 1].compareDocumentPosition(nodes[i]) & window.Node.DOCUMENT_POSITION_FOLLOWING, `${order[i]} follows ${order[i - 1]}`);
    }
    await close(promise, q);
});

test('select: optgroup per store and the store name in every option', async () => {
    const { promise, q } = open();
    const groups = [...document.body.querySelectorAll('optgroup')];
    assert.deepEqual(groups.map((g) => g.label), ['Default (this machine)', 'Team']);
    assert.equal(groups[1].querySelector('option').textContent, 'Run (Team)');
    await close(promise, q);
});

test('notices: one polite region with textual risk markers; preview is a focusable read-only scroll region', async () => {
    const { promise, q } = open();
    choose(q, 't2');
    await tick(); await tick();
    assert.equal(document.body.querySelectorAll('[aria-live="polite"].template-notices').length, 1);
    assert.match(q('.template-notices').textContent, /\[EXECUTABLE\]/);
    assert.doesNotMatch(q('.template-notices').textContent, /AUTO-RUN/);
    const preview = q('.template-preview');
    assert.ok(preview.classList.contains('scroll-region'));
    assert.equal(preview.tabIndex, 0);
    assert.equal(q('.template-preview pre').textContent, 'content of t2');
    assert.equal(q('.template-preview textarea'), null);
    await close(promise, q);
});

test('resolve: path edits are debounced (fake timers) into one call with the final values', async () => {
    const { promise, resolveCalls, q } = open({ debounceMs: 300 });
    await tick();
    const before = resolveCalls.length;
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
        const name = q('input[name="fileName"]');
        for (const v of ['a', 'ab', 'abc.md']) {
            name.value = v;
            name.dispatchEvent(new window.Event('input'));
            mock.timers.tick(100);
        }
        assert.equal(resolveCalls.length, before, 'not yet fired');
        mock.timers.tick(300);
        assert.equal(resolveCalls.length, before + 1);
        assert.deepEqual(resolveCalls.at(-1).o, { directory: 'docs', fileName: 'abc.md' });
    } finally {
        mock.timers.reset();
    }
    await close(promise, q);
});

test('resolve: an out-of-date response is ignored', async () => {
    const pending = [];
    const { promise, q } = open({
        resolve: (t) => new Promise((res) => pending.push({ t, res })),
    });
    // first (t1) is pending; switch to t2 -> second call
    choose(q, 't2');
    assert.equal(pending.length, 2);
    pending[1].res(RISKY);
    await tick();
    assert.equal(q('input[name="acknowledgeRisk"]').closest('.form-group').hidden, false);
    pending[0].res(PLAIN); // stale
    await tick();
    assert.equal(q('input[name="acknowledgeRisk"]').closest('.form-group').hidden, false);
    assert.match(q('.template-notices').textContent, /\[EXECUTABLE\]/);
    await close(promise, q);
});

test('review gate: Create stays disabled until ticked; hint is referenced by aria-describedby', async () => {
    const { promise, q } = open();
    choose(q, 't2');
    await tick(); await tick();
    const submit = q('button[type="submit"]');
    assert.equal(submit.disabled, true);
    const hint = document.getElementById(submit.getAttribute('aria-describedby'));
    assert.ok(hint && hint.textContent.length > 0);
    const box = q('input[name="acknowledgeRisk"]');
    box.checked = true;
    box.dispatchEvent(new window.Event('change'));
    assert.equal(submit.disabled, false);
    // back to an unflagged template: the checkbox disappears and Create is enabled
    choose(q, 't1');
    await tick(); await tick();
    assert.equal(box.closest('.form-group').hidden, true);
    assert.equal(submit.disabled, false);
    await close(promise, q);
});

test('submit: payload carries store, template, path and the acknowledgement; resolves with the created file', async () => {
    let received;
    const { promise, q } = open({ submit: async (p) => { received = p; return { Id: 'new', ...p }; } });
    choose(q, 't2');
    await tick(); await tick();
    const box = q('input[name="acknowledgeRisk"]');
    box.checked = true;
    box.dispatchEvent(new window.Event('change'));
    q('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    const created = await promise;
    assert.deepEqual(received, { templateStoreId: 'team', templateId: 't2', directory: 'bin', fileName: 'run.sh', acknowledgeRisk: true });
    assert.equal(created.Id, 'new');
    assert.equal(document.body.querySelector('.modal-overlay'), null);
});

test('submit 400 for a missing acknowledgement: shown inline, reveals the checkbox, dialog stays open', async () => {
    const err = Object.assign(new Error('This template needs review; set acknowledgeRisk to true to confirm the copy.'), { status: 400 });
    const { promise, q } = open({ submit: async () => { throw err; } });
    await tick();
    q('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await tick();
    assert.match(q('[role="alert"]').textContent, /acknowledgeRisk/);
    assert.equal(q('[role="alert"]').hidden, false);
    assert.equal(q('input[name="acknowledgeRisk"]').closest('.form-group').hidden, false);
    assert.equal(q('button[type="submit"]').disabled, true);
    assert.ok(q('.modal-overlay'));
    await close(promise, q);
});

test('409 on resolve names the store inline and disables Create', async () => {
    const err = Object.assign(new Error('Store folder is missing.'), { status: 409 });
    const { promise, q } = open({ resolve: async () => { throw err; } });
    await tick(); await tick();
    assert.match(q('[role="alert"]').textContent, /"Default \(this machine\)"/);
    assert.equal(q('button[type="submit"]').disabled, true);
    await close(promise, q);
});

test('409 on submit names the store inline and disables Create', async () => {
    const err = Object.assign(new Error('Store folder is missing.'), { status: 409 });
    const { promise, q } = open({ submit: async () => { throw err; } });
    await tick();
    q('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await tick();
    assert.match(q('[role="alert"]').textContent, /"Default \(this machine\)"/);
    assert.equal(q('button[type="submit"]').disabled, true);
    assert.ok(q('.modal-overlay'));
    await close(promise, q);
});

test('empty state: link to #/templates, no Create button; unavailable stores are named', async () => {
    const { promise, q } = open({ templates: [], unavailableStores: [{ id: 's', name: 'Offline store' }] });
    assert.equal(q('a[href="#/templates"]').textContent.length > 0, true);
    assert.equal(q('button[type="submit"]'), null);
    assert.match(q('.template-notices').textContent, /Offline store/);
    await close(promise, q);
});

test('close: cancel resolves null and focus returns to the opener', async () => {
    const opener = document.getElementById('opener');
    opener.focus();
    const { promise, q } = open();
    await tick();
    q('.modal-actions .btn-secondary').click();
    assert.equal(await promise, null);
    assert.equal(document.activeElement, opener);
});

test('close: Escape cancels', async () => {
    const { promise } = open();
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(await promise, null);
});
