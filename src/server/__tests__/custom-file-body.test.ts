import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readCustomFilePreviewBody } from '../custom-file-body.js';
import { mockRequest, mockResponse, flushAsync } from './helpers/mock-http.js';

async function read(body: unknown, requireWorkspaceId = false) {
    const mock = mockResponse();
    const promise = readCustomFilePreviewBody(mockRequest('POST', '/x', body), mock.res, requireWorkspaceId);
    await flushAsync();
    const parsed = await promise;
    return { parsed, mock };
}

const valid = { content: 'hello', fileName: 'a.md' };

test('preview body: accepts content and fileName only, with no label or description', async () => {
    const { parsed, mock } = await read(valid);
    assert.equal(mock.statusCode, undefined);
    assert.deepEqual(parsed, { directory: '', fileName: 'a.md', content: 'hello' });
});

test('preview body: normalises the location, keeps lineEnding and the workspace ID', async () => {
    const { parsed } = await read({ ...valid, fileName: ' a.md ', directory: ' .\\docs\\ ', lineEnding: 'crlf', workspaceId: ' DEV ' }, true);
    assert.deepEqual(parsed, { workspaceId: 'DEV', directory: 'docs', fileName: 'a.md', content: 'hello', lineEnding: 'crlf' });
});

test('preview body: does not require workspaceId at workspace level', async () => {
    const { parsed } = await read(valid, false);
    assert.ok(parsed);
    assert.ok(!('workspaceId' in parsed));
});

test('preview body: does not apply the reserved-name rule', async () => {
    const { parsed } = await read({ ...valid, fileName: 'AGENTS.md' });
    assert.equal(parsed?.fileName, 'AGENTS.md');
});

const rejections: Array<[string, unknown, boolean]> = [
    ['missing content', { fileName: 'a.md' }, false],
    ['non-string content', { ...valid, content: 5 }, false],
    ['missing fileName', { content: 'x' }, false],
    ['non-string directory', { ...valid, directory: 3 }, false],
    ['missing workspaceId at project level', valid, true],
    ['blank workspaceId at project level', { ...valid, workspaceId: '  ' }, true],
    ['invalid lineEnding', { ...valid, lineEnding: 'cr' }, false],
    ['non-string lineEnding', { ...valid, lineEnding: 1 }, false],
    ['file name with a separator', { ...valid, fileName: 'a/b.md' }, false],
    ['file name with a backslash', { ...valid, fileName: 'a\\b.md' }, false],
    ['file name ..', { ...valid, fileName: '..' }, false],
    ['directory with ..', { ...valid, directory: '../x' }, false],
    ['absolute directory', { ...valid, directory: '/etc' }, false],
    ['drive-letter directory', { ...valid, directory: 'C:/x' }, false],
    ['content over 256 KB', { ...valid, content: 'x'.repeat(256 * 1024 + 1) }, false],
    ['content with a NUL byte', { ...valid, content: 'a\u0000b' }, false],
    ['non-object body', [], false],
];

for (const [name, body, requireWorkspaceId] of rejections) {
    test(`preview body: rejects with 400 for ${name}`, async () => {
        const { parsed, mock } = await read(body, requireWorkspaceId);
        assert.equal(parsed, undefined);
        assert.equal(mock.statusCode, 400);
        assert.equal(typeof JSON.parse(mock.body).error, 'string');
    });
}

test('preview body: malformed JSON is a 400', async () => {
    const mock = mockResponse();
    const promise = readCustomFilePreviewBody(mockRequest('POST', '/x'), mock.res);
    await flushAsync();
    assert.equal(await promise, undefined);
    assert.equal(mock.statusCode, 400);
});
