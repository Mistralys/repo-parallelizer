import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    applyLineEnding,
    applyLineEndingPolicy,
    defaultLineEndingFor,
    isLineEndingSetting,
} from '../models/file-definition.js';
import { validateCustomFileInput, type CustomFileInput } from '../models/project/custom-file.js';

const MIXED = 'a\r\nb\nc\rd';

test('defaultLineEndingFor maps Windows scripts to crlf and the rest to lf', () => {
    for (const name of ['run.bat', 'RUN.CMD', 'x.ps1']) assert.equal(defaultLineEndingFor(name), 'crlf');
    for (const name of ['run.sh', 'notes.md', 'Makefile', 'a.bat.txt']) assert.equal(defaultLineEndingFor(name), 'lf');
});

test('applyLineEnding normalises mixed endings to exactly LF or CRLF', () => {
    assert.equal(applyLineEnding(MIXED, 'lf', 'a.bat'), 'a\nb\nc\nd');
    assert.equal(applyLineEnding(MIXED, 'crlf', 'a.sh'), 'a\r\nb\r\nc\r\nd');
});

test('applyLineEnding with undefined equals applyLineEndingPolicy', () => {
    for (const name of ['a.bat', 'a.cmd', 'a.sh', 'a.md', 'a.ps1']) {
        assert.equal(applyLineEnding(MIXED, undefined, name), applyLineEndingPolicy(name, MIXED));
    }
});

test('isLineEndingSetting', () => {
    assert.ok(isLineEndingSetting('lf') && isLineEndingSetting('crlf'));
    assert.ok(!isLineEndingSetting('CRLF') && !isLineEndingSetting(undefined) && !isLineEndingSetting(1));
});

test('validateCustomFileInput accepts a valid LineEnding, rejects an invalid one, omits it when absent', () => {
    const base: CustomFileInput = {
        Directory: '', FileName: 'a.txt', Label: 'A', Description: '', Content: 'x', ListInAgents: false,
    };
    assert.equal(validateCustomFileInput({ ...base, LineEnding: 'crlf' }, []).LineEnding, 'crlf');
    assert.throws(() => validateCustomFileInput({ ...base, LineEnding: 'cr' as never }, []), /Line ending/);
    assert.ok(!('LineEnding' in validateCustomFileInput(base, [])));
});
