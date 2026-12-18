import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseVariableContent } from '../models/variables/variable-syntax.js';

test('parses a live command with position', () => {
    const { segments } = parseVariableContent('a\nbb {showvar: $PROJECT.ID} c');
    assert.deepEqual(segments, [
        { kind: 'literal', text: 'a\nbb ' },
        { kind: 'command', name: 'showvar', args: [{ kind: 'variable', name: 'PROJECT.ID' }], offset: 5, line: 2, column: 4 },
        { kind: 'literal', text: ' c' },
    ]);
});

test('unknown commands and stray braces stay literal', () => {
    const text = '{foo: $X} {"a": {"b": 1}} {showvar $X} {showvar} }';
    assert.deepEqual(parseVariableContent(text).segments, [{ kind: 'literal', text }]);
});

test('reports syntax issues with position', () => {
    const cases: Array<[string, string]> = [
        ['{showvar: $lower}', 'Invalid variable name'],
        ['{showvar: }', 'exactly one variable'],
        ['{showvar: $A $B}', 'exactly one variable'],
        ['{showvar: $A "x"}', 'no quoted parameters'],
        ['{showvar: $A', 'not closed'],
        ['{showvar: "abc', 'Unterminated'],
        ['{showvar: ?}', 'Unexpected character'],
    ];
    for (const [text, fragment] of cases) {
        const { segments } = parseVariableContent(`x\n${text}`);
        const issue = segments.find((s) => s.kind === 'issue');
        assert.ok(issue && issue.kind === 'issue', text);
        assert.ok(issue.message.includes(fragment), `${text}: ${issue.message}`);
        assert.equal(issue.line, 2);
        assert.equal(issue.column, 1);
    }
});

test('commands do not span lines', () => {
    const { segments } = parseVariableContent('{showvar: $A\n}');
    assert.equal(segments[0].kind, 'issue');
});

import { renderVariableContent as renderForPerf } from '../models/variables/variable-renderer.js';

test('a 256 KB backslash run with one command parses in linear time', () => {
    const content = '{showvar: $A}' + '\\'.repeat(256 * 1024 - 13);
    const start = Date.now();
    renderForPerf(content, () => 'x');
    assert.ok(Date.now() - start < 1000);
});

test('a backslash run before a command at the end is handled in linear time', () => {
    const content = '\\'.repeat(200000) + '{showvar: $A}';
    const start = Date.now();
    renderForPerf(content, () => 'x');
    assert.ok(Date.now() - start < 1000);
});

for (const [label, unit] of [
    ['repeated unterminated escaped openers', '\\{showvar: '],
    ['repeated unterminated quoted parameters', '{showvar: "a'],
    ['repeated unterminated live commands', '{showvar: $A $A '],
] as const) {
    test(`${label} on one line parse in linear time`, () => {
        const content = unit.repeat(Math.floor((200 * 1024) / unit.length));
        const started = Date.now();
        parseVariableContent(content);
        renderForPerf(content, () => 'x');
        assert.ok(Date.now() - started < 1500, 'took too long');
    });
}

test('an unterminated escaped opener keeps the V4 output', () => {
    const r = renderForPerf('\\{showvar: a \\{showvar: b', () => 'x');
    assert.deepEqual(r, { ok: true, content: '{showvar: a {showvar: b' });
});
