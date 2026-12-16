/**
 * Unit tests for the "SSH and Switching Credentials" section of views/docs-git-tokens.js (WP-015).
 *
 * Run individually with:
 *   node --test 'gui/public/js/views/docs-git-tokens.test.mjs'
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://localhost/' });
globalThis.document = dom.window.document;
globalThis.window = dom.window;

const { renderDocsGitTokens } = await import('./docs-git-tokens.js');

function renderSection() {
    const container = document.createElement('div');
    renderDocsGitTokens(container, {});
    const h2 = [...container.querySelectorAll('h2')].find((h) => h.textContent === 'SSH and Switching Credentials');
    assert.ok(h2, 'section heading present');
    return h2.parentElement;
}

test('workflow is an ordered list mentioning Change credential and Update clones', () => {
    const section = renderSection();
    const ol = section.querySelector('ol');
    assert.ok(ol);
    assert.ok(ol.children.length >= 4);
    assert.match(ol.textContent, /Change credential/);
    assert.match(ol.textContent, /Update clones/);
});

test('every command is in pre/code with a copy button', () => {
    const section = renderSection();
    const blocks = [...section.querySelectorAll('pre > code')];
    const texts = blocks.map((b) => b.textContent);
    assert.ok(texts.some((t) => t.includes('ssh -T git@<host>')));
    assert.ok(texts.some((t) => t.includes('ssh-add')));
    assert.ok(texts.some((t) => t.includes('IdentityFile')));
    for (const code of blocks) {
        const next = code.parentElement.nextElementSibling;
        assert.ok(next && next.classList.contains('copy-button'), 'copy button follows block');
    }
});

test('section covers the required topics and has no re-point wording', () => {
    const text = renderSection().textContent;
    assert.match(text, /holds no key/);
    assert.match(text, /ssh-agent/);
    assert.match(text, /Windows/);
    assert.match(text, /~\/\.ssh\/config/);
    assert.doesNotMatch(text, /re-?point/i);
});
