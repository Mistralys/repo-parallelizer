/**
 * Unit tests for views/repository-remotes-section.js — WP-011.
 *   node --test gui/public/js/views/repository-remotes-section.test.mjs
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
const { buildRepositoryRemotesSection, sshHostFromUrl } = await import('./repository-remotes-section.js');

const tick = async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 0)); };

const MAIN = { kind: 'main' };
const WS = (id) => ({ kind: 'workspace', projectId: 'proj', workspaceId: id });
const clone = (target, matches, currentUrl = 'https://h/x.git') => ({ target, location: '', currentUrl, matches });

let remotesData;
let remotesCalls;
let repointCalls;
let repointImpl;
let testImpl;

beforeEach(() => {
    document.body.innerHTML = '';
    remotesCalls = 0;
    repointCalls = [];
    remotesData = { clones: [clone(MAIN, true), clone(WS('DEV'), false)], skippedStores: [] };
    repointImpl = async () => ({
        clones: [{ target: WS('DEV'), location: '', outcome: 'updated', oldUrl: null, newUrl: null }],
        skippedStores: [],
    });
    testImpl = async () => ({ ok: true, message: 'Reachable' });
    api.repositories.remotes = async () => { remotesCalls += 1; return remotesData; };
    api.repositories.repoint = async (id, opts) => { repointCalls.push({ id, opts }); return repointImpl(); };
    api.repositories.connectionTest = async () => testImpl();
});

async function mount(repo = { id: 'r', url: 'git@gitlab.example.com:grp/r.git' }) {
    const section = buildRepositoryRemotesSection(repo);
    document.body.appendChild(section.element);
    await tick();
    return section;
}

const btn = (el, text) => Array.from(el.querySelectorAll('button')).find((b) => b.textContent === text);

test('sshHostFromUrl handles scp-style, ssh:// and https URLs', () => {
    assert.equal(sshHostFromUrl('git@gitlab.example.com:grp/r.git'), 'gitlab.example.com');
    assert.equal(sshHostFromUrl('ssh://git@host.example:2222/grp/r.git'), 'host.example');
    assert.equal(sshHostFromUrl('https://github.com/a/b.git'), null);
});

test('shows location, monospace URL, Matches/Differs and the summary line', async () => {
    const { element } = await mount();
    const rows = element.querySelectorAll('tbody tr');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].cells[0].textContent, 'Main folder');
    assert.equal(rows[0].cells[2].textContent, 'Matches');
    assert.equal(rows[1].cells[0].textContent, 'proj / DEV');
    assert.equal(rows[1].cells[2].textContent, 'Differs');
    assert.ok(rows[1].cells[1].classList.contains('url-text'));
    assert.equal(element.querySelector('.remotes-summary').textContent, '2 clones · 1 match · 1 differ');
    assert.ok(element.querySelector('.clone-list').tabIndex === 0);
    assert.equal(element.querySelectorAll('[role="status"]').length, 1);
    assert.equal(element.querySelectorAll('[role="alert"]').length, 1);
});

test('shows skipped stores as text', async () => {
    remotesData = { clones: [], skippedStores: ['a', 'b'] };
    const { element } = await mount();
    assert.equal(element.querySelector('.remotes-skipped').textContent, "2 stores unavailable — their clones aren't listed");
});

test('Update clones is aria-disabled with a note when everything matches, and posts nothing', async () => {
    remotesData = { clones: [clone(MAIN, true)], skippedStores: [] };
    const { element } = await mount();
    const update = btn(element, 'Update clones');
    assert.equal(update.getAttribute('aria-disabled'), 'true');
    assert.equal(element.querySelector('.remotes-note').textContent, 'All clones already match');
    update.click();
    await tick();
    assert.equal(repointCalls.length, 0);
});

test('Update clones posts one repoint, renders results, announces the summary and refreshes', async () => {
    const { element } = await mount();
    const callsBefore = remotesCalls;
    let release;
    repointImpl = () => new Promise((resolve) => {
        release = () => resolve({
            clones: [{ target: WS('DEV'), location: '', outcome: 'updated', oldUrl: null, newUrl: null }],
            skippedStores: [],
        });
    });

    const update = btn(element, 'Update clones');
    update.click();
    assert.equal(update.textContent, 'Updating clones…');
    release();
    await tick();

    assert.deepEqual(repointCalls, [{ id: 'r', opts: {} }]);
    assert.equal(element.querySelector('[role="status"]').textContent, '1 of 1 clones updated');
    assert.ok(element.querySelector('.remotes-results .clone-results'));
    assert.equal(remotesCalls, callsBefore + 1);
    assert.equal(element.querySelector('[role="alert"]').textContent, '');
});

test('failures go to the alert region', async () => {
    const { element } = await mount();
    repointImpl = async () => ({
        clones: [{ target: WS('DEV'), location: '', outcome: 'failed', error: 'bad', oldUrl: null, newUrl: null }],
        skippedStores: [],
    });
    btn(element, 'Update clones').click();
    await tick();
    assert.match(element.querySelector('[role="alert"]').textContent, /1 clone could not be updated/);
});

test('Test connection shows Testing… with aria-busy while pending, then category, hint and a copy button', async () => {
    const { element } = await mount();
    let release;
    testImpl = () => new Promise((resolve) => {
        release = () => resolve({ ok: false, category: 'host-key-unknown', hint: 'Accept the host key', message: 'm' });
    });

    const test_ = btn(element, 'Test connection');
    test_.click();
    const pending = btn(element, 'Testing…');
    assert.ok(pending);
    assert.equal(pending.disabled, true);
    assert.equal(pending.getAttribute('aria-busy'), 'true');
    assert.equal(element.querySelector('[role="status"]').textContent, 'Testing…');

    release();
    await tick();

    const after = btn(element, 'Test connection');
    assert.equal(after.hasAttribute('aria-busy'), false);
    assert.equal(after.disabled, false);
    const status = element.querySelector('[role="status"]').textContent;
    assert.match(status, /host-key-unknown/);
    assert.match(status, /Accept the host key/);
    const copy = element.querySelector('.copy-button button');
    assert.ok(copy);
    assert.equal(copy.getAttribute('aria-label'), 'Copy ssh -T git@gitlab.example.com');
});

test('no copy button for an https repository', async () => {
    const { element } = await mount({ id: 'r', url: 'https://github.com/a/b.git' });
    testImpl = async () => ({ ok: false, category: 'unreachable', hint: 'h', message: 'm' });
    btn(element, 'Test connection').click();
    await tick();
    assert.equal(element.querySelector('.copy-button'), null);
});

test('refresh() updates in place so focus on the section buttons survives; cleanup stops updates', async () => {
    const section = await mount();
    const update = btn(section.element, 'Update clones');
    update.focus();
    remotesData = { clones: [clone(MAIN, true), clone(WS('DEV'), true)], skippedStores: [] };

    await section.refresh();

    assert.equal(btn(section.element, 'Update clones'), update);
    assert.equal(document.activeElement, update);
    assert.equal(update.getAttribute('aria-disabled'), 'true');

    section.cleanup();
    remotesData = { clones: [], skippedStores: [] };
    await section.refresh();
    assert.equal(section.element.querySelector('.remotes-summary').textContent, '2 clones · 2 match · 0 differ');
});
