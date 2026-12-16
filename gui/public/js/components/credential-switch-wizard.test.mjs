/**
 * Unit tests for components/credential-switch-wizard.js — WP-012.
 *   node --test gui/public/js/components/credential-switch-wizard.test.mjs
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;
globalThis.document = window.document;
globalThis.window = window;
globalThis.HTMLElement = window.HTMLElement;
globalThis.KeyboardEvent = window.KeyboardEvent;
globalThis.MouseEvent = window.MouseEvent;
globalThis.fetch = async () => ({ status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => ({}) });

const { api } = await import('../api.js');
const { showCredentialSwitchWizard, describeRemote, describeUrlForm, buildSshTestCommand } = await import('./credential-switch-wizard.js');

const tick = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); };

const WS = { kind: 'workspace', projectId: 'proj', workspaceId: 'DEV' };
const clone = (outcome, target = WS, extra = {}) => ({ target, location: 'x', outcome, oldUrl: null, newUrl: null, ...extra });

const CREDS = [
    { id: 'old', kind: 'token', label: 'GitHub PAT', host: 'github.com' },
    { id: 'gl', kind: 'ssh', label: 'GitLab SSH', host: 'gitlab.company' },
    { id: 'glp', kind: 'ssh', label: 'GitLab SSH 2222', host: 'gitlab.company', sshUser: 'deploy', sshPort: 2222 },
];

let repoData;
let previewRows;
let calls;
let switchImpl;
let repointImpl;
let testImpl;
let credList;

function row(id, status, extra = {}) {
    return {
        repositoryId: id, name: id, currentUrl: `https://github.com/org/${id}.git`,
        proposedUrl: `git@gitlab.company:org/${id}.git`, status, urlChanges: ['transport', 'host'], ...extra,
    };
}

beforeEach(() => {
    document.body.innerHTML = '';
    calls = { switch: [], repoint: [], test: [], preview: [] };
    credList = CREDS;
    repoData = {
        a: { id: 'a', name: 'a', url: 'https://github.com/org/a.git' },
        b: { id: 'b', name: 'b', url: 'git@github.com:org/b.git' },
    };
    previewRows = [row('a', 'ready'), row('b', 'ready')];
    switchImpl = async () => ({ repository: {}, clones: [clone('updated')], skippedStores: [] });
    repointImpl = async () => ({ clones: [clone('updated')], skippedStores: [] });
    testImpl = async () => ({ ok: true, message: 'ok' });
    api.config.credentials.list = async () => credList;
    api.repositories.get = async (id) => repoData[id];
    api.repositories.credentialSwitch.preview = async (d) => { calls.preview.push(d); return { credentialId: d.credentialId, rows: previewRows }; };
    api.repositories.switchCredential = async (id, d) => { calls.switch.push({ id, d }); return switchImpl(id, d); };
    api.repositories.repoint = async (id, o) => { calls.repoint.push({ id, o }); return repointImpl(id, o); };
    api.repositories.connectionTest = async (d) => { calls.test.push(d); return testImpl(d); };
});

const q = (sel) => document.querySelector(sel);
const qa = (sel) => Array.from(document.querySelectorAll(sel));
const byText = (sel, text) => qa(sel).find((n) => n.textContent.trim() === text || n.textContent.startsWith(text));
const status = () => q('[role="status"]').textContent;

async function open(ids = ['a', 'b'], onClosed) {
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    const wiz = showCredentialSwitchWizard({ repositoryIds: ids, onClosed });
    await wiz.ready;
    return { wiz, trigger };
}

async function toStage2(credId = 'gl', ids) {
    const ctx = await open(ids);
    q(`input[value="${credId}"]`).click();
    q(`input[value="${credId}"]`).dispatchEvent(new window.Event('change', { bubbles: true }));
    byText('button', 'Next').click();
    await tick();
    return ctx;
}

test('helpers parse remotes and describe URL forms', () => {
    assert.deepEqual(describeRemote('https://github.com/o/r.git'), { host: 'github.com', transport: 'HTTPS' });
    assert.deepEqual(describeRemote('git@github.com:o/r.git'), { host: 'github.com', transport: 'SSH' });
    assert.deepEqual(describeRemote('ssh://git@h.example:2222/o/r.git'), { host: 'h.example', transport: 'SSH' });
    assert.equal(describeUrlForm(CREDS[0]), 'https://github.com/…');
    assert.equal(describeUrlForm(CREDS[1]), 'git@gitlab.company:…');
    assert.equal(describeUrlForm(CREDS[2]), 'ssh://deploy@gitlab.company:2222/…');
});

test('buildSshTestCommand whitelists host, user and port', () => {
    assert.equal(buildSshTestCommand('gitlab.company', 'git'), 'ssh -T git@gitlab.company');
    assert.equal(buildSshTestCommand('gitlab.company', 'deploy', 2222), 'ssh -T -p 2222 deploy@gitlab.company');
    assert.equal(buildSshTestCommand('[::1]', 'git'), 'ssh -T git@[::1]');
    for (const host of ['h$(cmd)', 'h;cmd', 'h`cmd`', 'h x', 'h|x', '-oProxyCommand=x', '']) {
        assert.equal(buildSshTestCommand(host, 'git'), null, host);
    }
    assert.equal(buildSshTestCommand('h.example', 'g;x'), null);
    assert.equal(buildSshTestCommand('h.example', '-oFoo'), null);
    assert.equal(buildSshTestCommand('h.example', 'git', '22;x'), null);
    assert.equal(buildSshTestCommand('h.example', 'git', 70000), null);
    assert.equal(buildSshTestCommand('h.example', 'git', 0), null);
});

test('stage 1: fieldset per host, radios with type and URL form, host-change note, layout hooks', async () => {
    await open();
    assert.equal(q('.modal-title').textContent, 'Change credential');
    assert.ok(q('.modal').classList.contains('modal--wide'));
    const sets = qa('fieldset');
    assert.equal(sets.length, 2);
    assert.deepEqual(sets.map((s) => s.querySelector('legend').textContent), ['github.com', 'gitlab.company']);
    assert.equal(qa('input[type="radio"]').length, 3);
    assert.match(q('fieldset label').textContent, /GitHub PAT — Token — https:\/\/github\.com\/…/);
    assert.match(sets[1].textContent, /GitLab SSH — SSH — git@gitlab\.company:…/);
    assert.equal(document.activeElement.textContent, 'Step 1 of 2: Choose a credential');
    assert.equal(document.activeElement.getAttribute('tabindex'), '-1');
    assert.equal(byText('button', 'Next').disabled, true);

    q('input[value="gl"]').click();
    assert.equal(q('.credential-wizard-host-note').textContent, 'Repositories on github.com will be moved to gitlab.company');
    assert.equal(byText('button', 'Next').disabled, false);
    q('input[value="old"]').click();
    assert.equal(q('.credential-wizard-host-note').textContent, '');
});

test('stage 1 empty state links to Settings and closes the wizard first', async () => {
    credList = [];
    const closedWith = [];
    const { } = await open(['a'], (r) => closedWith.push(r));
    assert.match(document.body.textContent, /No credentials configured/);
    const link = q('a');
    assert.equal(link.textContent, 'Open Settings (closes this dialog)');
    assert.equal(link.getAttribute('href'), '#/settings');
    link.addEventListener('click', (e) => e.preventDefault());
    link.click();
    assert.equal(q('.modal-overlay'), null);
    assert.deepEqual(closedWith, [{ applied: false }]);
});

test('stage 2 review: inputs, statuses, urlChanges, blocked reasons, summary, region, no per-row test', async () => {
    previewRows = [
        row('a', 'ready'),
        row('b', 'unchanged', { urlChanges: [] }),
        row('c', 'conflict', { conflictWith: 'a' }),
        row('d', 'invalid', { proposedUrl: null }),
    ];
    repoData.c = { id: 'c', name: 'c', url: 'https://github.com/org/c.git' };
    repoData.d = { id: 'd', name: 'd', url: 'https://github.com/org/d.git' };
    await toStage2('gl', ['a', 'b', 'c', 'd']);

    assert.equal(q('.modal-title').textContent, 'Change credential');
    assert.equal(document.activeElement.textContent, 'Step 2 of 2: Review and apply');
    assert.equal(status(), 'Step 2 of 2: Review and apply');
    assert.deepEqual(calls.preview, [{ repositoryIds: ['a', 'b', 'c', 'd'], credentialId: 'gl' }]);

    const region = q('[role="region"]');
    assert.equal(region.getAttribute('aria-label'), 'Credential switch review');
    assert.equal(region.getAttribute('tabindex'), '0');
    assert.ok(region.querySelector('td.url-text'));
    assert.ok(q('input[aria-label="Proposed URL for a"]'));

    const statuses = qa('.credential-wizard-status-text').map((n) => n.textContent);
    assert.deepEqual(statuses, ['Ready', 'No change — refresh clones only', 'Conflict', 'Invalid']);
    assert.match(region.textContent, /Changes: transport, host/);

    const c = q('input[aria-label="Proposed URL for c"]');
    assert.equal(c.disabled, true);
    assert.match(document.getElementById(c.getAttribute('aria-describedby')).textContent, /already uses this URL/);
    assert.equal(q('input[aria-label="Proposed URL for d"]').disabled, true);
    assert.equal(q('input[aria-label="Proposed URL for a"]').disabled, false);

    assert.equal(q('.credential-wizard-summary').textContent, '4 repositories on 1 host: github.com (4, HTTPS)');
    assert.equal(qa('button').filter((b) => b.textContent === 'Test connection').length, 1);
    assert.equal(qa('[aria-live]').length, 1);
    assert.ok(byText('button', 'Apply to 2 repositories (2 skipped)'));
});

test('summary line names mixed hosts and transports', async () => {
    previewRows = [row('a', 'ready'), row('b', 'ready', { currentUrl: 'git@gitlab.old:org/b.git' })];
    await toStage2();
    assert.equal(q('.credential-wizard-summary').textContent, '2 repositories on 2 hosts: github.com (1, HTTPS), gitlab.old (1, SSH)');
});

test('Back returns to stage 1 and moves focus to its heading', async () => {
    await toStage2();
    byText('button', 'Back').click();
    assert.equal(document.activeElement.textContent, 'Step 1 of 2: Choose a credential');
    assert.equal(status(), 'Step 1 of 2: Choose a credential');
    assert.equal(q('input[value="gl"]').checked, true);
});

test('Tab trap cycles within the new stage controls', async () => {
    await toStage2();
    const focusable = qa('.modal button, .modal input, .modal [tabindex="0"]').filter((n) => !n.disabled);
    const last = focusable[focusable.length - 1];
    last.focus();
    const ev = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true);
    assert.equal(document.activeElement, focusable[0]);
});

test('test connection probes the first ready row, shows pending state, copy button, discards stale', async () => {
    previewRows = [row('a', 'conflict'), row('b', 'ready')];
    let release;
    testImpl = () => new Promise((resolve) => { release = resolve; });
    await toStage2();
    const btn = byText('button', 'Test connection');
    btn.click();
    assert.equal(btn.textContent, 'Testing…');
    assert.equal(btn.getAttribute('aria-busy'), 'true');
    assert.equal(btn.disabled, true);
    assert.deepEqual(calls.test, [{ url: 'git@gitlab.company:org/b.git', credentialId: 'gl' }]);
    release({ ok: false, category: 'host-key-unknown', hint: 'Run ssh -T', message: 'm' });
    await tick();
    assert.match(q('.credential-wizard-test-result').textContent, /Connection to git@gitlab\.company:org\/b\.git failed/);
    assert.match(status(), /git@gitlab\.company:org\/b\.git/);
    assert.equal(q('.credential-wizard-test-result code').textContent, 'ssh -T git@gitlab.company');
    assert.ok(q('.credential-wizard-test-result .copy-button'));
    assert.equal(btn.disabled, false);

    // stale: edit the URL while a test is in flight
    testImpl = () => new Promise((resolve) => { release = resolve; });
    btn.click();
    const input = q('input[aria-label="Proposed URL for b"]');
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    release({ ok: true, message: 'ok' });
    await tick();
    assert.equal(q('.credential-wizard-test-result').textContent, '');
});

test('apply gating: all rows blocked makes Apply aria-disabled with reason and a no-op', async () => {
    previewRows = [row('a', 'conflict'), row('b', 'invalid')];
    await toStage2();
    const apply = byText('button', 'Apply');
    assert.equal(apply.getAttribute('aria-disabled'), 'true');
    assert.match(document.body.textContent, /All selected repositories are blocked/);
    apply.click();
    await tick();
    assert.equal(calls.switch.length, 0);
});

test('apply loop: in order, progress, busy gating, results, summary, close, onClosed after focus restore', async () => {
    const trace = [];
    const closed = [];
    previewRows = [row('a', 'ready'), row('b', 'conflict'), row('c', 'unchanged', { urlChanges: [] })];
    repoData.c = { id: 'c', name: 'c', url: 'https://github.com/org/c.git' };
    const releases = [];
    switchImpl = (id) => new Promise((resolve) => {
        releases.push(() => resolve({ repository: {}, clones: [clone('updated'), clone('failed', { ...WS, workspaceId: 'X' }, { error: 'x' })], skippedStores: [] }));
    });
    const { trigger } = await open(['a', 'b', 'c'], (r) => closed.push({ ...r, focused: document.activeElement === trigger }));
    q('input[value="gl"]').click();
    byText('button', 'Next').click();
    await tick();
    const origBeforeUnload = window.addEventListener;
    let beforeUnload = 0;
    window.addEventListener = (type, ...r) => { if (type === 'beforeunload') beforeUnload += 1; return origBeforeUnload.call(window, type, ...r); };

    q('input[aria-label="Proposed URL for a"]').value = 'git@gitlab.company:grp/a.git';
    const apply = byText('button', 'Apply');
    apply.click();
    await tick();

    assert.equal(status(), 'Updating repository 1 of 2…');
    assert.equal(q('input[aria-label="Proposed URL for a"]').disabled, true);
    assert.equal(byText('button', 'Back').disabled, true);
    assert.equal(apply.disabled, true);
    const closeBtn = byText('button', 'Close');
    assert.equal(closeBtn.getAttribute('aria-disabled'), 'true');
    assert.match(document.body.textContent, /You can close this once all updates have finished/);
    assert.equal(qa('.credential-wizard-status-text')[2].textContent, 'Pending');

    // Escape + backdrop ignored while busy; Close inert
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    q('.modal-overlay').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    closeBtn.click();
    assert.ok(q('.modal-overlay'));

    assert.deepEqual(calls.switch, [{ id: 'a', d: { credentialId: 'gl', url: 'git@gitlab.company:grp/a.git' } }]);
    releases[0]();
    await tick();
    assert.equal(status(), 'Updating repository 2 of 2…');
    assert.deepEqual(calls.switch.map((c) => c.id), ['a', 'c']);
    releases[1]();
    await tick();

    assert.equal(beforeUnload, 0);
    window.addEventListener = origBeforeUnload;
    assert.equal(qa('.credential-wizard-status-text')[0].textContent, 'Done: 1 of 2 clones updated, 1 failed');
    assert.equal(qa('.clone-results').length, 2);
    assert.equal(status(), '2 repositories: 0 done, 2 failed, 1 skipped');
    assert.equal(document.activeElement.textContent, '2 repositories: 0 done, 2 failed, 1 skipped');
    assert.equal(closeBtn.getAttribute('aria-disabled'), null);

    byText('button', 'Close').click();
    assert.equal(q('.modal-overlay'), null);
    assert.deepEqual(closed, [{ applied: true, focused: true }]);
    void trace;
});

test('Escape closes the idle wizard with applied false', async () => {
    const closed = [];
    await open(['a'], (r) => closed.push(r));
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.deepEqual(closed, [{ applied: false }]);
});

test('failed switch offers Retry that re-posts switchCredential; busy toggled once each way', async () => {
    let fail = true;
    switchImpl = async () => { if (fail) throw new Error('boom'); return { repository: {}, clones: [clone('updated')], skippedStores: [] }; };
    previewRows = [row('a', 'ready')];
    const { wiz } = await toStage2('gl', ['a']);
    const busy = [];
    const orig = wiz.shell.setBusy;
    wiz.shell.setBusy = (v) => { busy.push(v); orig(v); };
    byText('button', 'Apply').click();
    await tick();
    assert.deepEqual(busy, [true, false]);
    assert.equal(q('.credential-wizard-status-text').textContent, 'Failed: boom');
    assert.equal(q('[role="alert"]').textContent, 'a: Failed: boom');
    const retry = q('button[aria-label="Retry a"]');
    fail = false;
    retry.click();
    await tick();
    assert.equal(calls.switch.length, 2);
    assert.equal(q('.credential-wizard-status-text').textContent, 'Done: 1 of 1 clones updated');
    assert.equal(status(), '1 repository: 1 done, 0 failed');
    assert.equal(qa('button[aria-label="Retry a"]').length, 0);
});

test('repository with only failed clones retries via repoint; failed clone retries individually', async () => {
    switchImpl = async () => ({ repository: {}, clones: [clone('failed', WS, { error: 'locked' })], skippedStores: [] });
    previewRows = [row('a', 'ready')];
    await toStage2('gl', ['a']);
    byText('button', 'Apply').click();
    await tick();
    assert.equal(q('.credential-wizard-status-text').textContent, 'Done: 0 of 1 clones updated, 1 failed');

    q('button[aria-label="Retry a"]').click();
    await tick();
    assert.deepEqual(calls.repoint, [{ id: 'a', o: undefined }]);
    assert.equal(calls.switch.length, 1);
    assert.equal(status(), '1 repository: 1 done, 0 failed');

    // individual clone retry
    switchImpl = async () => ({ repository: {}, clones: [clone('failed', WS, { error: 'x' })], skippedStores: [] });
    document.body.innerHTML = '';
    await toStage2('gl', ['a']);
    byText('button', 'Apply').click();
    await tick();
    q('.clone-results button[aria-label="Retry proj / DEV"]').click();
    await tick();
    assert.deepEqual(calls.repoint.at(-1), { id: 'a', o: { target: WS } });
});

test('single mode, token rotation (same host) and SSH to HTTPS previews', async () => {
    repoData = { a: { id: 'a', name: 'a', url: 'https://github.com/org/a.git' } };
    previewRows = [{ repositoryId: 'a', name: 'a', currentUrl: 'git@github.com:org/a.git', proposedUrl: 'https://github.com/org/a.git', status: 'ready', urlChanges: ['transport'] }];
    await toStage2('old', ['a']);
    assert.equal(q('.credential-wizard-host-note') , null);
    assert.equal(q('.credential-wizard-summary').textContent, '1 repository on 1 host: github.com (1, SSH)');
    assert.match(q('[role="region"]').textContent, /Changes: transport/);
    assert.equal(q('input[aria-label="Proposed URL for a"]').value, 'https://github.com/org/a.git');

    document.body.innerHTML = '';
    previewRows = [{ repositoryId: 'a', name: 'a', currentUrl: 'https://github.com/org/a.git', proposedUrl: 'https://github.com/org/a.git', status: 'unchanged', urlChanges: [] }];
    await toStage2('old', ['a']);
    assert.match(q('[role="region"]').textContent, /No URL change/);
    assert.ok(byText('button', 'Apply to 1 repository'));
});

test('keyboard-only walkthrough completes both stages', async () => {
    const closed = [];
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    trigger.focus();
    const wiz = showCredentialSwitchWizard({ repositoryIds: ['a'], onClosed: (r) => closed.push({ ...r, focused: document.activeElement === trigger }) });
    await wiz.ready;
    previewRows = [row('a', 'ready')];
    const radio = q('input[value="gl"]');
    radio.focus();
    radio.checked = true; // Space
    radio.dispatchEvent(new window.Event('change', { bubbles: true }));
    const next = byText('button', 'Next');
    next.focus();
    next.click(); // Enter on a button fires click
    await tick();
    const apply = byText('button', 'Apply');
    apply.focus();
    apply.click();
    await tick();
    byText('button', 'Close').focus();
    byText('button', 'Close').click();
    assert.deepEqual(closed, [{ applied: true, focused: true }]);
});
