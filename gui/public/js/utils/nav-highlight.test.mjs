/**
 * Tests for utils/nav-highlight.js against the real index.html nav.
 *
 * Run individually with:
 *   node --test gui/public/js/utils/nav-highlight.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const indexHtml = readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8');
const dom = new JSDOM(indexHtml, { url: 'http://localhost/' });
const { window } = dom;

globalThis.document = window.document;
globalThis.window = window;
globalThis.location = window.location;

const { initNavHighlight } = await import('./nav-highlight.js');
initNavHighlight();

/** Navigate and wait for the hashchange handler. */
async function go(hash) {
    window.location.hash = hash;
    await new Promise((resolve) => setTimeout(resolve, 20));
}

const link = (href) => document.querySelector(`.nav-link[href="${href}"]`);

test('Templates link precedes Settings in the nav order', () => {
    const hrefs = [...document.querySelectorAll('.nav-links .nav-link')].map((a) => a.getAttribute('href'));
    assert.ok(hrefs.includes('#/templates'));
    assert.equal(hrefs.indexOf('#/templates') + 1, hrefs.indexOf('#/settings'));
});

test('Templates is active on #/templates, Settings is not', async () => {
    await go('#/templates');
    assert.ok(link('#/templates').classList.contains('active'));
    assert.ok(!link('#/settings').classList.contains('active'));
});

test('Templates stays active on a sub-route', async () => {
    await go('#/templates/some-id');
    assert.ok(link('#/templates').classList.contains('active'));
    assert.ok(!link('#/settings').classList.contains('active'));
    assert.ok(!link('#/').classList.contains('active'));
});

test('Settings is active on #/settings and Templates is not', async () => {
    await go('#/settings');
    assert.ok(link('#/settings').classList.contains('active'));
    assert.ok(!link('#/templates').classList.contains('active'));
});
