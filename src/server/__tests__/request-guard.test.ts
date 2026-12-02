import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { checkLocalRequest } from '../request-guard.js';

const PORT = 4200;

function req(method: string, headers: Record<string, string>): IncomingMessage {
    return { method, headers } as unknown as IncomingMessage;
}

const JSON_HEADERS = { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json' };

test('checkLocalRequest: GET with loopback Host passes (127.0.0.1 and localhost)', () => {
    assert.equal(checkLocalRequest(req('GET', { host: `127.0.0.1:${PORT}` }), PORT), null);
    assert.equal(checkLocalRequest(req('GET', { host: `localhost:${PORT}` }), PORT), null);
});

test('checkLocalRequest: foreign or missing Host is rejected with 403 (DNS rebinding)', () => {
    assert.equal(checkLocalRequest(req('GET', { host: 'evil.example' }), PORT)?.status, 403);
    assert.equal(checkLocalRequest(req('GET', { host: `evil.example:${PORT}` }), PORT)?.status, 403);
    assert.equal(checkLocalRequest(req('GET', { host: '127.0.0.1:1234' }), PORT)?.status, 403);
    assert.equal(checkLocalRequest(req('GET', {}), PORT)?.status, 403);
});

test('checkLocalRequest: bracketed IPv6 loopback Host is rejected with 403', () => {
    assert.equal(checkLocalRequest(req('GET', { host: `[::1]:${PORT}` }), PORT)?.status, 403);
    assert.equal(checkLocalRequest(req('POST', { ...JSON_HEADERS, host: `[::1]:${PORT}` }), PORT)?.status, 403);
});

test('checkLocalRequest: literal Origin null on a state-changing request is rejected with 403', () => {
    assert.equal(checkLocalRequest(req('POST', { ...JSON_HEADERS, origin: 'null' }), PORT)?.status, 403);
});

test('checkLocalRequest: foreign Origin on a state-changing request is rejected with 403', () => {
    for (const method of ['POST', 'PUT', 'DELETE']) {
        const r = checkLocalRequest(req(method, { ...JSON_HEADERS, origin: 'https://evil.example' }), PORT);
        assert.equal(r?.status, 403, method);
    }
    assert.equal(checkLocalRequest(req('POST', { ...JSON_HEADERS, origin: 'null' }), PORT)?.status, 403);
});

test('checkLocalRequest: same-origin state-changing request with JSON passes', () => {
    assert.equal(checkLocalRequest(req('POST', { ...JSON_HEADERS, origin: `http://localhost:${PORT}` }), PORT), null);
    assert.equal(checkLocalRequest(req('POST', JSON_HEADERS), PORT), null);
    assert.equal(
        checkLocalRequest(req('PUT', { ...JSON_HEADERS, 'content-type': 'application/json; charset=utf-8' }), PORT),
        null,
    );
});

test('checkLocalRequest: non-JSON or missing Content-Type on a state-changing request gives 415', () => {
    assert.equal(checkLocalRequest(req('POST', { host: `127.0.0.1:${PORT}`, 'content-type': 'text/plain' }), PORT)?.status, 415);
    assert.equal(checkLocalRequest(req('DELETE', { host: `127.0.0.1:${PORT}` }), PORT)?.status, 415);
});

test('checkLocalRequest: a foreign Origin on GET does not block (reads are protected by Host and CORS)', () => {
    assert.equal(checkLocalRequest(req('GET', { host: `127.0.0.1:${PORT}`, origin: 'https://evil.example' }), PORT), null);
});

test('checkLocalRequest: Host and Origin are compared case-insensitively', () => {
    assert.equal(checkLocalRequest(req('GET', { host: `LOCALHOST:${PORT}` }), PORT), null);
    assert.equal(checkLocalRequest(req('GET', { host: `127.0.0.1:${PORT}`.toUpperCase() }), PORT), null);
    assert.equal(
        checkLocalRequest(req('POST', { ...JSON_HEADERS, host: `LocalHost:${PORT}`, origin: `HTTP://LOCALHOST:${PORT}` }), PORT),
        null,
    );
});

test('checkLocalRequest: the media type is compared case-insensitively', () => {
    assert.equal(
        checkLocalRequest(req('POST', { ...JSON_HEADERS, 'content-type': 'Application/JSON; charset=utf-8' }), PORT),
        null,
    );
});

test('checkLocalRequest: with a duplicate Origin in array form the first element decides', () => {
    const withOrigin = (origin: string[]) =>
        ({ method: 'POST', headers: { ...JSON_HEADERS, origin } }) as unknown as IncomingMessage;
    assert.equal(checkLocalRequest(withOrigin(['https://evil.example', `http://localhost:${PORT}`]), PORT)?.status, 403);
    assert.equal(checkLocalRequest(withOrigin([`http://localhost:${PORT}`, 'https://evil.example']), PORT), null);
});

test('checkLocalRequest: text/plain on PUT, DELETE and PATCH gives 415', () => {
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
        const r = checkLocalRequest(req(method, { host: `127.0.0.1:${PORT}`, 'content-type': 'text/plain' }), PORT);
        assert.equal(r?.status, 415, method);
    }
});
