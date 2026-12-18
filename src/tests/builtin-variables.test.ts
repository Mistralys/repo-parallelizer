import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
    BUILTIN_VARIABLES,
    builtinLookup,
    isBuiltinVariableName,
    type BuiltinVariableContext,
} from '../models/variables/builtin-variables.js';
import { isCustomVariableName, isValidVariableName } from '../models/variables/variable-names.js';

const CTX: BuiltinVariableContext = { projectsFolder: path.resolve('/srv/projects'), projectId: 'demo', workspaceId: 'DEV' };
const NAMES = ['WORKSPACE.ID', 'WORKSPACE.PATH', 'PROJECT.ID', 'PROJECT.PATH', 'PROJECTS_FOLDER'];

test('the five built-ins resolve for a sample context', () => {
    const lookup = builtinLookup(CTX);
    assert.equal(lookup('WORKSPACE.ID'), 'DEV');
    assert.equal(lookup('WORKSPACE.PATH'), path.join(CTX.projectsFolder, 'demo', 'DEV'));
    assert.equal(lookup('PROJECT.ID'), 'demo');
    assert.equal(lookup('PROJECT.PATH'), path.join(CTX.projectsFolder, 'demo'));
    assert.equal(lookup('PROJECTS_FOLDER'), CTX.projectsFolder);
});

test('every entry has a safety class of identifier or path and a description', () => {
    for (const variable of BUILTIN_VARIABLES) {
        assert.ok(variable.safety === 'identifier' || variable.safety === 'path', variable.name);
        assert.ok(variable.description.length > 0, variable.name);
    }
});

test('names are valid, never CUSTOM_-prefixed, and the order is stable', () => {
    assert.deepEqual(BUILTIN_VARIABLES.map((variable) => variable.name), NAMES);
    for (const name of NAMES) {
        assert.ok(isValidVariableName(name), name);
        assert.ok(!isCustomVariableName(name), name);
    }
});

test('unknown names are not built-ins and do not resolve', () => {
    const lookup = builtinLookup(CTX);
    for (const name of ['PROJECT.NAME', 'CUSTOM_X', 'workspace.id', '', 'toString', '__proto__']) {
        assert.equal(lookup(name), undefined, name);
        assert.equal(isBuiltinVariableName(name), false, name);
    }
    for (const name of NAMES) assert.ok(isBuiltinVariableName(name), name);
});
