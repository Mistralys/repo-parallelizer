import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import {
    SSH_BATCH_MODE_COMMAND,
    resolveSshBatchEnv,
    resolveRepoSshBatchEnv,
} from '../git/git-ssh.js';
import { setupConfigurableFakeGit } from './test-helpers.js';

// ─── Fixture setup ────────────────────────────────────────────────────────────

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-git-ssh-test-'));
const globalConfig = path.join(tmpDir, 'global-gitconfig');
const BATCH = { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' };

const savedEnv: Record<string, string | undefined> = {};
const ISOLATED_VARS = ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_SSH_COMMAND', 'HOME'];

before(() => {
    for (const name of ISOLATED_VARS) savedEnv[name] = process.env[name];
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

function git(args: string, cwd: string): void {
    execSync(`git ${args}`, { cwd, stdio: 'ignore' });
}

function makeRepo(name: string, remoteUrl?: string): string {
    const dir = path.join(tmpDir, name);
    fs.mkdirSync(dir);
    git('init -b main', dir);
    if (remoteUrl !== undefined) git(`remote add origin "${remoteUrl}"`, dir);
    return dir;
}

function resetGlobalConfig(): void {
    fs.writeFileSync(globalConfig, '');
}

async function withFakeGit<T>(commands: Parameters<typeof setupConfigurableFakeGit>[1], fn: () => Promise<T>): Promise<T> {
    const dir = fs.mkdtempSync(path.join(tmpDir, 'fake-git-'));
    setupConfigurableFakeGit(dir, commands);
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${dir}:${origPath}`;
    try {
        return await fn();
    } finally {
        process.env.PATH = origPath;
    }
}

const SCP_URL = 'git@gitlab.example.com:group/repo.git';
const SSH_URL = 'ssh://git@gitlab.example.com/group/repo.git';

// ─── resolveSshBatchEnv() ─────────────────────────────────────────────────────

test('SSH_BATCH_MODE_COMMAND is the BatchMode ssh command', () => {
    assert.equal(SSH_BATCH_MODE_COMMAND, 'ssh -o BatchMode=yes');
});

test('resolveSshBatchEnv() returns the BatchMode env for SCP and ssh:// URLs', async () => {
    resetGlobalConfig();
    const repo = makeRepo('ssh-env-repo');
    assert.deepEqual(await resolveSshBatchEnv(SCP_URL, { repoPath: repo }), BATCH);
    assert.deepEqual(await resolveSshBatchEnv(SSH_URL, { repoPath: repo }), BATCH);
});

test('resolveSshBatchEnv() returns {} for HTTPS and file:// URLs', async () => {
    resetGlobalConfig();
    assert.deepEqual(await resolveSshBatchEnv('https://gitlab.example.com/g/r.git'), {});
    assert.deepEqual(await resolveSshBatchEnv('file:///tmp/some/repo.git'), {});
});

test('resolveSshBatchEnv() returns {} when GIT_SSH_COMMAND is set in the process env', async () => {
    resetGlobalConfig();
    process.env.GIT_SSH_COMMAND = 'ssh -i /custom/key';
    try {
        assert.deepEqual(await resolveSshBatchEnv(SCP_URL), {});
    } finally {
        delete process.env.GIT_SSH_COMMAND;
    }
});

test('resolveSshBatchEnv() returns {} when a local core.sshCommand is set', async () => {
    resetGlobalConfig();
    const repo = makeRepo('local-sshcommand-repo');
    git('config core.sshCommand "ssh -i /local/key"', repo);
    assert.deepEqual(await resolveSshBatchEnv(SCP_URL, { repoPath: repo }), {});
});

test('resolveSshBatchEnv() returns {} when only a global core.sshCommand is set', async () => {
    resetGlobalConfig();
    git('config --global core.sshCommand "ssh -i /global/key"', tmpDir);
    const repo = makeRepo('global-sshcommand-repo');
    assert.deepEqual(await resolveSshBatchEnv(SCP_URL, { repoPath: repo }), {});
    assert.deepEqual(await resolveSshBatchEnv(SCP_URL), {});
    resetGlobalConfig();
});

test('resolveSshBatchEnv() without repoPath uses the --global lookup', async () => {
    resetGlobalConfig();
    assert.deepEqual(await resolveSshBatchEnv(SCP_URL), BATCH, 'unset global value (exit 1) yields the env');

    const dir = fs.mkdtempSync(path.join(tmpDir, 'fake-git-args-'));
    const { argsFile } = setupConfigurableFakeGit(dir, { commands: { config: { exitCode: 1 } } });
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${dir}:${origPath}`;
    try {
        await resolveSshBatchEnv(SCP_URL);
    } finally {
        process.env.PATH = origPath;
    }
    assert.equal(fs.readFileSync(argsFile, 'utf8').trim(), 'config --global --get core.sshCommand');
});

test('resolveSshBatchEnv() returns {} when the config lookup fails with a code other than 1', async () => {
    await withFakeGit({ commands: { config: { exitCode: 128, stderr: 'fatal: bad config' } } }, async () => {
        assert.deepEqual(await resolveSshBatchEnv(SCP_URL), {});
        assert.deepEqual(await resolveSshBatchEnv(SCP_URL, { repoPath: tmpDir }), {});
    });
});

// ─── resolveRepoSshBatchEnv() ─────────────────────────────────────────────────

test('resolveRepoSshBatchEnv() returns the BatchMode env for an SSH origin', async () => {
    resetGlobalConfig();
    assert.deepEqual(await resolveRepoSshBatchEnv(makeRepo('repo-scp', SCP_URL), 'origin'), BATCH);
    assert.deepEqual(await resolveRepoSshBatchEnv(makeRepo('repo-ssh', SSH_URL), 'origin'), BATCH);
});

test('resolveRepoSshBatchEnv() returns {} for HTTPS and file:// origins', async () => {
    resetGlobalConfig();
    assert.deepEqual(await resolveRepoSshBatchEnv(makeRepo('repo-https', 'https://gitlab.example.com/g/r.git'), 'origin'), {});
    assert.deepEqual(await resolveRepoSshBatchEnv(makeRepo('repo-file', 'file:///tmp/x/y.git'), 'origin'), {});
});

test('resolveRepoSshBatchEnv() returns {} for local or global core.sshCommand, and a set GIT_SSH_COMMAND', async () => {
    resetGlobalConfig();
    const local = makeRepo('repo-local-cmd', SCP_URL);
    git('config core.sshCommand "ssh -i /k"', local);
    assert.deepEqual(await resolveRepoSshBatchEnv(local, 'origin'), {});

    const globalRepo = makeRepo('repo-global-cmd', SCP_URL);
    git('config --global core.sshCommand "ssh -i /k"', tmpDir);
    assert.deepEqual(await resolveRepoSshBatchEnv(globalRepo, 'origin'), {});
    resetGlobalConfig();

    process.env.GIT_SSH_COMMAND = 'ssh -i /k';
    try {
        assert.deepEqual(await resolveRepoSshBatchEnv(makeRepo('repo-env-cmd', SCP_URL), 'origin'), {});
    } finally {
        delete process.env.GIT_SSH_COMMAND;
    }
});

test('resolveRepoSshBatchEnv() returns {} for a non-repository directory or a missing remote', async () => {
    resetGlobalConfig();
    const plain = path.join(tmpDir, 'not-a-repo');
    fs.mkdirSync(plain);
    assert.deepEqual(await resolveRepoSshBatchEnv(plain, 'origin'), {});
    assert.deepEqual(await resolveRepoSshBatchEnv(path.join(tmpDir, 'does-not-exist'), 'origin'), {});
    assert.deepEqual(await resolveRepoSshBatchEnv(makeRepo('repo-other-remote', SCP_URL), 'upstream'), {});
});

test('resolveRepoSshBatchEnv() regex-escapes the remote name', async () => {
    resetGlobalConfig();
    const repo = makeRepo('repo-escape', SCP_URL);
    // "o.igin" must not match the remote named "origin" when '.' is a wildcard.
    assert.deepEqual(await resolveRepoSshBatchEnv(repo, 'o.igin'), {});
});

test('resolveRepoSshBatchEnv() reads URL and core.sshcommand in one config call', async () => {
    const dir = fs.mkdtempSync(path.join(tmpDir, 'fake-git-one-call-'));
    const { argsFile } = setupConfigurableFakeGit(dir, {
        commands: { config: { stdout: `remote.origin.url ${SCP_URL}\n` } },
    });
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${dir}:${origPath}`;
    try {
        assert.deepEqual(await resolveRepoSshBatchEnv(tmpDir, 'origin'), BATCH);
    } finally {
        process.env.PATH = origPath;
    }
    const lines = fs.readFileSync(argsFile, 'utf8').trim().split('\n');
    assert.equal(lines.length, 1);
    assert.ok(lines[0].startsWith('config --get-regexp '), lines[0]);
    assert.ok(lines[0].includes('core\\.sshcommand'), lines[0]);
});

test('resolveRepoSshBatchEnv() returns {} when the lookup fails with exit 128', async () => {
    await withFakeGit({ commands: { config: { exitCode: 128 } } }, async () => {
        assert.deepEqual(await resolveRepoSshBatchEnv(tmpDir, 'origin'), {});
    });
});
