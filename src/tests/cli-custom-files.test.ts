import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import { RepositoryInfoSyncOrchestrator } from '../orchestration/repository-info-sync.js';
import { resolveMainFolderPath } from '../orchestration/repository-main-folder.js';
import {
    runCustomFilesCommand,
    CUSTOM_FILES_HELP,
    createDefaultCustomFilesDeps,
    EXIT_OK,
    EXIT_ERROR,
    EXIT_SYNC_FAILED,
    type CustomFilesCliDeps,
} from '../cli/custom-files.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-cli-custom-files-test-');

interface Harness {
    deps: CustomFilesCliDeps;
    /** The real manager behind `deps.projectManager`, for test setup beyond the CLI's own surface. */
    pm: ProjectManager;
    projectsFolder: string;
    stdout: () => string;
    stderr: () => string;
    run: (...args: string[]) => Promise<number>;
    workspacePath: (...segments: string[]) => string;
}

function makeHarness(stdin = ''): Harness {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const repoManager = new RepositoryManager(config);
    const projectManager = new ProjectManager(config, repoManager);
    repoManager.add({ url: 'https://github.com/user/repo.git' });
    projectManager.create('Demo', ['repo'], undefined, 'demo');
    // Workspace folders must exist for the artefact writer to write into them.
    fs.mkdirSync(path.join(config.projectsFolder, 'demo', 'STABLE'), { recursive: true });
    const artifacts = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager);

    let out = '';
    let err = '';
    const deps: CustomFilesCliDeps = {
        projectManager,
        artifacts,
        projectsFolder: config.projectsFolder,
        readStdin: async () => stdin,
        out: (t) => { out += t; },
        err: (t) => { err += t; },
        stdoutIsTerminal: false,
    };
    return {
        deps,
        pm: projectManager,
        projectsFolder: config.projectsFolder,
        stdout: () => out,
        stderr: () => err,
        run: (...args) => runCustomFilesCommand(args, deps),
        workspacePath: (...segments) => path.join(config.projectsFolder, 'demo', 'STABLE', ...segments),
    };
}

function writeTemp(content: string): string {
    const file = path.join(makeTempDir(), 'content.txt');
    fs.writeFileSync(file, content);
    return file;
}

test('help prints the documentation and exits 0; no subcommand exits 1', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('help'), EXIT_OK);
    assert.match(h.stdout(), /paralizer custom-files <subcommand>/);
    assert.strictEqual(await h.run(), EXIT_ERROR);
});

test('add from a content file syncs the file into the workspace and marks scripts executable', async () => {
    const h = makeHarness();
    const src = writeTemp('#!/bin/sh\necho hi\n');
    const code = await h.run('add', 'demo', '--directory', 'scripts', '--file-name', 'run.sh', '--label', 'Run', '--content-file', src);
    assert.strictEqual(code, EXIT_OK, h.stderr());
    assert.strictEqual(fs.readFileSync(h.workspacePath('scripts', 'run.sh'), 'utf8'), '#!/bin/sh\necho hi\n');
    assert.match(h.stdout(), /executable/);
});

test('add reads content from stdin and --list-in-agents lists it in the workspace AGENTS.md', async () => {
    const h = makeHarness('hello\n');
    const code = await h.run('add', 'demo', '--file-name', 'note.txt', '--label', 'Note', '--stdin', '--list-in-agents');
    assert.strictEqual(code, EXIT_OK, h.stderr());
    assert.strictEqual(fs.readFileSync(h.workspacePath('note.txt'), 'utf8'), 'hello\n');
    assert.match(fs.readFileSync(h.workspacePath('AGENTS.md'), 'utf8'), /note\.txt/);
});

test('add without a content source or required options fails with exit 1 and changes nothing', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('add', 'demo', '--file-name', 'a.txt', '--label', 'A'), EXIT_ERROR);
    assert.strictEqual(await h.run('add', 'demo', '--content', 'x'), EXIT_ERROR);
    assert.deepStrictEqual(h.deps.projectManager.listCustomFiles('demo'), []);
});

test('add rejects conflicting content sources and unknown options', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('add', 'demo', '--file-name', 'a.txt', '--label', 'A', '--content', 'x', '--stdin'), EXIT_ERROR);
    assert.match(h.stderr(), /only one of/);
    assert.strictEqual(await h.run('add', 'demo', '--bogus'), EXIT_ERROR);
});

test('validation errors from the model layer are reported (path escape, reserved name)', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('add', 'demo', '--directory', '../x', '--file-name', 'a.txt', '--label', 'A', '--content', 'x'), EXIT_ERROR);
    assert.strictEqual(await h.run('add', 'demo', '--file-name', 'AGENTS.md', '--label', 'A', '--content', 'x'), EXIT_ERROR);
    assert.deepStrictEqual(h.deps.projectManager.listCustomFiles('demo'), []);
});

test('unknown project exits 1', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('list', 'nope'), EXIT_ERROR);
});

test('list and show work by path, id and unique id prefix; show prints raw content', async () => {
    const h = makeHarness();
    await h.run('add', 'demo', '--directory', 'docs', '--file-name', 'a.md', '--label', 'A', '--content', 'alpha');
    const [file] = h.deps.projectManager.listCustomFiles('demo');

    const listed = makeHarness();
    assert.strictEqual(await listed.run('list', 'demo'), EXIT_OK);
    assert.match(listed.stdout(), /No custom files/);

    h.deps.out = () => undefined;
    let shown = '';
    h.deps.out = (t) => { shown += t; };
    for (const ref of ['docs/a.md', 'DOCS\\a.md', file.Id, file.Id.slice(0, 6)]) {
        shown = '';
        assert.strictEqual(await h.run('show', 'demo', ref), EXIT_OK, ref);
        assert.strictEqual(shown, 'alpha');
    }
    shown = '';
    assert.strictEqual(await h.run('list', 'demo', '--json'), EXIT_OK);
    assert.strictEqual((JSON.parse(shown) as unknown[]).length, 1);
    assert.strictEqual(await h.run('show', 'demo', 'missing.txt'), EXIT_ERROR);
});

test('update changes only the given fields and re-syncs the content', async () => {
    const h = makeHarness();
    await h.run('add', 'demo', '--file-name', 'a.txt', '--label', 'Original', '--description', 'Keep me', '--content', 'v1', '--list-in-agents');
    assert.strictEqual(await h.run('update', 'demo', 'a.txt', '--content', 'v2'), EXIT_OK, h.stderr());

    const [file] = h.deps.projectManager.listCustomFiles('demo');
    assert.strictEqual(file.Content, 'v2');
    assert.strictEqual(file.Label, 'Original');
    assert.strictEqual(file.Description, 'Keep me');
    assert.strictEqual(file.ListInAgents, true);
    assert.strictEqual(fs.readFileSync(h.workspacePath('a.txt'), 'utf8'), 'v2');

    assert.strictEqual(await h.run('update', 'demo', 'a.txt', '--no-list-in-agents'), EXIT_OK);
    assert.strictEqual(h.deps.projectManager.listCustomFiles('demo')[0].ListInAgents, false);
});

test('update that moves or renames a file removes the old copy', async () => {
    const h = makeHarness();
    await h.run('add', 'demo', '--directory', 'old', '--file-name', 'a.txt', '--label', 'A', '--content', 'x');
    assert.ok(fs.existsSync(h.workspacePath('old', 'a.txt')));

    assert.strictEqual(await h.run('update', 'demo', 'old/a.txt', '--directory', 'new', '--file-name', 'b.txt'), EXIT_OK, h.stderr());
    assert.ok(!fs.existsSync(h.workspacePath('old', 'a.txt')));
    assert.ok(!fs.existsSync(h.workspacePath('old')), 'emptied directory is pruned');
    assert.strictEqual(fs.readFileSync(h.workspacePath('new', 'b.txt'), 'utf8'), 'x');
});

test('delete removes the definition and the copies; a failed validation leaves the file untouched', async () => {
    const h = makeHarness();
    await h.run('add', 'demo', '--file-name', 'a.txt', '--label', 'A', '--content', 'x');
    assert.strictEqual(await h.run('update', 'demo', 'a.txt', '--file-name', 'bad/name'), EXIT_ERROR);
    assert.ok(fs.existsSync(h.workspacePath('a.txt')));

    assert.strictEqual(await h.run('delete', 'demo', 'a.txt'), EXIT_OK);
    assert.deepStrictEqual(h.deps.projectManager.listCustomFiles('demo'), []);
    assert.ok(!fs.existsSync(h.workspacePath('a.txt')));
    assert.strictEqual(await h.run('delete', 'demo', 'a.txt'), EXIT_ERROR);
});

test('a sync failure after a successful save exits with the dedicated code', async () => {
    const h = makeHarness();
    h.deps.artifacts = {
        regenerateProject: () => { throw new Error('disk full'); },
        removeCustomFileCopies: () => undefined,
        regenerateWorkspace: () => ({ customFiles: { written: [], skipped: [], failed: [] } }),
        removeWorkspaceCustomFileCopy: () => undefined,
    };
    const code = await h.run('add', 'demo', '--file-name', 'a.txt', '--label', 'A', '--content', 'x');
    assert.strictEqual(code, EXIT_SYNC_FAILED);
    assert.match(h.stderr(), /disk full/);
    assert.strictEqual(h.deps.projectManager.listCustomFiles('demo').length, 1);
});

// ---------------------------------------------------------------------------
// createDefaultCustomFilesDeps(): repository info sync wiring (WP-008, AC-18)
// ---------------------------------------------------------------------------

function git(args: string, cwd: string): string {
    return execSync(`git ${args}`, { cwd }).toString().trim();
}

/** Creates a minimal local "origin" git repository with one commit on `main`. */
function buildInfoSyncOrigin(base: string): string {
    const originPath = path.join(base, 'origin');
    fs.mkdirSync(originPath, { recursive: true });
    git('init -q -b main', originPath);
    git('config user.email "origin@test.local"', originPath);
    git('config user.name "Origin Author"', originPath);
    fs.writeFileSync(path.join(originPath, 'README.md'), 'hello');
    git('add .', originPath);
    git('commit -q -m initial', originPath);
    // Plain (non-bare) working copy checked out on "main" — updateInstead
    // lets its own working tree follow a push, matching the fixture pattern
    // used by repository-info-sync.test.ts.
    git('config receive.denyCurrentBranch updateInstead', originPath);
    return originPath;
}

/**
 * Runs `fn` with `config.json` written to a fresh temp directory and
 * `PARALIZER_CONFIG_PATH` pointed at it, so `createDefaultCustomFilesDeps()`
 * (which calls the real `loadConfig()`) reads this isolated config instead
 * of any real `config.json` on disk. Always restores/clears the env var.
 */
async function withDefaultDepsConfig<T>(
    base: string,
    fn: (config: ReturnType<typeof makeTestConfig>, configPath: string) => Promise<T>,
): Promise<T> {
    const config = makeTestConfig(base);
    const configPath = path.join(base, 'config.json');
    fs.mkdirSync(config.projectsFolder, { recursive: true });
    fs.mkdirSync(config.storageFolder, { recursive: true });
    fs.writeFileSync(configPath, `${JSON.stringify(config, null, 4)}\n`, 'utf8');

    const previous = process.env['PARALIZER_CONFIG_PATH'];
    process.env['PARALIZER_CONFIG_PATH'] = configPath;
    try {
        return await fn(config, configPath);
    } finally {
        if (previous === undefined) {
            delete process.env['PARALIZER_CONFIG_PATH'];
        } else {
            process.env['PARALIZER_CONFIG_PATH'] = previous;
        }
    }
}

test('createDefaultCustomFilesDeps(): the constructed WorkspaceArtifactsOrchestrator also syncs repository info on regeneration', async () => {
    const base = makeTempDir();
    await withDefaultDepsConfig(base, async (config) => {
        initializeStorage(config);

        // Set up the repository and enable info sync using a throwaway
        // orchestrator pointed at the same storage/projects folders that
        // createDefaultCustomFilesDeps() will read from.
        const setupRepoManager = new RepositoryManager(config);
        const setupRepositoryFileManager = new RepositoryFileManager(config, setupRepoManager);
        const setupProjectManager = new ProjectManager(config, setupRepoManager);
        const setupSync = new RepositoryInfoSyncOrchestrator(config, setupRepoManager, setupRepositoryFileManager);

        const originPath = buildInfoSyncOrigin(base);
        const repoId = 'info-sync-repo';
        setupRepoManager.add({ id: repoId, url: `file://${originPath}`, name: 'Original Name' });
        await setupSync.saveSettings(repoId, { enabled: true });

        setupProjectManager.create('Info Sync Project', [repoId], undefined, 'info-sync-project');

        // Change the repository's Name so the next sync has something new
        // to write — this is what proves the CLI's own orchestrator (built
        // fresh inside createDefaultCustomFilesDeps(), not the setup one
        // above) actually performs the sync.
        setupRepoManager.update(repoId, { name: 'Updated Via CLI Wiring' });

        const deps = createDefaultCustomFilesDeps();
        deps.artifacts.regenerateProject('info-sync-project');

        const mainFolder = resolveMainFolderPath(config, repoId);
        const written = JSON.parse(
            fs.readFileSync(path.join(mainFolder, '.workspace', 'info.json'), 'utf8'),
        ) as Record<string, unknown>;
        assert.strictEqual(written['Name'], 'Updated Via CLI Wiring');
    });
});

test('createDefaultCustomFilesDeps(): regeneration leaves a repository\'s already-committed files untouched (no accidental delete pass)', async () => {
    const base = makeTempDir();
    await withDefaultDepsConfig(base, async (config) => {
        initializeStorage(config);

        const setupRepoManager = new RepositoryManager(config);
        const setupRepositoryFileManager = new RepositoryFileManager(config, setupRepoManager);
        const setupProjectManager = new ProjectManager(config, setupRepoManager);
        const setupSync = new RepositoryInfoSyncOrchestrator(config, setupRepoManager, setupRepositoryFileManager);

        const originPath = buildInfoSyncOrigin(base);
        const repoId = 'info-sync-files-repo';
        setupRepoManager.add({ id: repoId, url: `file://${originPath}`, name: 'Original Name' });
        await setupSync.saveSettings(repoId, { enabled: true });

        setupRepositoryFileManager.add(repoId, {
            Directory: '',
            FileName: 'run.sh',
            Label: 'Run',
            Description: 'Runs things.',
            Content: '#!/bin/sh\necho hi\n',
            Executable: true,
            ListInAgents: false,
        });
        setupSync.syncRepository(repoId);

        setupProjectManager.create('Info Sync Files Project', [repoId], undefined, 'info-sync-files-project');

        const mainFolder = resolveMainFolderPath(config, repoId);
        const filePath = path.join(mainFolder, '.workspace', 'files', 'run.sh');
        assert.ok(fs.existsSync(filePath), 'the setup sync should have committed the file to the managed clone');

        // The CLI's own orchestrator (built fresh inside
        // createDefaultCustomFilesDeps(), not the setup one above) must be
        // wired with a RepositoryFileManager on the same storage folder, so
        // its regeneration run computes the same non-empty file set rather
        // than an empty one that would trigger the delete pass.
        const deps = createDefaultCustomFilesDeps();
        deps.artifacts.regenerateProject('info-sync-files-project');

        assert.ok(fs.existsSync(filePath), 'the already-committed file must not have been deleted by the regeneration run');
    });
});

test('show emits content byte-exact when stdout is not a terminal and escaped on a terminal', async () => {
    const h = makeHarness();
    h.deps.projectManager.addCustomFile('demo', { Directory: '', FileName: 'x.txt', Label: 'Raw', Description: '', Content: 'a\tb\rc\u001bd\n', ListInAgents: false });
    assert.strictEqual(await h.run('show', 'demo', 'x.txt'), EXIT_OK, h.stderr());
    assert.strictEqual(h.stdout(), 'a\tb\rc\u001bd\n');

    const t = makeHarness();
    t.deps.stdoutIsTerminal = true;
    t.deps.projectManager.addCustomFile('demo', { Directory: '', FileName: 'x.txt', Label: 'Raw', Description: '', Content: 'a\tb\rc\u001bd\n', ListInAgents: false });
    assert.strictEqual(await t.run('show', 'demo', 'x.txt'), EXIT_OK, t.stderr());
    assert.strictEqual(t.stdout(), 'a\\x09b\\x0dc\\x1bd\n');
});

test('list escapes control characters in a label; list --json parses back to the identical value', async () => {
    const h = makeHarness();
    h.deps.projectManager.addCustomFile('demo', { Directory: '', FileName: 'x.txt', Label: 'Evil\u001b[2Jlabel\u009b', Description: '', Content: 'x', ListInAgents: false });
    assert.strictEqual(await h.run('list', 'demo'), EXIT_OK, h.stderr());
    assert.ok(!h.stdout().includes('\u001b') && !h.stdout().includes('\u009b'));
    assert.match(h.stdout(), /Evil\\x1b\[2Jlabel\\x9b/);

    const j = makeHarness();
    j.deps.projectManager.addCustomFile('demo', { Directory: '', FileName: 'x.txt', Label: 'Evil\u001b\u009b\u2028', Description: '', Content: 'x', ListInAgents: false });
    assert.strictEqual(await j.run('list', 'demo', '--json'), EXIT_OK, j.stderr());
    assert.ok(!/[\u007f-\u009f\u2028]/.test(j.stdout()));
    assert.deepStrictEqual(JSON.parse(j.stdout()), j.deps.projectManager.listCustomFiles('demo'));
});

test('show --json escapes C1 characters and parses back to the identical definition', async () => {
    const h = makeHarness();
    h.deps.projectManager.addCustomFile('demo', { Directory: '', FileName: 'x.txt', Label: 'L', Description: '', Content: 'c1\u0085\u009bend', ListInAgents: false });
    assert.strictEqual(await h.run('show', 'demo', 'x.txt', '--json'), EXIT_OK, h.stderr());
    assert.ok(!/[\u007f-\u009f]/.test(h.stdout()));
    assert.strictEqual(JSON.parse(h.stdout()).Content, 'c1\u0085\u009bend');
});

test('help documents the byte-exact/escape behaviour', () => {
    assert.match(CUSTOM_FILES_HELP, /control characters in the content are shown as escapes; redirected output is byte-exact/);
});

// ---------------------------------------------------------------------------
// copy / move (same-level transfer, mirrors the REST transfer routes)
// ---------------------------------------------------------------------------

function addSecondProject(h: Harness): void {
    h.pm.create('Other', ['repo'], undefined, 'other');
    fs.mkdirSync(path.join(h.projectsFolder, 'other', 'STABLE'), { recursive: true });
}

test('copy to another project keeps the source and syncs the target workspace', async () => {
    const h = makeHarness();
    addSecondProject(h);
    h.deps.projectManager.addCustomFile('demo', { Directory: 'scripts', FileName: 'a.sh', Label: 'A', Description: '', Content: '#!/bin/sh\n', ListInAgents: true });
    assert.strictEqual(await h.run('copy', 'demo', 'scripts/a.sh', '--to', 'other'), EXIT_OK, h.stderr());
    assert.match(h.stdout(), /Copied scripts\/a\.sh to project other/);
    assert.strictEqual(h.deps.projectManager.listCustomFiles('demo').length, 1);
    assert.strictEqual(h.deps.projectManager.listCustomFiles('other').length, 1);
    assert.ok(fs.existsSync(path.join(h.projectsFolder, 'other', 'STABLE', 'scripts', 'a.sh')));
});

test('move to another project removes the source copies; --file-name renames in the target', async () => {
    const h = makeHarness();
    addSecondProject(h);
    h.deps.projectManager.addCustomFile('demo', { Directory: '', FileName: 'a.txt', Label: 'A', Description: '', Content: 'x', ListInAgents: false });
    await h.run('add', 'demo', '--file-name', 'b.txt', '--label', 'B', '--content', 'y');
    assert.strictEqual(await h.run('move', 'demo', 'a.txt', '--to', 'other', '--file-name', 'moved.txt'), EXIT_OK, h.stderr());
    assert.ok(!fs.existsSync(h.workspacePath('a.txt')));
    assert.deepStrictEqual(h.deps.projectManager.listCustomFiles('other').map((f) => f.FileName), ['moved.txt']);
    assert.ok(fs.existsSync(path.join(h.projectsFolder, 'other', 'STABLE', 'moved.txt')));
});

test('workspace files: list --workspace, copy and move between workspaces of one project', async () => {
    const h = makeHarness();
    new WorkspaceManager(h.pm).create('demo', 'DEV', 'Dev');
    h.pm.addWorkspaceCustomFile('demo', 'STABLE', { Directory: '', FileName: 'm.txt', Label: 'Marker', Description: '', Content: 'm', ListInAgents: false });
    assert.strictEqual(await h.run('list', 'demo'), EXIT_OK);
    assert.match(h.stdout(), /No custom files/);

    h.stdout();
    assert.strictEqual(await h.run('copy', 'demo', 'm.txt', '--workspace', 'STABLE', '--to', 'DEV'), EXIT_OK, h.stderr());
    assert.strictEqual(h.deps.projectManager.listWorkspaceCustomFiles('demo', 'DEV').length, 1);
    assert.strictEqual(await h.run('move', 'demo', 'm.txt', '--workspace', 'STABLE', '--to', 'DEV', '--file-name', 'm2.txt'), EXIT_OK, h.stderr());
    assert.deepStrictEqual(h.deps.projectManager.listWorkspaceCustomFiles('demo', 'STABLE'), []);
    assert.deepStrictEqual(h.deps.projectManager.listWorkspaceCustomFiles('demo', 'DEV').map((f) => f.FileName).sort(), ['m.txt', 'm2.txt']);
});

test('copy/move usage and rule errors exit 1 and change nothing', async () => {
    const h = makeHarness();
    h.deps.projectManager.addCustomFile('demo', { Directory: '', FileName: 'a.txt', Label: 'A', Description: '', Content: 'x', ListInAgents: false });
    assert.strictEqual(await h.run('copy', 'demo', 'a.txt'), EXIT_ERROR);
    assert.match(h.stderr(), /requires --to/);
    assert.strictEqual(await h.run('move', 'demo', 'a.txt', '--to', 'demo'), EXIT_ERROR);
    assert.match(h.stderr(), /different target/);
    assert.strictEqual(await h.run('copy', 'demo', 'a.txt', '--to', 'ghost'), EXIT_ERROR);
    assert.strictEqual(await h.run('copy', 'demo', 'a.txt', '--to', 'demo'), EXIT_ERROR);
    assert.match(h.stderr(), /already uses the path/);
    assert.strictEqual(h.deps.projectManager.listCustomFiles('demo').length, 1);
});

test('help documents copy and move', () => {
    assert.match(CUSTOM_FILES_HELP, /copy\s+<project-id> <file> --to <target>/);
    assert.match(CUSTOM_FILES_HELP, /move\s+<project-id> <file> --to <target>/);
    assert.match(CUSTOM_FILES_HELP, /--workspace <ID>/);
});

test('workspace add/update/delete act on the workspace only and leave project files untouched', async () => {
    const h = makeHarness();
    new WorkspaceManager(h.pm).create('demo', 'DEV', 'Dev');
    fs.mkdirSync(path.join(h.projectsFolder, 'demo', 'DEV'), { recursive: true });
    const devPath = (...s: string[]) => path.join(h.projectsFolder, 'demo', 'DEV', ...s);

    assert.strictEqual(await h.run('add', 'demo', '--workspace', 'DEV', '--file-name', 'w.txt', '--label', 'W', '--content', 'one'), EXIT_OK, h.stderr());
    assert.strictEqual(fs.readFileSync(devPath('w.txt'), 'utf8'), 'one');
    assert.ok(!fs.existsSync(h.workspacePath('w.txt')), 'other workspaces are not synced');
    assert.deepStrictEqual(h.pm.listCustomFiles('demo'), []);
    assert.strictEqual(h.pm.listWorkspaceCustomFiles('demo', 'DEV').length, 1);

    assert.strictEqual(await h.run('update', 'demo', 'w.txt', '--workspace', 'DEV', '--content', 'two'), EXIT_OK, h.stderr());
    assert.strictEqual(fs.readFileSync(devPath('w.txt'), 'utf8'), 'two');

    assert.strictEqual(await h.run('update', 'demo', 'w.txt', '--workspace', 'DEV', '--directory', 'sub'), EXIT_OK, h.stderr());
    assert.ok(!fs.existsSync(devPath('w.txt')), 'old copy removed on a path change');
    assert.strictEqual(fs.readFileSync(devPath('sub', 'w.txt'), 'utf8'), 'two');

    assert.strictEqual(await h.run('delete', 'demo', 'sub/w.txt', '--workspace', 'DEV'), EXIT_OK, h.stderr());
    assert.ok(!fs.existsSync(devPath('sub', 'w.txt')));
    assert.deepStrictEqual(h.pm.listWorkspaceCustomFiles('demo', 'DEV'), []);
});

test('workspace add/update/delete reject an unknown workspace and a project-level file reference', async () => {
    const h = makeHarness();
    h.pm.addCustomFile('demo', { Directory: '', FileName: 'p.txt', Label: 'P', Description: '', Content: 'p', ListInAgents: false });
    assert.strictEqual(await h.run('add', 'demo', '--workspace', 'GHOST', '--file-name', 'w.txt', '--label', 'W', '--content', 'x'), EXIT_ERROR);
    assert.strictEqual(await h.run('update', 'demo', 'p.txt', '--workspace', 'GHOST', '--content', 'y'), EXIT_ERROR);
    assert.strictEqual(await h.run('delete', 'demo', 'p.txt', '--workspace', 'STABLE'), EXIT_ERROR);
    assert.strictEqual(h.pm.listCustomFiles('demo').length, 1);
});

test('workspace add reports a sync failure with exit code 2 after saving', async () => {
    const h = makeHarness();
    const failing: CustomFilesCliDeps = {
        ...h.deps,
        artifacts: { ...h.deps.artifacts, regenerateWorkspace: () => { throw new Error('boom'); } },
    };
    const code = await runCustomFilesCommand(
        ['add', 'demo', '--workspace', 'STABLE', '--file-name', 'w.txt', '--label', 'W', '--content', 'x'], failing,
    );
    assert.strictEqual(code, EXIT_SYNC_FAILED);
    assert.match(h.stderr(), /boom/);
    assert.strictEqual(h.pm.listWorkspaceCustomFiles('demo', 'STABLE').length, 1);
});

test('help documents --workspace for add / update / delete', () => {
    assert.match(CUSTOM_FILES_HELP, /Options for add \/ update \/ delete:\n\s+--workspace <ID>/);
    assert.match(CUSTOM_FILES_HELP, /custom-files add my-project --workspace DEV/);
    assert.match(CUSTOM_FILES_HELP, /custom-files delete my-project marker\.txt --workspace DEV/);
});

test('--line-ending is validated, stored and printed by list/show --json', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('add', 'demo', '--file-name', 'a.txt', '--label', 'A', '--content', 'x', '--line-ending', 'tab'), EXIT_ERROR);
    assert.match(h.stderr(), /--line-ending must be one of/);
    assert.strictEqual(await h.run('add', 'demo', '--file-name', 'a.txt', '--label', 'A', '--content', 'x', '--line-ending', 'crlf'), EXIT_OK);
    assert.strictEqual(h.pm.listCustomFiles('demo')[0].LineEnding, 'crlf');
    assert.strictEqual(await h.run('update', 'demo', 'a.txt', '--label', 'B'), EXIT_OK);
    assert.strictEqual(h.pm.listCustomFiles('demo')[0].LineEnding, 'crlf');
    assert.strictEqual(await h.run('update', 'demo', 'a.txt', '--line-ending', 'lf'), EXIT_OK);
    assert.strictEqual(h.pm.listCustomFiles('demo')[0].LineEnding, 'lf');
    await h.run('list', 'demo');
    assert.match(h.stdout(), /LineEnding: lf/);
    await h.run('show', 'demo', 'a.txt', '--json');
    assert.match(h.stdout(), /"LineEnding": "lf"/);
});

test('preview renders variables for --for (default STABLE) and applies the line ending', async () => {
    const h = makeHarness();
    h.pm.addCustomFile('demo', {
        Directory: '', FileName: 'p.txt', Label: 'P', Description: '',
        Content: 'ws={showvar: $WORKSPACE.ID}\nnext', ListInAgents: false, LineEnding: 'crlf',
    });
    assert.strictEqual(await h.run('preview', 'demo', 'p.txt'), EXIT_OK);
    assert.strictEqual(h.stdout(), 'ws=STABLE\r\nnext');
    assert.strictEqual(await h.run('preview', 'demo', 'p.txt', '--for', 'GHOST'), EXIT_ERROR);
    assert.strictEqual(await h.run('preview', 'demo', 'p.txt', '--for', 'STABLE', '--workspace', 'STABLE'), EXIT_ERROR);
});

test('preview prints issues to stderr with a non-zero exit and writes nothing to stdout', async () => {
    const h = makeHarness();
    const file = h.pm.addCustomFile('demo', { Directory: '', FileName: 'p.txt', Label: 'P', Description: '', Content: 'ok', ListInAgents: false });
    // Bypass save validation: a stored file whose content uses an undefined variable.
    const bad = { ...file, Content: 'x\n  {showvar: $NOPE}' };
    const failing: CustomFilesCliDeps = {
        ...h.deps,
        projectManager: Object.create(h.deps.projectManager, { listCustomFiles: { value: () => [bad] } }) as CustomFilesCliDeps['projectManager'],
    };
    const code = await runCustomFilesCommand(['preview', 'demo', 'p.txt'], failing);
    assert.strictEqual(code, EXIT_ERROR);
    assert.match(h.stderr(), /line 2, column/);
    assert.strictEqual(h.stdout(), '');
});

test('a usage-check failure on add prints each issue with line and column', async () => {
    const h = makeHarness();
    const code = await h.run('add', 'demo', '--file-name', 'a.txt', '--label', 'A', '--content', 'a\n{showvar: $NOPE}');
    assert.strictEqual(code, EXIT_ERROR);
    assert.match(h.stderr(), /line 2, column \d+/);
    assert.strictEqual(h.pm.listCustomFiles('demo').length, 0);
});

test('workspace-scoped mutations report the workspace as in sync', async () => {
    const h = makeHarness();
    await h.run('add', 'demo', '--workspace', 'STABLE', '--file-name', 'w.txt', '--label', 'W', '--content', 'x');
    assert.match(h.stdout(), /The workspace is in sync\./);
    await h.run('add', 'demo', '--file-name', 'p.txt', '--label', 'P', '--content', 'x');
    assert.match(h.stdout(), /All workspaces are in sync\./);
});

test('help lists --line-ending and the preview subcommand', () => {
    assert.match(CUSTOM_FILES_HELP, /--line-ending <lf\|crlf>/);
    assert.match(CUSTOM_FILES_HELP, /preview <project-id> <file>/);
    assert.match(CUSTOM_FILES_HELP, /--for <WS>/);
});
