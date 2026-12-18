import { test } from 'node:test';
import assert from 'node:assert/strict';

import { sendError, sendErrorFrom } from '../requestUtils.js';
import {
    CodedError,
    ConflictError,
    NotFoundError,
    RiskAcknowledgementRequiredError,
    VariableIssueError,
} from '../../errors.js';
import type { VariableIssue } from '../../models/variables/variable-issue.js';
import { mockResponse } from './helpers/mock-http.js';

test('sendErrorFrom: a coded error includes its code and uses the fallback status', () => {
    const mock = mockResponse();
    sendErrorFrom(mock.res, new RiskAcknowledgementRequiredError('Acknowledge the risk.'), 400, 'Failed.');
    assert.equal(mock.statusCode, 400);
    assert.deepEqual(JSON.parse(mock.body), { error: 'Acknowledge the risk.', code: 'risk-acknowledgement-required' });
    assert.equal(new CodedError('x', 'm').code, 'x');
});

test('sendErrorFrom: a VariableIssueError includes code and issues', () => {
    const issues: VariableIssue[] = [{ kind: 'undefined-variable', message: 'Unknown', line: 2, column: 5, variable: 'FOO' }];
    const mock = mockResponse();
    sendErrorFrom(mock.res, new VariableIssueError('Bad variables.', issues), 400, 'Failed.');
    assert.equal(mock.statusCode, 400);
    assert.deepEqual(JSON.parse(mock.body), { error: 'Bad variables.', code: 'variable-usage', issues });
});

test('sendErrorFrom: NotFoundError and ConflictError keep their status and carry no code', () => {
    const nf = mockResponse();
    sendErrorFrom(nf.res, new NotFoundError('Gone.'), 400, 'Failed.');
    assert.equal(nf.statusCode, 404);
    assert.deepEqual(JSON.parse(nf.body), { error: 'Gone.' });

    const cf = mockResponse();
    sendErrorFrom(cf.res, new ConflictError('Clash.'), 400, 'Failed.');
    assert.equal(cf.statusCode, 409);
    assert.deepEqual(JSON.parse(cf.body), { error: 'Clash.' });
});

test('sendErrorFrom: an uncoded error uses its message, a non-Error the default', () => {
    const a = mockResponse();
    sendErrorFrom(a.res, new Error('Plain.'), 500, 'Failed.');
    assert.equal(a.statusCode, 500);
    assert.deepEqual(JSON.parse(a.body), { error: 'Plain.' });

    const b = mockResponse();
    sendErrorFrom(b.res, 'oops', 422, 'Failed.');
    assert.equal(b.statusCode, 422);
    assert.deepEqual(JSON.parse(b.body), { error: 'Failed.' });
});

test('sendError keeps its { error } shape', () => {
    const mock = mockResponse();
    sendError(mock.res, 400, 'Nope.');
    assert.equal(mock.statusCode, 400);
    assert.deepEqual(JSON.parse(mock.body), { error: 'Nope.' });
});
