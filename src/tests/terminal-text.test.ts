import { test } from 'node:test';
import assert from 'node:assert/strict';

import { toJsonTerminalSafe, toTerminalSafe } from '../utils/terminal-text.js';

test('toTerminalSafe escapes ESC, CR, TAB, NUL, DEL and the C1 CSI', () => {
    assert.strictEqual(toTerminalSafe('\x1b[31m'), '\\x1b[31m');
    assert.strictEqual(toTerminalSafe('a\rb'), 'a\\x0db');
    assert.strictEqual(toTerminalSafe('a\tb'), 'a\\x09b');
    assert.strictEqual(toTerminalSafe('a\0b'), 'a\\x00b');
    assert.strictEqual(toTerminalSafe('a\x7fb'), 'a\\x7fb');
    assert.strictEqual(toTerminalSafe('a\u009bb'), 'a\\x9bb');
    assert.strictEqual(toTerminalSafe('\x0b\x1f\x80\x9f'), '\\x0b\\x1f\\x80\\x9f');
});

test('toTerminalSafe keeps LF and printable Unicode unchanged', () => {
    const text = 'line one\nline two\n\u00a0 caf\u00e9 \u4e2d\u6587 \ud83d\ude00 \u00a1';
    assert.strictEqual(toTerminalSafe(text), text);
    assert.strictEqual(toTerminalSafe(''), '');
});

test('toJsonTerminalSafe leaves no raw DEL or C1 and parses to the identical value', () => {
    const value = {
        name: 'a\x7fb\u0080c\u009bd\u009fe',
        nested: ['\x1b[31m', 'plain \u00e9', { k: '\r\n\t' }],
        n: 5,
        flag: true,
        nothing: null,
    };
    const safe = toJsonTerminalSafe(JSON.stringify(value, null, 2));
    assert.ok(!/[\u007f-\u009f]/.test(safe), 'no raw DEL/C1 remains');
    assert.deepStrictEqual(JSON.parse(safe), value);
});

const ESCAPED_UNICODE: number[] = [
    0x2028, 0x2029,
    0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
    0x2066, 0x2067, 0x2068, 0x2069,
];

function escapeOf(code: number): string {
    return `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;
}

test('toTerminalSafe escapes line separators and strong bidi controls as \\uNNNN', () => {
    for (const code of ESCAPED_UNICODE) {
        const char = String.fromCharCode(code);
        assert.strictEqual(toTerminalSafe(`a${char}b`), `a${escapeOf(code)}b`);
    }
    assert.strictEqual(toTerminalSafe('\u202e'), '\\u202E');
    assert.strictEqual(toTerminalSafe('\u2028'), '\\u2028');
});

test('toTerminalSafe leaves weak directional marks, LF and RTL letters unchanged', () => {
    const text = 'a\u200eb\u200fc\u061cd\nשלום مرحبا';
    assert.strictEqual(toTerminalSafe(text), text);
});

test('toJsonTerminalSafe escapes the Unicode set and parses to the identical value', () => {
    const value = {
        s: ESCAPED_UNICODE.map((c) => String.fromCharCode(c)).join(''),
        weak: 'x\u200ey\u200fz\u061c',
    };
    const safe = toJsonTerminalSafe(JSON.stringify(value));
    for (const code of ESCAPED_UNICODE) {
        assert.ok(!safe.includes(String.fromCharCode(code)), `no raw U+${code.toString(16)}`);
        assert.ok(safe.includes(escapeOf(code)), `escape for U+${code.toString(16)}`);
    }
    assert.ok(safe.includes('\u200e') && safe.includes('\u200f') && safe.includes('\u061c'));
    assert.deepStrictEqual(JSON.parse(safe), value);
});

test('toJsonTerminalSafe leaves JSON without those characters untouched', () => {
    const json = JSON.stringify({ a: 'b', c: [1, 2] }, null, 2);
    assert.strictEqual(toJsonTerminalSafe(json), json);
});
