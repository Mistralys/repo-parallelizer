/**
 * Unit tests for components/file-definition-editor.js — WP-013.
 *
 * Covers the callback-driven table and editor extracted from
 * `views/project-custom-files.js`. The project view's own regression suite
 * (`views/project-custom-files.test.mjs`) covers the extraction did not
 * change the project tab's observable behaviour; this suite covers the
 * shared component's own contract directly — including a configuration
 * (`showExecutable`, a table `onDelete` rejection) that view does not
 * exercise.
 *
 * Acceptance Criteria verified:
 *   AC1 — `buildFileDefinitionEditor()` shows the Executable checkbox only
 *          when `showExecutable` is true, and invokes `onSave`/`onDelete`/
 *          `onClose` callbacks rather than calling any API directly.
 *   AC2 — `buildFileDefinitionTable()` renders rows via the supplied
 *          `formatPath` and calls `onEdit`/`onDelete` rather than binding to
 *          a specific project/repository.
 *   AC3 — Neither this module nor `project-custom-files.js` uses `innerHTML`
 *          for user-supplied data.
 *
 * Run individually with:
 *   node --test gui/public/js/components/file-definition-editor.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// jsdom setup — install globals before the module under test is imported
// ---------------------------------------------------------------------------

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;

globalThis.document      = window.document;
globalThis.window        = window;
globalThis.HTMLElement   = window.HTMLElement;
globalThis.Event         = window.Event;
globalThis.KeyboardEvent = window.KeyboardEvent;
globalThis.MouseEvent    = window.MouseEvent;

const { buildFileDefinitionTable, buildFileDefinitionEditor } = await import('./file-definition-editor.js');

const tick = () => new Promise((r) => setTimeout(r, 0));

function file(overrides) {
    return {
        id: '1', directory: 'scripts', fileName: 'run.sh', label: 'Run',
        description: '', content: '#!/bin/sh\necho hi\n', listInAgents: false, executable: false,
        ...overrides,
    };
}

// ---------------------------------------------------------------------------
// buildFileDefinitionTable()
// ---------------------------------------------------------------------------

test('table: renders rows via formatPath, with no status column when omitted', () => {
    const wrap = buildFileDefinitionTable({
        files: [file()],
        formatPath: (f) => `custom/${f.fileName}`,
        onEdit: () => {},
        onDelete: () => {},
    });
    document.body.appendChild(wrap);

    assert.match(wrap.querySelector('td.font-mono').textContent, /custom\/run\.sh/);
    const headers = [...wrap.querySelectorAll('th')].map((th) => th.textContent);
    assert.deepEqual(headers, ['Label', 'Path', 'Actions']);
    wrap.remove();
});

test('table: renders a statusColumn when supplied, with its own header and aria-label', () => {
    const wrap = buildFileDefinitionTable({
        files: [file({ listInAgents: true }), file({ id: '2', listInAgents: false })],
        formatPath: (f) => f.fileName,
        statusColumn: {
            header: 'In AGENTS.md',
            render: (f) => (f.listInAgents ? 'Listed' : '—'),
            ariaLabel: (f) => (f.listInAgents ? '' : 'Not listed'),
        },
        onEdit: () => {},
        onDelete: () => {},
    });
    document.body.appendChild(wrap);

    const headers = [...wrap.querySelectorAll('th')].map((th) => th.textContent);
    assert.deepEqual(headers, ['Label', 'Path', 'In AGENTS.md', 'Actions']);
    const rows = wrap.querySelectorAll('tbody tr');
    assert.match(rows[0].textContent, /Listed/);
    assert.equal(rows[1].querySelectorAll('td')[2].getAttribute('aria-label'), 'Not listed');
    wrap.remove();
});

test('table: Edit button calls onEdit with the file; accessible names use the label', () => {
    const edited = [];
    const wrap = buildFileDefinitionTable({
        files: [file({ label: 'Alpha' })],
        formatPath: (f) => f.fileName,
        onEdit: (f) => edited.push(f),
        onDelete: () => {},
    });
    document.body.appendChild(wrap);

    assert.ok(wrap.querySelector('button[aria-label="Edit Alpha"]'));
    assert.ok(wrap.querySelector('button[aria-label="Delete Alpha"]'));
    wrap.querySelector('button[aria-label="Edit Alpha"]').click();
    assert.equal(edited.length, 1);
    assert.equal(edited[0].label, 'Alpha');
    wrap.remove();
});

function menuTable(extra = {}) {
    const wrap = buildFileDefinitionTable({
        files: [file({ id: '1', label: 'Alpha' }), file({ id: '2', label: 'Beta' })],
        formatPath: (f) => f.fileName,
        onEdit: () => {},
        onDelete: () => {},
        ...extra,
    });
    document.body.appendChild(wrap);
    return wrap;
}

const trigger = (wrap, label) => wrap.querySelector(`button[aria-label="More actions for ${label}"]`);
const panelOf = (t) => document.getElementById(t.getAttribute('aria-controls'));

test('menu: no trigger without onTransfer / onSaveAsTemplate; Copy / Move and Save as template only in the panel', () => {
    let wrap = menuTable();
    assert.equal(wrap.querySelector('.row-actions-menu'), null);
    wrap.remove();

    const calls = [];
    wrap = menuTable({ onTransfer: (f) => calls.push(['transfer', f.label]), onSaveAsTemplate: (f) => calls.push(['template', f.label]) });
    const t = trigger(wrap, 'Alpha');
    assert.ok(t);
    assert.ok(wrap.querySelector('button[aria-label="Edit Alpha"]'));
    assert.ok(wrap.querySelector('button[aria-label="Delete Alpha"]'));
    const panel = panelOf(t);
    const texts = [...panel.querySelectorAll('button')].map((b) => b.textContent);
    assert.deepEqual(texts, ['Copy / Move', 'Save as template']);
    // Not a direct (always visible) button of the actions cell.
    const cellButtons = [...t.closest('td').children].filter((c) => c.tagName === 'BUTTON').map((b) => b.textContent);
    assert.deepEqual(cellButtons, ['Edit', 'Delete']);
    wrap.remove();
});

test('menu: trigger is a button with aria-expanded/aria-controls, no role=menu, panel inside the actions cell and not absolutely positioned', () => {
    const wrap = menuTable({ onTransfer: () => {} });
    const t = trigger(wrap, 'Alpha');
    assert.equal(t.tagName, 'BUTTON');
    assert.equal(t.getAttribute('aria-expanded'), 'false');
    const panel = panelOf(t);
    assert.ok(panel.hidden);
    assert.ok(t.closest('td.table-actions').contains(panel));
    assert.equal(wrap.querySelector('[role="menu"]'), null);
    assert.equal(panel.style.position, '');
    t.click();
    assert.equal(t.getAttribute('aria-expanded'), 'true');
    assert.ok(!panel.hidden);
    t.click();
    assert.equal(t.getAttribute('aria-expanded'), 'false');
    assert.ok(panel.hidden);
    wrap.remove();
});

test('menu: Escape closes and refocuses the trigger; an outside click closes; opening another menu closes the first', () => {
    const wrap = menuTable({ onTransfer: () => {} });
    const a = trigger(wrap, 'Alpha');
    const b = trigger(wrap, 'Beta');

    a.click();
    panelOf(a).querySelector('button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(a.getAttribute('aria-expanded'), 'false');
    assert.equal(document.activeElement, a);

    a.click();
    document.body.click();
    assert.equal(a.getAttribute('aria-expanded'), 'false');

    a.click();
    b.click();
    assert.equal(a.getAttribute('aria-expanded'), 'false');
    assert.equal(b.getAttribute('aria-expanded'), 'true');
    wrap.remove();
});

test('menu: choosing an item closes the menu and invokes its callback with the file', () => {
    const calls = [];
    const wrap = menuTable({ onTransfer: (f) => calls.push(['transfer', f.label]), onSaveAsTemplate: (f) => calls.push(['template', f.label]) });
    const t = trigger(wrap, 'Beta');
    t.click();
    [...panelOf(t).querySelectorAll('button')].find((x) => x.textContent === 'Save as template').click();
    assert.deepEqual(calls, [['template', 'Beta']]);
    assert.equal(t.getAttribute('aria-expanded'), 'false');
    t.click();
    panelOf(t).querySelector('button').click();
    assert.deepEqual(calls[1], ['transfer', 'Beta']);
    wrap.remove();
});

test('table: Delete button disables itself for a pending onDelete, and re-enables only on rejection', async () => {
    let resolveDelete;
    const pending = new Promise((r) => { resolveDelete = r; });
    const wrap = buildFileDefinitionTable({
        files: [file()],
        formatPath: (f) => f.fileName,
        onEdit: () => {},
        onDelete: () => pending,
    });
    document.body.appendChild(wrap);

    const delBtn = wrap.querySelector('button[aria-label="Delete Run"]');
    delBtn.click();
    await tick();
    assert.equal(delBtn.disabled, true);

    resolveDelete();
    await tick();
    assert.equal(delBtn.disabled, true, 'stays disabled on a resolved delete — caller is expected to remove/re-render the row');
    wrap.remove();
});

test('table: Delete button re-enables when onDelete rejects', async () => {
    const wrap = buildFileDefinitionTable({
        files: [file()],
        formatPath: (f) => f.fileName,
        onEdit: () => {},
        onDelete: () => Promise.reject(new Error('nope')),
    });
    document.body.appendChild(wrap);

    const delBtn = wrap.querySelector('button[aria-label="Delete Run"]');
    delBtn.click();
    await tick();
    assert.equal(delBtn.disabled, false);
    wrap.remove();
});

// ---------------------------------------------------------------------------
// buildFileDefinitionEditor()
// ---------------------------------------------------------------------------

test('editor: Executable checkbox is absent when showExecutable is false (default)', () => {
    const form = buildFileDefinitionEditor({
        file: null, onSave: async () => {}, onClose: () => {},
    });
    document.body.appendChild(form);
    assert.equal(form.querySelector('[name="executable"]'), null);
    form.remove();
});

test('editor: Executable checkbox appears when showExecutable is true, pre-filled from the file', () => {
    const form = buildFileDefinitionEditor({
        file: file({ executable: true }), showExecutable: true, onSave: async () => {}, onClose: () => {},
    });
    document.body.appendChild(form);
    const checkbox = form.querySelector('[name="executable"]');
    assert.ok(checkbox);
    assert.equal(checkbox.checked, true);
    assert.equal(checkbox.getAttribute('role'), 'switch');
    form.remove();
});

test('editor: onSave payload includes "executable" only when showExecutable is true', async () => {
    const calls = [];
    const form = buildFileDefinitionEditor({
        file: null, showExecutable: true,
        onSave: async (payload) => { calls.push(payload); },
        onClose: () => {},
    });
    document.body.appendChild(form);
    form.querySelector('[name="label"]').value = 'L';
    form.querySelector('[name="fileName"]').value = 'a.sh';
    form.querySelector('[name="executable"]').checked = true;
    form.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].executable, true);

    calls.length = 0;
    const form2 = buildFileDefinitionEditor({
        file: null, onSave: async (payload) => { calls.push(payload); }, onClose: () => {},
    });
    document.body.appendChild(form2);
    form2.querySelector('[name="label"]').value = 'L';
    form2.querySelector('[name="fileName"]').value = 'a.sh';
    form2.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    assert.equal(calls.length, 1);
    assert.equal('executable' in calls[0], false);

    form.remove();
    form2.remove();
});

test('editor: a rejected onSave shows the message inline (role=alert) and re-enables the Save button', async () => {
    const form = buildFileDefinitionEditor({
        file: null,
        onSave: async () => { throw new Error('Server says no.'); },
        onClose: () => {},
    });
    document.body.appendChild(form);
    form.querySelector('[name="label"]').value = 'L';
    form.querySelector('[name="fileName"]').value = 'a.sh';
    form.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();

    const err = form.querySelector('.custom-file-form-error');
    assert.equal(err.hidden, false);
    assert.equal(err.getAttribute('role'), 'alert');
    assert.match(err.textContent, /Server says no\./);
    assert.equal(form.querySelector('[type="submit"]').disabled, false);
    form.remove();
});

test('editor: no Delete button when onDelete is omitted; present and wired when supplied (edit mode only)', async () => {
    const noDelete = buildFileDefinitionEditor({ file: file(), onSave: async () => {}, onClose: () => {} });
    document.body.appendChild(noDelete);
    assert.equal(noDelete.querySelector('button.btn-danger'), null);
    noDelete.remove();

    const deleted = [];
    const closed = [];
    const withDelete = buildFileDefinitionEditor({
        file: file(),
        onSave: async () => {},
        onDelete: async (f) => { deleted.push(f); },
        onClose: () => closed.push(true),
    });
    document.body.appendChild(withDelete);
    const delBtn = withDelete.querySelector('button.btn-danger');
    assert.ok(delBtn);
    delBtn.click();
    await tick();
    assert.equal(deleted.length, 1);
    assert.equal(closed.length, 1);
    withDelete.remove();
});

test('editor: a new (non-edit) file never shows a Delete button, even when onDelete is supplied', () => {
    const form = buildFileDefinitionEditor({
        file: null, onSave: async () => {}, onDelete: async () => {}, onClose: () => {},
    });
    document.body.appendChild(form);
    assert.equal(form.querySelector('button.btn-danger'), null);
    form.remove();
});

test('editor: live summary uses pathPrefixLabel and computeExecutableHint when supplied', () => {
    const form = buildFileDefinitionEditor({
        file: null,
        pathPrefixLabel: '<workspace>/',
        computeExecutableHint: (fileName) => fileName.endsWith('.sh'),
        onSave: async () => {}, onClose: () => {},
    });
    document.body.appendChild(form);
    const set = (n, v) => {
        const el = form.querySelector(`[name="${n}"]`);
        el.value = v;
        el.dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    set('directory', 'scripts');
    set('fileName', 'run.sh');
    assert.match(form.querySelector('.custom-file-summary').textContent, /^Will be written to <workspace>\/scripts\/run\.sh and marked executable\.$/);
    form.remove();
});

test('editor: live summary omits the executable hint when computeExecutableHint is not supplied', () => {
    const form = buildFileDefinitionEditor({ file: null, onSave: async () => {}, onClose: () => {} });
    document.body.appendChild(form);
    const set = (n, v) => {
        const el = form.querySelector(`[name="${n}"]`);
        el.value = v;
        el.dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    set('fileName', 'run.sh');
    assert.equal(form.querySelector('.custom-file-summary').textContent, 'Will be written to run.sh.');
    form.remove();
});

// ---------------------------------------------------------------------------
// No-innerHTML rule (AC3)
// ---------------------------------------------------------------------------

test('no innerHTML assignment is used anywhere in the component source', () => {
    const thisFile = fileURLToPath(import.meta.url);
    const srcPath  = path.join(path.dirname(thisFile), 'file-definition-editor.js');
    const source   = fs.readFileSync(srcPath, 'utf8');
    assert.ok(!/\.innerHTML\s*=/.test(source), 'file-definition-editor.js must not assign to .innerHTML');
});

test('no innerHTML assignment is used in project-custom-files.js', () => {
    const thisFile = fileURLToPath(import.meta.url);
    const srcPath  = path.join(path.dirname(thisFile), '..', 'views', 'project-custom-files.js');
    const source   = fs.readFileSync(srcPath, 'utf8');
    assert.ok(!/\.innerHTML\s*=/.test(source), 'project-custom-files.js must not assign to .innerHTML');
});

// ---------------------------------------------------------------------------
// Line endings, noun, variable-usage issues
// ---------------------------------------------------------------------------

function submitForm(form) {
    form.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
    return tick();
}
const setValue = (form, name, value) => {
    const el = form.querySelector(`[name="${name}"]`);
    el.value = value;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
};

test('editor: line-ending select follows the file name for a new file until touched, and is always sent', async () => {
    const calls = [];
    const form = buildFileDefinitionEditor({ file: null, onSave: async (p) => { calls.push(p); }, onClose: () => {} });
    document.body.appendChild(form);
    const select = form.querySelector('select[name="lineEnding"]');
    assert.deepEqual([...select.options].map((o) => o.textContent), ['Linux (LF)', 'Windows (CRLF)']);
    assert.equal(select.value, 'lf');
    setValue(form, 'fileName', 'a.bat');
    assert.equal(select.value, 'crlf');
    setValue(form, 'fileName', 'a');
    assert.equal(select.value, 'lf');
    select.value = 'crlf';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    setValue(form, 'fileName', 'b.txt');
    assert.equal(select.value, 'crlf');
    setValue(form, 'label', 'L');
    await submitForm(form);
    assert.equal(calls[0].lineEnding, 'crlf');
    form.remove();
});

test('editor: a stored setting is shown and never follows the name; setting-less files show the hint', () => {
    const stored = buildFileDefinitionEditor({ file: file({ fileName: 'a.txt', lineEnding: 'crlf' }), onSave: async () => {}, onClose: () => {} });
    document.body.appendChild(stored);
    const sel = stored.querySelector('select[name="lineEnding"]');
    assert.equal(sel.value, 'crlf');
    setValue(stored, 'fileName', 'b.sh');
    assert.equal(sel.value, 'crlf');
    assert.equal(sel.getAttribute('aria-describedby'), null);
    stored.remove();

    const legacy = buildFileDefinitionEditor({ file: file({ fileName: 'a.bat' }), onSave: async () => {}, onClose: () => {} });
    document.body.appendChild(legacy);
    const lsel = legacy.querySelector('select[name="lineEnding"]');
    assert.equal(lsel.value, 'crlf');
    const hint = legacy.querySelector(`#${lsel.getAttribute('aria-describedby')}`);
    assert.equal(hint.hidden, false);
    assert.match(hint.textContent, /no line-ending setting/);
    legacy.remove();
});

test('editor: CRLF on an executable file warns but still saves; changing the select marks the form dirty', async () => {
    const calls = [];
    const form = buildFileDefinitionEditor({
        file: file({ lineEnding: 'lf' }), computeExecutableHint: (n) => n.endsWith('.sh'),
        onSave: async (p) => { calls.push(p); }, onClose: () => {},
    });
    document.body.appendChild(form);
    const sel = form.querySelector('select[name="lineEnding"]');
    const warning = form.querySelector('.line-ending-warning');
    assert.equal(warning.hidden, true);
    assert.equal(form.querySelector('.unsaved-indicator').hidden, true);
    sel.value = 'crlf';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(warning.hidden, false);
    assert.equal(form.querySelector('.unsaved-indicator').hidden, false);
    await submitForm(form);
    assert.equal(calls[0].lineEnding, 'crlf');
    form.remove();
});

test('editor: noun drives the default title; newTitle overrides it; fallbacks use the noun', async () => {
    const a = buildFileDefinitionEditor({ file: null, onSave: async () => {}, onClose: () => {} });
    assert.equal(a.querySelector('h4').textContent, 'New Custom File');
    const b = buildFileDefinitionEditor({ file: null, noun: 'template', onSave: async () => { throw new Error(''); }, onClose: () => {} });
    assert.equal(b.querySelector('h4').textContent, 'New Template');
    const c = buildFileDefinitionEditor({ file: null, noun: 'template', newTitle: 'Custom', onSave: async () => {}, onClose: () => {} });
    assert.equal(c.querySelector('h4').textContent, 'Custom');
    document.body.appendChild(b);
    setValue(b, 'label', 'L');
    setValue(b, 'fileName', 'a.txt');
    await submitForm(b);
    assert.equal(b.querySelector('.custom-file-form-error').textContent, 'Failed to save template.');
    b.remove();
});

test('editor: a variable-usage refusal lists issues with line and column and focuses the alert', async () => {
    const form = buildFileDefinitionEditor({
        file: null,
        onSave: async () => {
            const err = new Error('bad');
            err.code = 'variable-usage';
            err.issues = [{ message: 'Unknown variable', line: 3, column: 7, variable: '$X' }];
            throw err;
        },
        onClose: () => {},
    });
    document.body.appendChild(form);
    setValue(form, 'label', 'L');
    setValue(form, 'fileName', 'a.txt');
    await submitForm(form);
    const alert = form.querySelector('.custom-file-form-error');
    assert.equal(alert.hidden, false);
    assert.equal(alert.getAttribute('role'), 'alert');
    assert.match(alert.querySelector('li').textContent, /Line 3, column 7: Unknown variable \(\$X\)/);
    assert.equal(document.activeElement, alert);
    assert.ok(document.body.contains(form));
    form.remove();
});

// ---------------------------------------------------------------------------
// WP-018 — Variables help and Preview
// ---------------------------------------------------------------------------

const { api: editorApi } = await import('../api.js');
const { resetVariablesHelpCache } = await import('./file-definition-editor.js');

const BUILTINS = {
    variables: [{ name: 'WORKSPACE.ID', description: 'The workspace ID.', safety: 'safe' }],
    commands: [{ name: 'showvar', usage: '{showvar: $PROJECT.ID}' }],
};

function openDetails(form) {
    const details = form.querySelector('details');
    details.open = true;
    details.dispatchEvent(new window.Event('toggle'));
    return details;
}

test('variables help: syntax visible, list fetched once on first open and cached', async () => {
    resetVariablesHelpCache();
    let fetches = 0;
    editorApi.variables.builtins = async () => { fetches++; return BUILTINS; };
    const f1 = buildFileDefinitionEditor({ file: null, onSave: async () => {}, onClose: () => {} });
    document.body.appendChild(f1);
    const details = f1.querySelector('details');
    assert.equal(details.querySelector('summary').textContent, 'Variables');
    assert.match(details.textContent, /\{showvar: \$WORKSPACE\.ID\}/);
    assert.match(details.textContent, /\\\{showvar: \$X\\\}/);
    assert.equal(fetches, 0);
    openDetails(f1);
    await tick();
    assert.equal(fetches, 1);
    assert.match(details.textContent, /\$WORKSPACE\.ID/);
    assert.match(details.textContent, /\{showvar: \$PROJECT\.ID\}/);
    const f2 = buildFileDefinitionEditor({ file: null, onSave: async () => {}, onClose: () => {} });
    document.body.appendChild(f2);
    openDetails(f2);
    await tick();
    assert.equal(fetches, 1);
    f1.remove(); f2.remove();
});

test('variables help: a failed fetch shows the message with Retry and keeps the syntax', async () => {
    resetVariablesHelpCache();
    let fail = true;
    editorApi.variables.builtins = async () => { if (fail) throw new Error('down'); return BUILTINS; };
    const form = buildFileDefinitionEditor({ file: null, onSave: async () => {}, onClose: () => {} });
    document.body.appendChild(form);
    const details = openDetails(form);
    await tick();
    assert.match(details.textContent, /Could not load the variable list\./);
    assert.match(details.textContent, /\{showvar: \$WORKSPACE\.ID\}/);
    fail = false;
    [...details.querySelectorAll('button')].find((b) => b.textContent === 'Retry').click();
    await tick();
    assert.doesNotMatch(details.textContent, /Could not load/);
    assert.match(details.textContent, /The workspace ID\./);
    form.remove();
});

function previewForm(options) {
    const form = buildFileDefinitionEditor({
        file: null, onSave: async () => {}, onClose: () => {}, ...options,
    });
    document.body.appendChild(form);
    setValue(form, 'label', 'L');
    setValue(form, 'fileName', 'run.sh');
    return form;
}
const previewButton = (form) => [...form.querySelectorAll('button')].find((b) => b.textContent === 'Preview');
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

test('preview: no button without previewContent', () => {
    const form = previewForm({});
    assert.equal(previewButton(form), undefined);
    form.remove();
});

test('preview: busy state, textContent rendering, status line, server executable and stale marking', async () => {
    const d = deferred();
    let sent;
    const form = previewForm({
        previewWorkspaceId: 'DEV',
        previewContent: (payload) => { sent = payload; return d.promise; },
    });
    const btn = previewButton(form);
    btn.click();
    assert.equal(btn.disabled, true);
    assert.equal(btn.getAttribute('aria-busy'), 'true');
    assert.deepEqual(sent, { fileName: 'run.sh', content: '', directory: '', lineEnding: 'lf' });
    d.resolve({ ok: true, content: '<b>x</b>\n', executable: true, lineEnding: 'lf' });
    await tick();
    assert.equal(btn.disabled, false);
    assert.equal(btn.hasAttribute('aria-busy'), false);
    const region = form.querySelector('.custom-file-preview-region');
    assert.equal(region.getAttribute('role'), 'region');
    assert.equal(region.tabIndex, 0);
    assert.equal(region.getAttribute('aria-label'), 'Rendered preview for workspace DEV');
    assert.ok(region.classList.contains('scroll-region--bounded'));
    assert.equal(region.querySelector('pre').textContent, '<b>x</b>\n');
    assert.equal(region.querySelector('b'), null);
    assert.match(form.querySelector('.custom-file-preview-info').textContent, /Line endings: Linux \(LF\)\. Will be marked executable/);
    assert.equal(form.querySelector('.custom-file-preview-status').textContent, 'Preview ready');
    assert.equal(form.querySelectorAll('.custom-file-preview [aria-live]').length, 1);
    assert.match(form.querySelector('.custom-file-summary').textContent, /marked executable/);
    // Each kind of input change marks the result stale.
    for (const change of [
        () => setValue(form, 'content', 'changed'),
        () => setValue(form, 'fileName', 'other.txt'),
        () => setValue(form, 'directory', 'd'),
    ]) {
        btn.click();
        await tick();
        assert.equal(region.classList.contains('preview-stale'), false);
        change();
        assert.ok(region.classList.contains('preview-stale'));
        assert.equal(form.querySelector('.custom-file-preview-status').textContent, 'Out of date — preview again');
    }
    form.remove();
});

test('preview: line-ending change marks stale; out-of-order answers are dropped', async () => {
    const pending = [];
    const form = previewForm({
        previewWorkspaceId: 'DEV',
        previewContent: () => { const d = deferred(); pending.push(d); return d.promise; },
    });
    const btn = previewButton(form);
    btn.click();
    // Changing input while in flight drops the answer and re-enables the button.
    setValue(form, 'content', 'new');
    assert.equal(btn.disabled, false);
    btn.click();
    pending[0].resolve({ ok: true, content: 'OLD', executable: false, lineEnding: 'lf' });
    await tick();
    assert.equal(form.querySelector('.custom-file-preview-region').hidden, true);
    pending[1].resolve({ ok: true, content: 'NEW', executable: false, lineEnding: 'crlf' });
    await tick();
    const region = form.querySelector('.custom-file-preview-region');
    assert.equal(region.querySelector('pre').textContent, 'NEW');
    assert.match(form.querySelector('.custom-file-preview-info').textContent, /Windows \(CRLF\)/);
    const select = form.querySelector('select[name="lineEnding"]');
    select.value = 'crlf';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.ok(region.classList.contains('preview-stale'));
    form.remove();
});

test('preview: issues list shows line and column; transport errors show their message', async () => {
    let mode = 'issues';
    const form = previewForm({
        previewWorkspaceId: 'DEV',
        previewContent: async () => {
            if (mode === 'issues') return { ok: false, issues: [{ message: 'Unknown variable', line: 2, column: 5, variable: '$X' }, { message: 'Bad' }] };
            throw new Error('Workspace "DEV" not found.');
        },
    });
    const btn = previewButton(form);
    btn.click();
    await tick();
    const region = form.querySelector('.custom-file-preview-region');
    const items = [...region.querySelectorAll('li')].map((li) => li.textContent);
    assert.deepEqual(items, ['Line 2, column 5: Unknown variable ($X)', 'Bad']);
    assert.equal(form.querySelector('.custom-file-preview-status').textContent, 'Preview found 2 problems');
    mode = 'error';
    btn.click();
    await tick();
    assert.match(region.textContent, /Workspace "DEV" not found\./);
    assert.equal(form.querySelector('.custom-file-preview-status').textContent, 'Preview failed');
    form.remove();
});

test('preview: workspace select defaults to STABLE, falls back to first, change is stale-not-dirty, empty disables', async () => {
    const seen = [];
    const mk = (ids) => previewForm({
        loadPreviewWorkspaces: async () => ids,
        previewContent: async (p) => { seen.push(p.workspaceId); return { ok: true, content: 'x', executable: false, lineEnding: null }; },
    });
    const a = mk(['DEV', 'STABLE']);
    await tick();
    const selA = a.querySelector('select[name="previewWorkspace"]');
    assert.equal(selA.value, 'STABLE');
    previewButton(a).click();
    await tick();
    assert.deepEqual(seen, ['STABLE']);
    assert.match(a.querySelector('.custom-file-preview-info').textContent, /As typed \(no setting\)/);
    assert.equal(a.querySelector('.custom-file-preview-region').getAttribute('aria-label'), 'Rendered preview for workspace STABLE');
    selA.value = 'DEV';
    selA.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.ok(a.querySelector('.custom-file-preview-region').classList.contains('preview-stale'));
    a.remove();

    const b = mk(['DEV', 'QA']);
    await tick();
    assert.equal(b.querySelector('select[name="previewWorkspace"]').value, 'DEV');
    b.remove();

    const c = mk([]);
    await tick();
    assert.equal(previewButton(c).disabled, true);
    assert.equal(c.querySelector('select[name="previewWorkspace"]').disabled, true);
    assert.match(c.textContent, /This project has no workspaces to preview for\./);
    c.remove();
});

test('preview: changing the workspace select does not mark the form dirty', async () => {
    const form = previewForm({
        loadPreviewWorkspaces: async () => ['DEV', 'STABLE'],
        previewContent: async () => ({ ok: true, content: '', executable: false, lineEnding: 'lf' }),
    });
    await tick();
    const mark = form.querySelector('.unsaved-indicator');
    const hiddenBefore = mark.hidden;
    const sel = form.querySelector('select[name="previewWorkspace"]');
    sel.value = 'DEV';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(mark.hidden, hiddenBefore);
    form.remove();
});
