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
import { copyTemplateIntoOwner } from '../orchestration/template-use.js';
import { runTemplatesCommand, EXIT_OK, type TemplatesCliDeps } from '../cli/templates.js';
import { RiskAcknowledgementRequiredError } from '../errors.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-template-use-test-');

function makeHarness() {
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
    const deps: TemplatesCliDeps = {
        templateManager,
        projectManager,
        artifacts,
        readStdin: async () => '',
        out: () => undefined,
        err: () => undefined,
        stdoutIsTerminal: false,
    };
    return { pm: projectManager, tm: templateManager, deps };
}

const TEMPLATE = { Directory: 'docs', FileName: 'a.md', Label: 'A', Description: 'd', Content: 'hello', ListInAgents: true };

test('the risk gate throws RiskAcknowledgementRequiredError with its code', () => {
    const h = makeHarness();
    const t = h.tm.create('team', { ...TEMPLATE, Directory: 'scripts', FileName: 'run.sh', Content: '#!/bin/sh\n' });
    const request = { templateStoreId: 'team', templateId: t.Id, overrides: {}, acknowledgeRisk: false };
    assert.throws(
        () => copyTemplateIntoOwner(h.tm, h.pm, { kind: 'project', projectId: 'demo' }, request),
        (err: unknown) => err instanceof RiskAcknowledgementRequiredError
            && (err as RiskAcknowledgementRequiredError).code === 'risk-acknowledgement-required',
    );
    assert.deepEqual(h.pm.listCustomFiles('demo'), []);
    const ok = copyTemplateIntoOwner(h.tm, h.pm, { kind: 'project', projectId: 'demo' }, { ...request, acknowledgeRisk: true });
    assert.strictEqual(ok.notices.executable, true);
});

test('a CLI copy and a direct core copy of the same template produce identical results', async () => {
    const viaCli = makeHarness();
    const viaCore = makeHarness();
    const a = viaCli.tm.create('default', TEMPLATE);
    const b = viaCore.tm.create('default', TEMPLATE);

    assert.strictEqual(await runTemplatesCommand(['use', a.Id, 'demo', '--directory', 'x', '--file-name', 'n.md'], viaCli.deps), EXIT_OK);
    const core = copyTemplateIntoOwner(viaCore.tm, viaCore.pm, { kind: 'project', projectId: 'demo' }, {
        templateStoreId: 'default', templateId: b.Id, overrides: { directory: 'x', fileName: 'n.md' }, acknowledgeRisk: false,
    });

    const [cliFile] = viaCli.pm.listCustomFiles('demo');
    const { Id: _c, DateModified: _d1, ...cliRest } = cliFile as unknown as Record<string, unknown>;
    const { Id: _k, DateModified: _d2, ...coreRest } = core.created as unknown as Record<string, unknown>;
    assert.deepEqual(cliRest, coreRest);
});

test('no file under src/orchestration imports from src/server', () => {
    const dir = path.join(__dirname, '..', '..', 'src', 'orchestration');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
    assert.ok(files.length > 0);
    for (const f of files) {
        const src = fs.readFileSync(path.join(dir, f), 'utf8');
        assert.doesNotMatch(src, /from\s+['"]\.\.\/server\//, `${f} imports from the server layer`);
    }
});
