/**
 * Unit tests for components/store-trust-warning.js (WP-022).
 *
 * AC: the warning renders the STORE_TRUST_WARNING text; the acknowledgement
 * checkbox reports its state; the duplicated notice texts match the server
 * constants in src/models/store/store-trust.ts (drift guard).
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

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

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { buildStoreTrustWarning, STORE_TRUST_WARNING, STORE_DISCONNECT_NOTICE } =
    await import('./store-trust-warning.js');

test('renders the trust warning text and an unchecked acknowledgement box', () => {
    const w = buildStoreTrustWarning();
    assert.ok(w.element.textContent.includes(STORE_TRUST_WARNING));
    assert.ok(w.element.textContent.includes('I trust this store'));
    assert.strictEqual(w.checkbox.checked, false);
    assert.strictEqual(w.isAcknowledged(), false);
});

test('onChange reports the checkbox state', () => {
    const seen = [];
    const w = buildStoreTrustWarning({ onChange: (v) => seen.push(v) });
    w.checkbox.checked = true;
    w.checkbox.dispatchEvent(new window.Event('change'));
    w.checkbox.checked = false;
    w.checkbox.dispatchEvent(new window.Event('change'));
    assert.deepStrictEqual(seen, [true, false]);
});

test('duplicated notice texts match src/models/store/store-trust.ts', () => {
    const src = readFileSync(fileURLToPath(new URL('../../../../src/models/store/store-trust.ts', import.meta.url)), 'utf8');
    const literal = (name) => {
        const m = new RegExp('export const ' + name + ' =([^;]+);').exec(src);
        assert.ok(m, name + ' not found');
        return [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]).join('');
    };
    assert.strictEqual(STORE_TRUST_WARNING, literal('STORE_TRUST_WARNING'));
    assert.strictEqual(STORE_DISCONNECT_NOTICE, literal('STORE_DISCONNECT_NOTICE'));
});
