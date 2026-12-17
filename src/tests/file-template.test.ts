import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyTemplateFile, validateFileTemplateInput, type FileTemplateInput } from '../models/template/file-template.js';

const input = (extra: Partial<FileTemplateInput> = {}): FileTemplateInput => ({
    Directory: 'scripts', FileName: 'build.txt', Label: 'Build', Description: 'd', Content: 'x', ListInAgents: false, ...extra,
});

test('valid input is normalised', () => {
    const out = validateFileTemplateInput(input({ Directory: 'scripts/', Label: '  Build  ' }));
    assert.equal(out.Label, 'Build');
    assert.equal(out.FileName, 'build.txt');
});

test('custom-file rules apply: reserved names, traversal, empty label, separators', () => {
    assert.throws(() => validateFileTemplateInput(input({ Directory: '', FileName: 'agents.md' })), /generated/);
    assert.throws(() => validateFileTemplateInput(input({ Directory: '../x' })));
    assert.throws(() => validateFileTemplateInput(input({ Directory: '/abs' })), /relative/);
    assert.throws(() => validateFileTemplateInput(input({ FileName: 'a/b.txt' })), /separators/);
    assert.throws(() => validateFileTemplateInput(input({ Label: '   ' })));
    assert.throws(() => validateFileTemplateInput(input({ Content: 'x'.repeat(256 * 1024 + 1) })));
});

test('validation has no collision check: templates may share a path', () => {
    const a = validateFileTemplateInput(input());
    const b = validateFileTemplateInput(input());
    assert.deepEqual(a, b);
});

test('classifyTemplateFile flags scripts and auto-running config, evaluated on the given path', () => {
    assert.deepEqual(classifyTemplateFile('run.sh', 'echo'), { executable: true, autoExecuting: false });
    assert.equal(classifyTemplateFile('bin/tool', '#!/bin/sh\n').executable, true);
    assert.deepEqual(classifyTemplateFile('notes.txt', 'hi'), { executable: false, autoExecuting: false });
    assert.equal(classifyTemplateFile('.vscode/tasks.json', '{}').autoExecuting, true);
    assert.equal(classifyTemplateFile('docs/tasks.json', '{}').autoExecuting, false);
});
