/**
 * Unit tests for components/breadcrumb.js — landmark, current page, links,
 * router navigation and modified-click handling.
 *
 * Run individually with:
 *   node --test gui/public/js/components/breadcrumb.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: 'http://localhost/' });
const { window } = dom;
globalThis.document = window.document;
globalThis.window = window;

const { buildBreadcrumb } = await import('./breadcrumb.js');

const ITEMS = [
    { label: 'Projects', href: '#/' },
    { label: 'my project', href: '#/projects/my%20project' },
    { label: 'DEV' },
];

test('renders a named nav landmark with an ordered list', () => {
    const nav = buildBreadcrumb(ITEMS);
    assert.equal(nav.tagName, 'NAV');
    assert.equal(nav.getAttribute('aria-label'), 'Breadcrumb');
    assert.equal(nav.querySelector('ol.breadcrumb-list').children.length, ITEMS.length);
});

test('ancestors are links, the last item is the current page', () => {
    const nav = buildBreadcrumb(ITEMS);
    const links = [...nav.querySelectorAll('a.breadcrumb-link')];
    assert.deepEqual(links.map((a) => a.textContent), ['Projects', 'my project']);
    assert.deepEqual(links.map((a) => a.getAttribute('href')), ['#/', '#/projects/my%20project']);
    const current = nav.querySelector('[aria-current="page"]');
    assert.equal(current.textContent, 'DEV');
    assert.equal(current.tagName, 'SPAN');
    assert.equal(nav.querySelectorAll('a').length, 2);
});

test('the last item is the current page even when it carries an href', () => {
    const nav = buildBreadcrumb([{ label: 'A', href: '#/a' }, { label: 'B', href: '#/b' }]);
    assert.equal(nav.querySelectorAll('a').length, 1);
    assert.equal(nav.querySelector('[aria-current="page"]').textContent, 'B');
});

test('a non-last item without href renders as plain text', () => {
    const nav = buildBreadcrumb([{ label: 'A' }, { label: 'B' }]);
    assert.equal(nav.querySelectorAll('a').length, 0);
    assert.equal(nav.querySelector('li').textContent, 'A');
});

test('labels are inserted as text, not HTML', () => {
    const nav = buildBreadcrumb([{ label: '<b>x</b>', href: '#/' }, { label: '<i>y</i>' }]);
    assert.equal(nav.querySelector('b'), null);
    assert.equal(nav.querySelector('i'), null);
    assert.equal(nav.querySelector('a').textContent, '<b>x</b>');
});

test('with a router, a plain click navigates via the router', () => {
    const calls = [];
    const nav = buildBreadcrumb(ITEMS, { navigate: (h) => calls.push(h) });
    const ev = new window.MouseEvent('click', { bubbles: true, cancelable: true });
    nav.querySelectorAll('a')[1].dispatchEvent(ev);
    assert.deepEqual(calls, ['#/projects/my%20project']);
    assert.equal(ev.defaultPrevented, true);
});

test('with a router, modified clicks keep the browser default', () => {
    const calls = [];
    const nav = buildBreadcrumb(ITEMS, { navigate: (h) => calls.push(h) });
    const ev = new window.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    nav.querySelector('a').dispatchEvent(ev);
    assert.deepEqual(calls, []);
    assert.equal(ev.defaultPrevented, false);
});

test('without a router, links are left to native hash navigation', () => {
    const nav = buildBreadcrumb(ITEMS);
    const ev = new window.MouseEvent('click', { bubbles: true, cancelable: true });
    nav.querySelector('a').dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false);
});
