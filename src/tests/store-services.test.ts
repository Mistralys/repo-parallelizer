import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { initializeStorage } from '../storage/json-storage.js';
import { createCoreServices, createStoreServices } from '../cli/store-services.js';
import { createDefaultCustomFilesDeps } from '../cli/custom-files.js';
import { createDefaultDirectivesDeps } from '../cli/directives.js';
import { createDefaultRepoFilesDeps } from '../cli/repo-files.js';
import { createDefaultRepoRolesDeps } from '../cli/repo-roles.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';
import { handWriteProject, storeProjectJson } from './fixtures/folder-store-fixture.js';

const makeTempDir = createTempDirTracker('paralizer-store-services-test-');

/**
 * Writes a `config.json` registering a folder store that holds one project,
 * points `PARALIZER_CONFIG_PATH` at it for the duration of `fn`, and restores
 * the variable afterwards.
 */
function withStoreConfig<T>(fn: () => T): T {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    initializeStorage(config);
    const storeRoot = path.join(base, 'shared-store');
    fs.mkdirSync(path.join(storeRoot, '.workspace', 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(storeRoot, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: 'team', Name: 'Team', SchemaVersion: 1 }),
    );
    handWriteProject(storeRoot, 'shared-demo', storeProjectJson('shared-demo'));
    const configPath = path.join(base, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ ...config, stores: [{ id: 'team', path: storeRoot }] }, null, 2));

    const previous = process.env['PARALIZER_CONFIG_PATH'];
    process.env['PARALIZER_CONFIG_PATH'] = configPath;
    try {
        return fn();
    } finally {
        if (previous === undefined) delete process.env['PARALIZER_CONFIG_PATH'];
        else process.env['PARALIZER_CONFIG_PATH'] = previous;
    }
}

test('createCoreServices(): registry lists a store registered only in the PARALIZER_CONFIG_PATH config, with no store orchestrators', () => {
    withStoreConfig(() => {
        const core = createCoreServices();
        assert.ok(core.projectManager.list().some((entry) => entry.Id === 'shared-demo'));
        assert.ok(core.registry.registrations().some((registration) => registration.id === 'team'));
        assert.ok(!('storeOrchestrator' in core));
        assert.ok(!('materializeOrchestrator' in core));
        for (const key of [
            'config', 'repositoryManager', 'repositoryFileManager', 'registry',
            'projectManager', 'errorLogManager', 'repositoryInfoSync', 'artifacts',
        ]) {
            assert.ok(key in core, key);
        }
    });
});

test('createStoreServices(): every core field plus both orchestrators', () => {
    withStoreConfig(() => {
        const services = createStoreServices();
        assert.ok(services.storeOrchestrator);
        assert.ok(services.materializeOrchestrator);
        assert.ok(services.projectManager.list().some((entry) => entry.Id === 'shared-demo'));
        assert.ok(services.errorLogManager);
        assert.ok(services.repositoryInfoSync);
    });
});

test('the older CLI factories share the config-path-aware registry and build no store orchestrators', () => {
    withStoreConfig(() => {
        const customFiles = createDefaultCustomFilesDeps();
        assert.deepEqual(customFiles.projectManager.listCustomFiles('shared-demo'), []);
        assert.ok(!('storeOrchestrator' in customFiles));

        const directives = createDefaultDirectivesDeps();
        assert.deepEqual(directives.projectManager.listDirectives('shared-demo', { kind: 'project' }), []);
        assert.ok(!('storeOrchestrator' in directives));

        const roles = createDefaultRepoRolesDeps();
        assert.equal(roles.projectManager.getById('shared-demo')?.Id, 'shared-demo');
        assert.ok(!('storeOrchestrator' in roles));

        const repoFiles = createDefaultRepoFilesDeps();
        assert.ok(repoFiles.fileManager && repoFiles.infoSync && repoFiles.artifacts);
        assert.ok(!('storeOrchestrator' in repoFiles));
    });
});
