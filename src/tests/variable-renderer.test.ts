import { test } from 'node:test';
import assert from 'node:assert/strict';

import { renderVariableContent } from '../models/variables/variable-renderer.js';
import { FILE_DEFINITION_MAX_CONTENT_BYTES } from '../models/file-definition.js';
import { WRITE_GOLDEN_INPUTS } from './fixtures/ms03-oracle-inputs.js';

const lookup = (name: string): string | undefined => ({ 'PROJECT.ID': 'pid', 'WORKSPACE.ID': 'DEV' } as Record<string, string>)[name];

function render(content: string): string {
    const result = renderVariableContent(content, lookup);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.ok ? result.content : '';
}

test('substitutes the looked-up value', () => {
    assert.equal(render('id={showvar: $PROJECT.ID}/{showvar:$WORKSPACE.ID}'), 'id=pid/DEV');
});

test('V4 escape table for 0 to 4 backslashes', () => {
    const cmd = '{showvar: $PROJECT.ID}';
    const literal = '{showvar: $PROJECT.ID}';
    assert.equal(render(cmd), 'pid');
    assert.equal(render('\\' + '{showvar: $PROJECT.ID\\}'), literal);
    assert.equal(render('\\\\' + cmd), '\\pid');
    assert.equal(render('\\\\\\' + '{showvar: $PROJECT.ID\\}'), '\\' + literal);
    assert.equal(render('\\\\\\\\' + cmd), '\\\\pid');
});

test('escaped command unescapes \\} and \\"', () => {
    assert.equal(render('\\{showvar: $X "a\\"b"\\}'), '{showvar: $X "a"b"}');
});

test('backslashes elsewhere are untouched', () => {
    assert.equal(render('\\a \\\\ \\{x} {showvar: $PROJECT.ID} \\'), '\\a \\\\ \\{x} pid \\');
});

test('unterminated escaped command keeps the rest as written', () => {
    assert.equal(render('\\{showvar: $X'), '{showvar: $X');
});

test('undefined variable and syntax errors carry positions', () => {
    const result = renderVariableContent('a\n  {showvar: $NOPE} {showvar: bad}', lookup);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.issues.length, 2);
    assert.deepEqual(result.issues[0], { kind: 'undefined-variable', message: 'Variable $NOPE is not defined.', line: 2, column: 3, variable: 'NOPE' });
    assert.equal(result.issues[1].kind, 'syntax');
    assert.equal(result.issues[1].line, 2);
    assert.equal(result.issues[1].column, 20);
});

test('output over the size limit fails', () => {
    const big = (name: string) => (name === 'BIG' ? 'x'.repeat(FILE_DEFINITION_MAX_CONTENT_BYTES) : undefined);
    const result = renderVariableContent('{showvar: $BIG}!', big);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.issues[0].kind, 'too-large');
});

test('content without a known command is returned identical', () => {
    for (const { file } of WRITE_GOLDEN_INPUTS) {
        assert.equal(render(file.Content), file.Content);
    }
    let seed = 12345;
    const next = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    const alphabet = ['{', '}', '\\', ':', '$', '"', ' ', 'a', 'Z', '\n', 'showvar', '{show', 'var:'];
    for (let n = 0; n < 500; n++) {
        let text = '';
        for (let i = next() % 40; i > 0; i--) text += alphabet[next() % alphabet.length];
        if (text.includes('{showvar:')) continue;
        assert.equal(render(text), text);
    }
});
