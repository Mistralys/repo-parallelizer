import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import {
    getRemoteUrl,
    setRemoteUrl,
    fetchBranch,
    pushHead,
    mergeFastForward,
    countAheadBehind,
    changedPathsBetween,
    remoteUrlsMatch,
    probeRemote,
    classifyRemoteProbeFailure,
} from '../git/git-remote.js';
import { setupConfigurableFakeGit, setupFakeGit } from './test-helpers.js';

// ─── Fixture setup ────────────────────────────────────────────────────────────

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-git-remote-test-'));
const originRepoPath = path.join(tmpDir, 'origin');
const clonePath = path.join(tmpDir, 'clone');

process.on('exit', () => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

function git(args: string, cwd: string): string {
    return execSync(`git ${args}`, { cwd }).toString().trim();
}

(function buildFixture() {
    fs.mkdirSync(originRepoPath);
    git('init -b main', originRepoPath);
    git('config user.email "test@test.local"', originRepoPath);
    git('config user.name "Test"', originRepoPath);
    // Allow pushing to the checked-out branch: these fixtures are
    // non-bare "origins" for test simplicity, and pushHead() tests push
    // directly into the currently checked-out branch.
    git('config receive.denyCurrentBranch ignore', originRepoPath);
    fs.writeFileSync(path.join(originRepoPath, 'README.md'), 'hello');
    git('add .', originRepoPath);
    git('commit -m "initial"', originRepoPath);

    execSync(`git clone "${originRepoPath}" "${clonePath}"`, { cwd: tmpDir });
    git('config user.email "test@test.local"', clonePath);
    git('config user.name "Test"', clonePath);
})();

/** Runs `fn` with a fake `git` binary (from `setupFakeGit()`) prepended to PATH. */
async function withFakeGit(fn: (capturedArgsFile: string) => Promise<void>): Promise<void> {
    const fakeGitDir = fs.mkdtempSync(path.join(tmpDir, 'fake-git-'));
    const capturedArgsFile = setupFakeGit(fakeGitDir);
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${fakeGitDir}:${origPath}`;
    try {
        await fn(capturedArgsFile);
    } finally {
        process.env.PATH = origPath;
    }
}

function readCaptured(capturedArgsFile: string): string {
    return fs.existsSync(capturedArgsFile) ? fs.readFileSync(capturedArgsFile, 'utf8') : '';
}

// ─── getRemoteUrl() / setRemoteUrl() ──────────────────────────────────────────

test('getRemoteUrl() returns the configured origin URL', async () => {
    const url = await getRemoteUrl(clonePath);
    assert.ok(url?.includes(originRepoPath), `expected origin URL to include "${originRepoPath}", got: ${url}`);
});

test('getRemoteUrl() returns null for a non-existent remote', async () => {
    const url = await getRemoteUrl(clonePath, 'does-not-exist');
    assert.equal(url, null);
});

test('setRemoteUrl() changes the URL read back by getRemoteUrl()', async () => {
    const before = await getRemoteUrl(clonePath);
    await setRemoteUrl(clonePath, 'https://example.invalid/org/repo.git');
    const after = await getRemoteUrl(clonePath);
    assert.equal(after, 'https://example.invalid/org/repo.git');

    // Restore for subsequent tests.
    await setRemoteUrl(clonePath, before!);
    assert.equal(await getRemoteUrl(clonePath), before);
});

// ─── fetchBranch() ─────────────────────────────────────────────────────────────

test('fetchBranch() builds the exact refspec arguments', async () => {
    await withFakeGit(async (capturedArgsFile) => {
        await fetchBranch(clonePath, 'main');
        const captured = readCaptured(capturedArgsFile);
        assert.ok(
            captured.includes('fetch origin +refs/heads/main:refs/remotes/origin/main'),
            `expected refspec in captured args, got: "${captured}"`,
        );
    });
});

test('fetchBranch() includes --filter when provided', async () => {
    await withFakeGit(async (capturedArgsFile) => {
        await fetchBranch(clonePath, 'main', { filter: 'blob:none' });
        const captured = readCaptured(capturedArgsFile);
        assert.ok(
            captured.includes('--filter=blob:none'),
            `expected --filter=blob:none in captured args, got: "${captured}"`,
        );
    });
});

test('fetchBranch() rejects an invalid branch name without invoking git', async () => {
    await withFakeGit(async (capturedArgsFile) => {
        const result = await fetchBranch(clonePath, '-malicious');
        assert.equal(result.exitCode, 128);
        assert.ok(!fs.existsSync(capturedArgsFile), 'git must not have been invoked for an invalid branch name');
    });
});

test('fetchBranch() rejects a branch name containing ".."', async () => {
    const result = await fetchBranch(clonePath, 'foo/../bar');
    assert.equal(result.exitCode, 128);
});

test('fetchBranch() actually fetches the named branch from a real origin', async () => {
    // Create a second branch on origin with a new commit.
    git('checkout -b feature', originRepoPath);
    fs.writeFileSync(path.join(originRepoPath, 'feature.md'), 'feature content');
    git('add .', originRepoPath);
    git('commit -m "feature commit"', originRepoPath);
    git('checkout main', originRepoPath);

    const result = await fetchBranch(clonePath, 'feature');
    assert.equal(result.exitCode, 0, `fetch failed: ${result.stderr}`);

    const ref = git('rev-parse refs/remotes/origin/feature', clonePath);
    assert.ok(ref.length > 0, 'expected refs/remotes/origin/feature to exist after fetch');
});

// ─── pushHead() ────────────────────────────────────────────────────────────────

test('pushHead() builds the exact push arguments', async () => {
    await withFakeGit(async (capturedArgsFile) => {
        await pushHead(clonePath, 'main');
        const captured = readCaptured(capturedArgsFile);
        assert.ok(
            captured.includes('push origin HEAD:refs/heads/main'),
            `expected push arguments in captured args, got: "${captured}"`,
        );
    });
});

test('pushHead() rejects an invalid branch name without invoking git', async () => {
    await withFakeGit(async (capturedArgsFile) => {
        const result = await pushHead(clonePath, '-malicious');
        assert.equal(result.exitCode, 128);
        assert.ok(!fs.existsSync(capturedArgsFile), 'git must not have been invoked for an invalid branch name');
    });
});

test('pushHead() actually pushes a new commit to a real origin', async () => {
    fs.writeFileSync(path.join(clonePath, 'pushed.md'), 'pushed content');
    git('add .', clonePath);
    git('commit -m "pushed commit"', clonePath);

    const result = await pushHead(clonePath, 'main');
    assert.equal(result.exitCode, 0, `push failed: ${result.stderr}`);

    const originLog = git('log -1 --format=%s', originRepoPath);
    assert.equal(originLog, 'pushed commit');
});

// ─── env pass-through ─────────────────────────────────────────────────────────

async function envLineFor(subcommand: string, run: () => Promise<unknown>): Promise<string> {
    const dir = fs.mkdtempSync(path.join(tmpDir, 'fake-git-env-'));
    const { envFile } = setupConfigurableFakeGit(dir, { commands: { [subcommand]: {} } });
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${dir}:${origPath}`;
    try {
        await run();
    } finally {
        process.env.PATH = origPath;
    }
    return fs.readFileSync(envFile, 'utf8').trim();
}

test('fetchBranch() passes options.env through to git', async () => {
    const line = await envLineFor('fetch', () =>
        fetchBranch(clonePath, 'main', { env: { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' } }));
    assert.equal(line, 'fetch GIT_SSH_COMMAND=ssh -o BatchMode=yes');
});

test('pushHead() passes options.env through to git', async () => {
    const line = await envLineFor('push', () =>
        pushHead(clonePath, 'main', { timeoutMs: 5000, env: { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' } }));
    assert.equal(line, 'push GIT_SSH_COMMAND=ssh -o BatchMode=yes');
});

// ─── mergeFastForward() / countAheadBehind() / changedPathsBetween() ─────────

test('mergeFastForward() fast-forwards after a fetch', async () => {
    const dir = fs.mkdtempSync(path.join(tmpDir, 'ff-test-'));
    const ffOrigin = path.join(dir, 'origin');
    const ffClone = path.join(dir, 'clone');
    fs.mkdirSync(ffOrigin);
    git('init -b main', ffOrigin);
    git('config user.email "test@test.local"', ffOrigin);
    git('config user.name "Test"', ffOrigin);
    fs.writeFileSync(path.join(ffOrigin, 'a.md'), 'a');
    git('add .', ffOrigin);
    git('commit -m "a"', ffOrigin);

    execSync(`git clone "${ffOrigin}" "${ffClone}"`, { cwd: dir });

    fs.writeFileSync(path.join(ffOrigin, 'b.md'), 'b');
    git('add .', ffOrigin);
    git('commit -m "b"', ffOrigin);

    const fetchResult = await fetchBranch(ffClone, 'main');
    assert.equal(fetchResult.exitCode, 0, `fetch failed: ${fetchResult.stderr}`);

    const mergeResult = await mergeFastForward(ffClone, 'main');
    assert.equal(mergeResult.exitCode, 0, `merge failed: ${mergeResult.stderr}`);
    assert.ok(fs.existsSync(path.join(ffClone, 'b.md')), 'expected b.md to exist after fast-forward merge');
});

test('mergeFastForward() rejects an invalid branch name without invoking git', async () => {
    const result = await mergeFastForward(clonePath, '-malicious');
    assert.equal(result.exitCode, 128);
});

test('countAheadBehind() reports ahead and behind counts', async () => {
    const dir = fs.mkdtempSync(path.join(tmpDir, 'ahead-behind-test-'));
    const abOrigin = path.join(dir, 'origin');
    const abClone = path.join(dir, 'clone');
    fs.mkdirSync(abOrigin);
    git('init -b main', abOrigin);
    git('config user.email "test@test.local"', abOrigin);
    git('config user.name "Test"', abOrigin);
    fs.writeFileSync(path.join(abOrigin, 'a.md'), 'a');
    git('add .', abOrigin);
    git('commit -m "a"', abOrigin);

    execSync(`git clone "${abOrigin}" "${abClone}"`, { cwd: dir });
    git('config user.email "test@test.local"', abClone);
    git('config user.name "Test"', abClone);

    // Origin gets one more commit (clone will be "behind" after fetch).
    fs.writeFileSync(path.join(abOrigin, 'b.md'), 'b');
    git('add .', abOrigin);
    git('commit -m "b"', abOrigin);
    await fetchBranch(abClone, 'main');

    // Clone gets one local commit (clone will be "ahead").
    fs.writeFileSync(path.join(abClone, 'c.md'), 'c');
    git('add .', abClone);
    git('commit -m "c"', abClone);

    const { ahead, behind } = await countAheadBehind(abClone, 'main');
    assert.equal(ahead, 1, `expected ahead: 1, got: ${ahead}`);
    assert.equal(behind, 1, `expected behind: 1, got: ${behind}`);
});

test('countAheadBehind() returns zeros for an invalid branch name', async () => {
    const result = await countAheadBehind(clonePath, '-malicious');
    assert.deepEqual(result, { ahead: 0, behind: 0 });
});

test('changedPathsBetween() lists paths that differ between two commits', async () => {
    const before = git('rev-parse HEAD', clonePath);
    fs.writeFileSync(path.join(clonePath, 'changed.md'), 'changed content');
    git('add .', clonePath);
    git('commit -m "changed commit"', clonePath);
    const after = git('rev-parse HEAD', clonePath);

    const paths = await changedPathsBetween(clonePath, before, after);
    assert.ok(paths.includes('changed.md'), `expected "changed.md" in: ${JSON.stringify(paths)}`);
});

test('changedPathsBetween() returns an empty array for an invalid ref', async () => {
    const paths = await changedPathsBetween(clonePath, '-malicious', 'HEAD');
    assert.deepEqual(paths, []);
});

// ─── remoteUrlsMatch() ──────────────────────────────────────────────────────────

test('remoteUrlsMatch() matches identical HTTPS URLs', () => {
    assert.equal(
        remoteUrlsMatch('https://github.com/org/repo.git', 'https://github.com/org/repo.git'),
        true,
    );
});

test('remoteUrlsMatch() matches URLs differing only by a trailing ".git" suffix', () => {
    assert.equal(
        remoteUrlsMatch('https://github.com/org/repo.git', 'https://github.com/org/repo'),
        true,
    );
});

test('remoteUrlsMatch() matches URLs differing only by a trailing slash', () => {
    assert.equal(
        remoteUrlsMatch('https://github.com/org/repo/', 'https://github.com/org/repo'),
        true,
    );
});

test('remoteUrlsMatch() matches URLs differing only by hostname case', () => {
    assert.equal(
        remoteUrlsMatch('https://GitHub.com/org/repo.git', 'https://github.com/org/repo.git'),
        true,
    );
});

test('remoteUrlsMatch() matches URLs differing only by an embedded credential', () => {
    assert.equal(
        remoteUrlsMatch('https://token@github.com/org/repo.git', 'https://github.com/org/repo.git'),
        true,
    );
});

test('remoteUrlsMatch() rejects URLs with a different path', () => {
    assert.equal(
        remoteUrlsMatch('https://github.com/org/repo-a.git', 'https://github.com/org/repo-b.git'),
        false,
    );
});

test('remoteUrlsMatch() rejects URLs with a different host', () => {
    assert.equal(
        remoteUrlsMatch('https://github.com/org/repo.git', 'https://gitlab.com/org/repo.git'),
        false,
    );
});

test('remoteUrlsMatch() matches SCP-style SSH URLs differing only by hostname case', () => {
    assert.equal(
        remoteUrlsMatch('git@GitHub.com:org/repo.git', 'git@github.com:org/repo.git'),
        true,
    );
});

// ─── classifyRemoteProbeFailure() ───────────────────────────────────────────────

const CLASSIFY_SAMPLES: Array<[string, string, string]> = [
    ['Host key verification failed.', 'host-key-unknown', 'unknown host key'],
    ['@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@\nHost key verification failed.', 'host-key-changed', 'changed host key'],
    ['git@host: Permission denied (publickey).', 'permission-denied', 'ssh permission denied'],
    ["remote: HTTP Basic: Access denied\nfatal: Authentication failed for 'https://host/org/repo.git/'", 'permission-denied', 'https auth failure'],
    ['ssh: Could not resolve hostname nohost: Name or service not known', 'unreachable', 'dns failure'],
    ['ERROR: Repository not found.', 'not-found', 'repository not found'],
    ["fatal: 'x' does not appear to be a git repository", 'not-found', 'not a git repository'],
    ['git process was aborted after 50ms timeout', 'timeout', 'timeout'],
    ['something completely different', 'other', 'unrecognised'],
];

for (const [stderr, category, label] of CLASSIFY_SAMPLES) {
    test(`classifyRemoteProbeFailure() maps ${label} to "${category}" with a hint`, () => {
        const result = classifyRemoteProbeFailure(stderr, 'git.example.com');
        assert.equal(result.category, category);
        assert.ok(result.hint.length > 0);
    });
}

test('classifyRemoteProbeFailure() hints for host-key-unknown and permission-denied name "ssh -T git@{host}"', () => {
    for (const stderr of ['Host key verification failed.', 'Permission denied (publickey).']) {
        const { hint } = classifyRemoteProbeFailure(stderr, 'git.example.com');
        assert.ok(hint.includes('ssh -T git@git.example.com'), hint);
    }
});

// ─── probeRemote() ───────────────────────────────────────────────────────────────

test('probeRemote() succeeds against a real file:// bare repository', async () => {
    const bare = path.join(tmpDir, 'probe-bare.git');
    execSync(`git clone --bare "${originRepoPath}" "${bare}"`, { cwd: tmpDir });
    const result = await probeRemote(`file://${bare}`);
    assert.equal(result.ok, true, result.stderr);
    assert.equal(result.failure, undefined);
});

test('probeRemote() classifies a missing local repository as a failure', async () => {
    const result = await probeRemote(`file://${path.join(tmpDir, 'no-such-repo.git')}`);
    assert.equal(result.ok, false);
    assert.ok(result.failure !== undefined && result.failure.hint.length > 0);
});

test('probeRemote() rejects a disallowed URL without spawning git', async () => {
    const dir = fs.mkdtempSync(path.join(tmpDir, 'fake-git-probe-'));
    const { argsFile } = setupConfigurableFakeGit(dir, { commands: { 'ls-remote': {} } });
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${dir}:${origPath}`;
    try {
        const result = await probeRemote('ext::sh -c touch% /tmp/pwned');
        assert.equal(result.ok, false);
        assert.equal(result.failure?.category, 'other');
    } finally {
        process.env.PATH = origPath;
    }
    assert.ok(!fs.existsSync(argsFile) || fs.readFileSync(argsFile, 'utf8') === '', 'git must not have been spawned');
});

test('probeRemote() returns category "timeout" when git hangs past timeoutMs', async () => {
    const dir = fs.mkdtempSync(path.join(tmpDir, 'fake-git-timeout-'));
    setupConfigurableFakeGit(dir, { commands: { 'ls-remote': { sleepSeconds: 5 } } });
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${dir}:${origPath}`;
    try {
        const result = await probeRemote('ssh://git@example.invalid/org/repo.git', { timeoutMs: 200 });
        assert.equal(result.ok, false);
        assert.equal(result.failure?.category, 'timeout');
    } finally {
        process.env.PATH = origPath;
    }
});

test('probeRemote() passes the caller env through to git and uses ls-remote --heads', async () => {
    const dir = fs.mkdtempSync(path.join(tmpDir, 'fake-git-probe-env-'));
    const { envFile, argsFile } = setupConfigurableFakeGit(dir, { commands: { 'ls-remote': {} } });
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${dir}:${origPath}`;
    try {
        const result = await probeRemote('ssh://git@example.invalid/org/repo.git', {
            env: { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' },
        });
        assert.equal(result.ok, true);
    } finally {
        process.env.PATH = origPath;
    }
    assert.equal(fs.readFileSync(envFile, 'utf8').trim(), 'ls-remote GIT_SSH_COMMAND=ssh -o BatchMode=yes');
    assert.ok(fs.readFileSync(argsFile, 'utf8').includes('ls-remote --heads -- ssh://git@example.invalid/org/repo.git'));
});
