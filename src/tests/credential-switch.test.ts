import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { RepositoryInfoSyncOrchestrator } from '../orchestration/repository-info-sync.js';
import { RemoteRepointOrchestrator } from '../orchestration/remote-repoint.js';
import { CredentialSwitchOrchestrator, planCredentialSwitch, proposeUrlForCredential } from '../orchestration/credential-switch.js';
import type { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import { ErrorLogManager } from '../error-log/error-log.manager.js';
import { NotFoundError } from '../errors.js';
import type { GitCredentialEntry } from '../config/config.types.js';
import type { Repository } from '../models/repository/repository.types.js';
import { makeTestConfig } from './test-helpers.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-credswitch-test-'));
process.on('exit', () => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const TOKEN = 'SECRET-TOKEN-123';
const HTTPS_URL = 'https://git.example.test/team/app.git';
const SSH_URL = 'git@git.example.test:team/app.git';

const tokenCred: GitCredentialEntry = { id: 'tok1', kind: 'token', label: 'tok', host: 'git.example.test', token: TOKEN };
const sshCred: GitCredentialEntry = { id: 'ssh1', kind: 'ssh', label: 'ssh', host: 'git.example.test' };
const sshPortCred: GitCredentialEntry = { id: 'ssh2', kind: 'ssh', label: 'ssh2', host: 'git.example.test', sshUser: 'deploy', sshPort: 2222 };
const sshUserCred: GitCredentialEntry = { id: 'ssh3', kind: 'ssh', label: 'ssh3', host: 'git.example.test', sshUser: 'deploy' };

// ─── proposeUrlForCredential ─────────────────────────────────────────────────

test('proposeUrlForCredential builds HTTPS, SCP (default and custom user) and ssh:// with port', () => {
    assert.equal(proposeUrlForCredential(SSH_URL, tokenCred), HTTPS_URL);
    assert.equal(proposeUrlForCredential(HTTPS_URL, sshCred), SSH_URL);
    assert.equal(proposeUrlForCredential(HTTPS_URL, sshUserCred), 'ssh://deploy@git.example.test/team/app.git');
    assert.equal(proposeUrlForCredential(HTTPS_URL, sshPortCred), 'ssh://deploy@git.example.test:2222/team/app.git');
    assert.equal(proposeUrlForCredential('ssh://git@old.test:22/team/app.git', sshCred), SSH_URL);
});

test('proposeUrlForCredential keeps a current SSH user and strips embedded credentials', () => {
    assert.equal(proposeUrlForCredential('bob@old.test:team/app.git', sshCred), 'ssh://bob@git.example.test/team/app.git');
    assert.equal(proposeUrlForCredential(`https://${TOKEN}@old.test/team/app.git`, tokenCred), HTTPS_URL);
});

test('proposeUrlForCredential applies a leading-prefix rewrite only when the prefix matches', () => {
    assert.equal(proposeUrlForCredential(HTTPS_URL, sshCred, { from: 'team', to: 'platform/team' }), 'git@git.example.test:platform/team/app.git');
    assert.equal(proposeUrlForCredential(HTTPS_URL, sshCred, { from: '/team/', to: '' }), 'git@git.example.test:app.git');
    assert.equal(proposeUrlForCredential(HTTPS_URL, sshCred, { from: 'tea', to: 'x' }), SSH_URL);
    assert.equal(proposeUrlForCredential(HTTPS_URL, sshCred, { from: 'other', to: 'x' }), SSH_URL);
});

test('proposeUrlForCredential returns null for unparseable and local remotes', () => {
    assert.equal(proposeUrlForCredential('/srv/repo.git', sshCred), null);
    assert.equal(proposeUrlForCredential('not a url', sshCred), null);
});

// ─── planCredentialSwitch ────────────────────────────────────────────────────

function repo(id: string, url: string, credentialId?: string): Repository {
    const r: Repository = { Id: id, Name: id, Url: url };
    if (credentialId !== undefined) r.CredentialId = credentialId;
    return r;
}

test('planCredentialSwitch yields ready, unchanged, conflict and invalid rows with exact urlChanges', () => {
    const repos = [
        repo('a', HTTPS_URL),
        repo('b', 'git@git.example.test:team/b.git', 'ssh1'),
        repo('c', 'https://git.example.test/team/c.git'),
        repo('c-dup', 'git@git.example.test:team/c.git'),
        repo('local', '/srv/local.git'),
    ];
    const rows = Object.fromEntries(planCredentialSwitch(repos, sshCred).rows.map((r) => [r.repositoryId, r]));

    assert.equal(rows['a']!.status, 'ready');
    assert.deepEqual(rows['a']!.urlChanges, ['transport', 'user']);
    assert.equal(rows['a']!.proposedUrl, SSH_URL);

    assert.equal(rows['b']!.status, 'unchanged');
    assert.deepEqual(rows['b']!.urlChanges, []);

    assert.equal(rows['c']!.status, 'conflict');
    assert.equal(rows['c']!.conflictWith, 'c-dup');

    assert.equal(rows['local']!.status, 'invalid');
    assert.equal(rows['local']!.proposedUrl, null);
});

test('planCredentialSwitch reports host, port and path changes', () => {
    const other: GitCredentialEntry = { id: 'x', kind: 'ssh', label: 'x', host: 'gitlab.example.test', sshUser: 'git', sshPort: 2222 };
    const [row] = planCredentialSwitch([repo('a', 'git@github.com:org/app.git')], other, { from: 'org', to: 'grp/org' }).rows;
    assert.equal(row!.status, 'ready');
    assert.deepEqual(row!.urlChanges, ['host', 'port', 'path']);
});

test('planCredentialSwitch marks an unsafe proposal invalid', () => {
    const bad: GitCredentialEntry = { id: 'bad', kind: 'ssh', label: 'bad', host: 'git.example.test', sshUser: '-oProxyCommand=x' };
    assert.equal(planCredentialSwitch([repo('a', HTTPS_URL)], bad).rows[0]!.status, 'invalid');
});

test('planCredentialSwitch marks a custom-sshUser, no-port proposal ready using the ssh:// form', () => {
    const [row] = planCredentialSwitch([repo('a', HTTPS_URL)], sshUserCred).rows;
    assert.equal(row!.status, 'ready');
    assert.equal(row!.proposedUrl, 'ssh://deploy@git.example.test/team/app.git');
    assert.deepEqual(row!.urlChanges, ['transport', 'user']);
});

test('planCredentialSwitch with the same URL but a different pinned credential is ready with no urlChanges', () => {
    const [row] = planCredentialSwitch([repo('a', HTTPS_URL, 'other')], tokenCred).rows;
    assert.equal(row!.status, 'ready');
    assert.deepEqual(row!.urlChanges, []);
});

// ─── switchCredential ────────────────────────────────────────────────────────

function git(args: string, cwd: string): string {
    return execSync(`git ${args}`, { cwd }).toString().trim();
}

function makeFixture(options: { credentials?: GitCredentialEntry[]; failArtifacts?: boolean } = {}) {
    const base = fs.mkdtempSync(path.join(tmpRoot, 'fx-'));
    const config = makeTestConfig(base, { gitCredentials: options.credentials ?? [tokenCred, sshCred] });
    initializeStorage(config);
    const repoManager = new RepositoryManager(config);
    const fileManager = new RepositoryFileManager(config, repoManager);
    const projectManager = new ProjectManager(config, repoManager);
    const errorLog = new ErrorLogManager(config);
    const infoSync = new RepositoryInfoSyncOrchestrator(config, repoManager, fileManager, errorLog);
    const repoint = new RemoteRepointOrchestrator(config, projectManager, repoManager, infoSync, errorLog);
    let regenerated = 0;
    const artifacts = {
        regenerateForRepository: () => {
            regenerated += 1;
            if (options.failArtifacts) throw new Error('boom');
        },
    } as unknown as WorkspaceArtifactsOrchestrator;
    const orchestrator = new CredentialSwitchOrchestrator(config, repoManager, artifacts, repoint, errorLog);

    repoManager.add({ url: HTTPS_URL, id: 'app' });
    repoManager.add({ url: 'git@git.example.test:team/taken.git', id: 'taken' });
    repoManager.updateCredential('app', 'tok1');
    projectManager.create('Proj', ['app'], undefined, 'proj');

    const clonePath = path.join(config.projectsFolder, 'proj', 'STABLE', 'app');
    fs.mkdirSync(clonePath, { recursive: true });
    git('init -q -b main', clonePath);
    git(`remote add origin https://${TOKEN}@git.example.test/team/app.git`, clonePath);

    return { repoManager, orchestrator, errorLog, clonePath, regenerated: () => regenerated };
}

test('switchCredential updates registry, audits, regenerates and re-points clones', async () => {
    const fx = makeFixture();
    const result = await fx.orchestrator.switchCredential('app', { url: SSH_URL, credentialId: 'ssh1' });

    assert.equal(result.repository.Url, SSH_URL);
    assert.equal(result.repository.CredentialId, 'ssh1');
    assert.deepEqual(result.skippedStores, []);
    assert.equal(result.clones.length, 1);
    assert.equal(result.clones[0]!.outcome, 'updated');
    assert.equal(git('remote get-url origin', fx.clonePath), SSH_URL);
    assert.equal(fx.regenerated(), 1);

    const audit = fx.errorLog.list({}).entries.find((e) => e.Source === 'credential-audit' && e.Operation === 'switch-credential');
    assert.ok(audit);
    assert.ok(!audit.Message.includes(TOKEN));
});

test('switchCredential rejects unsafe, incoherent, duplicate and unknown input before touching anything', async () => {
    const fx = makeFixture();
    const before = git('remote get-url origin', fx.clonePath);

    await assert.rejects(() => fx.orchestrator.switchCredential('app', { url: '/srv/x.git', credentialId: 'ssh1' }), /plain https/);
    await assert.rejects(() => fx.orchestrator.switchCredential('app', { url: `https://${TOKEN}@git.example.test/a/b.git`, credentialId: 'tok1' }), /plain https/);
    await assert.rejects(() => fx.orchestrator.switchCredential('app', { url: SSH_URL, credentialId: 'tok1' }), /does not fit/);
    await assert.rejects(() => fx.orchestrator.switchCredential('app', { url: 'git@elsewhere.test:team/app.git', credentialId: 'ssh1' }), /does not fit/);
    await assert.rejects(() => fx.orchestrator.switchCredential('app', { url: 'git@git.example.test:team/taken.git', credentialId: 'ssh1' }), /already exists/);
    await assert.rejects(() => fx.orchestrator.switchCredential('app', { url: SSH_URL, credentialId: 'nope' }), NotFoundError);
    await assert.rejects(() => fx.orchestrator.switchCredential('ghost', { url: SSH_URL, credentialId: 'ssh1' }), NotFoundError);

    const repoAfter = fx.repoManager.getById('app')!;
    assert.equal(repoAfter.Url, HTTPS_URL);
    assert.equal(repoAfter.CredentialId, 'tok1');
    assert.equal(git('remote get-url origin', fx.clonePath), before);
    assert.equal(fx.regenerated(), 0);
});

test('switchCredential logs a warning when artefact regeneration fails and still re-points', async () => {
    const fx = makeFixture({ failArtifacts: true });
    const result = await fx.orchestrator.switchCredential('app', { url: SSH_URL, credentialId: 'ssh1' });
    assert.equal(result.clones[0]!.outcome, 'updated');
    assert.ok(fx.errorLog.list({}).entries.some((e) => e.Severity === 'warning' && e.Operation === 'switch-credential-regenerate'));
});

test('switchCredential reports a failed clone without rolling back the registry', async () => {
    const fx = makeFixture();
    // Corrupt the clone config so `git remote set-url` fails.
    fs.writeFileSync(path.join(fx.clonePath, '.git', 'config'), '[remote "origin"\n  url = x\n');
    const result = await fx.orchestrator.switchCredential('app', { url: SSH_URL, credentialId: 'ssh1' });

    assert.equal(result.clones[0]!.outcome, 'failed');
    assert.equal(fx.repoManager.getById('app')!.Url, SSH_URL);
    assert.equal(fx.repoManager.getById('app')!.CredentialId, 'ssh1');
});

test('switchCredential succeeds for a custom sshUser credential without a port', async () => {
    const userCred: GitCredentialEntry = { id: 'ssh3', kind: 'ssh', label: 'ssh3', host: 'git.example.test', sshUser: 'deploy' };
    const fx = makeFixture({ credentials: [tokenCred, userCred] });
    const url = proposeUrlForCredential(HTTPS_URL, userCred)!;
    const result = await fx.orchestrator.switchCredential('app', { url, credentialId: 'ssh3' });

    assert.equal(result.repository.Url, 'ssh://deploy@git.example.test/team/app.git');
    assert.equal(result.repository.CredentialId, 'ssh3');
    assert.equal(result.clones[0]!.outcome, 'updated');
    assert.equal(git('remote get-url origin', fx.clonePath), url);
});
