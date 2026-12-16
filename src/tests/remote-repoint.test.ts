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
import { resolveMainFolderPath } from '../orchestration/repository-main-folder.js';
import { ErrorLogManager } from '../error-log/error-log.manager.js';
import { NotFoundError } from '../errors.js';
import type { GitCredentialEntry } from '../config/config.types.js';
import { makeTestConfig } from './test-helpers.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-repoint-test-'));
process.on('exit', () => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const HTTPS_URL = 'https://git.example.test/team/app.git';
const SSH_URL = 'git@git.example.test:team/app.git';
const TOKEN = 'SECRET-TOKEN-123';

function git(args: string, cwd: string): string {
    return execSync(`git ${args}`, { cwd }).toString().trim();
}

/** Creates a local clone stand-in: a repository with one commit and the given `origin`. */
function makeClone(dir: string, origin: string): void {
    fs.mkdirSync(dir, { recursive: true });
    git('init -q -b main', dir);
    git('config user.email t@test.local', dir);
    git('config user.name T', dir);
    fs.writeFileSync(path.join(dir, 'README.md'), 'hi');
    git('add .', dir);
    git('commit -q -m init', dir);
    git(`remote add origin ${origin}`, dir);
}

function makeFixture(options: { repoUrl: string; credentials: GitCredentialEntry[]; syncEnabled?: boolean }) {
    const base = fs.mkdtempSync(path.join(tmpRoot, 'fx-'));
    const config = makeTestConfig(base, { gitCredentials: options.credentials });
    initializeStorage(config);
    const repoManager = new RepositoryManager(config);
    const fileManager = new RepositoryFileManager(config, repoManager);
    const projectManager = new ProjectManager(config, repoManager);
    const errorLog = new ErrorLogManager(config);
    const infoSync = new RepositoryInfoSyncOrchestrator(config, repoManager, fileManager, errorLog);
    const orchestrator = new RemoteRepointOrchestrator(config, projectManager, repoManager, infoSync, errorLog);

    repoManager.add({ url: options.repoUrl, id: 'app' });
    projectManager.create('Proj', ['app'], undefined, 'proj');

    const stablePath = path.join(config.projectsFolder, 'proj', 'STABLE', 'app');
    makeClone(stablePath, HTTPS_URL);

    let mainPath: string | undefined;
    if (options.syncEnabled) {
        repoManager.setInfoSyncSettings('app', { Enabled: true });
        mainPath = resolveMainFolderPath(config, 'app');
        makeClone(mainPath, HTTPS_URL);
    }
    return { config, orchestrator, errorLog, stablePath, mainPath, projectManager };
}

const sshCredential: GitCredentialEntry = { id: 'ssh1', kind: 'ssh', label: 'ssh', host: 'git.example.test' };
const tokenCredential: GitCredentialEntry = { id: 'tok1', kind: 'token', label: 'tok', host: 'git.example.test', token: TOKEN };

test('listClones reports workspace clones and main folder with stripped URLs', async () => {
    const fx = makeFixture({ repoUrl: SSH_URL, credentials: [sshCredential], syncEnabled: true });
    git(`remote set-url origin https://user:${TOKEN}@git.example.test/team/app.git`, fx.stablePath);

    const { clones, skippedStores } = await fx.orchestrator.listClones('app');
    assert.deepEqual(skippedStores, []);
    assert.equal(clones.length, 2);
    const ws = clones.find((c) => c.target.kind === 'workspace')!;
    assert.equal(ws.location, 'proj/STABLE');
    assert.ok(!JSON.stringify(clones).includes(TOKEN));
    assert.equal(ws.matches, false);
    assert.ok(clones.some((c) => c.target.kind === 'main'));
});

test('listClones omits the main folder when info sync is disabled', async () => {
    const fx = makeFixture({ repoUrl: HTTPS_URL, credentials: [tokenCredential] });
    const { clones } = await fx.orchestrator.listClones('app');
    assert.deepEqual(clones.map((c) => c.target.kind), ['workspace']);
    assert.equal(clones[0]!.matches, true);
});

test('repointClone rejects targets not returned by listClones', async () => {
    const fx = makeFixture({ repoUrl: SSH_URL, credentials: [sshCredential] });
    await assert.rejects(() => fx.orchestrator.repointClone('app', { kind: 'main' }), NotFoundError);
    await assert.rejects(
        () => fx.orchestrator.repointClone('app', { kind: 'workspace', projectId: 'proj', workspaceId: 'NOPE' }),
        NotFoundError,
    );
    await assert.rejects(
        () => fx.orchestrator.repointClone('app', { kind: 'workspace', projectId: '../x', workspaceId: 'STABLE' }),
        NotFoundError,
    );
});

test('repointRepository switches to SSH, keeps working tree and branch, and audits once per clone', async () => {
    const fx = makeFixture({ repoUrl: SSH_URL, credentials: [sshCredential], syncEnabled: true });
    git(`remote set-url origin https://user:${TOKEN}@git.example.test/team/app.git`, fx.stablePath);
    fs.writeFileSync(path.join(fx.stablePath, 'dirty.txt'), 'wip');

    const result = await fx.orchestrator.repointRepository('app');
    assert.deepEqual(result.clones.map((c) => c.outcome), ['updated', 'updated']);
    assert.equal(git('remote get-url origin', fx.stablePath), SSH_URL);
    assert.equal(git('remote get-url origin', fx.mainPath!), SSH_URL);
    assert.equal(git('branch --show-current', fx.stablePath), 'main');
    assert.ok(fs.existsSync(path.join(fx.stablePath, 'dirty.txt')));
    assert.ok(!fs.readFileSync(path.join(fx.stablePath, '.git', 'config'), 'utf8').includes(TOKEN));

    const audits = fx.errorLog.list({ severity: 'audit', source: 'remote-migration' }).entries;
    assert.equal(audits.length, 2);
    const text = JSON.stringify(audits);
    assert.ok(!text.includes(TOKEN));
    assert.ok(text.includes('proj/STABLE') && text.includes('main folder'));
    assert.ok(text.includes(SSH_URL) && text.includes('https://git.example.test/team/app.git'));

    // Second run: nothing to do, no further entries.
    const again = await fx.orchestrator.repointRepository('app');
    assert.deepEqual(again.clones.map((c) => c.outcome), ['unchanged', 'unchanged']);
    assert.equal(fx.errorLog.list({ source: 'remote-migration' }).entries.length, 2);
});

test('repointClone writes the token for HTTPS', async () => {
    const fx = makeFixture({ repoUrl: HTTPS_URL, credentials: [tokenCredential] });
    git(`remote set-url origin ${SSH_URL}`, fx.stablePath);
    const result = await fx.orchestrator.repointClone('app', { kind: 'workspace', projectId: 'proj', workspaceId: 'STABLE' });
    assert.equal(result.outcome, 'updated');
    assert.match(git('remote get-url origin', fx.stablePath), /^https:\/\/.*git\.example\.test\/team\/app\.git$/);
    assert.ok(git('remote get-url origin', fx.stablePath).includes(TOKEN));
    assert.ok(!JSON.stringify(result).includes(TOKEN));
    assert.ok(!JSON.stringify(fx.errorLog.list().entries).includes(TOKEN));
});

test('repointRepository continues past a failing clone and logs one error', async () => {
    const fx = makeFixture({ repoUrl: SSH_URL, credentials: [sshCredential], syncEnabled: true });
    // Corrupt the main folder's git config so set-url fails.
    fs.writeFileSync(path.join(fx.mainPath!, '.git', 'config'), '[core\n broken');

    const result = await fx.orchestrator.repointRepository('app');
    const byKind = Object.fromEntries(result.clones.map((c) => [c.target.kind, c]));
    assert.equal(byKind['workspace']!.outcome, 'updated');
    assert.equal(byKind['main']!.outcome, 'failed');
    assert.ok(byKind['main']!.error);
    assert.equal(fx.errorLog.list({ severity: 'error', source: 'remote-migration' }).entries.length, 1);
    assert.equal(fx.errorLog.list({ severity: 'audit', source: 'remote-migration' }).entries.length, 1);
});

test('repointRepository with verify returns a probe result', async () => {
    const fx = makeFixture({ repoUrl: HTTPS_URL, credentials: [tokenCredential] });
    const result = await fx.orchestrator.repointRepository('app', { verify: true });
    assert.ok(result.probe);
    assert.ok(!JSON.stringify(result).includes(TOKEN));
});
