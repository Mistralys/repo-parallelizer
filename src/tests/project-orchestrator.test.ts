import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import { WorkspaceOrchestrator } from '../orchestration/workspace-orchestrator.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import { ProjectOrchestrator } from '../orchestration/project-orchestrator.js';
import type { AppConfig } from '../config/config.types.js';
import { StoreReadOnlyError, StoreUnavailableError } from '../errors.js';
import { makeTestConfig } from './test-helpers.js';

// ─── Global fixtures ──────────────────────────────────────────────────────────

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-proj-orch-test-'));
const originRepoPath = path.join(tmpRoot, 'origin');

process.on('exit', () => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
});

/** Creates a simple local git repo with one commit on `main`. */
function buildOrigin(): void {
    fs.mkdirSync(originRepoPath, { recursive: true });
    execSync('git init -b main', { cwd: originRepoPath });
    execSync('git config user.email "test@test.local"', { cwd: originRepoPath });
    execSync('git config user.name "Test"', { cwd: originRepoPath });
    fs.writeFileSync(path.join(originRepoPath, 'README.md'), 'hello');
    execSync('git add .', { cwd: originRepoPath });
    execSync('git commit -m "initial"', { cwd: originRepoPath });
}

buildOrigin();

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeTempDir(): string {
    return fs.mkdtempSync(path.join(tmpRoot, 'test-'));
}



interface TestFixture {
    config: AppConfig;
    repoManager: RepositoryManager;
    projectManager: ProjectManager;
    workspaceManager: WorkspaceManager;
    workspaceOrchestrator: WorkspaceOrchestrator;
    orchestrator: ProjectOrchestrator;
}

function makeFixture(base: string): TestFixture {
    const config = makeTestConfig(base);
    initializeStorage(config);

    const repoManager = new RepositoryManager(config);
    const projectManager = new ProjectManager(config, repoManager);
    const workspaceManager = new WorkspaceManager(projectManager);
    const workspaceArtifacts = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager);
    const workspaceOrchestrator = new WorkspaceOrchestrator(config, projectManager, workspaceManager, repoManager, workspaceArtifacts);
    const orchestrator = new ProjectOrchestrator(config, projectManager, workspaceOrchestrator, workspaceArtifacts);

    repoManager.add({ url: originRepoPath, id: 'test-repo' });

    return { config, repoManager, projectManager, workspaceManager, workspaceOrchestrator, orchestrator };
}

// ─── createProject ───────────────────────────────────────────────────────────

test('createProject creates the project root folder', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    assert.ok(fs.existsSync(path.join(config.projectsFolder, 'my-project')), 'project root folder should exist');
});

test('createProject creates the STABLE workspace folder', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    assert.ok(
        fs.existsSync(path.join(config.projectsFolder, 'my-project', 'STABLE')),
        'STABLE workspace folder should exist',
    );
});

test('createProject clones the repository into the STABLE workspace', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    const repoDir = path.join(config.projectsFolder, 'my-project', 'STABLE', 'test-repo');
    assert.ok(fs.existsSync(path.join(repoDir, '.git')), 'cloned repo .git directory should exist');
});

test('createProject generates a VS Code workspace file for STABLE', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    const wsFile = path.join(config.projectsFolder, 'my-project', 'my-project-STABLE.code-workspace');
    assert.ok(fs.existsSync(wsFile), 'STABLE VS Code workspace file should exist');
});

test('createProject returns OrchestrationResult with repo results', async () => {
    const { orchestrator } = makeFixture(makeTempDir());
    const result = await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    assert.strictEqual(result.results.length, 1);
    assert.strictEqual(result.results[0].repositoryId, 'test-repo');
    assert.strictEqual(result.results[0].success, true);
});

test('createProject persists the project data entry', async () => {
    const { orchestrator, projectManager } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    const project = projectManager.getById('my-project');
    assert.ok(project !== undefined, 'project should be in the data store');
    assert.strictEqual(project!.Name, 'My Project');
});

test('createProject throws when repository does not exist', async () => {
    const { orchestrator } = makeFixture(makeTempDir());
    await assert.rejects(
        () => orchestrator.createProject('My Project', ['nonexistent-repo'], undefined, 'my-project'),
        /does not exist/,
    );
});

// ─── deleteProject ───────────────────────────────────────────────────────────

test('deleteProject removes the project root folder', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    const projectFolder = path.join(config.projectsFolder, 'my-project');
    assert.ok(fs.existsSync(projectFolder), 'precondition: folder should exist');

    orchestrator.deleteProject('my-project');
    assert.ok(!fs.existsSync(projectFolder), 'project folder should be removed after delete');
});

test('deleteProject removes all workspace subfolders (cascading)', async () => {
    const { config, orchestrator, workspaceManager } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');

    // Create an additional workspace to verify cascading delete
    workspaceManager.create('my-project', 'DEV');
    const stableDir = path.join(config.projectsFolder, 'my-project', 'STABLE');
    assert.ok(fs.existsSync(stableDir), 'precondition: STABLE folder should exist');

    orchestrator.deleteProject('my-project');
    assert.ok(!fs.existsSync(path.join(config.projectsFolder, 'my-project')), 'entire project tree should be removed');
});

test('deleteProject removes the STABLE VS Code workspace file', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    const wsFile = path.join(config.projectsFolder, 'my-project', 'my-project-STABLE.code-workspace');
    assert.ok(fs.existsSync(wsFile), 'precondition: STABLE VS Code file should exist');

    orchestrator.deleteProject('my-project');
    assert.ok(!fs.existsSync(wsFile), 'STABLE VS Code workspace file should be removed');
});

test('deleteProject removes VS Code workspace files for all workspaces', async () => {
    const { config, orchestrator, workspaceManager } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    workspaceManager.create('my-project', 'DEV');
    // Manually create a DEV .code-workspace file at the nested location to simulate
    const devWsDir = path.join(config.projectsFolder, 'my-project');
    fs.mkdirSync(devWsDir, { recursive: true });
    const devWsFile = path.join(devWsDir, 'my-project-DEV.code-workspace');
    fs.writeFileSync(devWsFile, '{}', 'utf8');
    assert.ok(fs.existsSync(devWsFile), 'precondition: DEV VS Code file should exist');

    orchestrator.deleteProject('my-project');
    assert.ok(!fs.existsSync(devWsFile), 'DEV VS Code workspace file should be removed');
});

test('deleteProject leaves no stale index files for any workspace', async () => {
    const { config, orchestrator, workspaceManager } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    workspaceManager.create('my-project', 'DEV');

    const stableFolder = path.join(config.projectsFolder, 'my-project', 'STABLE');
    for (const name of ['README.md', 'AGENTS.md', 'CLAUDE.md']) {
        assert.ok(fs.existsSync(path.join(stableFolder, name)), `precondition: ${name} should exist for STABLE`);
    }

    orchestrator.deleteProject('my-project');

    assert.ok(!fs.existsSync(path.join(config.projectsFolder, 'my-project')), 'project folder should be fully removed');
});

test('deleteProject removes the project data entry', async () => {
    const { orchestrator, projectManager } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'my-project');
    assert.ok(projectManager.getById('my-project') !== undefined, 'precondition: project must exist');

    orchestrator.deleteProject('my-project');
    assert.strictEqual(projectManager.getById('my-project'), undefined, 'project data entry should be removed');
});

test('deleteProject succeeds when project folder does not exist on disk', async () => {
    const { config, orchestrator, projectManager } = makeFixture(makeTempDir());
    // Create the data entry only (no disk setup)
    projectManager.create('Ghost Project', ['test-repo'], undefined, 'ghost-project');
    const projectFolder = path.join(config.projectsFolder, 'ghost-project');
    assert.ok(!fs.existsSync(projectFolder), 'precondition: folder should not exist');

    assert.doesNotThrow(() => orchestrator.deleteProject('ghost-project'));
    assert.strictEqual(projectManager.getById('ghost-project'), undefined, 'project data entry should be removed');
});

test('deleteProject throws when project does not exist', () => {
    const { orchestrator } = makeFixture(makeTempDir());
    assert.throws(
        () => orchestrator.deleteProject('nonexistent-project'),
        /does not exist/,
    );
});

// ─── renameProject ───────────────────────────────────────────────────────────

test('renameProject renames the project folder on disk', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'old-project');

    const oldFolder = path.join(config.projectsFolder, 'old-project');
    const newFolder = path.join(config.projectsFolder, 'new-project');
    assert.ok(fs.existsSync(oldFolder), 'precondition: old folder should exist');

    orchestrator.renameProject('old-project', 'new-project');

    assert.ok(!fs.existsSync(oldFolder), 'old project folder should not exist after rename');
    assert.ok(fs.existsSync(newFolder), 'new project folder should exist after rename');
});

test('renameProject generates the new VS Code workspace file', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'old-project');

    orchestrator.renameProject('old-project', 'new-project');

    const newFile = path.join(config.projectsFolder, 'new-project', 'new-project-STABLE.code-workspace');
    assert.ok(fs.existsSync(newFile), 'new VS Code workspace file should exist after rename');
});

test('renameProject removes the old VS Code workspace file', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'old-project');
    const oldFile = path.join(config.projectsFolder, 'old-project', 'old-project-STABLE.code-workspace');
    assert.ok(fs.existsSync(oldFile), 'precondition: old VS Code file should exist');

    orchestrator.renameProject('old-project', 'new-project');

    assert.ok(!fs.existsSync(oldFile), 'old VS Code workspace file should not exist after rename');
});

test('renameProject updates folder paths in the VS Code workspace file', async () => {
    const { config, orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'old-project');

    orchestrator.renameProject('old-project', 'new-project');

    const newFile = path.join(config.projectsFolder, 'new-project', 'new-project-STABLE.code-workspace');
    const parsed = JSON.parse(fs.readFileSync(newFile, 'utf8'));
    const expectedFolderPath = path.join(config.projectsFolder, 'new-project', 'STABLE');
    assert.strictEqual(parsed.folders.length, 1, 'only the workspace root folder should be declared');
    assert.strictEqual(parsed.folders[0].path, expectedFolderPath, 'folder path should reference new project directory');
    // Verify old ID is not in any path
    assert.ok(
        !parsed.folders[0].path.includes('old-project'),
        'folder path should not contain the old project ID',
    );
});

test('renameProject regenerates index files under the new project folder for every workspace', async () => {
    const { config, orchestrator, workspaceManager, workspaceOrchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'old-project');
    workspaceManager.create('old-project', 'DEV');
    await workspaceOrchestrator.createWorkspace('old-project', 'DEV');

    orchestrator.renameProject('old-project', 'new-project');

    for (const workspaceId of ['STABLE', 'DEV']) {
        const wsFolder = path.join(config.projectsFolder, 'new-project', workspaceId);
        for (const name of ['README.md', 'AGENTS.md', 'CLAUDE.md']) {
            assert.ok(
                fs.existsSync(path.join(wsFolder, name)),
                `${name} should exist under new-project/${workspaceId} after rename`,
            );
        }
    }
});

test('renameProject updates the project data entry', async () => {
    const { orchestrator, projectManager } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'old-project');

    orchestrator.renameProject('old-project', 'new-project');

    assert.strictEqual(projectManager.getById('old-project'), undefined, 'old ID should not exist in data');
    const renamedProject = projectManager.getById('new-project');
    assert.ok(renamedProject !== undefined, 'new ID should exist in data');
    assert.strictEqual(renamedProject!.Id, 'new-project');
});

test('renameProject handles all workspaces (cascading VS Code file regeneration)', async () => {
    const { config, orchestrator, workspaceManager } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'old-project');

    // Add a second workspace to verify renaming handles multiple workspaces
    workspaceManager.create('old-project', 'DEV');
    const oldDevDir = path.join(config.projectsFolder, 'old-project');
    fs.mkdirSync(oldDevDir, { recursive: true });
    const oldDevFile = path.join(oldDevDir, 'old-project-DEV.code-workspace');
    // Simulate the DEV workspace file existing at the nested location
    fs.writeFileSync(oldDevFile, JSON.stringify({ folders: [], settings: {} }, null, 4) + '\n', 'utf8');

    orchestrator.renameProject('old-project', 'new-project');

    assert.ok(!fs.existsSync(oldDevFile), 'old DEV VS Code file should be removed after rename');
    const newDevFile = path.join(config.projectsFolder, 'new-project', 'new-project-DEV.code-workspace');
    assert.ok(fs.existsSync(newDevFile), 'new DEV VS Code file should be created after rename');
});

test('renameProject throws when oldId does not exist', () => {
    const { orchestrator } = makeFixture(makeTempDir());
    assert.throws(
        () => orchestrator.renameProject('nonexistent-project', 'new-id'),
        /does not exist/,
    );
});

test('renameProject throws when newId is not valid kebab-case', async () => {
    const { orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'old-project');
    assert.throws(
        () => orchestrator.renameProject('old-project', 'INVALID_ID'),
        /invalid|kebab|format/i,
    );
});

// ─── createProject rollback ───────────────────────────────────────────────────

test('createProject rolls back data entry when createWorkspace() fails', async () => {
    const { projectManager, orchestrator, workspaceOrchestrator } = makeFixture(makeTempDir());

    // Override createWorkspace to simulate a hard failure.
    workspaceOrchestrator.createWorkspace = async (_projectId: string, _workspaceId: string) => {
        throw new Error('Simulated workspace creation failure');
    };

    // The call should reject with the simulated error.
    await assert.rejects(
        () => orchestrator.createProject('Failing Project', ['test-repo'], undefined, 'failing-project'),
        /Simulated workspace creation failure/,
    );

    // After the failure, no orphaned data entry should remain.
    assert.strictEqual(
        projectManager.getById('failing-project'),
        undefined,
        'createProject() must remove the orphaned data entry on failure',
    );
});

// ─── renameProject path-traversal guard ──────────────────────────────────────

test('renameProject throws with "Security check failed" for a path-traversal newId', async () => {
    const { orchestrator } = makeFixture(makeTempDir());
    await orchestrator.createProject('My Project', ['test-repo'], undefined, 'valid-id');

    assert.throws(
        () => orchestrator.renameProject('valid-id', '../../outside'),
        /Security check failed/,
    );
});

// ─── Project stores ───────────────────────────────────────────────────────────

function makeStoreFixture() {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const root = path.join(base, 'team-store');
    fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 1 }),
    );
    config.stores = [{ id: 'team', path: root }];
    const repoManager = new RepositoryManager(config);
    const projectManager = new ProjectManager(config, repoManager);
    const workspaceManager = new WorkspaceManager(projectManager);
    const workspaceArtifacts = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager);
    const workspaceOrchestrator = new WorkspaceOrchestrator(config, projectManager, workspaceManager, repoManager, workspaceArtifacts);
    const orchestrator = new ProjectOrchestrator(config, projectManager, workspaceOrchestrator, workspaceArtifacts);
    repoManager.add({ url: 'https://example.com/org/test-repo.git', id: 'test-repo' });
    return { config, root, projectManager, orchestrator };
}

test('createProject in a folder store: create, rename and delete work end to end', async () => {
    const { config, root, projectManager, orchestrator } = makeStoreFixture();
    projectManager.create('Team One', ['test-repo'], undefined, 'team-one', 'team');
    const projectDir = path.join(root, '.workspace', 'projects', 'team-one');
    fs.mkdirSync(path.join(config.projectsFolder, 'team-one'), { recursive: true });
    assert.ok(fs.existsSync(path.join(projectDir, 'project.json')));

    orchestrator.renameProject('team-one', 'team-two');
    assert.ok(fs.existsSync(path.join(root, '.workspace', 'projects', 'team-two', 'project.json')));
    assert.ok(fs.existsSync(path.join(config.projectsFolder, 'team-two')));

    orchestrator.deleteProject('team-two');
    assert.ok(!fs.existsSync(path.join(root, '.workspace', 'projects', 'team-two')));
    assert.ok(!fs.existsSync(path.join(config.projectsFolder, 'team-two')));
});

test('deleteProject throws before removing the project folder when the store is read-only', () => {
    const { config, root, projectManager, orchestrator } = makeStoreFixture();
    projectManager.create('Team One', ['test-repo'], undefined, 'team-one', 'team');
    const folder = path.join(config.projectsFolder, 'team-one', 'STABLE');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
        path.join(root, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 99 }),
    );

    assert.throws(() => orchestrator.deleteProject('team-one'), StoreReadOnlyError);
    assert.ok(fs.existsSync(folder));
    assert.ok(fs.existsSync(path.join(root, '.workspace', 'projects', 'team-one', 'project.json')));
});

test('deleteProject throws before removing the project folder when the store is unavailable', () => {
    const { config, root, projectManager, orchestrator } = makeStoreFixture();
    projectManager.create('Team One', ['test-repo'], undefined, 'team-one', 'team');
    const folder = path.join(config.projectsFolder, 'team-one', 'STABLE');
    fs.mkdirSync(folder, { recursive: true });
    fs.renameSync(root, `${root}-gone`);

    assert.throws(() => orchestrator.deleteProject('team-one'), StoreUnavailableError);
    assert.ok(fs.existsSync(folder));
});
