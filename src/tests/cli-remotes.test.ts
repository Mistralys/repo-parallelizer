import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GitCredentialEntry } from '../config/config.types.js';
import type { Repository } from '../models/repository/repository.types.js';
import type { CloneRepointResult } from '../orchestration/orchestration.types.js';
import { runRemotesCommand, EXIT_OK, EXIT_ERROR, type RemotesCliDeps } from '../cli/remotes.js';

const SSH: GitCredentialEntry = { id: 'gl-ssh', kind: 'ssh', host: 'gitlab.example.com' } as GitCredentialEntry;

function clone(location: string, outcome: CloneRepointResult['outcome'], error?: string): CloneRepointResult {
    return {
        target: { kind: 'workspace', projectId: 'p', workspaceId: location },
        location, outcome, oldUrl: 'https://github.com/acme/a.git', newUrl: 'git@gitlab.example.com:plat/a.git',
        ...(error ? { error } : {}),
    };
}

function harness(options: { cloneOutcome?: CloneRepointResult['outcome']; probeOk?: boolean } = {}) {
    const repos: Repository[] = [
        { Id: 'a', Name: 'A', Url: 'https://github.com/acme/a.git' },
        { Id: 'b', Name: 'B', Url: 'https://github.com/acme/b.git' },
        { Id: 'c', Name: 'C', Url: 'git@other.example.com:acme/c.git' },
    ];
    let out = '';
    let err = '';
    const switched: Array<{ id: string; url: string; credentialId: string }> = [];
    const repointed: Array<{ id: string; verify?: boolean }> = [];
    const probed: string[] = [];
    const deps: RemotesCliDeps = {
        repositoryManager: {
            getById: (id) => repos.find((r) => r.Id === id),
            list: () => repos,
        },
        remoteRepoint: {
            listClones: async () => ({
                clones: [{ target: { kind: 'main' }, location: 'main folder', currentUrl: 'https://x/\u001b[31my.git', matches: false }],
                skippedStores: [],
            }),
            repointRepository: async (id, o) => {
                repointed.push({ id, verify: o?.verify });
                return {
                    clones: [clone('p/STABLE', options.cloneOutcome ?? 'updated', 'boom')],
                    skippedStores: [],
                    ...(o?.verify ? { probe: { ok: options.probeOk !== false, exitCode: 0, stderr: options.probeOk === false ? 'nope' : '' } } : {}),
                };
            },
        },
        credentialSwitch: {
            switchCredential: async (id, target) => {
                switched.push({ id, ...target });
                return {
                    repository: { ...(repos.find((r) => r.Id === id) as Repository), Url: target.url },
                    clones: [clone('p/STABLE', options.cloneOutcome ?? 'updated', 'boom')],
                    skippedStores: [],
                };
            },
        },
        getCredentials: () => [SSH],
        resolveAccess: async (repo) => ({ ok: true, url: repo.Url, env: {}, credential: null }),
        probe: async (url) => { probed.push(url); return { ok: options.probeOk !== false, exitCode: 0, stderr: 'denied' }; },
        out: (t) => { out += t; },
        err: (t) => { err += t; },
        stdoutIsTerminal: true,
    };
    return { deps, switched, repointed, probed, stdout: () => out, stderr: () => err };
}

test('list prints clones and escapes control characters', async () => {
    const h = harness();
    assert.strictEqual(await runRemotesCommand(['list', 'a'], h.deps), EXIT_OK);
    assert.match(h.stdout(), /main folder: https:\/\/x\//);
    assert.ok(!h.stdout().includes('\u001b'));
});

test('list of an unknown repository fails', async () => {
    const h = harness();
    assert.strictEqual(await runRemotesCommand(['list', 'zzz'], h.deps), EXIT_ERROR);
    assert.match(h.stderr(), /does not exist/);
});

test('repoint --verify prints clone results and the probe', async () => {
    const h = harness();
    assert.strictEqual(await runRemotesCommand(['repoint', 'a', '--verify'], h.deps), EXIT_OK);
    assert.deepStrictEqual(h.repointed, [{ id: 'a', verify: true }]);
    assert.match(h.stdout(), /p\/STABLE: updated/);
    assert.match(h.stdout(), /Probe: the remote is reachable/);
});

test('repoint exits non-zero on a failed clone or probe', async () => {
    assert.strictEqual(await runRemotesCommand(['repoint', 'a'], harness({ cloneOutcome: 'failed' }).deps), EXIT_ERROR);
    assert.strictEqual(await runRemotesCommand(['repoint', 'a', '--verify'], harness({ probeOk: false }).deps), EXIT_ERROR);
});

test('test probes a registered repository and a URL, honouring --credential', async () => {
    const h = harness();
    assert.strictEqual(await runRemotesCommand(['test', 'a'], h.deps), EXIT_OK);
    assert.strictEqual(await runRemotesCommand(['test', 'git@gitlab.example.com:x/y.git', '--credential', 'gl-ssh'], h.deps), EXIT_OK);
    assert.deepStrictEqual(h.probed, ['https://github.com/acme/a.git', 'git@gitlab.example.com:x/y.git']);
    assert.strictEqual(await runRemotesCommand(['test', 'a', '--credential', 'nope'], h.deps), EXIT_ERROR);
    assert.strictEqual(await runRemotesCommand(['test', 'https://tok@host/x.git'], h.deps), EXIT_ERROR);
    assert.strictEqual(await runRemotesCommand(['test', 'a'], harness({ probeOk: false }).deps), EXIT_ERROR);
});

test('switch-credential without --apply previews and changes nothing', async () => {
    const h = harness();
    const code = await runRemotesCommand(
        ['switch-credential', 'a', '--credential', 'gl-ssh', '--path-from', 'acme', '--path-to', 'plat'], h.deps);
    assert.strictEqual(code, EXIT_OK);
    assert.match(h.stdout(), /git@gitlab\.example\.com:plat\/a\.git/);
    assert.match(h.stdout(), /Preview only/);
    assert.strictEqual(h.switched.length, 0);
});

test('--all-on-host selects every repository on that host and --apply switches each once', async () => {
    const h = harness();
    const code = await runRemotesCommand(
        ['switch-credential', '--all-on-host', 'GitHub.com', '--credential', 'gl-ssh', '--apply'], h.deps);
    assert.strictEqual(code, EXIT_OK);
    assert.deepStrictEqual(h.switched.map((s) => s.id), ['a', 'b']);
    assert.strictEqual(h.switched[0].url, 'git@gitlab.example.com:acme/a.git');
    assert.match(h.stdout(), /a: switched to/);
    assert.match(h.stdout(), /p\/STABLE: updated/);
});

test('--url overrides the proposed URL for one repository', async () => {
    const h = harness();
    await runRemotesCommand(
        ['switch-credential', 'a', 'b', '--credential', 'gl-ssh', '--url', 'a=git@gitlab.example.com:custom/a.git', '--apply'], h.deps);
    assert.strictEqual(h.switched.find((s) => s.id === 'a')?.url, 'git@gitlab.example.com:custom/a.git');
    assert.strictEqual(h.switched.find((s) => s.id === 'b')?.url, 'git@gitlab.example.com:acme/b.git');
});

test('--apply exits non-zero when a clone failed', async () => {
    const h = harness({ cloneOutcome: 'failed' });
    assert.strictEqual(await runRemotesCommand(['switch-credential', 'a', '--credential', 'gl-ssh', '--apply'], h.deps), EXIT_ERROR);
    assert.match(h.stdout(), /FAILED boom/);
});

test('switch-credential validates its arguments', async () => {
    const h = harness();
    assert.strictEqual(await runRemotesCommand(['switch-credential', 'a'], h.deps), EXIT_ERROR);
    assert.strictEqual(await runRemotesCommand(['switch-credential', 'a', '--credential', 'gl-ssh', '--path-from', 'x'], h.deps), EXIT_ERROR);
    assert.strictEqual(await runRemotesCommand(['switch-credential', '--all-on-host', 'none.example', '--credential', 'gl-ssh'], h.deps), EXIT_ERROR);
    assert.strictEqual(await runRemotesCommand(['switch-credential', 'a', '--credential', 'gl-ssh', '--url', 'zz=x'], h.deps), EXIT_ERROR);
});

test('help exits 0, no subcommand exits 1, unknown subcommand exits 1', async () => {
    assert.strictEqual(await runRemotesCommand(['help'], harness().deps), EXIT_OK);
    assert.strictEqual(await runRemotesCommand([], harness().deps), EXIT_ERROR);
    assert.strictEqual(await runRemotesCommand(['bogus'], harness().deps), EXIT_ERROR);
});
