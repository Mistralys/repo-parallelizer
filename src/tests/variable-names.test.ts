import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CUSTOM_VARIABLE_PREFIX, isCustomVariableName, isValidVariableName } from '../models/variables/variable-names.js';

test('accepts uppercase dot-separated names', () => {
    for (const name of ['A', 'PROJECT.ID', 'PROJECTS_FOLDER', 'WORKSPACE.PATH', 'A1.B_2', 'CUSTOM_X']) {
        assert.equal(isValidVariableName(name), true, name);
    }
});

test('rejects malformed names', () => {
    for (const name of ['', 'project.id', '1A', 'A.', '.A', 'A..B', 'A.1B', '_A', 'A-B', 'A B', 'A.b', '$A']) {
        assert.equal(isValidVariableName(name), false, name);
    }
});

test('detects the CUSTOM_ prefix', () => {
    assert.equal(CUSTOM_VARIABLE_PREFIX, 'CUSTOM_');
    assert.equal(isCustomVariableName('CUSTOM_FOO'), true);
    assert.equal(isCustomVariableName('CUSTOM'), false);
    assert.equal(isCustomVariableName('PROJECT.ID'), false);
});
