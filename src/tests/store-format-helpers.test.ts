import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    errorMessage,
    isRecord,
    MAX_COLLECTED_PROBLEMS,
    ProblemCollector,
    readStringOrError,
    readStringWithProblems,
} from '../models/store/store-format-helpers.js';

test('isRecord accepts plain objects only', () => {
    assert.equal(isRecord({}), true);
    assert.equal(isRecord(null), false);
    assert.equal(isRecord([]), false);
    assert.equal(isRecord('x'), false);
});

test('errorMessage handles Error and non-Error values', () => {
    assert.equal(errorMessage(new Error('boom')), 'boom');
    assert.equal(errorMessage(42), '42');
});

test('ProblemCollector tags problems and caps growth', () => {
    const c = new ProblemCollector('p1');
    assert.equal(c.any, false);
    c.add('first');
    assert.deepEqual(c.problems[0], { code: 'invalid-project', projectId: 'p1', message: 'first' });
    for (let i = 0; i < MAX_COLLECTED_PROBLEMS + 10; i++) c.add('x');
    assert.equal(c.problems.length, MAX_COLLECTED_PROBLEMS);
    assert.equal(c.any, true);
});

test('readStringWithProblems records problems and returns undefined', () => {
    const c = new ProblemCollector('p');
    assert.equal(readStringWithProblems({ a: 'v' }, 'a', 'W', c), 'v');
    assert.equal(readStringWithProblems({}, 'a', 'W', c), undefined);
    assert.equal(readStringWithProblems({}, 'a', 'W', c, { required: false }), undefined);
    assert.equal(readStringWithProblems({ a: 1 }, 'a', 'W', c), undefined);
    assert.equal(readStringWithProblems({ a: '  ' }, 'a', 'W', c, { required: true, nonEmpty: true }), undefined);
    assert.equal(readStringWithProblems({ a: '  ' }, 'a', 'W', c), '  ');
    assert.deepEqual(c.problems.map((p) => p.message), [
        'W: "a" is required.',
        'W: "a" must be a string.',
        'W: "a" must not be empty.',
    ]);
});

test('readStringOrError returns an Error instead of recording', () => {
    assert.equal(readStringOrError({ a: 'v' }, 'a', true), 'v');
    assert.equal(readStringOrError({}, 'a', false), undefined);
    assert.equal((readStringOrError({}, 'a', true) as Error).message, '"a" is required.');
    assert.equal((readStringOrError({ a: 1 }, 'a', false) as Error).message, '"a" must be a string.');
});

test('own-property only: inherited keys are ignored', () => {
    const c = new ProblemCollector('p');
    assert.equal(readStringWithProblems(JSON.parse('{}'), 'toString', 'W', c, { required: false }), undefined);
    assert.ok(readStringOrError({}, 'constructor', true) instanceof Error);
});
