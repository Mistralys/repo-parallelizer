import { test } from 'node:test';
import assert from 'node:assert/strict';

import { VariableIssueError } from '../errors.js';
import { assertVariableUsage, validateVariableUsage } from '../models/variables/variable-usage.js';

const known = (name: string): boolean => name === 'PROJECT.ID';

test('passes silently for known names and plain content', () => {
    assert.doesNotThrow(() => assertVariableUsage('{showvar: $PROJECT.ID} {x}', known));
    assert.deepEqual(validateVariableUsage('no commands {here}', known), []);
    assert.deepEqual(validateVariableUsage('\\{showvar: $UNKNOWN\\}', known), []);
});

test('names each offending variable and its line', () => {
    assert.throws(
        () => assertVariableUsage('ok\n{showvar: $FOO}\n\n{showvar: $BAR.X}', known),
        (error: unknown) => {
            assert.ok(error instanceof VariableIssueError);
            assert.match(error.message, /\$FOO \(line 2\)/);
            assert.match(error.message, /\$BAR\.X \(line 4\)/);
            assert.equal(error.issues.length, 2);
            return true;
        },
    );
});

test('reports CUSTOM_ names as not available yet', () => {
    const issues = validateVariableUsage('{showvar: $CUSTOM_A}', known);
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /user-defined variables are not available yet/);
    assert.equal(validateVariableUsage('{showvar: $CUSTOM_A}', () => true).length, 0);
});

test('reports syntax errors with line', () => {
    assert.throws(() => assertVariableUsage('a\n{showvar: }', known), /syntax errors.*line 2/);
});
