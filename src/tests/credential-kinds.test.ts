import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadConfig, saveConfigField } from '../config/config.js';
import { CREDENTIAL_KINDS, credentialToPublic, maskToken } from '../config/credential-kinds.js';
import { MAX_CREDENTIAL_SSH_USER_LENGTH } from '../config/config.constants.js';
import { createTempDirTracker } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-credkinds-test-');

function writeConfig(creds: unknown): string {
    const dir = makeTempDir();
    const p = path.join(dir, 'config.json');
    fs.writeFileSync(p, JSON.stringify({ projectsFolder: '/tmp/p', storageFolder: '/tmp/s', gitCredentials: creds }));
    return p;
}

const sshEntry = (extra: Record<string, unknown> = {}) =>
    ({ kind: 'ssh', id: 'gl', label: 'GitLab', host: ' GitLab.Corp ', ...extra });

test('missing kind loads as token; legacy map loads as token', () => {
    const c1 = loadConfig(writeConfig([{ id: 'a', label: 'A', host: 'h.com', token: 't' }])).gitCredentials!;
    assert.strictEqual(c1[0]!.kind, 'token');
    const c2 = loadConfig(writeConfig({ 'GitHub.com': 'tok' })).gitCredentials!;
    assert.strictEqual(c2[0]!.kind, 'token');
});

test('ssh entry loads with optional sshUser/sshPort; host trimmed and lowercased', () => {
    const [plain, full] = loadConfig(writeConfig([sshEntry(), sshEntry({ id: 'gl2', sshUser: ' git_1 ', sshPort: 2222 })])).gitCredentials!;
    assert.deepStrictEqual(plain, { kind: 'ssh', id: 'gl', label: 'GitLab', host: 'gitlab.corp' });
    assert.deepStrictEqual(full, { kind: 'ssh', id: 'gl2', label: 'GitLab', host: 'gitlab.corp', sshUser: 'git_1', sshPort: 2222 });
});

test('invalid ssh fields, unknown kind and token on ssh are rejected with field-specific errors', () => {
    const bad = (extra: Record<string, unknown>, re: RegExp) =>
        assert.throws(() => loadConfig(writeConfig([sshEntry(extra)])), re);
    bad({ sshUser: '1abc' }, /gitCredentials\[0\]\.sshUser/);
    bad({ sshUser: 'a b' }, /gitCredentials\[0\]\.sshUser/);
    bad({ sshUser: 'a'.repeat(MAX_CREDENTIAL_SSH_USER_LENGTH + 1) }, /sshUser.*64/);
    bad({ sshUser: 5 }, /sshUser must be a string/);
    bad({ sshPort: 0 }, /gitCredentials\[0\]\.sshPort/);
    bad({ sshPort: 65536 }, /sshPort/);
    bad({ sshPort: 22.5 }, /sshPort/);
    bad({ sshPort: '22' }, /sshPort/);
    bad({ token: 'x' }, /gitCredentials\[0\]\.token is not allowed/);
    bad({ kind: 'key' }, /gitCredentials\[0\]\.kind/);
    assert.throws(
        () => loadConfig(writeConfig([{ id: 'a', label: 'A', host: 'h', token: 't', sshPort: 22 }])),
        /sshPort is not allowed on a token/,
    );
});

test('duplicate ids are rejected across kinds', () => {
    assert.throws(
        () => loadConfig(writeConfig([{ id: 'gl', label: 'A', host: 'h', token: 't' }, sshEntry()])),
        /duplicate id "gl"/,
    );
});

test('toPublic masks tokens and exposes no secret for ssh', () => {
    assert.strictEqual(maskToken('abc'), '****');
    assert.strictEqual(maskToken('ghp_abcdefgh'), '****efgh');
    const pub = CREDENTIAL_KINDS.token.toPublic({ kind: 'token', id: 'a', label: 'A', host: 'h', token: 'ghp_abcdefgh' });
    assert.strictEqual((pub as { token: string }).token, '****efgh');
    const ssh = credentialToPublic({ kind: 'ssh', id: 'a', label: 'A', host: 'h', sshUser: 'git' });
    assert.ok(!('token' in ssh));
    assert.strictEqual(CREDENTIAL_KINDS.token.transport, 'https');
    assert.strictEqual(CREDENTIAL_KINDS.ssh.transport, 'ssh');
});

test('saveConfigField writes kind explicitly for every credential entry', () => {
    const p = writeConfig(undefined);
    saveConfigField('gitCredentials', [
        { id: 'a', label: 'A', host: 'h', token: 't' },
        { kind: 'ssh', id: 'b', label: 'B', host: 'h' },
    ], p);
    const saved = JSON.parse(fs.readFileSync(p, 'utf8')).gitCredentials;
    assert.deepStrictEqual(saved.map((e: { kind: string }) => e.kind), ['token', 'ssh']);
});
