import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { initializeStorage } from '../storage/json-storage.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import { TemplateManager } from '../models/template/template.manager.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import {
    runTemplatesCommand,
    TEMPLATES_HELP,
    EXIT_OK,
    EXIT_ERROR,
    EXIT_SYNC_FAILED,
    type TemplatesCliDeps,
} from '../cli/templates.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-cli-templates-test-');

function makeHarness(stdin = '', stdoutIsTerminal = false) {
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
    const registry = new StoreRegistry(config, { repositories: repoManager });
    const projectManager = new ProjectManager(config, repoManager, registry);
    repoManager.add({ url: 'https://github.com/user/repo.git' });
    projectManager.create('Demo', ['repo'], undefined, 'demo');
    fs.mkdirSync(path.join(config.projectsFolder, 'demo', 'STABLE'), { recursive: true });
    const artifacts = new WorkspaceArtifactsOrchestrator(config, projectManager, repoManager);
    const templateManager = new TemplateManager(registry);

    let out = '';
    let err = '';
    let regenerateFails = false;
    const deps: TemplatesCliDeps = {
        templateManager,
        projectManager,
        artifacts: {
            regenerateProject: (id) => {
                if (regenerateFails) throw new Error('boom');
                return artifacts.regenerateProject(id);
            },
            regenerateWorkspace: (p, w) => artifacts.regenerateWorkspace(p, w),
        },
        readStdin: async () => stdin,
        out: (t) => { out += t; },
        err: (t) => { err += t; },
        stdoutIsTerminal,
    };
    return {
        pm: projectManager,
        tm: templateManager,
        stdout: () => out,
        stderr: () => err,
        failRegenerate: () => { regenerateFails = true; },
        run: (...args: string[]) => runTemplatesCommand(args, deps),
        workspacePath: (...segments: string[]) => path.join(config.projectsFolder, 'demo', 'STABLE', ...segments),
    };
}

test('help prints the documentation; no subcommand exits 1; unknown subcommand exits 1', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('help'), EXIT_OK);
    assert.match(h.stdout(), /paralizer templates <subcommand>/);
    assert.ok(TEMPLATES_HELP.includes('--dry-run'));
    assert.strictEqual(await h.run(), EXIT_ERROR);
    assert.strictEqual(await h.run('nope'), EXIT_ERROR);
    assert.match(h.stderr(), /Unknown templates subcommand/);
});

test('add, list, show, update and delete cover the template lifecycle', async () => {
    const h = makeHarness();
    assert.strictEqual(
        await h.run('add', '--store', 'default', '--file-name', 'NOTES.md', '--label', 'Notes', '--content', '# Hi\n'),
        EXIT_OK, h.stderr(),
    );
    const [created] = h.tm.listInStore('default');
    assert.strictEqual(created.Content, '# Hi\n');

    assert.strictEqual(await h.run('list'), EXIT_OK);
    assert.match(h.stdout(), /Notes/);
    assert.match(h.stdout(), new RegExp(created.Id));

    const before = h.stdout().length;
    assert.strictEqual(await h.run('show', 'Notes'), EXIT_OK);
    assert.strictEqual(h.stdout().slice(before), '# Hi\n');

    assert.strictEqual(await h.run('update', created.Id.slice(0, 6), '--label', 'Renamed', '--content', 'new'), EXIT_OK, h.stderr());
    const updated = h.tm.get({ storeId: 'default', templateId: created.Id });
    assert.strictEqual(updated.Label, 'Renamed');
    assert.strictEqual(updated.Content, 'new');
    assert.strictEqual(updated.FileName, 'NOTES.md');

    assert.strictEqual(await h.run('delete', 'Renamed', '--store', 'default'), EXIT_OK, h.stderr());
    assert.deepEqual(h.tm.listInStore('default'), []);
});

test('add validates its required options and the store', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('add', '--file-name', 'a.md', '--label', 'A', '--content', 'x'), EXIT_ERROR);
    assert.match(h.stderr(), /requires --store/);
    assert.strictEqual(await h.run('add', '--store', 'default', '--label', 'A', '--content', 'x'), EXIT_ERROR);
    assert.strictEqual(await h.run('add', '--store', 'default', '--file-name', 'a.md', '--label', 'A'), EXIT_ERROR);
    assert.strictEqual(await h.run('add', '--store', 'missing', '--file-name', 'a.md', '--label', 'A', '--content', 'x'), EXIT_ERROR);
    assert.deepEqual(h.tm.listInStore('default'), []);
});

test('show --json prints the full definition; list --json omits content', async () => {
    const h = makeHarness();
    h.tm.create('default', { Directory: '', FileName: 'a.md', Label: 'A', Description: '', Content: 'secret', ListInAgents: false });
    assert.strictEqual(await h.run('show', 'A', '--json'), EXIT_OK);
    assert.strictEqual(JSON.parse(h.stdout()).Content, 'secret');
    const h2 = makeHarness();
    h2.tm.create('default', { Directory: '', FileName: 'a.md', Label: 'A', Description: '', Content: 'secret', ListInAgents: false });
    assert.strictEqual(await h2.run('list', '--json'), EXIT_OK);
    const parsed = JSON.parse(h2.stdout());
    assert.strictEqual(parsed.templates.length, 1);
    assert.strictEqual('Content' in parsed.templates[0], false);
});

test('show: piped content is byte-exact, terminal content is escaped', async () => {
    const content = 'a\u001b[31mred\n';
    const piped = makeHarness('', false);
    piped.tm.create('default', { Directory: '', FileName: 'a.txt', Label: 'A', Description: '', Content: content, ListInAgents: false });
    await piped.run('show', 'A');
    assert.strictEqual(piped.stdout(), content);

    const tty = makeHarness('', true);
    tty.tm.create('default', { Directory: '', FileName: 'a.txt', Label: 'A', Description: '', Content: content, ListInAgents: false });
    await tty.run('show', 'A');
    assert.ok(!tty.stdout().includes('\u001b'));
});

test('references resolve by label or ID prefix, report ambiguity, and --store narrows', async () => {
    const h = makeHarness();
    const input = { Directory: '', FileName: 'a.md', Description: '', Content: 'x', ListInAgents: false };
    const a = h.tm.create('default', { ...input, Label: 'Same' });
    const b = h.tm.create('team', { ...input, Label: 'Same' });

    assert.strictEqual(await h.run('show', 'Same'), EXIT_ERROR);
    assert.match(h.stderr(), /matches several templates/);

    assert.strictEqual(await h.run('show', 'same', '--store', 'team'), EXIT_OK);
    assert.strictEqual(await h.run('show', a.Id), EXIT_OK);
    assert.strictEqual(await h.run('show', b.Id.slice(0, 8)), EXIT_OK);
    assert.strictEqual(await h.run('show', 'zzzz-nothing'), EXIT_ERROR);
    assert.match(h.stderr(), /No template matches/);
});

test('use copies the resolved template into the project and syncs the workspace', async () => {
    const h = makeHarness();
    h.tm.create('default', { Directory: 'docs', FileName: 'NOTES.md', Label: 'Notes', Description: 'd', Content: '# N\n', ListInAgents: true });
    assert.strictEqual(await h.run('use', 'Notes', 'demo'), EXIT_OK, h.stderr());
    assert.strictEqual(fs.readFileSync(h.workspacePath('docs', 'NOTES.md'), 'utf8'), '# N\n');
    const [file] = h.pm.listCustomFiles('demo');
    assert.strictEqual(file.Label, 'Notes');
    assert.strictEqual(file.ListInAgents, true);
});

test('use honours --directory and --file-name overrides and reports collisions', async () => {
    const h = makeHarness();
    h.tm.create('default', { Directory: 'docs', FileName: 'NOTES.md', Label: 'Notes', Description: '', Content: 'x', ListInAgents: false });
    assert.strictEqual(await h.run('use', 'Notes', 'demo', '--directory', 'other', '--file-name', 'N2.md'), EXIT_OK, h.stderr());
    assert.ok(fs.existsSync(h.workspacePath('other', 'N2.md')));
    assert.strictEqual(await h.run('use', 'Notes', 'demo', '--directory', 'other', '--file-name', 'N2.md'), EXIT_ERROR);
    assert.strictEqual(h.pm.listCustomFiles('demo').length, 1);
});

test('use --workspace writes a workspace-level file and leaves project files untouched', async () => {
    const h = makeHarness();
    h.tm.create('default', { Directory: '', FileName: 'ws.txt', Label: 'Ws', Description: '', Content: 'w', ListInAgents: false });
    assert.strictEqual(await h.run('use', 'Ws', 'demo', '--workspace', 'STABLE'), EXIT_OK, h.stderr());
    assert.deepEqual(h.pm.listCustomFiles('demo'), []);
    assert.strictEqual(h.pm.listWorkspaceCustomFiles('demo', 'STABLE').length, 1);
    assert.strictEqual(fs.readFileSync(h.workspacePath('ws.txt'), 'utf8'), 'w');
});

test('a flagged folder-store template is refused without --yes and copied with it', async () => {
    const h = makeHarness();
    h.tm.create('team', { Directory: 'scripts', FileName: 'run.sh', Label: 'Run', Description: '', Content: '#!/bin/sh\n', ListInAgents: false });

    assert.strictEqual(await h.run('use', 'Run', 'demo'), EXIT_ERROR);
    assert.match(h.stderr(), /\[EXECUTABLE\]/);
    assert.match(h.stderr(), /--yes/);
    assert.deepEqual(h.pm.listCustomFiles('demo'), []);
    assert.ok(!fs.existsSync(h.workspacePath('scripts', 'run.sh')));

    assert.strictEqual(await h.run('use', 'Run', 'demo', '--yes'), EXIT_OK, h.stderr());
    assert.strictEqual(h.pm.listCustomFiles('demo').length, 1);
});

test('use --dry-run prints path and notices and writes nothing', async () => {
    const h = makeHarness();
    h.tm.create('team', { Directory: '.vscode', FileName: 'tasks.json', Label: 'Tasks', Description: '', Content: '{}', ListInAgents: false });
    assert.strictEqual(await h.run('use', 'Tasks', 'demo', '--dry-run', '--file-name', 'tasks.json'), EXIT_OK, h.stderr());
    assert.match(h.stdout(), /\.vscode\/tasks\.json/);
    assert.match(h.stdout(), /\[AUTO-RUN CONFIG\]/);
    assert.match(h.stdout(), /Acknowledgement required/);
    assert.match(h.stdout(), /Cross-store/);
    assert.deepEqual(h.pm.listCustomFiles('demo'), []);
    assert.ok(!fs.existsSync(h.workspacePath('.vscode', 'tasks.json')));
});

test('use exits 2 when the sync fails after the file was saved', async () => {
    const h = makeHarness();
    h.tm.create('default', { Directory: '', FileName: 'a.md', Label: 'A', Description: '', Content: 'x', ListInAgents: false });
    h.failRegenerate();
    assert.strictEqual(await h.run('use', 'A', 'demo'), EXIT_SYNC_FAILED);
    assert.match(h.stderr(), /syncing the workspaces failed: boom/);
    assert.strictEqual(h.pm.listCustomFiles('demo').length, 1);
});

test('save stores a project or workspace custom file as a template', async () => {
    const h = makeHarness();
    h.pm.addCustomFile('demo', { Directory: 'scripts', FileName: 'b.txt', Label: 'B', Description: '', Content: 'bee', ListInAgents: false });
    assert.strictEqual(await h.run('save', 'demo', 'scripts/b.txt', '--store', 'team'), EXIT_OK, h.stderr());
    const [t] = h.tm.listInStore('team');
    assert.strictEqual(t.Content, 'bee');
    assert.strictEqual(t.Label, 'B');

    h.pm.addWorkspaceCustomFile('demo', 'STABLE', { Directory: '', FileName: 'w.txt', Label: 'W', Description: '', Content: 'dub', ListInAgents: false });
    assert.strictEqual(await h.run('save', 'demo', 'w.txt', '--store', 'default', '--workspace', 'STABLE'), EXIT_OK, h.stderr());
    assert.strictEqual(h.tm.listInStore('default')[0].Content, 'dub');

    assert.strictEqual(await h.run('save', 'demo', 'w.txt', '--workspace', 'STABLE'), EXIT_ERROR);
    assert.match(h.stderr(), /requires --store/);
});

test('use refuses an unknown workspace before reading the template', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('use', 'Nonexistent-Template', 'demo', '--workspace', 'NOPE'), EXIT_ERROR);
    assert.doesNotMatch(h.stderr(), /Nonexistent-Template/);
});

test('--line-ending is validated, stored on add/update and printed by list/show --json', async () => {
    const h = makeHarness();
    assert.strictEqual(await h.run('add', '--store', 'team', '--file-name', 'a.txt', '--label', 'A', '--content', 'x', '--line-ending', 'tab'), EXIT_ERROR);
    assert.match(h.stderr(), /--line-ending must be one of/);
    assert.strictEqual(await h.run('add', '--store', 'team', '--file-name', 'a.txt', '--label', 'A', '--content', 'x', '--line-ending', 'crlf'), EXIT_OK);
    assert.strictEqual(h.tm.list().templates[0].LineEnding, 'crlf');
    assert.strictEqual(await h.run('update', 'A', '--label', 'B'), EXIT_OK);
    assert.strictEqual(h.tm.list().templates[0].LineEnding, 'crlf');
    assert.strictEqual(await h.run('update', 'B', '--line-ending', 'lf'), EXIT_OK);
    assert.strictEqual(h.tm.list().templates[0].LineEnding, 'lf');
    await h.run('list');
    assert.match(h.stdout(), /LineEnding: lf/);
    await h.run('show', 'B', '--json');
    assert.match(h.stdout(), /"LineEnding": "lf"/);
    assert.match(TEMPLATES_HELP, /--line-ending <lf\|crlf>/);
});

test('a usage-check failure on add prints each issue with line and column', async () => {
    const h = makeHarness();
    const code = await h.run('add', '--store', 'team', '--file-name', 'a.txt', '--label', 'A', '--content', 'a\n{showvar: $NOPE}');
    assert.strictEqual(code, EXIT_ERROR);
    assert.match(h.stderr(), /line 2, column \d+/);
});
