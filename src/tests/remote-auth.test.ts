import { test, before, after } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'os';
import * as path from 'node:path';
import assert from 'node:assert/strict';
import { resolveRemoteAccess } from '../orchestration/remote-auth.js';
import type { GitCredentialEntry, SshCredentialEntry, TokenCredentialEntry } from '../config/config.types.js';
import type { Repository } from '../models/repository/repository.types.js';

// Isolate git config and ssh env so resolveSshBatchEnv() is deterministic.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-remote-auth-test-'));
const SSH_ENV = { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' };
const ISOLATED_VARS = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_SSH_COMMAND', 'HOME'];
const savedEnv: Record<string, string | undefined> = {};

before(() => {
    for (const name of ISOLATED_VARS) savedEnv[name] = process.env[name];
    const globalConfig = path.join(tmpDir, 'global-gitconfig');
    fs.writeFileSync(globalConfig, '');
    process.env.GIT_CONFIG_GLOBAL = globalConfig;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.HOME = tmpDir;
    delete process.env.GIT_SSH_COMMAND;
});

after(() => {
    for (const name of ISOLATED_VARS) {
        if (savedEnv[name] === undefined) delete process.env[name];
        else process.env[name] = savedEnv[name];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeSshCredential(overrides: Partial<SshCredentialEntry> = {}): SshCredentialEntry {
    return { kind: 'ssh', id: 'ssh-1', label: 'GitLab SSH', host: 'gitlab.example.com', ...overrides };
}

function makeRepo(overrides: Partial<Repository> = {}): Repository {
    return {
        Id: 'repo-a',
        Name: 'Repo A',
        Url: 'https://github.com/org/repo-a.git',
        ...overrides,
    };
}

function makeCredential(overrides: Partial<TokenCredentialEntry> = {}): TokenCredentialEntry {
    return {
        kind: 'token',
        id: 'cred-1',
        label: 'GitHub personal account',
        host: 'github.com',
        token: 'secret-token',
        ...overrides,
    };
}

// ─── HTTPS URL with a resolvable credential ───────────────────────────────────

test('resolveRemoteAccess() returns ok: true with the injected URL and credential for an HTTPS URL with a matching credential', async () => {
    const repo = makeRepo();
    const credential = makeCredential();

    const result = await resolveRemoteAccess(repo, [credential]);

    assert.deepEqual(result, {
        ok: true,
        url: 'https://secret-token@github.com/org/repo-a.git',
        env: {},
        credential,
    });
});

test('resolveRemoteAccess() resolves via explicit CredentialId when set', async () => {
    const credentialA = makeCredential({ id: 'cred-a', host: 'github.com', token: 'token-a' });
    const credentialB = makeCredential({ id: 'cred-b', host: 'github.com', token: 'token-b' });
    const repo = makeRepo({ CredentialId: 'cred-b' });

    const result = await resolveRemoteAccess(repo, [credentialA, credentialB]);

    assert.equal(result.ok, true);
    assert.equal(result.ok && result.url, 'https://token-b@github.com/org/repo-a.git');
    assert.equal(result.ok && result.credential?.id, 'cred-b');
});

// ─── HTTPS URL without a resolvable credential ────────────────────────────────

test('resolveRemoteAccess() returns ok: false with the legacy error message for an HTTPS URL with no matching credential', async () => {
    const repo = makeRepo({ Name: 'Repo A', Url: 'https://github.com/org/repo-a.git' });

    const result = await resolveRemoteAccess(repo, []);

    assert.deepEqual(result, {
        ok: false,
        host: 'github.com',
        message:
            "Repository 'Repo A' requires a credential for host 'github.com'. " +
            'Please select a credential in the repository settings.',
    });
});

test('resolveRemoteAccess() returns ok: false when multiple credentials match ambiguously (no CredentialId)', async () => {
    const credentialA = makeCredential({ id: 'cred-a' });
    const credentialB = makeCredential({ id: 'cred-b' });
    const repo = makeRepo();

    const result = await resolveRemoteAccess(repo, [credentialA, credentialB]);

    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.host, 'github.com');
});

// ─── SSH URL ───────────────────────────────────────────────────────────────────

test('resolveRemoteAccess() returns ok: true with credential: null and the unchanged URL for an SSH URL', async () => {
    const repo = makeRepo({ Url: 'git@github.com:org/repo-a.git' });

    const result = await resolveRemoteAccess(repo, [makeCredential()]);

    assert.deepEqual(result, {
        ok: true,
        url: 'git@github.com:org/repo-a.git',
        env: SSH_ENV,
        credential: null,
    });
});

test('resolveRemoteAccess() returns ok: true with credential: null for an SSH URL with no credentials configured', async () => {
    const repo = makeRepo({ Url: 'ssh://git@github.com/org/repo-a.git' });

    const result = await resolveRemoteAccess(repo, []);

    assert.deepEqual(result, {
        ok: true,
        url: 'ssh://git@github.com/org/repo-a.git',
        env: SSH_ENV,
        credential: null,
    });
});

// ─── SSH credentials and mismatches ───────────────────────────────────────────

test('resolveRemoteAccess() resolves an SSH URL with an ssh credential to the plain URL, BatchMode env and the credential', async () => {
    const repo = makeRepo({ Url: 'git@gitlab.example.com:g/r.git' });
    const credential = makeSshCredential();

    const result = await resolveRemoteAccess(repo, [credential]);

    assert.deepEqual(result, { ok: true, url: 'git@gitlab.example.com:g/r.git', env: SSH_ENV, credential });
});

test('resolveRemoteAccess() returns an empty env for an SSH URL when GIT_SSH_COMMAND is already set', async () => {
    process.env.GIT_SSH_COMMAND = 'ssh -i /custom';
    try {
        const result = await resolveRemoteAccess(makeRepo({ Url: 'git@gitlab.example.com:g/r.git' }), []);
        assert.equal(result.ok && Object.keys(result.env).length, 0);
    } finally {
        delete process.env.GIT_SSH_COMMAND;
    }
});

test('resolveRemoteAccess() fails naming both sides for a transport mismatch (token credential on an SSH URL)', async () => {
    const repo = makeRepo({ Url: 'git@github.com:org/repo-a.git', CredentialId: 'cred-1' });

    const result = await resolveRemoteAccess(repo, [makeCredential()]);

    assert.equal(result.ok, false);
    const message = result.ok ? '' : result.message;
    assert.match(message, /SSH host 'github\.com'/);
    assert.match(message, /token \(HTTPS\) credential 'GitHub personal account'/);
    assert.ok(!message.includes('secret-token'), 'message must not leak the token');
});

test('resolveRemoteAccess() fails for a transport mismatch (ssh credential on an HTTPS URL)', async () => {
    const repo = makeRepo({ Url: 'https://gitlab.example.com/g/r.git', CredentialId: 'ssh-1' });

    const result = await resolveRemoteAccess(repo, [makeSshCredential()]);

    assert.equal(result.ok, false);
    assert.match(result.ok ? '' : result.message, /SSH credential 'GitLab SSH'/);
});

test('resolveRemoteAccess() fails for a host mismatch with an explicit credential', async () => {
    const repo = makeRepo({ CredentialId: 'ssh-1', Url: 'git@github.com:org/r.git' });

    const result = await resolveRemoteAccess(repo, [makeSshCredential()]);

    assert.equal(result.ok, false);
    const message = result.ok ? '' : result.message;
    assert.match(message, /host 'github\.com'/);
    assert.match(message, /host 'gitlab\.example\.com'/);
});

test('resolveRemoteAccess() fails for an HTTPS URL when only an ssh credential matches the host', async () => {
    const repo = makeRepo({ Url: 'https://gitlab.example.com/g/r.git' });

    const result = await resolveRemoteAccess(repo, [makeSshCredential()]);

    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.host, 'gitlab.example.com');
});

test('resolveRemoteAccess() passes a file URL through unchanged with an empty env', async () => {
    const repo = makeRepo({ Url: 'file:///tmp/some-origin' });

    const result = await resolveRemoteAccess(repo, []);

    assert.deepEqual(result, { ok: true, url: 'file:///tmp/some-origin', env: {}, credential: null });
});
