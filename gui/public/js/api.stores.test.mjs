/**
 * Unit tests for api.stores.* and api.projects.{moveToStore, customFiles.remove}
 * in api.js: URL, verb and body of every call.
 *
 * Uses Node's built-in test runner and a lightweight fetch mock.
 * Run individually with:
 *   node --test gui/public/js/api.stores.test.mjs
 */

import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// ---------------------------------------------------------------------------
// fetch mock infrastructure
// ---------------------------------------------------------------------------

/**
 * Captured calls made to the mocked fetch.
 * @type {{ method: string, url: string, body?: unknown }[]}
 */
const calls = [];

/**
 * The response the next fetch call should simulate.
 * @type {{ status: number, body?: unknown, contentType?: string }}
 */
let nextResponse = { status: 200, body: { success: true }, contentType: 'application/json' };

/**
 * Install a global fetch mock before any test runs.
 * The mock records the URL, method, and body, then returns the value of `nextResponse`.
 */
before(() => {
    globalThis.fetch = async (url, options = {}) => {
        const rawBody = options.body;
        calls.push({
            method: options.method ?? 'GET',
            url: String(url),
            body: rawBody ? JSON.parse(rawBody) : undefined,
        });

        const { status, body, contentType = 'application/json' } = nextResponse;
        const bodyText = body !== undefined ? JSON.stringify(body) : '';

        return {
            status,
            ok: status >= 200 && status < 300,
            statusText: 'OK',
            headers: {
                get(name) {
                    if (name === 'Content-Type') return contentType;
                    return null;
                },
            },
            json() {
                return Promise.resolve(JSON.parse(bodyText));
            },
        };
    };
});

/** Reset captured calls and the next-response configuration after each test. */
afterEach(() => {
    calls.length = 0;
    nextResponse = { status: 200, body: { success: true }, contentType: 'application/json' };
});

// ---------------------------------------------------------------------------
// Import the module under test
// ---------------------------------------------------------------------------

const { api } = await import('./api.js');

// ---------------------------------------------------------------------------
// api.stores.*
// ---------------------------------------------------------------------------

const cases = [
    ['list',               () => api.stores.list(),                              'GET',    '/api/stores', undefined],
    ['preview',            () => api.stores.preview('/p'),                       'POST',   '/api/stores/preview', { path: '/p' }],
    ['create',             () => api.stores.create({ path: '/p', id: 's', name: 'S' }), 'POST', '/api/stores/create', { path: '/p', id: 's', name: 'S' }],
    ['connect',            () => api.stores.connect('/p', true),                 'POST',   '/api/stores/connect', { path: '/p', trustAcknowledged: true }],
    ['update',             () => api.stores.update('a b', { name: 'N' }),        'PUT',    '/api/stores/a%20b', { name: 'N' }],
    ['disconnect',         () => api.stores.disconnect('s'),                     'DELETE', '/api/stores/s', undefined],
    ['refresh',            () => api.stores.refresh('s'),                        'POST',   '/api/stores/s/refresh', undefined],
    ['acknowledge',        () => api.stores.acknowledge('s'),                    'POST',   '/api/stores/s/acknowledge', undefined],
    ['aliases.list',       () => api.stores.aliases.list('s'),                   'GET',    '/api/stores/s/aliases', undefined],
    ['aliases.set',        () => api.stores.aliases.set('s', 'r/1', 'local'),    'PUT',    '/api/stores/s/aliases/r%2F1', { localId: 'local' }],
    ['aliases.remove',     () => api.stores.aliases.remove('s', 'r1'),           'DELETE', '/api/stores/s/aliases/r1', undefined],
    ['materializePreview', () => api.stores.materializePreview('s'),             'GET',    '/api/stores/s/materialize', undefined],
    ['materializeApply',   () => api.stores.materializeApply('s', [{ a: 1 }]),   'POST',   '/api/stores/s/materialize', { resolutions: [{ a: 1 }] }],
    ['regenerate',         () => api.stores.regenerate('s'),                     'POST',   '/api/stores/s/regenerate', undefined],
    ['projects.moveToStore', () => api.projects.moveToStore('p', 's'),           'PUT',    '/api/projects/p/store', { storeId: 's' }],
    ['customFiles.remove', () => api.projects.customFiles.remove('p', 'f'),      'DELETE', '/api/projects/p/custom-files/f', undefined],
];

for (const [name, run, method, url, body] of cases) {
    test(`${name} issues ${method} ${url}`, async () => {
        await run();
        assert.equal(calls.length, 1);
        assert.equal(calls[0].method, method);
        assert.equal(calls[0].url, url);
        assert.deepEqual(calls[0].body, body);
    });
}

test('materializeApply defaults resolutions to an empty array', async () => {
    await api.stores.materializeApply('s');
    assert.deepEqual(calls[0].body, { resolutions: [] });
});

test('naming rule: customFiles.delete no longer exists; stores use disconnect/aliases.remove', () => {
    assert.equal(api.projects.customFiles.delete, undefined);
    assert.equal(api.stores.delete, undefined);
    assert.equal(api.stores.aliases.delete, undefined);
});

test('update forwards trustAcknowledged unchanged', async () => {
    await api.stores.update('s', { path: '/new', trustAcknowledged: true });
    assert.deepEqual(calls[0].body, { path: '/new', trustAcknowledged: true });
});
