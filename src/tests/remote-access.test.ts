import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { setupConfigurableFakeGit } from './test-helpers.js';
import { applyRemoteAccess } from '../orchestration/remote-access.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-remote-access-test-'));
const repoPath = path.join(tmpDir, 'repo');

before(() => {
    fs.mkdirSync(repoPath);
    execFileSync('git', ['init', '-q'], { cwd: repoPath });
    execFileSync('git', ['remote', 'add', 'origin', 'https://example.com/old.git'], { cwd: repoPath });
});

after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

function originUrl(): string {
    return execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: repoPath, encoding: 'utf8' }).trim();
}

test('applyRemoteAccess() sets origin to the access URL and returns a success result', async () => {
    const result = await applyRemoteAccess(repoPath, { url: 'git@gitlab.example.com:g/r.git', env: {} });

    assert.equal(result.exitCode, 0);
    assert.equal(originUrl(), 'git@gitlab.example.com:g/r.git');
});

test('applyRemoteAccess() strips credentials from a failure result', async () => {
    const dir = fs.mkdtempSync(path.join(tmpDir, 'fake-git-'));
    setupConfigurableFakeGit(dir, {
        commands: { remote: { exitCode: 1, stderr: "fatal: bad url 'https://secret-token@example.com/x.git'" } },
    });
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${dir}:${origPath}`;
    try {
        const result = await applyRemoteAccess(repoPath, { url: 'https://secret-token@example.com/x.git', env: {} });

        assert.equal(result.exitCode, 1);
        assert.ok(!result.stderr.includes('secret-token'), `stderr leaked the token: ${result.stderr}`);
        assert.ok(result.stderr.includes('example.com'));
    } finally {
        process.env.PATH = origPath;
    }
});
