import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';
import {
    parseJsonBody,
    sendJson,
    sendError,
    extractParams,
    errorStatus,
    readStringField,
    readObjectBody,
} from '../requestUtils.js';
import {
    NotFoundError,
    ConflictError,
    StoreUnavailableError,
    StoreReadOnlyError,
    StoreConflictError,
} from '../../errors.js';
import { SyncPreconditionError, PendingChangesError } from '../../orchestration/repository-info-sync.js';
import { MainFolderPreconditionError } from '../../orchestration/repository-main-folder.js';
import { mockResponse, type MockResponse } from './helpers/mock-http.js';

// ---------------------------------------------------------------------------
// Minimal mocks
// ---------------------------------------------------------------------------

/**
 * Creates a mock IncomingMessage that emits the supplied body chunks then ends.
 * Pass `destroyOnData: true` to simulate the stream being destroyed mid-read
 * (used to test the over-limit path without actually exceeding 1 MB in tests).
 */
function mockRequest(chunks: Buffer[]): IncomingMessage {
    const emitter = new EventEmitter() as IncomingMessage;
    // Simulate async delivery of chunks
    process.nextTick(() => {
        for (const chunk of chunks) {
            emitter.emit('data', chunk);
        }
        emitter.emit('end');
    });
    // Add a no-op destroy so parseJsonBody can call it
    (emitter as unknown as { destroy(): void }).destroy = () => {
        emitter.emit('error', new Error('destroyed'));
    };
    return emitter;
}

/** Creates a mock IncomingMessage that emits an error immediately. */
function mockRequestWithError(err: Error): IncomingMessage {
    const emitter = new EventEmitter() as IncomingMessage;
    (emitter as unknown as { destroy(): void }).destroy = () => {};
    process.nextTick(() => emitter.emit('error', err));
    return emitter;
}

// ---------------------------------------------------------------------------
// parseJsonBody
// ---------------------------------------------------------------------------

test('parseJsonBody: resolves with parsed object for valid JSON', async () => {
    const payload = { hello: 'world', count: 42 };
    const req = mockRequest([Buffer.from(JSON.stringify(payload))]);
    const result = await parseJsonBody(req);
    assert.deepEqual(result, payload);
});

test('parseJsonBody: resolves with parsed array for valid JSON array', async () => {
    const payload = [1, 2, 3];
    const req = mockRequest([Buffer.from(JSON.stringify(payload))]);
    const result = await parseJsonBody(req);
    assert.deepEqual(result, payload);
});

test('parseJsonBody: resolves from multiple chunks', async () => {
    const full = JSON.stringify({ a: 1 });
    const half = Math.floor(full.length / 2);
    const chunks = [
        Buffer.from(full.slice(0, half)),
        Buffer.from(full.slice(half)),
    ];
    const req = mockRequest(chunks);
    const result = await parseJsonBody(req);
    assert.deepEqual(result, { a: 1 });
});

test('parseJsonBody: rejects with descriptive error on malformed JSON', async () => {
    const req = mockRequest([Buffer.from('not json at all {{{')]);
    await assert.rejects(
        () => parseJsonBody(req),
        (err: Error) => {
            assert.ok(err.message.startsWith('Invalid JSON body:'), err.message);
            return true;
        },
    );
});

test('parseJsonBody: rejects when body exceeds 1 MB', async () => {
    // Build a body just over the 1 MB limit
    const oversized = Buffer.alloc(1 * 1024 * 1024 + 1, 'x');
    const req = mockRequest([oversized]);
    await assert.rejects(
        () => parseJsonBody(req),
        /1 MB limit/,
    );
});

test('parseJsonBody: rejects on stream error', async () => {
    const req = mockRequestWithError(new Error('socket hang up'));
    await assert.rejects(
        () => parseJsonBody(req),
        /socket hang up/,
    );
});

// ---------------------------------------------------------------------------
// sendJson
// ---------------------------------------------------------------------------

test('sendJson: sets Content-Type to application/json', () => {
    const mock = mockResponse();
    sendJson(mock.res, 200, { ok: true });
    assert.strictEqual(mock.headers['Content-Type'], 'application/json');
});

test('sendJson: sets the correct status code (200)', () => {
    const mock = mockResponse();
    sendJson(mock.res, 200, {});
    assert.strictEqual(mock.statusCode, 200);
});

test('sendJson: sets the correct status code (201)', () => {
    const mock = mockResponse();
    sendJson(mock.res, 201, { id: 7 });
    assert.strictEqual(mock.statusCode, 201);
});

test('sendJson: sets the correct status code (404)', () => {
    const mock = mockResponse();
    sendJson(mock.res, 404, { error: 'not found' });
    assert.strictEqual(mock.statusCode, 404);
});

test('sendJson: body is valid JSON matching the supplied data', () => {
    const data = { repos: ['a', 'b'] };
    const mock = mockResponse();
    sendJson(mock.res, 200, data);
    assert.deepEqual(JSON.parse(mock.body), data);
});

test('sendJson: sets Content-Length header', () => {
    const mock = mockResponse();
    sendJson(mock.res, 200, { x: 1 });
    const body = JSON.stringify({ x: 1 });
    assert.strictEqual(mock.headers['Content-Length'], Buffer.byteLength(body));
});

// ---------------------------------------------------------------------------
// sendError
// ---------------------------------------------------------------------------

test('sendError: body has shape { error: string }', () => {
    const mock = mockResponse();
    sendError(mock.res, 400, 'bad input');
    const parsed = JSON.parse(mock.body) as unknown;
    assert.ok(
        parsed !== null && typeof parsed === 'object' && 'error' in (parsed as object),
        'body should have "error" key',
    );
    assert.strictEqual((parsed as { error: string }).error, 'bad input');
});

test('sendError: sets the specified HTTP status', () => {
    const mock = mockResponse();
    sendError(mock.res, 500, 'internal error');
    assert.strictEqual(mock.statusCode, 500);
});

test('sendError: sets Content-Type to application/json', () => {
    const mock = mockResponse();
    sendError(mock.res, 422, 'unprocessable');
    assert.strictEqual(mock.headers['Content-Type'], 'application/json');
});

test('sendError: body error property equals the provided message', () => {
    const mock = mockResponse();
    sendError(mock.res, 404, 'resource not found');
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.strictEqual(parsed.error, 'resource not found');
});

// ---------------------------------------------------------------------------
// extractParams
// ---------------------------------------------------------------------------

test('extractParams: extracts a single named segment', () => {
    assert.deepEqual(extractParams('/repos/:id', '/repos/42'), { id: '42' });
});

test('extractParams: extracts multiple named segments', () => {
    assert.deepEqual(
        extractParams('/repos/:owner/:repo', '/repos/alice/my-project'),
        { owner: 'alice', repo: 'my-project' },
    );
});

test('extractParams: returns empty object for pattern with no named segments', () => {
    assert.deepEqual(extractParams('/health', '/health'), {});
});

test('extractParams: returns null when segment count differs (extra segment in url)', () => {
    assert.strictEqual(extractParams('/repos/:id', '/repos/42/extra'), null);
});

test('extractParams: returns null when segment count differs (url is shorter)', () => {
    assert.strictEqual(extractParams('/repos/:id/branches', '/repos/42'), null);
});

test('extractParams: returns null when a static segment does not match', () => {
    assert.strictEqual(extractParams('/repos/:id', '/other/42'), null);
});

test('extractParams: ignores query string when matching', () => {
    assert.deepEqual(
        extractParams('/repos/:id', '/repos/99?foo=bar'),
        { id: '99' },
    );
});

test('extractParams: handles root path match', () => {
    assert.deepEqual(extractParams('/', '/'), {});
});

test('extractParams: returns null when root vs non-root', () => {
    assert.strictEqual(extractParams('/', '/repos'), null);
});

// ---------------------------------------------------------------------------
// errorStatus
// ---------------------------------------------------------------------------

test('errorStatus: NotFoundError maps to 404', () => {
    assert.equal(errorStatus(new NotFoundError('x'), 400), 404);
});

test('errorStatus: Store*Error classes are ConflictErrors and map to 409', () => {
    for (const err of [new StoreUnavailableError('x'), new StoreReadOnlyError('x'), new StoreConflictError('x')]) {
        assert.ok(err instanceof ConflictError);
        assert.equal(errorStatus(err, 400), 409);
    }
});

test('errorStatus: ConflictError and re-parented precondition errors map to 409', () => {
    assert.equal(errorStatus(new ConflictError('x'), 400), 409);
    assert.equal(errorStatus(new SyncPreconditionError('x'), 400), 409);
    assert.equal(errorStatus(new PendingChangesError('x'), 400), 409);
    assert.equal(errorStatus(new MainFolderPreconditionError('x'), 400), 409);
});

test('errorStatus: other errors and non-errors map to the fallback', () => {
    assert.equal(errorStatus(new Error('x'), 400), 400);
    assert.equal(errorStatus('boom', 500), 500);
});

test('ConflictError: re-parented errors keep their specific class', () => {
    const err = new PendingChangesError('x');
    assert.ok(err instanceof ConflictError);
    assert.ok(err instanceof PendingChangesError);
    assert.ok(!(err instanceof SyncPreconditionError));
});

// ---------------------------------------------------------------------------
// readStringField
// ---------------------------------------------------------------------------

test('readStringField: returns the value for a valid body', async () => {
    const mock = mockResponse();
    const value = await readStringField(mockRequest([Buffer.from('{"text":"hi"}')]), mock.res, 'text');
    assert.equal(value, 'hi');
    assert.equal(mock.statusCode, undefined);
});

test('readStringField: invalid JSON -> 400 with parser message', async () => {
    const mock = mockResponse();
    const value = await readStringField(mockRequest([Buffer.from('{nope')]), mock.res, 'text');
    assert.equal(value, undefined);
    assert.equal(mock.statusCode, 400);
    assert.match(JSON.parse(mock.body).error, /^Invalid JSON body/);
});

test('readStringField: non-object body -> 400', async () => {
    const mock = mockResponse();
    const value = await readStringField(mockRequest([Buffer.from('[1]')]), mock.res, 'text');
    assert.equal(value, undefined);
    assert.equal(mock.statusCode, 400);
    assert.equal(JSON.parse(mock.body).error, 'Request body must be a JSON object.');
});

test('readStringField: missing or non-string field -> 400', async () => {
    for (const raw of ['{}', '{"text":5}']) {
        const mock = mockResponse();
        const value = await readStringField(mockRequest([Buffer.from(raw)]), mock.res, 'text');
        assert.equal(value, undefined);
        assert.equal(mock.statusCode, 400);
        assert.equal(JSON.parse(mock.body).error, 'Missing required field: text (string).');
    }
});

// ---------------------------------------------------------------------------
// readObjectBody
// ---------------------------------------------------------------------------

test('readObjectBody: returns the parsed object and writes no response', async () => {
    const mock = mockResponse();
    const body = await readObjectBody(mockRequest([Buffer.from('{"a":1}')]), mock.res);
    assert.deepEqual(body, { a: 1 });
    assert.equal(mock.statusCode, undefined);
});

test('readObjectBody: invalid JSON -> 400 with parser message', async () => {
    const mock = mockResponse();
    const body = await readObjectBody(mockRequest([Buffer.from('{nope')]), mock.res);
    assert.equal(body, undefined);
    assert.equal(mock.statusCode, 400);
    assert.match(JSON.parse(mock.body).error, /^Invalid JSON body/);
});

test('readObjectBody: array, scalar and null bodies -> 400', async () => {
    for (const raw of ['[1]', '5', 'null', '"x"']) {
        const mock = mockResponse();
        const body = await readObjectBody(mockRequest([Buffer.from(raw)]), mock.res);
        assert.equal(body, undefined, raw);
        assert.equal(mock.statusCode, 400, raw);
        assert.equal(JSON.parse(mock.body).error, 'Request body must be a JSON object.');
    }
});

test('mockResponse: sets headersSent and writableEnded', () => {
    const mock = mockResponse();
    assert.equal(mock.res.headersSent, false);
    assert.equal(mock.res.writableEnded, false);
    sendJson(mock.res, 200, {});
    assert.equal(mock.res.headersSent, true);
    assert.equal(mock.res.writableEnded, true);
});
