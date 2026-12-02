import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import type { CustomFileInput } from '../models/project/custom-file.js';
import {
    computeProjectFingerprint,
    parseProject,
    serialiseProject,
    type StoreFileSet,
    type StoreFileSource,
} from '../models/store/store-project-file.js';
import type { ProjectData } from '../models/project/project.types.js';
import { NotFoundError } from '../errors.js';
import { makeTestConfig, createTempDirTracker } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-workspace-custom-files-test-');

const PROJECT = 'proj';

function input(over: Partial<CustomFileInput> = {}): CustomFileInput {
    return { Directory: '', FileName: 'DEV-WORKSPACE', Label: 'Dev marker', Description: 'Marks a dev workspace.', Content: 'dev\n', ListInAgents: false, ...over };
}

function fixture() {
    const config = makeTestConfig(makeTempDir());
    initializeStorage(config);
    const repos = new RepositoryManager(config);
    const pm = new ProjectManager(config, repos);
    const wm = new WorkspaceManager(pm);
    const orchestrator = new WorkspaceArtifactsOrchestrator(config, pm, repos);
    repos.add({ url: 'https://example.com/org/repo-a.git', id: 'repo-a', name: 'Repo A' });
    pm.create('Proj', ['repo-a'], 'A project.', PROJECT);
    wm.create(PROJECT, 'DEV', 'Development');
    return { config, pm, wm, orchestrator };
}

function mkWorkspaceFolders(config: { projectsFolder: string }, ...ids: string[]): void {
    for (const id of ids) fs.mkdirSync(path.join(config.projectsFolder, PROJECT, id), { recursive: true });
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

test('workspace files: add/list/update/remove are scoped to one workspace', () => {
    const { pm } = fixture();
    const created = pm.addWorkspaceCustomFile(PROJECT, 'DEV', input());
    assert.deepEqual(pm.listWorkspaceCustomFiles(PROJECT, 'DEV').map((f) => f.Id), [created.Id]);
    assert.deepEqual(pm.listWorkspaceCustomFiles(PROJECT, 'STABLE'), []);
    assert.deepEqual(pm.listCustomFiles(PROJECT), [], 'project-level list is unaffected');

    const { previous, updated } = pm.updateWorkspaceCustomFile(PROJECT, 'DEV', created.Id, input({ FileName: 'MARKER' }));
    assert.equal(previous.FileName, 'DEV-WORKSPACE');
    assert.equal(updated.FileName, 'MARKER');

    assert.equal(pm.removeWorkspaceCustomFile(PROJECT, 'DEV', created.Id).Id, created.Id);
    assert.deepEqual(pm.listWorkspaceCustomFiles(PROJECT, 'DEV'), []);
});

test('workspace files: unknown project, workspace and file ids throw NotFoundError', () => {
    const { pm } = fixture();
    assert.throws(() => pm.listWorkspaceCustomFiles('nope', 'DEV'), NotFoundError);
    assert.throws(() => pm.addWorkspaceCustomFile(PROJECT, 'NOPE', input()), NotFoundError);
    assert.throws(() => pm.addWorkspaceCustomFile(PROJECT, '__proto__', input()), NotFoundError);
    assert.throws(() => pm.updateWorkspaceCustomFile(PROJECT, 'DEV', 'zzz', input()), NotFoundError);
    assert.throws(() => pm.removeWorkspaceCustomFile(PROJECT, 'DEV', 'zzz'), NotFoundError);
});

test('workspace files: the same path may exist in two different workspaces', () => {
    const { pm } = fixture();
    pm.addWorkspaceCustomFile(PROJECT, 'DEV', input());
    pm.addWorkspaceCustomFile(PROJECT, 'STABLE', input());
});

test('workspace files: rejected on a path used by a project file or a sibling workspace file (case-insensitive)', () => {
    const { pm } = fixture();
    pm.addCustomFile(PROJECT, input({ FileName: 'shared.txt' }));
    assert.throws(() => pm.addWorkspaceCustomFile(PROJECT, 'DEV', input({ FileName: 'SHARED.txt' })), /already uses the path/);

    pm.addWorkspaceCustomFile(PROJECT, 'DEV', input({ FileName: 'own.txt' }));
    assert.throws(() => pm.addWorkspaceCustomFile(PROJECT, 'DEV', input({ FileName: 'OWN.txt' })), /already uses the path/);
});

test('project files: rejected on a path already used by any workspace file', () => {
    const { pm } = fixture();
    pm.addWorkspaceCustomFile(PROJECT, 'DEV', input({ FileName: 'marker' }));
    assert.throws(() => pm.addCustomFile(PROJECT, input({ FileName: 'marker' })), /already uses the path/);

    const other = pm.addCustomFile(PROJECT, input({ FileName: 'other' }));
    assert.throws(() => pm.updateCustomFile(PROJECT, other.Id, input({ FileName: 'marker' })), /already uses the path/);
});

test('workspace files: the shared validation rules apply (reserved names, containment; repository folders are allowed)', () => {
    const { pm } = fixture();
    assert.doesNotThrow(() => pm.addWorkspaceCustomFile(PROJECT, 'DEV', input({ Directory: 'repo-a', FileName: 'dev-marker' })));
    assert.throws(() => pm.addWorkspaceCustomFile(PROJECT, 'DEV', input({ FileName: 'AGENTS.md' })), /generated/);
    assert.throws(() => pm.addWorkspaceCustomFile(PROJECT, 'DEV', input({ Directory: '../x' })));
});

test('workspace files travel with a workspace rename', () => {
    const { pm, wm } = fixture();
    const created = pm.addWorkspaceCustomFile(PROJECT, 'DEV', input());
    wm.rename(PROJECT, 'DEV', 'QA');
    assert.deepEqual(pm.listWorkspaceCustomFiles(PROJECT, 'QA').map((f) => f.Id), [created.Id]);
});

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

test('sync: a workspace file is written only into its own workspace folder', () => {
    const { config, pm, orchestrator } = fixture();
    mkWorkspaceFolders(config, 'STABLE', 'DEV');
    pm.addWorkspaceCustomFile(PROJECT, 'DEV', input());
    pm.addCustomFile(PROJECT, input({ FileName: 'everywhere.txt', Content: 'all\n' }));

    orchestrator.regenerateProject(PROJECT);

    const dev = path.join(config.projectsFolder, PROJECT, 'DEV');
    const stable = path.join(config.projectsFolder, PROJECT, 'STABLE');
    assert.equal(fs.readFileSync(path.join(dev, 'DEV-WORKSPACE'), 'utf8'), 'dev\n');
    assert.equal(fs.existsSync(path.join(stable, 'DEV-WORKSPACE')), false);
    assert.equal(fs.readFileSync(path.join(dev, 'everywhere.txt'), 'utf8'), 'all\n');
    assert.equal(fs.readFileSync(path.join(stable, 'everywhere.txt'), 'utf8'), 'all\n');
});

test('sync: removing or moving a workspace file removes its old copy and leaves project files alone', () => {
    const { config, pm, orchestrator } = fixture();
    mkWorkspaceFolders(config, 'STABLE', 'DEV');
    pm.addCustomFile(PROJECT, input({ FileName: 'everywhere.txt' }));
    const created = pm.addWorkspaceCustomFile(PROJECT, 'DEV', input({ Directory: 'markers' }));
    orchestrator.regenerateWorkspace(PROJECT, 'DEV');
    const dev = path.join(config.projectsFolder, PROJECT, 'DEV');
    assert.equal(fs.existsSync(path.join(dev, 'markers', 'DEV-WORKSPACE')), true);

    const { previous } = pm.updateWorkspaceCustomFile(PROJECT, 'DEV', created.Id, input({ Directory: 'moved' }));
    orchestrator.removeWorkspaceCustomFileCopy(PROJECT, 'DEV', previous);
    orchestrator.regenerateWorkspace(PROJECT, 'DEV');
    assert.equal(fs.existsSync(path.join(dev, 'markers')), false, 'empty directory pruned');
    assert.equal(fs.existsSync(path.join(dev, 'moved', 'DEV-WORKSPACE')), true);

    const removed = pm.removeWorkspaceCustomFile(PROJECT, 'DEV', created.Id);
    orchestrator.removeWorkspaceCustomFileCopy(PROJECT, 'DEV', removed);
    assert.equal(fs.existsSync(path.join(dev, 'moved')), false);
    assert.equal(fs.existsSync(path.join(dev, 'everywhere.txt')), true);
});

test('sync: listed workspace files appear in that workspace AGENTS.md only', () => {
    const { config, pm, orchestrator } = fixture();
    mkWorkspaceFolders(config, 'STABLE', 'DEV');
    pm.addWorkspaceCustomFile(PROJECT, 'DEV', input({ ListInAgents: true }));
    orchestrator.regenerateProject(PROJECT);

    const dev = fs.readFileSync(path.join(config.projectsFolder, PROJECT, 'DEV', 'AGENTS.md'), 'utf8');
    const stable = fs.readFileSync(path.join(config.projectsFolder, PROJECT, 'STABLE', 'AGENTS.md'), 'utf8');
    assert.match(dev, /DEV-WORKSPACE/);
    assert.doesNotMatch(stable, /DEV-WORKSPACE/);
});

test('sync: a workspace folder that does not exist yet is a no-op', () => {
    const { config, pm, orchestrator } = fixture();
    pm.addWorkspaceCustomFile(PROJECT, 'DEV', input());
    orchestrator.regenerateWorkspace(PROJECT, 'DEV');
    assert.equal(fs.existsSync(path.join(config.projectsFolder, PROJECT, 'DEV', 'DEV-WORKSPACE')), false);
});

// ---------------------------------------------------------------------------
// Folder-store persistence
// ---------------------------------------------------------------------------

function memorySource(set: StoreFileSet): StoreFileSource {
    const files = Object.fromEntries(set.map((f) => [f.path, f.content]));
    return {
        readText(rel) {
            if (!Object.prototype.hasOwnProperty.call(files, rel)) throw new Error(`ENOENT ${rel}`);
            return files[rel];
        },
        list(rel) {
            const prefix = rel === '' ? '' : `${rel}/`;
            const names = new Set<string>();
            for (const key of Object.keys(files)) {
                if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split('/')[0]);
            }
            return [...names];
        },
        isRegularFile: (rel) => Object.prototype.hasOwnProperty.call(files, rel),
    };
}

const REFS = [{ Id: 'api', Name: 'API', Url: 'https://github.com/o/api.git' }];

function storeProject(): ProjectData {
    const stamp = '2026-01-01T00:00:00.000Z';
    return {
        Id: 'demo', Name: 'Demo', Description: '', DateCreated: stamp, DateModified: stamp,
        Repositories: ['api'],
        Workspaces: {
            STABLE: { Description: '', DateCreated: stamp, DateModified: stamp },
            DEV: {
                Description: 'Dev', DateCreated: stamp, DateModified: stamp,
                CustomFiles: [{
                    Id: 'wf-1', Directory: 'markers', FileName: 'DEV-WORKSPACE', Label: 'Dev', Description: 'Marker',
                    Content: 'dev\r\nmarker', ListInAgents: true, DateModified: stamp,
                }],
            },
        },
        SchemaVersion: 1,
    };
}

test('store: workspace files round-trip through serialise/parse with byte-exact content in workspace-files/', () => {
    const data = storeProject();
    const set = serialiseProject(data, REFS);
    assert.ok(set.some((f) => f.path === 'workspace-files/DEV/wf-1/DEV-WORKSPACE' && f.content === 'dev\r\nmarker'));
    assert.ok(!set.some((f) => f.path.startsWith('custom-files/')));

    const result = parseProject(memorySource(set), 'demo');
    assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
    assert.deepEqual(result.parsed.project, data);
});

test('store: a workspace file missing its content file makes the project invalid', () => {
    const set = serialiseProject(storeProject(), REFS).filter((f) => !f.path.startsWith('workspace-files/'));
    const result = parseProject(memorySource(set), 'demo');
    assert.equal(result.ok, false);
    assert.match(!result.ok ? result.problems.map((p) => p.message).join(' ') : '', /Workspace "DEV".*content file/);
});

test('store: a workspace file sharing a path with a project file makes the project invalid', () => {
    const data = storeProject();
    data.CustomFiles = [{
        Id: 'pf-1', Directory: 'markers', FileName: 'dev-workspace', Label: 'P', Description: '',
        Content: 'x', ListInAgents: false, DateModified: '2026-01-01T00:00:00.000Z',
    }];
    const result = parseProject(memorySource(serialiseProject(data, REFS)), 'demo');
    assert.equal(result.ok, false);
    assert.match(!result.ok ? result.problems.map((p) => p.message).join(' ') : '', /same path as a project custom file/);
});

test('store: the fingerprint reflects workspace file content and is stable otherwise', () => {
    const parse = (d: ProjectData) => {
        const r = parseProject(memorySource(serialiseProject(d, REFS)), 'demo');
        assert.ok(r.ok);
        return r.ok ? r.parsed : (undefined as never);
    };
    const base = computeProjectFingerprint(parse(storeProject()));
    assert.equal(computeProjectFingerprint(parse(storeProject())), base);

    const changed = storeProject();
    changed.Workspaces['DEV'].CustomFiles![0].Content = 'other';
    assert.notEqual(computeProjectFingerprint(parse(changed)), base);

    const without = storeProject();
    delete without.Workspaces['DEV'].CustomFiles;
    assert.notEqual(computeProjectFingerprint(parse(without)), base);
});
