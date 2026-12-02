import { test } from 'node:test';
import assert from 'node:assert/strict';

import { terminalSafeWriters } from '../cli/terminal-safe-io.js';

function capture() {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, raw: { out: (t: string) => { out.push(t); }, err: (t: string) => { err.push(t); } } };
}

test('out and err escape ESC and U+202E but keep LF', () => {
    const c = capture();
    const w = terminalSafeWriters(c.raw);
    w.out('a\u001b[31mb\u202ec\n');
    w.err('x\u001by\u202ez');
    assert.equal(c.out.join(''), 'a\\x1b[31mb\\u202Ec\n');
    assert.equal(c.err.join(''), 'x\\x1by\\u202Ez');
});

test('writeJson escapes C1 and U+2028 and parses back to the identical value', () => {
    const c = capture();
    const w = terminalSafeWriters(c.raw);
    const value = { name: 'a\u009bb\u2028c\u007fd\u001be', list: ['\u202e', 1, null] };
    w.writeJson(value);
    const text = c.out.join('');
    assert.ok(text.endsWith('\n'));
    assert.ok(!/[\u007f-\u009f\u2028\u202e]/.test(text));
    assert.ok(text.includes('\\u009B'));
    assert.deepEqual(JSON.parse(text), value);
});

test('writeContent is verbatim with stdoutIsTerminal false', () => {
    const c = capture();
    const w = terminalSafeWriters(c.raw, { stdoutIsTerminal: false });
    w.writeContent('a\tb\rc\u001bd');
    assert.equal(c.out.join(''), 'a\tb\rc\u001bd');
});

test('writeContent escapes with stdoutIsTerminal true or absent', () => {
    for (const options of [{ stdoutIsTerminal: true }, {}, undefined]) {
        const c = capture();
        terminalSafeWriters(c.raw, options).writeContent('a\tb\rc\u001bd');
        assert.equal(c.out.join(''), 'a\\x09b\\x0dc\\x1bd');
    }
});
