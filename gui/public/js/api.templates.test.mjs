/**
 * Unit tests for api.templates.* and the from-template calls in api.js:
 * URL, verb, body, error mapping and the list response shape.
 *
 * Run individually with:
 *   node --test gui/public/js/api.templates.test.mjs
 */

import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';

/** @type {{ method: string, url: string, body?: unknown }[]} */
const calls = [];
let nextResponse = { status: 200, body: { ok: true } };

before(() => {
    globalThis.fetch = async (url, options = {}) => {
        calls.push({
            method: options.method ?? 'GET',
            url: String(url),
            body: options.body ? JSON.parse(options.body) : undefined,
        });
        const { status, body } = nextResponse;
        return {
            status,
            ok: status >= 200 && status < 300,
            statusText: 'Status text',
            headers: { get: (n) => (n === 'Content-Type' ? 'application/json' : null) },
            json: async () => body,
        };
    };
});

afterEach(() => {
    calls.length = 0;
    nextResponse = { status: 200, body: { ok: true } };
});

const { api } = await import('./api.js');

const resolveBody = { projectId: 'p', directory: 'd', fileName: 'f.sh' };
const fromTpl = { templateStoreId: 's', templateId: 't', acknowledgeRisk: true };

const cases = [
    ['list',            () => api.templates.list(),                                  'GET',    '/api/templates', undefined],
    ['listForStore',    () => api.templates.listForStore('a b'),                     'GET',    '/api/stores/a%20b/templates', undefined],
    ['get',             () => api.templates.get('s', 't/1'),                         'GET',    '/api/stores/s/templates/t%2F1', undefined],
    ['create',          () => api.templates.create('s', { fileName: 'f', label: 'L', content: '' }), 'POST', '/api/stores/s/templates', { fileName: 'f', label: 'L', content: '' }],
    ['update',          () => api.templates.update('s', 't', { label: 'N' }),        'PUT',    '/api/stores/s/templates/t', { label: 'N' }],
    ['delete',          () => api.templates.delete('s', 't'),                        'DELETE', '/api/stores/s/templates/t', undefined],
    ['fromCustomFile',  () => api.templates.fromCustomFile('s', { projectId: 'p', fileId: 'f' }), 'POST', '/api/stores/s/templates/from-custom-file', { projectId: 'p', fileId: 'f' }],
    ['resolve',         () => api.templates.resolve('s', 't', resolveBody),          'POST',   '/api/stores/s/templates/t/resolve', resolveBody],
    ['projects.fromTemplate',   () => api.projects.customFiles.fromTemplate('p', fromTpl),        'POST', '/api/projects/p/custom-files/from-template', fromTpl],
    ['workspaces.fromTemplate', () => api.workspaces.customFiles.fromTemplate('p', 'DEV', fromTpl), 'POST', '/api/projects/p/workspaces/DEV/custom-files/from-template', fromTpl],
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

test('list passes through templates and the unavailableStores shape', async () => {
    nextResponse = {
        status: 200,
        body: { templates: [{ Id: 't', StoreId: 'default' }], unavailableStores: [{ id: 'x', name: 'X' }] },
    };
    const result = await api.templates.list();
    assert.deepEqual(result.unavailableStores, [{ id: 'x', name: 'X' }]);
    assert.equal(result.templates[0].StoreId, 'default');
});

test('resolve returns the advisory result', async () => {
    const answer = { directory: 'd', fileName: 'f.sh', notices: { executable: true, autoExecuting: false, crossStore: false }, riskAcknowledgementRequired: true };
    nextResponse = { status: 200, body: answer };
    assert.deepEqual(await api.templates.resolve('s', 't', resolveBody), answer);
});

test('errors map the server message and status', async () => {
    nextResponse = { status: 409, body: { error: 'Store is unavailable.' } };
    await assert.rejects(api.templates.get('s', 't'), (err) => {
        assert.equal(err.message, 'Store is unavailable.');
        assert.equal(err.status, 409);
        return true;
    });
});

test('naming rule: templates are top-level, so delete exists and remove does not', () => {
    assert.equal(typeof api.templates.delete, 'function');
    assert.equal(api.templates.remove, undefined);
});

test('thrown API errors keep message and status and gain code and issues', async () => {
    const issues = [{ kind: 'syntax', message: 'Bad.', line: 2 }];
    nextResponse = { status: 400, body: { error: 'Variable problems.', code: 'variable-usage', issues } };
    await assert.rejects(() => api.templates.get('s', 't'), (err) => {
        assert.equal(err.message, 'Variable problems.');
        assert.equal(err.status, 400);
        assert.equal(err.code, 'variable-usage');
        assert.deepEqual(err.issues, issues);
        return true;
    });
});

test('thrown API errors without code or issues carry neither property', async () => {
    nextResponse = { status: 404, body: { error: 'Nope.' } };
    await assert.rejects(() => api.templates.get('s', 't'), (err) => {
        assert.equal(err.message, 'Nope.');
        assert.equal(err.status, 404);
        assert.equal('code' in err, false);
        assert.equal('issues' in err, false);
        return true;
    });
});
