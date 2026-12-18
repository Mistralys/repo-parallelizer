/**
 * Unit tests for api.variables.builtins() and the two custom-file preview calls:
 * URL, verb, body and error mapping (message/status unchanged, code/issues additive).
 *
 * Run individually with:
 *   node --test gui/public/js/api.variables.test.mjs
 */

import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';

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

test('variables.builtins() GETs the builtins route', async () => {
    nextResponse = { status: 200, body: { variables: [], commands: [] } };
    const res = await api.variables.builtins();
    assert.deepEqual(res, { variables: [], commands: [] });
    assert.deepEqual(calls, [{ method: 'GET', url: '/api/variables/builtins', body: undefined }]);
});

test('projects.customFiles.previewCustomFile() POSTs the body to the project preview route', async () => {
    const data = { workspaceId: 'STABLE', fileName: 'a.sh', content: 'x', directory: '', lineEnding: 'lf' };
    await api.projects.customFiles.previewCustomFile('p 1', data);
    assert.deepEqual(calls, [{ method: 'POST', url: '/api/projects/p%201/custom-files/preview', body: data }]);
});

test('workspaces.customFiles.previewWorkspaceCustomFile() POSTs to the workspace preview route', async () => {
    const data = { fileName: 'a.sh', content: 'x', lineEnding: 'crlf' };
    await api.workspaces.customFiles.previewWorkspaceCustomFile('p1', 'DEV', data);
    assert.deepEqual(calls, [{ method: 'POST', url: '/api/projects/p1/workspaces/DEV/custom-files/preview', body: data }]);
});

test('preview errors keep message and status', async () => {
    nextResponse = { status: 404, body: { error: 'Workspace "X" not found in project "p1".' } };
    await assert.rejects(
        () => api.projects.customFiles.previewCustomFile('p1', { workspaceId: 'X', fileName: 'a', content: '' }),
        (err) => err.message === 'Workspace "X" not found in project "p1".' && err.status === 404 && err.code === undefined,
    );
});
