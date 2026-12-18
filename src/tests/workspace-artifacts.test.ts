import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import type { RepositoryInfoSyncOrchestrator, RepositoryInfoSyncResult } from '../orchestration/repository-info-sync.js';
import { GENERATED_BEGIN_MARKER } from '../orchestration/workspace-index.js';
import { STABLE_WORKSPACE_ID } from '../models/workspace/workspace.types.js';
import { ErrorLogManager } from '../error-log/error-log.manager.js';
import type { AppConfig } from '../config/config.types.js';
import { StoreUnavailableError } from '../errors.js';
import { makeTestConfig, createTempDirTracker } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-workspace-artifacts-test-');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

interface TestFixture {
    config: AppConfig;
    repoManager: RepositoryManager;
    projectManager: ProjectManager;
    workspaceManager: WorkspaceManager;
    orchestrator: WorkspaceArtifactsOrchestrator;
    projectId: string;
    repoId: string;
}

function makeFixture(overrides?: Partial<AppConfig>): TestFixture {
    const base = makeTempDir();
    const config = makeTestConfig(base, overrides);
    initializeStorage(config);

    const repoManager = new RepositoryManager(config);
    const projectManager = new ProjectManager(config, repoManager);
    const workspaceManager = new WorkspaceManager(projectManager);
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager);

    repoManager.add({ url: 'https://example.com/org/test-repo.git', id: 'test-repo', name: 'Test Repo' });
    projectManager.create('Test Project', ['test-repo'], 'A project.', 'test-project');

    return { config, repoManager, projectManager, workspaceManager, orchestrator, projectId: 'test-project', repoId: 'test-repo' };
}

/**
 * A fake `RepositoryInfoSyncOrchestrator` stand-in exposing only
 * `syncRepository()` — the only method the choke-point calls. Cast through
 * `unknown` since the real class carries private fields that make it
 * nominally (not just structurally) typed.
 */
function makeFakeSync(impl: (repositoryId: string) => RepositoryInfoSyncResult): { calls: string[]; sync: RepositoryInfoSyncOrchestrator } {
    const calls: string[] = [];
    const fake = {
        syncRepository(repositoryId: string): RepositoryInfoSyncResult {
            calls.push(repositoryId);
            return impl(repositoryId);
        },
    };
    return { calls, sync: fake as unknown as RepositoryInfoSyncOrchestrator };
}

function wsFolder(config: AppConfig, projectId: string, workspaceId: string): string {
    return path.join(config.projectsFolder, projectId, workspaceId);
}

function wsFilePath(config: AppConfig, projectId: string, workspaceId: string): string {
    return path.join(config.projectsFolder, projectId, `${projectId}-${workspaceId}.code-workspace`);
}

// ---------------------------------------------------------------------------
// regenerateWorkspace()
// ---------------------------------------------------------------------------

test('regenerateWorkspace: writes the .code-workspace file even when the workspace folder does not exist', () => {
    const { config, orchestrator, projectId } = makeFixture();
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    assert.ok(fs.existsSync(wsFilePath(config, projectId, STABLE_WORKSPACE_ID)), '.code-workspace file should be written');
    assert.ok(!fs.existsSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID)), 'workspace folder should not be created as a side effect');
});

test('regenerateWorkspace: skips index files when the workspace folder does not exist', () => {
    const { config, orchestrator, projectId } = makeFixture();
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    assert.ok(!fs.existsSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'README.md')));
});

test('regenerateWorkspace: writes .code-workspace and all three index files together when the folder exists', () => {
    const { config, orchestrator, projectId } = makeFixture();
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });

    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    assert.ok(fs.existsSync(wsFilePath(config, projectId, STABLE_WORKSPACE_ID)));
    for (const name of ['README.md', 'AGENTS.md', 'CLAUDE.md']) {
        assert.ok(
            fs.existsSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), name)),
            `${name} should be written`,
        );
    }
});

test('regenerateWorkspace: .code-workspace folders include only repositories still present in the repository store', () => {
    const { config, repoManager, orchestrator, projectId, projectManager } = makeFixture();
    repoManager.add({ url: 'https://example.com/org/ghost.git', id: 'ghost-repo', name: 'Ghost' });
    projectManager.addRepository(projectId, 'ghost-repo');

    // Delete the repo from the store after it has been listed on the project,
    // simulating a repository that was removed globally without ever being
    // detached from this specific project (defensive case for regenerate()).
    repoManager.remove('ghost-repo');

    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    const wsFile = JSON.parse(fs.readFileSync(wsFilePath(config, projectId, STABLE_WORKSPACE_ID), 'utf8'));
    assert.strictEqual(wsFile.folders.length, 1, 'the deleted repository should be skipped, not thrown on');
    assert.ok(wsFile.folders[0].path.endsWith('test-repo'));

    const readme = fs.readFileSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'README.md'), 'utf8');
    assert.ok(!readme.includes('ghost-repo'), 'index file should not list the deleted repository either');
});

test('regenerateWorkspace: index content reflects project/workspace metadata and guiUrl', () => {
    const { config, orchestrator, projectId } = makeFixture({ serverPort: 5555 });
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });

    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    const readme = fs.readFileSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'README.md'), 'utf8');
    assert.ok(readme.includes(GENERATED_BEGIN_MARKER));
    assert.ok(readme.includes('Test Project'));
    assert.ok(readme.includes(`http://localhost:5555/#/projects/${projectId}/workspaces/${STABLE_WORKSPACE_ID}`));
});

test('regenerateWorkspace: uses overrides.workspaceMeta instead of project.Workspaces lookup', () => {
    const { config, orchestrator, projectId } = makeFixture();
    fs.mkdirSync(wsFolder(config, projectId, 'DEV'), { recursive: true });

    // "DEV" is not present in project.Workspaces at all — this exercises the
    // rename ordering scenario where the folder has moved to the new ID
    // before WorkspaceManager.rename() updates the data.
    orchestrator.regenerateWorkspace(projectId, 'DEV', {
        workspaceMeta: {
            Description: 'Overridden description',
            DateCreated: '2026-01-01T00:00:00.000Z',
            DateModified: '2026-01-01T00:00:00.000Z',
            Notes: 'Overridden notes',
        },
    });

    const readme = fs.readFileSync(path.join(wsFolder(config, projectId, 'DEV'), 'README.md'), 'utf8');
    assert.ok(readme.includes('Overridden description'));
    assert.ok(readme.includes('Overridden notes'));
});

test('regenerateWorkspace: throws when the project does not exist', () => {
    const { orchestrator } = makeFixture();
    assert.throws(() => orchestrator.regenerateWorkspace('no-such-project', STABLE_WORKSPACE_ID));
});

test('regenerateWorkspace: throws when the workspace is absent from project data and no override is given', () => {
    const { orchestrator, projectId } = makeFixture();
    assert.throws(() => orchestrator.regenerateWorkspace(projectId, 'GHOST'));
});

// ---------------------------------------------------------------------------
// regenerateProject()
// ---------------------------------------------------------------------------

test('regenerateProject: regenerates artefacts for every workspace of the project', () => {
    const { config, orchestrator, workspaceManager, projectId } = makeFixture();
    workspaceManager.create(projectId, 'DEV');
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    fs.mkdirSync(wsFolder(config, projectId, 'DEV'), { recursive: true });

    orchestrator.regenerateProject(projectId);

    assert.ok(fs.existsSync(wsFilePath(config, projectId, STABLE_WORKSPACE_ID)));
    assert.ok(fs.existsSync(wsFilePath(config, projectId, 'DEV')));
    assert.ok(fs.existsSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'README.md')));
    assert.ok(fs.existsSync(path.join(wsFolder(config, projectId, 'DEV'), 'README.md')));
});

test('regenerateProject: throws when the project does not exist', () => {
    const { orchestrator } = makeFixture();
    assert.throws(() => orchestrator.regenerateProject('no-such-project'));
});

// ---------------------------------------------------------------------------
// regenerateForRepository()
// ---------------------------------------------------------------------------

test('regenerateForRepository: regenerates every project listing the repository', () => {
    const { config, orchestrator, projectManager, repoManager, projectId } = makeFixture();
    projectManager.create('Second Project', ['test-repo'], undefined, 'second-project');
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    fs.mkdirSync(wsFolder(config, 'second-project', STABLE_WORKSPACE_ID), { recursive: true });

    orchestrator.regenerateForRepository('test-repo');

    assert.ok(fs.existsSync(wsFilePath(config, projectId, STABLE_WORKSPACE_ID)));
    assert.ok(fs.existsSync(wsFilePath(config, 'second-project', STABLE_WORKSPACE_ID)));
    assert.deepStrictEqual(repoManager.getById('test-repo')?.Id, 'test-repo');
});

test('regenerateForRepository: skips projects that do not list the repository', () => {
    const { config, orchestrator, projectManager, projectId } = makeFixture();
    projectManager.create('Unrelated Project', [], undefined, 'unrelated-project');
    fs.mkdirSync(wsFolder(config, 'unrelated-project', STABLE_WORKSPACE_ID), { recursive: true });

    orchestrator.regenerateForRepository('test-repo');

    assert.ok(fs.existsSync(wsFilePath(config, projectId, STABLE_WORKSPACE_ID)), 'the listing project should be regenerated');
    assert.ok(
        !fs.existsSync(wsFilePath(config, 'unrelated-project', STABLE_WORKSPACE_ID)),
        'the unrelated project should be left untouched',
    );
});

// ---------------------------------------------------------------------------
// removeWorkspace()
// ---------------------------------------------------------------------------

test('removeWorkspace: removes the .code-workspace file and the generated index files', () => {
    const { config, orchestrator, projectId } = makeFixture();
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    orchestrator.removeWorkspace(projectId, STABLE_WORKSPACE_ID);

    assert.ok(!fs.existsSync(wsFilePath(config, projectId, STABLE_WORKSPACE_ID)));
    for (const name of ['README.md', 'AGENTS.md', 'CLAUDE.md']) {
        assert.ok(!fs.existsSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), name)));
    }
});

test('removeWorkspace: tolerates artefacts that were never created', () => {
    const { orchestrator, projectId } = makeFixture();
    assert.doesNotThrow(() => orchestrator.removeWorkspace(projectId, 'NEVER-CREATED'));
});

// ---------------------------------------------------------------------------
// Repository info sync wiring (WP-008, AC-05)
// ---------------------------------------------------------------------------

test('regenerateWorkspace: calls syncRepository() for every resolved repository when a sync orchestrator is injected', () => {
    const { config, repoManager, projectManager, projectId, repoId } = makeFixture();
    const { calls, sync } = makeFakeSync(() => ({ state: 'in-sync', written: false }));
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, sync);

    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    assert.deepStrictEqual(calls, [repoId]);
});

test('regenerateWorkspace: never calls syncRepository() for a repository already pruned from the project', () => {
    const { config, repoManager, projectManager, projectId } = makeFixture();
    repoManager.add({ url: 'https://example.com/org/ghost.git', id: 'ghost-repo', name: 'Ghost' });
    projectManager.addRepository(projectId, 'ghost-repo');
    repoManager.remove('ghost-repo');
    const { calls, sync } = makeFakeSync(() => ({ state: 'in-sync', written: false }));
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, sync);

    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    assert.deepStrictEqual(calls, ['test-repo'], 'the pruned repository must not be synced either');
});

test('regenerateWorkspace: a throwing sync is logged as a warning and never propagates out of the call', () => {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const repoManager = new RepositoryManager(config);
    const projectManager = new ProjectManager(config, repoManager);
    const errorLogManager = new ErrorLogManager(config);
    repoManager.add({ url: 'https://example.com/org/test-repo.git', id: 'test-repo', name: 'Test Repo' });
    projectManager.create('Test Project', ['test-repo'], 'A project.', 'test-project');
    const { sync } = makeFakeSync(() => { throw new Error('boom'); });
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, sync, errorLogManager);

    assert.doesNotThrow(() => orchestrator.regenerateWorkspace('test-project', STABLE_WORKSPACE_ID));

    const { entries } = errorLogManager.list({ source: 'workspace-info' });
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0]?.Severity, 'warning');
    assert.strictEqual(entries[0]?.Operation, 'sync');
    assert.ok(entries[0]?.Message.includes('boom'));
});

test('regenerateWorkspace: constructor still works and produces no error when the sync dependency is omitted', () => {
    const { orchestrator, projectId } = makeFixture();
    assert.doesNotThrow(() => orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID));
});

test('regenerateForRepository: syncs the repository once up front, including for a repository that is in no project', () => {
    const { config, repoManager, projectManager } = makeFixture();
    repoManager.add({ url: 'https://example.com/org/orphan.git', id: 'orphan-repo', name: 'Orphan' });
    const { calls, sync } = makeFakeSync(() => ({ state: 'in-sync', written: false }));
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, sync);

    orchestrator.regenerateForRepository('orphan-repo');

    assert.ok(calls.includes('orphan-repo'), 'the orphaned repository should still be synced');
});

test('regenerateForRepository: a throwing sync for the up-front call is logged and does not prevent project regeneration', () => {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const repoManager = new RepositoryManager(config);
    const projectManager = new ProjectManager(config, repoManager);
    const errorLogManager = new ErrorLogManager(config);
    repoManager.add({ url: 'https://example.com/org/test-repo.git', id: 'test-repo', name: 'Test Repo' });
    projectManager.create('Test Project', ['test-repo'], 'A project.', 'test-project');
    fs.mkdirSync(wsFolder(config, 'test-project', STABLE_WORKSPACE_ID), { recursive: true });
    const { sync } = makeFakeSync(() => { throw new Error('boom'); });
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, sync, errorLogManager);

    assert.doesNotThrow(() => orchestrator.regenerateForRepository('test-repo'));

    assert.ok(fs.existsSync(path.join(wsFolder(config, 'test-project', STABLE_WORKSPACE_ID), 'README.md')));
    const { entries } = errorLogManager.list({ source: 'workspace-info' });
    assert.ok(entries.length >= 1);
});

// ---------------------------------------------------------------------------
// Milestone 2: "Repository Files" AGENTS.md listing
// ---------------------------------------------------------------------------

function fileInput(overrides: Partial<Parameters<RepositoryFileManager['add']>[1]> = {}) {
    return {
        Directory: '', FileName: 'hello.sh', Label: 'Hello', Description: 'A greeting script.',
        Content: '#!/bin/sh\necho hello\n', ListInAgents: true,
        ...overrides,
    };
}

test('regenerateWorkspace: AGENTS.md lists a ListInAgents file of a sync-enabled repository; README does not', () => {
    const { config, repoManager, projectManager, projectId, repoId } = makeFixture();
    const repoFileManager = new RepositoryFileManager(config, repoManager);
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, undefined, undefined, repoFileManager);

    repoManager.setInfoSyncSettings(repoId, { Enabled: true });
    repoFileManager.add(repoId, fileInput());

    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    const agents = fs.readFileSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'AGENTS.md'), 'utf8');
    const readme = fs.readFileSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'README.md'), 'utf8');

    assert.match(agents, /## Repository Files/);
    assert.ok(agents.includes(`\`${repoId}/.workspace/files/hello.sh\``), 'expected the workspace-relative path');
    assert.ok(agents.includes('Hello'));
    assert.ok(agents.includes('A greeting script.'));
    assert.match(agents, /paralizer repo-files/);
    assert.doesNotMatch(readme, /Repository Files/);
});

test('regenerateWorkspace: a file not flagged ListInAgents is omitted from the table', () => {
    const { config, repoManager, projectManager, projectId, repoId } = makeFixture();
    const repoFileManager = new RepositoryFileManager(config, repoManager);
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, undefined, undefined, repoFileManager);

    repoManager.setInfoSyncSettings(repoId, { Enabled: true });
    repoFileManager.add(repoId, fileInput({ ListInAgents: false }));

    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    const agents = fs.readFileSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'AGENTS.md'), 'utf8');
    assert.doesNotMatch(agents, /Repository Files/);
});

test('regenerateWorkspace: a ListInAgents file of a repository with sync not enabled is omitted', () => {
    const { config, repoManager, projectManager, projectId, repoId } = makeFixture();
    const repoFileManager = new RepositoryFileManager(config, repoManager);
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, undefined, undefined, repoFileManager);

    // InfoSync left disabled (never set).
    repoFileManager.add(repoId, fileInput());

    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    const agents = fs.readFileSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'AGENTS.md'), 'utf8');
    assert.doesNotMatch(agents, /Repository Files/);
});

test('regenerateWorkspace: rows follow project.Repositories order across repositories, and no filesystem check is involved', () => {
    const { config, repoManager, projectManager, projectId, repoId } = makeFixture();
    repoManager.add({ url: 'https://example.com/org/second-repo.git', id: 'second-repo', name: 'Second Repo' });
    projectManager.addRepository(projectId, 'second-repo');

    const repoFileManager = new RepositoryFileManager(config, repoManager);
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, undefined, undefined, repoFileManager);

    repoManager.setInfoSyncSettings(repoId, { Enabled: true });
    repoManager.setInfoSyncSettings('second-repo', { Enabled: true });
    repoFileManager.add(repoId, fileInput({ FileName: 'a.sh' }));
    repoFileManager.add('second-repo', fileInput({ FileName: 'b.sh' }));

    // Deliberately never create `.workspace/files/` on disk for either
    // repository — the listing must still be built, proving it is sourced
    // entirely from Paralizer's own data with no filesystem check.
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    const agents = fs.readFileSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'AGENTS.md'), 'utf8');
    const firstIndex = agents.indexOf(`${repoId}/.workspace/files/a.sh`);
    const secondIndex = agents.indexOf('second-repo/.workspace/files/b.sh');
    assert.ok(firstIndex !== -1 && secondIndex !== -1 && firstIndex < secondIndex, 'rows must follow project.Repositories order');
});

test('regenerateWorkspace: omits the Repository Files section entirely when no RepositoryFileManager is injected', () => {
    const { config, repoManager, projectManager, projectId, repoId } = makeFixture();
    repoManager.setInfoSyncSettings(repoId, { Enabled: true });
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager);

    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    const agents = fs.readFileSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'AGENTS.md'), 'utf8');
    assert.doesNotMatch(agents, /Repository Files/);
    assert.doesNotMatch(agents, /paralizer repo-files/);
});

// ---------------------------------------------------------------------------
// WP-002: buildIndexContext() extraction / server wiring parity
// ---------------------------------------------------------------------------

test('T-10: regenerateWorkspace renders identical Repository Files for CLI-style and server-style construction', () => {
    const { config, repoManager, projectManager, projectId, repoId } = makeFixture();
    const repoFileManager = new RepositoryFileManager(config, repoManager);
    repoManager.setInfoSyncSettings(repoId, { Enabled: true });
    repoFileManager.add(repoId, fileInput());
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    const agentsPath = path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'AGENTS.md');

    // "CLI-style": built by a separate orchestrator instance with the same dependencies.
    new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, undefined, undefined, repoFileManager)
        .regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);
    const cli = fs.readFileSync(agentsPath, 'utf8');

    // "Server-style": the server injects the same manager as the sixth argument.
    new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, undefined, new ErrorLogManager(config), repoFileManager)
        .regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);
    const server = fs.readFileSync(agentsPath, 'utf8');

    assert.match(cli, /## Repository Files/);
    const strip = (s: string) => s.replace(/Generated by .*/g, '');
    assert.equal(strip(server), strip(cli));
});

// ---------------------------------------------------------------------------
// Sibling workspaces — T-15, T-18
// ---------------------------------------------------------------------------

function workspaceMetaStub(): { Description: string; DateCreated: string; DateModified: string; Notes: string } {
    return { Description: '', DateCreated: '2026-01-01T00:00:00.000Z', DateModified: '2026-01-01T00:00:00.000Z', Notes: '' };
}

function workspaceTableIds(agents: string): string[] {
    return [...agents.matchAll(/^\| (\S+)(?: \(this workspace\))? \| `\.\.\//gm)].map((m) => m[1]);
}

test('T-15 / T-18: AGENTS.md lists STABLE first then alphabetical, with the absolute path built from the projects folder', () => {
    const { config, orchestrator, workspaceManager, projectId } = makeFixture();
    workspaceManager.create(projectId, 'ZETA');
    workspaceManager.create(projectId, 'DEV');
    fs.mkdirSync(wsFolder(config, projectId, 'DEV'), { recursive: true });

    orchestrator.regenerateWorkspace(projectId, 'DEV');

    const agents = fs.readFileSync(path.join(wsFolder(config, projectId, 'DEV'), 'AGENTS.md'), 'utf8');
    assert.deepStrictEqual(workspaceTableIds(agents), ['STABLE', 'DEV', 'ZETA']);
    assert.ok(agents.includes('| DEV (this workspace) |'));
    for (const id of ['STABLE', 'DEV', 'ZETA']) {
        assert.ok(agents.includes(`\`${path.join(config.projectsFolder, projectId, id)}\``), `absolute path of ${id}`);
    }

    const readme = fs.readFileSync(path.join(wsFolder(config, projectId, 'DEV'), 'README.md'), 'utf8');
    assert.ok(!readme.includes('## Workspaces'));
});

test('T-15: a single-workspace project gets no Workspaces section', () => {
    const { config, orchestrator, projectId } = makeFixture();
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });

    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    const agents = fs.readFileSync(path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'AGENTS.md'), 'utf8');
    assert.ok(!agents.includes('## Workspaces'));
});

test('T-15: with a rename override the new ID is listed and the old ID is not', () => {
    const { config, orchestrator, workspaceManager, projectManager, projectId } = makeFixture();
    workspaceManager.create(projectId, 'OLD');
    fs.mkdirSync(wsFolder(config, projectId, 'NEW'), { recursive: true });
    const oldMeta = projectManager.getById(projectId)!.Workspaces['OLD'];

    orchestrator.regenerateWorkspace(projectId, 'NEW', { workspaceMeta: oldMeta });

    const agents = fs.readFileSync(path.join(wsFolder(config, projectId, 'NEW'), 'AGENTS.md'), 'utf8');
    assert.deepStrictEqual(workspaceTableIds(agents), ['STABLE', 'NEW']);
    assert.ok(agents.includes('| NEW (this workspace) |'));
    assert.ok(!agents.includes('../OLD'));
});

test('T-15: an override for a workspace absent from the project still lists it alongside STABLE', () => {
    const { config, orchestrator, projectId } = makeFixture();
    fs.mkdirSync(wsFolder(config, projectId, 'DEV'), { recursive: true });

    orchestrator.regenerateWorkspace(projectId, 'DEV', { workspaceMeta: workspaceMetaStub() });

    const agents = fs.readFileSync(path.join(wsFolder(config, projectId, 'DEV'), 'AGENTS.md'), 'utf8');
    assert.deepStrictEqual(workspaceTableIds(agents), ['STABLE', 'DEV']);
});

// ---------------------------------------------------------------------------
// refreshProjectIndexes()
// ---------------------------------------------------------------------------

test('T-44: refreshProjectIndexes throws only for a missing project', () => {
    const { orchestrator } = makeFixture();
    assert.throws(() => orchestrator.refreshProjectIndexes('nope'), /does not exist/);
});

test('T-44: refreshProjectIndexes rewrites index files only, with no .code-workspace, custom files or sync', () => {
    const { config, repoManager, projectManager, workspaceManager, projectId } = makeFixture();
    const { calls, sync } = makeFakeSync(() => ({}) as RepositoryInfoSyncResult);
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, sync);
    workspaceManager.create(projectId, 'DEV');
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    fs.mkdirSync(wsFolder(config, projectId, 'DEV'), { recursive: true });

    const result = orchestrator.refreshProjectIndexes(projectId);

    assert.deepStrictEqual([...result.refreshed].sort(), ['DEV', STABLE_WORKSPACE_ID].sort());
    assert.deepStrictEqual(result.failed, []);
    for (const ws of [STABLE_WORKSPACE_ID, 'DEV']) {
        for (const name of ['README.md', 'AGENTS.md', 'CLAUDE.md']) {
            assert.ok(fs.existsSync(path.join(wsFolder(config, projectId, ws), name)), `${ws}/${name}`);
        }
        assert.ok(!fs.existsSync(wsFilePath(config, projectId, ws)), '.code-workspace must not be written');
    }
    assert.deepStrictEqual(calls, [], 'no repository-info sync');
});

test('T-44: a workspace without a folder is a no-op, not a failure', () => {
    const { config, orchestrator, projectId } = makeFixture();

    const result = orchestrator.refreshProjectIndexes(projectId);

    assert.deepStrictEqual(result.failed, []);
    assert.ok(!fs.existsSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID)));
});

test('T-44: a failing workspace is reported in failed while the others are still refreshed', () => {
    const { config, orchestrator, workspaceManager, projectId } = makeFixture();
    workspaceManager.create(projectId, 'DEV');
    fs.mkdirSync(path.dirname(wsFolder(config, projectId, 'DEV')), { recursive: true });
    fs.mkdirSync(wsFolder(config, projectId, 'DEV'), { recursive: true });
    // A plain file where the workspace folder should be makes the write throw.
    fs.writeFileSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'not a folder');

    const result = orchestrator.refreshProjectIndexes(projectId);

    assert.deepStrictEqual(result.refreshed, ['DEV']);
    assert.strictEqual(result.failed.length, 1);
    assert.strictEqual(result.failed[0].workspaceId, STABLE_WORKSPACE_ID);
    assert.ok(result.failed[0].error.length > 0);
    assert.ok(fs.existsSync(path.join(wsFolder(config, projectId, 'DEV'), 'AGENTS.md')));
});

// ---------------------------------------------------------------------------
// Directives and repository roles — T-28
// ---------------------------------------------------------------------------

test('T-28: stored directives and roles reach AGENTS.md and README.md; a legacy project yields neither', () => {
    const { config, orchestrator, projectManager, projectId, repoId } = makeFixture();
    fs.mkdirSync(wsFolder(config, projectId, STABLE_WORKSPACE_ID), { recursive: true });
    const agentsPath = path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'AGENTS.md');
    const readmePath = path.join(wsFolder(config, projectId, STABLE_WORKSPACE_ID), 'README.md');

    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);
    const legacy = fs.readFileSync(agentsPath, 'utf8');
    assert.ok(!legacy.includes('Role / relations'));
    assert.ok(!legacy.includes('directives list'));

    projectManager.addDirective(projectId, { kind: 'project' }, { Text: 'Project-wide rule.' });
    projectManager.addDirective(projectId, { kind: 'workspace', workspaceId: STABLE_WORKSPACE_ID }, { Text: 'Stable-only rule.' });
    projectManager.setRepositoryRole(projectId, repoId, 'Core library');
    orchestrator.regenerateWorkspace(projectId, STABLE_WORKSPACE_ID);

    const agents = fs.readFileSync(agentsPath, 'utf8');
    assert.ok(agents.indexOf('- Project-wide rule.') > -1);
    assert.ok(agents.indexOf('- Project-wide rule.') < agents.indexOf('- Stable-only rule.'));
    assert.ok(agents.includes(`paralizer directives list ${projectId} --workspace ${STABLE_WORKSPACE_ID}`));
    assert.ok(agents.includes('| Core library |'));
    const readme = fs.readFileSync(readmePath, 'utf8');
    assert.ok(readme.includes('Role / relations'));
    assert.ok(!readme.includes('Project-wide rule.'));
});

// ---------------------------------------------------------------------------
// Multiple stores / unavailable stores
// ---------------------------------------------------------------------------

function addFolderStore(fx: TestFixture, id: string): string {
    const root = path.join(path.dirname(fx.config.storageFolder), `${id}-store`);
    fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: id, Name: id, SchemaVersion: 1 }),
    );
    fx.config.stores = [{ id, path: root }];
    return root;
}

test('regeneration over a default-store and a folder-store project produces the same artefact set', () => {
    const fx = makeFixture();
    addFolderStore(fx, 'team');
    // The manager built before `config.stores` changed does not know the store.
    const pm = new ProjectManager(fx.config, fx.repoManager);
    const orchestrator = new WorkspaceArtifactsOrchestrator(fx.config, pm, fx.repoManager);
    pm.create('Team Project', ['test-repo'], 'Shared.', 'team-project', 'team');
    for (const id of ['test-project', 'team-project']) {
        fs.mkdirSync(wsFolder(fx.config, id, STABLE_WORKSPACE_ID), { recursive: true });
    }

    orchestrator.regenerateForRepository('test-repo');

    const names = (id: string): string[] =>
        fs.readdirSync(path.dirname(wsFilePath(fx.config, id, STABLE_WORKSPACE_ID)), { recursive: true } as { recursive: true })
            .map(String).map((n) => n.replace(id, '<id>')).sort();
    assert.deepStrictEqual(names('team-project'), names('test-project'));
    assert.ok(fs.existsSync(wsFilePath(fx.config, 'team-project', STABLE_WORKSPACE_ID)));

    orchestrator.removeWorkspace('team-project', STABLE_WORKSPACE_ID);
    assert.ok(!fs.existsSync(wsFilePath(fx.config, 'team-project', STABLE_WORKSPACE_ID)));
});

test('regenerateForRepository skips a project of an unavailable store without failing', () => {
    const fx = makeFixture();
    const root = addFolderStore(fx, 'team');
    const pm = new ProjectManager(fx.config, fx.repoManager);
    const orchestrator = new WorkspaceArtifactsOrchestrator(fx.config, pm, fx.repoManager);
    pm.create('Team Project', ['test-repo'], 'Shared.', 'team-project', 'team');
    fs.renameSync(root, `${root}-gone`);

    assert.doesNotThrow(() => orchestrator.regenerateForRepository('test-repo'));
    // Even when the project is still listed, an unavailable getById is tolerated.
    const flaky = {
        list: () => [{ Id: 'team-project', Name: 'x' }],
        getById: () => { throw new StoreUnavailableError('gone'); },
    } as unknown as ProjectManager;
    const flakyOrchestrator = new WorkspaceArtifactsOrchestrator(fx.config, flaky, fx.repoManager);
    assert.doesNotThrow(() => flakyOrchestrator.regenerateForRepository('test-repo'));
});

// ---------------------------------------------------------------------------
// Custom-file rendering: results and error log
// ---------------------------------------------------------------------------

function renderFixture() {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const repoManager = new RepositoryManager(config);
    const projectManager = new ProjectManager(config, repoManager);
    const workspaceManager = new WorkspaceManager(projectManager);
    const errorLogManager = new ErrorLogManager(config);
    repoManager.add({ url: 'https://example.com/org/test-repo.git', id: 'test-repo', name: 'Test Repo' });
    projectManager.create('Test Project', ['test-repo'], 'A project.', 'test-project');
    workspaceManager.create('test-project', 'DEV', 'Development');
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager, undefined, errorLogManager);
    for (const id of [STABLE_WORKSPACE_ID, 'DEV']) fs.mkdirSync(wsFolder(config, 'test-project', id), { recursive: true });
    return { config, projectManager, orchestrator, errorLogManager };
}

test('regenerateWorkspace renders built-ins per workspace, logs a failed file and returns it', () => {
    const { config, projectManager, orchestrator, errorLogManager } = renderFixture();
    const base = { Directory: '', Description: '', ListInAgents: false };
    projectManager.addCustomFile('test-project', { ...base, FileName: 'id.txt', Label: 'Id', Content: 'ws={showvar: $WORKSPACE.ID}\n' });
    const bad = projectManager.addCustomFile('test-project', { ...base, FileName: 'bad.txt', Label: 'Bad', Content: 'x\n' });
    // Simulate stored content that is no longer valid (the store parser does not validate commands).
    const stored = projectManager.getById('test-project');
    assert.ok(stored);
    stored.CustomFiles = (stored.CustomFiles ?? []).map((f) => (f.Id === bad.Id ? { ...f, Content: '{showvar: $NOPE}' } : f));
    (projectManager as unknown as { saveProject(p: unknown): void }).saveProject(stored);

    const result = orchestrator.regenerateWorkspace('test-project', 'DEV');
    assert.strictEqual(fs.readFileSync(path.join(wsFolder(config, 'test-project', 'DEV'), 'id.txt'), 'utf8'), 'ws=DEV\n');
    assert.strictEqual(fs.existsSync(path.join(wsFolder(config, 'test-project', 'DEV'), 'bad.txt')), false);
    assert.deepStrictEqual(result.customFiles.failed.map((f) => f.path), ['bad.txt']);

    const { entries } = errorLogManager.list({ source: 'custom-files' });
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0]?.Severity, 'error');
    assert.strictEqual(entries[0]?.Operation, 'render');
    assert.deepStrictEqual(entries[0]?.Context, { ProjectId: 'test-project', WorkspaceId: 'DEV', Path: 'bad.txt' });
    assert.ok(entries[0]?.Message.includes('bad.txt') && entries[0]?.Message.includes('$NOPE'));
});

test('regenerateProject returns the per-workspace results', () => {
    const { orchestrator } = renderFixture();
    const results = orchestrator.regenerateProject('test-project');
    assert.deepStrictEqual(Object.keys(results).sort(), ['DEV', STABLE_WORKSPACE_ID].sort());
    assert.deepStrictEqual(results['DEV']?.customFiles.failed, []);
});
