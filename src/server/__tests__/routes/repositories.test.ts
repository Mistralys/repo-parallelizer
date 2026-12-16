import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Router } from '../../router.js';
import { registerRepositoryRoutes } from '../../routes/repositories.js';
import { NotFoundError } from '../../../errors.js';
import type { Repository } from '../../../models/repository/repository.types.js';
import type { AppConfig, GitCredentialEntry, TokenCredentialEntry } from '../../../config/config.types.js';
import type { ErrorLogManager } from '../../../error-log/error-log.manager.js';
import { mockRequest, mockResponse, flushAsync, type MockResponse } from '../helpers/mock-http.js';
import { makeMockErrorLogManager } from '../helpers/mock-error-log-manager.js';
import { StoreReadOnlyError } from '../../../errors.js';
import { RemoteOperationError } from '../../../orchestration/repository-info-sync.js';
import { CONNECTION_TEST_TIMEOUT_MS } from '../../routes/repositories.js';
import { setupConfigurableFakeGit, type FakeGitCommand } from '../../../tests/test-helpers.js';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execSync } from 'node:child_process';

// ---------------------------------------------------------------------------
// Mock WorkspaceArtifactsOrchestrator
// ---------------------------------------------------------------------------

/**
 * Records every call made to the artefact choke-point so tests can assert on
 * which method was invoked with which arguments, and can optionally be
 * configured (`shouldThrow`) to exercise the "a throwing choke-point does not
 * change the success response, but logs a warning" contract. Mirrors the
 * equivalent mock in `projects.test.ts` and `workspaces.test.ts`.
 */
class MockWorkspaceArtifacts {
    calls: { method: string; args: unknown[] }[] = [];
    shouldThrow = false;

    private record(method: string, args: unknown[]): void {
        this.calls.push({ method, args });
        if (this.shouldThrow) {
            throw new Error(`Simulated ${method} failure.`);
        }
    }

    regenerateForRepository(repositoryId: string): void {
        this.record('regenerateForRepository', [repositoryId]);
    }
}

// ---------------------------------------------------------------------------
// Mock RepositoryOrchestrator
// ---------------------------------------------------------------------------

/**
 * Delegates `deleteRepositoryGlobally()` to the paired `MockRepositoryManager`
 * (mirroring the real orchestrator's eventual `repositoryManager.remove()`
 * call), while recording every invocation so tests can assert it was reached
 * (or, for the 404 path, that it was *not*). `shouldThrow` exercises the
 * 500-mapping path this WP's AC requires.
 */
class MockRepositoryOrchestrator {
    calls: string[] = [];
    shouldThrow = false;

    constructor(private readonly manager: MockRepositoryManager) {}

    deleteRepositoryGlobally(id: string): void {
        this.calls.push(id);
        if (this.shouldThrow) {
            throw new Error('Simulated deleteRepositoryGlobally failure.');
        }
        this.manager.remove(id);
    }
}

// ---------------------------------------------------------------------------
// Mock RemoteRepointOrchestrator / CredentialSwitchOrchestrator
// ---------------------------------------------------------------------------

/** Records calls and returns canned results; `error` makes every method reject. */
class MockRemoteRepoint {
    calls: { method: string; args: unknown[] }[] = [];
    error: Error | undefined;

    private async run<T>(method: string, args: unknown[], result: T): Promise<T> {
        this.calls.push({ method, args });
        if (this.error) throw this.error;
        return result;
    }

    listClones(id: string) {
        return this.run('listClones', [id], { clones: [{ location: 'main folder' }], skippedStores: ['s1'] });
    }

    repointClone(id: string, target: unknown) {
        return this.run('repointClone', [id, target], { target, location: 'x', outcome: 'updated', oldUrl: null, newUrl: null });
    }

    repointRepository(id: string, options: unknown) {
        return this.run('repointRepository', [id, options], { clones: [], skippedStores: [] });
    }
}

class MockCredentialSwitch {
    calls: { id: string; target: unknown }[] = [];
    error: Error | undefined;

    async switchCredential(id: string, target: unknown) {
        this.calls.push({ id, target });
        if (this.error) throw this.error;
        return { repository: { Id: id, Name: 'n', Url: 'x' }, clones: [], skippedStores: [] };
    }
}

// ---------------------------------------------------------------------------
// Mock RepositoryManager
// ---------------------------------------------------------------------------

/**
 * Minimal implementation of the RepositoryManager interface used by the routes.
 * All methods are replaceable stubs.
 */
class MockRepositoryManager {
    private store: Repository[] = [];

    list(): Repository[] {
        return this.store;
    }

    getById(id: string): Repository | undefined {
        return this.store.find((r) => r.Id === id);
    }

    exists(id: string): boolean {
        return this.getById(id) !== undefined;
    }

    add(params: { url: string; name?: string; id?: string; description?: string }): Repository {
        const id = params.id ?? 'inferred-id';
        const name = params.name ?? id;

        const duplicate = this.store.find((r) => r.Id === id);
        if (duplicate) {
            throw new Error(`A repository with ID "${id}" already exists.`);
        }

        const duplicateUrl = this.store.find((r) => r.Url === params.url);
        if (duplicateUrl) {
            throw new Error(`A repository with URL "${params.url}" already exists (ID: "${duplicateUrl.Id}").`);
        }

        const repo: Repository = { Id: id, Name: name, Url: params.url };
        const trimmedDescription = params.description?.trim();
        if (trimmedDescription) {
            repo.Description = trimmedDescription;
        }
        this.store.push(repo);
        return repo;
    }

    update(id: string, params: { name: string; url?: string; description?: string }): Repository {
        const index = this.store.findIndex((r) => r.Id === id);
        if (index === -1) {
            throw new NotFoundError(`Cannot update: repository with ID "${id}" does not exist.`);
        }

        let updated: Repository = { ...this.store[index], Name: params.name };
        if (params.url !== undefined) {
            const duplicateUrl = this.store.find((r) => r.Id !== id && r.Url === params.url);
            if (duplicateUrl) {
                throw new Error(`A repository with URL "${params.url}" already exists (ID: "${duplicateUrl.Id}").`);
            }
            updated = { ...updated, Url: params.url };
        }

        if (params.description !== undefined) {
            const trimmedDescription = params.description.trim();
            if (trimmedDescription) {
                updated = { ...updated, Description: trimmedDescription };
            } else {
                const { Description: _removed, ...rest } = updated;
                updated = rest as Repository;
            }
        }

        this.store[index] = updated;
        return this.store[index];
    }

    remove(id: string): void {
        const index = this.store.findIndex((r) => r.Id === id);
        if (index === -1) {
            throw new NotFoundError(`Cannot remove: repository with ID "${id}" does not exist.`);
        }
        this.store.splice(index, 1);
    }

    updateCredential(id: string, credentialId: string | null): Repository {
        const index = this.store.findIndex((r) => r.Id === id);
        if (index === -1) {
            throw new NotFoundError(`Cannot update credential: repository with ID "${id}" does not exist.`);
        }
        const existing = this.store[index];
        if (credentialId === null) {
            const { CredentialId: _removed, ...rest } = existing;
            this.store[index] = rest as Repository;
        } else {
            this.store[index] = { ...existing, CredentialId: credentialId };
        }
        return this.store[index];
    }

    // Test helper: seed the store directly
    seed(repos: Repository[]): void {
        this.store = [...repos];
    }
}

// ---------------------------------------------------------------------------
// Minimal AppConfig factory for tests
// ---------------------------------------------------------------------------

function makeAppConfig(credentials: GitCredentialEntry[] = []): AppConfig {
    return {
        projectsFolder: '/tmp/projects',
        storageFolder: '/tmp/storage',
        cloneDepth: 50,
        serverPort: 4200,
        gitPollingIntervalSeconds: 30,
        notesCardHeight: 200,
        notesColumns: 3,
        gitCredentials: credentials,
    };
}


/**
 * Convenience: builds a fresh Router + MockManager pair with routes registered.
 * Accepts an optional `AppConfig` for tests that exercise credential routes.
 */
function buildSut(
    appConfig?: AppConfig,
    errorLogManager?: ErrorLogManager,
): {
    router: Router;
    manager: MockRepositoryManager;
    repositoryOrchestrator: MockRepositoryOrchestrator;
    artifacts: MockWorkspaceArtifacts;
    repoint: MockRemoteRepoint;
    switcher: MockCredentialSwitch;
} {
    const router = new Router();
    const manager = new MockRepositoryManager();
    const config = appConfig ?? makeAppConfig();
    const artifacts = new MockWorkspaceArtifacts();
    const repositoryOrchestrator = new MockRepositoryOrchestrator(manager);
    // Cast is safe: our mocks satisfy the same duck-type interfaces used by the routes.
    const repoint = new MockRemoteRepoint();
    const switcher = new MockCredentialSwitch();
    registerRepositoryRoutes(
        router, manager as never, config, artifacts as never, repositoryOrchestrator as never,
        repoint as never, switcher as never, errorLogManager,
    );
    return { router, manager, repositoryOrchestrator, artifacts, repoint, switcher };
}

// ---------------------------------------------------------------------------
// GET /api/repositories — list all
// ---------------------------------------------------------------------------

test('GET /api/repositories: returns 200 with an empty array when no repos exist', () => {
    const { router } = buildSut();
    const req = mockRequest('GET', '/api/repositories');
    const mock = mockResponse();

    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    assert.deepEqual(JSON.parse(mock.body), []);
});

test('GET /api/repositories: returns 200 with all seeded repositories', () => {
    const { router, manager } = buildSut();
    const repos: Repository[] = [
        { Id: 'repo-a', Name: 'Repo A', Url: 'https://github.com/org/repo-a.git' },
        { Id: 'repo-b', Name: 'Repo B', Url: 'https://github.com/org/repo-b.git' },
    ];
    manager.seed(repos);

    const req = mockRequest('GET', '/api/repositories');
    const mock = mockResponse();

    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    assert.deepEqual(JSON.parse(mock.body), repos);
});

// ---------------------------------------------------------------------------
// GET /api/repositories/:id — get one
// ---------------------------------------------------------------------------

test('GET /api/repositories/:id: returns 200 with the repository when found', () => {
    const { router, manager } = buildSut();
    const repo: Repository = { Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' };
    manager.seed([repo]);

    const req = mockRequest('GET', '/api/repositories/my-repo');
    const mock = mockResponse();

    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    assert.deepEqual(JSON.parse(mock.body), repo);
});

test('GET /api/repositories/:id: returns 404 with { error } when ID does not exist', () => {
    const { router } = buildSut();

    const req = mockRequest('GET', '/api/repositories/nonexistent');
    const mock = mockResponse();

    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 404);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string', 'body should have an error string');
});

// ---------------------------------------------------------------------------
// POST /api/repositories — create
// ---------------------------------------------------------------------------

test('POST /api/repositories: returns 201 with the created repository on valid input', async () => {
    const { router } = buildSut();

    const payload = { url: 'https://github.com/org/new-repo.git', name: 'New Repo', id: 'new-repo' };
    const req = mockRequest('POST', '/api/repositories', payload);
    const mock = mockResponse();

    router.handle(req, mock.res);

    // Wait for the async handler (parseJsonBody) to finish
    await new Promise<void>((resolve) => process.nextTick(resolve));
    // Give one extra tick for the handler to process after body resolves
    await new Promise<void>((resolve) => process.nextTick(resolve));

    assert.strictEqual(mock.statusCode, 201);
    const created = JSON.parse(mock.body) as Repository;
    assert.strictEqual(created.Id, 'new-repo');
    assert.strictEqual(created.Name, 'New Repo');
    assert.strictEqual(created.Url, 'https://github.com/org/new-repo.git');
});

test('POST /api/repositories: returns 400 when url field is missing', async () => {
    const { router } = buildSut();

    const payload = { name: 'No URL' };
    const req = mockRequest('POST', '/api/repositories', payload);
    const mock = mockResponse();

    router.handle(req, mock.res);

    await new Promise<void>((resolve) => process.nextTick(resolve));
    await new Promise<void>((resolve) => process.nextTick(resolve));

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
});

test('POST /api/repositories: returns 400 when url is an empty string', async () => {
    const { router } = buildSut();

    const payload = { url: '   ' };
    const req = mockRequest('POST', '/api/repositories', payload);
    const mock = mockResponse();

    router.handle(req, mock.res);

    await new Promise<void>((resolve) => process.nextTick(resolve));
    await new Promise<void>((resolve) => process.nextTick(resolve));

    assert.strictEqual(mock.statusCode, 400);
});

test('POST /api/repositories: returns 400 when body is a JSON array (not an object)', async () => {
    const { router } = buildSut();

    const req = mockRequest('POST', '/api/repositories', [1, 2, 3]);
    const mock = mockResponse();

    router.handle(req, mock.res);

    await new Promise<void>((resolve) => process.nextTick(resolve));
    await new Promise<void>((resolve) => process.nextTick(resolve));

    assert.strictEqual(mock.statusCode, 400);
});

test('POST /api/repositories: returns 400 when manager.add throws (duplicate ID)', async () => {
    const { router, manager } = buildSut();
    manager.seed([{ Id: 'existing', Name: 'Existing', Url: 'https://github.com/org/existing.git' }]);

    const payload = { url: 'https://github.com/org/another.git', id: 'existing' };
    const req = mockRequest('POST', '/api/repositories', payload);
    const mock = mockResponse();

    router.handle(req, mock.res);

    await new Promise<void>((resolve) => process.nextTick(resolve));
    await new Promise<void>((resolve) => process.nextTick(resolve));

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
});

test('POST /api/repositories: accepts an optional description and returns it on the created repository', async () => {
    const { router } = buildSut();

    const payload = { url: 'https://github.com/org/new-repo.git', id: 'new-repo', description: '  A short description.  ' };
    const req = mockRequest('POST', '/api/repositories', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 201);
    const created = JSON.parse(mock.body) as Repository;
    assert.strictEqual(created.Description, 'A short description.');
});

test('POST /api/repositories: returns 400 naming MAX_REPOSITORY_DESCRIPTION_LENGTH when description is not a string', async () => {
    const { router } = buildSut();

    const payload = { url: 'https://github.com/org/new-repo.git', description: 42 };
    const req = mockRequest('POST', '/api/repositories', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.match(parsed.error, /description/);
});

test('POST /api/repositories: returns 400 naming MAX_REPOSITORY_DESCRIPTION_LENGTH when description exceeds the maximum length', async () => {
    const { router } = buildSut();

    const payload = { url: 'https://github.com/org/new-repo.git', description: 'x'.repeat(501) };
    const req = mockRequest('POST', '/api/repositories', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.match(parsed.error, /MAX_REPOSITORY_DESCRIPTION_LENGTH|500/);
});

// ---------------------------------------------------------------------------
// PUT /api/repositories/:id — update
// ---------------------------------------------------------------------------

test('PUT /api/repositories/:id: returns 200 with the updated repository on valid input', async () => {
    const { router, manager } = buildSut();
    manager.seed([{ Id: 'my-repo', Name: 'Old Name', Url: 'https://github.com/org/my-repo.git' }]);

    const payload = { name: 'New Name' };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();

    router.handle(req, mock.res);

    await new Promise<void>((resolve) => process.nextTick(resolve));
    await new Promise<void>((resolve) => process.nextTick(resolve));

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.Name, 'New Name');
    assert.strictEqual(updated.Id, 'my-repo');
});

test('PUT /api/repositories/:id: regenerates artefacts for every referencing project on success', async () => {
    const { router, manager, artifacts } = buildSut();
    manager.seed([{ Id: 'my-repo', Name: 'Old Name', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo', { name: 'New Name' });
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    assert.deepEqual(
        artifacts.calls.map((c) => c.method),
        ['regenerateForRepository'],
    );
    assert.deepEqual(artifacts.calls[0].args, ['my-repo']);
});

test('PUT /api/repositories/:id: a throwing choke-point does not change the 200 response, but logs a warning', async () => {
    const errorLogManager = makeMockErrorLogManager();
    const { router, manager, artifacts } = buildSut(undefined, errorLogManager);
    manager.seed([{ Id: 'my-repo', Name: 'Old Name', Url: 'https://github.com/org/my-repo.git' }]);
    artifacts.shouldThrow = true;

    const req = mockRequest('PUT', '/api/repositories/my-repo', { name: 'New Name' });
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.Name, 'New Name');
    assert.strictEqual(errorLogManager.appendedEntries.length, 1);
    assert.strictEqual(errorLogManager.appendedEntries[0].Severity, 'warning');
    assert.strictEqual(errorLogManager.appendedEntries[0].Source, 'workspace-index');
});

test('PUT /api/repositories/:id: returns 404 when ID does not exist', async () => {
    const { router } = buildSut();

    const payload = { name: 'Ghost Name' };
    const req = mockRequest('PUT', '/api/repositories/ghost', payload);
    const mock = mockResponse();

    router.handle(req, mock.res);

    // The 404 is sent synchronously before body is read, so no extra ticks needed
    // but we still wait to be safe
    await new Promise<void>((resolve) => process.nextTick(resolve));

    assert.strictEqual(mock.statusCode, 404);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
});

test('PUT /api/repositories/:id: returns 400 when name field is missing', async () => {
    const { router, manager } = buildSut();
    manager.seed([{ Id: 'my-repo', Name: 'Current Name', Url: 'https://github.com/org/my-repo.git' }]);

    const payload = { unrelated: 'field' };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();

    router.handle(req, mock.res);

    await new Promise<void>((resolve) => process.nextTick(resolve));
    await new Promise<void>((resolve) => process.nextTick(resolve));

    assert.strictEqual(mock.statusCode, 400);
});

test('PUT /api/repositories/:id: returns 200 with both name and url persisted when url is provided', async () => {
    const { router, manager } = buildSut();
    manager.seed([{ Id: 'my-repo', Name: 'Old Name', Url: 'https://github.com/org/my-repo.git' }]);

    const payload = { name: 'New Name', url: 'https://gitlab.com/org/my-repo.git' };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.Name, 'New Name');
    assert.strictEqual(updated.Url, 'https://gitlab.com/org/my-repo.git');
});

test('PUT /api/repositories/:id: accepts an optional description and returns it on the updated repository', async () => {
    const { router, manager } = buildSut();
    manager.seed([{ Id: 'my-repo', Name: 'Old Name', Url: 'https://github.com/org/my-repo.git' }]);

    const payload = { name: 'New Name', description: '  Updated description.  ' };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.Description, 'Updated description.');
});

test('PUT /api/repositories/:id: returns 400 naming MAX_REPOSITORY_DESCRIPTION_LENGTH when description is not a string', async () => {
    const { router, manager } = buildSut();
    manager.seed([{ Id: 'my-repo', Name: 'Current Name', Url: 'https://github.com/org/my-repo.git' }]);

    const payload = { name: 'Current Name', description: { nested: true } };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.match(parsed.error, /description/);
});

test('PUT /api/repositories/:id: returns 400 naming MAX_REPOSITORY_DESCRIPTION_LENGTH when description exceeds the maximum length', async () => {
    const { router, manager } = buildSut();
    manager.seed([{ Id: 'my-repo', Name: 'Current Name', Url: 'https://github.com/org/my-repo.git' }]);

    const payload = { name: 'Current Name', description: 'x'.repeat(501) };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.match(parsed.error, /MAX_REPOSITORY_DESCRIPTION_LENGTH|500/);
});

test('PUT /api/repositories/:id: returns 400 when url field is an empty string', async () => {
    const { router, manager } = buildSut();
    manager.seed([{ Id: 'my-repo', Name: 'Current Name', Url: 'https://github.com/org/my-repo.git' }]);

    const payload = { name: 'Current Name', url: '   ' };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 400);
});

test('PUT /api/repositories/:id: returns 400 with the manager\'s error message when url duplicates another repository\'s URL', async () => {
    const { router, manager } = buildSut();
    manager.seed([
        { Id: 'repo-a', Name: 'Repo A', Url: 'https://github.com/org/repo-a.git' },
        { Id: 'repo-b', Name: 'Repo B', Url: 'https://github.com/org/repo-b.git' },
    ]);

    const payload = { name: 'Repo B', url: 'https://github.com/org/repo-a.git' };
    const req = mockRequest('PUT', '/api/repositories/repo-b', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.match(parsed.error, /already exists/);
});

test('PUT /api/repositories/:id: clears CredentialId and appends a clear-credential audit entry when a url edit changes the host', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'GitHub Personal',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const errorLogManager = makeMockErrorLogManager();
    const { router, manager } = buildSut(makeAppConfig([credential]), errorLogManager);
    manager.seed([{
        Id: 'my-repo',
        Name: 'My Repo',
        Url: 'https://github.com/org/my-repo.git',
        CredentialId: 'cred-1',
    }]);

    const payload = { name: 'My Repo', url: 'https://gitlab.com/org/my-repo.git' };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.CredentialId, undefined);

    assert.strictEqual(errorLogManager.appendedEntries.length, 1);
    const entry = errorLogManager.appendedEntries[0];
    assert.strictEqual(entry.Source, 'credential-audit');
    assert.strictEqual(entry.Severity, 'audit');
    assert.strictEqual(entry.Operation, 'clear-credential');
});

test('PUT /api/repositories/:id: leaves CredentialId untouched when a url edit keeps the same host', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'GitHub Personal',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const errorLogManager = makeMockErrorLogManager();
    const { router, manager } = buildSut(makeAppConfig([credential]), errorLogManager);
    manager.seed([{
        Id: 'my-repo',
        Name: 'My Repo',
        Url: 'https://github.com/org/my-repo.git',
        CredentialId: 'cred-1',
    }]);

    const payload = { name: 'My Repo', url: 'https://github.com/org/my-repo-renamed.git' };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.CredentialId, 'cred-1');
    assert.strictEqual(errorLogManager.appendedEntries.length, 0);
});

test('PUT /api/repositories/:id: clears a token CredentialId when a url edit resolves to an SSH URL (transport change)', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'GitHub Personal',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const errorLogManager = makeMockErrorLogManager();
    const { router, manager } = buildSut(makeAppConfig([credential]), errorLogManager);
    manager.seed([{
        Id: 'my-repo',
        Name: 'My Repo',
        Url: 'https://github.com/org/my-repo.git',
        CredentialId: 'cred-1',
    }]);

    const payload = { name: 'My Repo', url: 'git@github.com:org/my-repo.git' };
    const req = mockRequest('PUT', '/api/repositories/my-repo', payload);
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.CredentialId, undefined);
    assert.strictEqual(errorLogManager.appendedEntries.length, 1);
    assert.strictEqual(errorLogManager.appendedEntries[0].Operation, 'clear-credential');
});

// ---------------------------------------------------------------------------
// DELETE /api/repositories/:id — delete
// ---------------------------------------------------------------------------

test('DELETE /api/repositories/:id: returns 204 when the repository is deleted successfully', () => {
    const { router, manager } = buildSut();
    manager.seed([{ Id: 'repo-to-delete', Name: 'To Delete', Url: 'https://github.com/org/del.git' }]);

    const req = mockRequest('DELETE', '/api/repositories/repo-to-delete');
    const mock = mockResponse();

    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 204);
});

test('DELETE /api/repositories/:id: returns 404 when ID does not exist', () => {
    const { router } = buildSut();

    const req = mockRequest('DELETE', '/api/repositories/does-not-exist');
    const mock = mockResponse();

    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 404);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
});

test('DELETE /api/repositories/:id: the deleted repository is no longer listed', () => {
    const { router, manager } = buildSut();
    manager.seed([
        { Id: 'keep', Name: 'Keep', Url: 'https://github.com/org/keep.git' },
        { Id: 'remove-me', Name: 'Remove Me', Url: 'https://github.com/org/remove.git' },
    ]);

    const req = mockRequest('DELETE', '/api/repositories/remove-me');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 204);
    assert.deepEqual(manager.list().map((r) => r.Id), ['keep']);
});

test('DELETE /api/repositories/:id: routes through repositoryOrchestrator.deleteRepositoryGlobally() rather than manager.remove() directly', () => {
    const { router, manager, repositoryOrchestrator } = buildSut();
    manager.seed([{ Id: 'repo-to-delete', Name: 'To Delete', Url: 'https://github.com/org/del.git' }]);

    const req = mockRequest('DELETE', '/api/repositories/repo-to-delete');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 204);
    assert.deepEqual(repositoryOrchestrator.calls, ['repo-to-delete']);
});

test('DELETE /api/repositories/:id: does not call the orchestrator when the ID does not exist (404 short-circuits first)', () => {
    const { router, repositoryOrchestrator } = buildSut();

    const req = mockRequest('DELETE', '/api/repositories/does-not-exist');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 404);
    assert.deepEqual(repositoryOrchestrator.calls, []);
});

test('DELETE /api/repositories/:id: returns 500 when the orchestrator throws', () => {
    const { router, manager, repositoryOrchestrator } = buildSut();
    manager.seed([{ Id: 'repo-a', Name: 'Repo A', Url: 'https://github.com/org/a.git' }]);
    repositoryOrchestrator.shouldThrow = true;

    const req = mockRequest('DELETE', '/api/repositories/repo-a');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 500);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
});

// ---------------------------------------------------------------------------
// PUT /api/repositories/:id/credential — set or clear credential
// ---------------------------------------------------------------------------

test('PUT /api/repositories/:id/credential: sets CredentialId when credentialId is valid', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'GitHub Personal',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const { router, manager } = buildSut(makeAppConfig([credential]));
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: 'cred-1' });
    const mock = mockResponse();
    router.handle(req, mock.res);

    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.CredentialId, 'cred-1');
    assert.strictEqual(updated.Id, 'my-repo');
});

test('PUT /api/repositories/:id/credential: clears CredentialId when credentialId is null', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'GitHub Personal',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const { router, manager } = buildSut(makeAppConfig([credential]));
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git', CredentialId: 'cred-1' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: null });
    const mock = mockResponse();
    router.handle(req, mock.res);

    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.CredentialId, undefined);
    assert.strictEqual(updated.Id, 'my-repo');
});

test('PUT /api/repositories/:id/credential: returns 400 when credentialId does not reference an existing credential', async () => {
    const { router, manager } = buildSut(makeAppConfig([]));
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: 'nonexistent-cred' });
    const mock = mockResponse();
    router.handle(req, mock.res);

    await flushAsync();

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
    assert.ok(parsed.error.includes('nonexistent-cred'));
});

test('PUT /api/repositories/:id/credential: returns 404 when repository does not exist', async () => {
    const { router } = buildSut(makeAppConfig([]));

    const req = mockRequest('PUT', '/api/repositories/ghost/credential', { credentialId: null });
    const mock = mockResponse();
    router.handle(req, mock.res);

    await flushAsync();

    assert.strictEqual(mock.statusCode, 404);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
});

test('PUT /api/repositories/:id/credential: returns 400 when credentialId is not a string or null', async () => {
    const { router, manager } = buildSut(makeAppConfig([]));
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: 42 });
    const mock = mockResponse();
    router.handle(req, mock.res);

    await flushAsync();

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
});

// ---------------------------------------------------------------------------
// PUT /api/repositories/:id/credential — host/credential coherence guard (WP-008)
// ---------------------------------------------------------------------------

test('PUT /api/repositories/:id/credential: returns 400 when credential host does not match repository URL hostname', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'gitlab-cred',
        label: 'GitLab',
        host: 'gitlab.com',
        token: 'glpat_secret',
    };
    const { router, manager } = buildSut(makeAppConfig([credential]));
    // Repo is on github.com but credential is for gitlab.com.
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: 'gitlab-cred' });
    const mock = mockResponse();
    router.handle(req, mock.res);

    await flushAsync();

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
    assert.ok(parsed.error.includes('gitlab.com'), 'error must include credential host');
    assert.ok(parsed.error.includes('github.com'), 'error must include repository host');
});

test('PUT /api/repositories/:id/credential: returns 200 when credential host matches repository URL hostname', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'github-cred',
        label: 'GitHub',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const { router, manager } = buildSut(makeAppConfig([credential]));
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: 'github-cred' });
    const mock = mockResponse();
    router.handle(req, mock.res);

    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.CredentialId, 'github-cred');
});

test('PUT /api/repositories/:id/credential: clearing (credentialId: null) skips host-coherence check', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'gitlab-cred',
        label: 'GitLab',
        host: 'gitlab.com',
        token: 'glpat_secret',
    };
    const { router, manager } = buildSut(makeAppConfig([credential]));
    // Repo has a mismatched credential already; clearing should always be allowed.
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git', CredentialId: 'gitlab-cred' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: null });
    const mock = mockResponse();
    router.handle(req, mock.res);

    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.CredentialId, undefined);
});

test('PUT /api/repositories/:id/credential: returns 200 when credential host matches the repository host only case-insensitively', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'github-cred',
        label: 'GitHub',
        host: 'GitHub.COM',
        token: 'ghp_secret',
    };
    const { router, manager } = buildSut(makeAppConfig([credential]));
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: 'github-cred' });
    const mock = mockResponse();
    router.handle(req, mock.res);

    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    const updated = JSON.parse(mock.body) as Repository;
    assert.strictEqual(updated.CredentialId, 'github-cred');
});

// ---------------------------------------------------------------------------
// GET /api/repositories/:id/credential-options — list matching credentials
// ---------------------------------------------------------------------------

test('GET /api/repositories/:id/credential-options: returns only credentials matching the repository host, with tokens masked', () => {
    const githubCred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-github',
        label: 'GitHub',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const gitlabCred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-gitlab',
        label: 'GitLab',
        host: 'gitlab.com',
        token: 'glpat_secret',
    };
    const { router, manager } = buildSut(makeAppConfig([githubCred, gitlabCred]));
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('GET', '/api/repositories/my-repo/credential-options');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.credentials.length, 1);
    assert.strictEqual(body.credentials[0].id, 'cred-github');
    assert.strictEqual((body.credentials[0] as TokenCredentialEntry).token, '***', 'token must be masked');
});

test('GET /api/repositories/:id/credential-options: includes autoSelected when exactly one credential matches the host', () => {
    const cred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'My Cred',
        host: 'github.com',
        token: 'secret',
    };
    const { router, manager } = buildSut(makeAppConfig([cred]));
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('GET', '/api/repositories/my-repo/credential-options');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.autoSelected, 'cred-1');
});

test('GET /api/repositories/:id/credential-options: omits autoSelected when zero credentials match the host', () => {
    const cred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-gitlab',
        label: 'GitLab',
        host: 'gitlab.com',
        token: 'secret',
    };
    const { router, manager } = buildSut(makeAppConfig([cred]));
    // Repo is on github.com — no matching credential
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('GET', '/api/repositories/my-repo/credential-options');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.credentials.length, 0);
    assert.strictEqual(body.autoSelected, undefined);
});

test('GET /api/repositories/:id/credential-options: omits autoSelected when multiple credentials match the host', () => {
    const cred1: GitCredentialEntry = { kind: 'token', id: 'cred-a', label: 'Account A', host: 'github.com', token: 'secret-a' };
    const cred2: GitCredentialEntry = { kind: 'token', id: 'cred-b', label: 'Account B', host: 'github.com', token: 'secret-b' };
    const { router, manager } = buildSut(makeAppConfig([cred1, cred2]));
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('GET', '/api/repositories/my-repo/credential-options');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.credentials.length, 2);
    assert.strictEqual(body.autoSelected, undefined, 'autoSelected must be absent when multiple credentials match');
});

test('GET /api/repositories/:id/credential-options: returns 404 when repository does not exist', () => {
    const { router } = buildSut(makeAppConfig([]));

    const req = mockRequest('GET', '/api/repositories/ghost/credential-options');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 404);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
});

// ---------------------------------------------------------------------------
// GET /api/repositories/credential-options?url= — list matching credentials for
// an arbitrary URL, without requiring an existing repository record (WP-002)
// ---------------------------------------------------------------------------

test('GET /api/repositories/credential-options: returns only credentials matching the URL host, with tokens masked', () => {
    const githubCred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-github',
        label: 'GitHub',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const gitlabCred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-gitlab',
        label: 'GitLab',
        host: 'gitlab.com',
        token: 'glpat_secret',
    };
    const { router } = buildSut(makeAppConfig([githubCred, gitlabCred]));

    const req = mockRequest('GET', '/api/repositories/credential-options?url=' + encodeURIComponent('https://github.com/org/my-repo.git'));
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.credentials.length, 1);
    assert.strictEqual(body.credentials[0].id, 'cred-github');
    assert.strictEqual((body.credentials[0] as TokenCredentialEntry).token, '***', 'token must be masked');
});

test('GET /api/repositories/credential-options: matches the URL host case-insensitively against a stored credential host', () => {
    const cred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-github',
        label: 'GitHub',
        host: 'GitHub.COM',
        token: 'ghp_secret',
    };
    const { router } = buildSut(makeAppConfig([cred]));

    const req = mockRequest('GET', '/api/repositories/credential-options?url=' + encodeURIComponent('https://github.com/org/my-repo.git'));
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.credentials.length, 1);
    assert.strictEqual(body.autoSelected, 'cred-github');
});

test('GET /api/repositories/credential-options: includes autoSelected when exactly one credential matches the host', () => {
    const cred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'My Cred',
        host: 'github.com',
        token: 'secret',
    };
    const { router } = buildSut(makeAppConfig([cred]));

    const req = mockRequest('GET', '/api/repositories/credential-options?url=' + encodeURIComponent('https://github.com/org/my-repo.git'));
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.autoSelected, 'cred-1');
});

test('GET /api/repositories/credential-options: omits autoSelected when zero credentials match the host', () => {
    const cred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-gitlab',
        label: 'GitLab',
        host: 'gitlab.com',
        token: 'secret',
    };
    const { router } = buildSut(makeAppConfig([cred]));

    const req = mockRequest('GET', '/api/repositories/credential-options?url=' + encodeURIComponent('https://github.com/org/my-repo.git'));
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.credentials.length, 0);
    assert.strictEqual(body.autoSelected, undefined);
});

test('GET /api/repositories/credential-options: omits autoSelected when multiple credentials match the host', () => {
    const cred1: GitCredentialEntry = { kind: 'token', id: 'cred-a', label: 'Account A', host: 'github.com', token: 'secret-a' };
    const cred2: GitCredentialEntry = { kind: 'token', id: 'cred-b', label: 'Account B', host: 'github.com', token: 'secret-b' };
    const { router } = buildSut(makeAppConfig([cred1, cred2]));

    const req = mockRequest('GET', '/api/repositories/credential-options?url=' + encodeURIComponent('https://github.com/org/my-repo.git'));
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.credentials.length, 2);
    assert.strictEqual(body.autoSelected, undefined, 'autoSelected must be absent when multiple credentials match');
});

test('GET /api/repositories/credential-options: returns 400 when url query parameter is missing', () => {
    const { router } = buildSut(makeAppConfig([]));

    const req = mockRequest('GET', '/api/repositories/credential-options');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 400);
    const parsed = JSON.parse(mock.body) as { error: string };
    assert.ok(typeof parsed.error === 'string');
});

test('GET /api/repositories/credential-options: returns 400 when url query parameter is an empty string', () => {
    const { router } = buildSut(makeAppConfig([]));

    const req = mockRequest('GET', '/api/repositories/credential-options?url=%20%20');
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 400);
});

test('GET /api/repositories/credential-options: does not require an existing repository record (no 404 for an unregistered URL)', () => {
    const cred: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'My Cred',
        host: 'github.com',
        token: 'secret',
    };
    const { router } = buildSut(makeAppConfig([cred]));

    // No repository is seeded — the URL does not belong to any existing record.
    const req = mockRequest('GET', '/api/repositories/credential-options?url=' + encodeURIComponent('https://github.com/org/brand-new-repo.git'));
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    assert.strictEqual(body.autoSelected, 'cred-1');
});

test('GET /api/repositories/credential-options: is not shadowed by GET /api/repositories/:id (registration-order regression)', () => {
    const { router, manager } = buildSut(makeAppConfig([]));
    // Seed a repository whose ID happens to equal the static route's last segment,
    // to prove the static route is matched first rather than falling through to /:id.
    manager.seed([{ Id: 'credential-options', Name: 'Decoy', Url: 'https://example.com/decoy.git' }]);

    const req = mockRequest('GET', '/api/repositories/credential-options?url=' + encodeURIComponent('https://github.com/org/repo.git'));
    const mock = mockResponse();
    router.handle(req, mock.res);

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { credentials: GitCredentialEntry[]; autoSelected?: string };
    // The by-ID handler would have returned the seeded "Decoy" repository object,
    // not a { credentials, autoSelected? } shape.
    assert.ok(Array.isArray(body.credentials), 'response must be the credential-options shape, not a Repository');
});

// ---------------------------------------------------------------------------
// Audit logging — credential assign / clear operations
// ---------------------------------------------------------------------------

test('PUT /api/repositories/:id/credential: audit log entry produced with Source credential-audit and operation assign-credential', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'GitHub Personal',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const errorLogManager = makeMockErrorLogManager();
    const { router, manager } = buildSut(makeAppConfig([credential]), errorLogManager);
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: 'cred-1' });
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    assert.strictEqual(errorLogManager.appendedEntries.length, 1);
    const entry = errorLogManager.appendedEntries[0];
    assert.strictEqual(entry.Source, 'credential-audit');
    assert.strictEqual(entry.Severity, 'audit');
    assert.strictEqual(entry.Operation, 'assign-credential');
});

test('PUT /api/repositories/:id/credential: audit log entry produced with operation clear-credential when credentialId is null', async () => {
    const credential: GitCredentialEntry = {
        kind: 'token',
        id: 'cred-1',
        label: 'GitHub Personal',
        host: 'github.com',
        token: 'ghp_secret',
    };
    const errorLogManager = makeMockErrorLogManager();
    const { router, manager } = buildSut(makeAppConfig([credential]), errorLogManager);
    manager.seed([{ Id: 'my-repo', Name: 'My Repo', Url: 'https://github.com/org/my-repo.git', CredentialId: 'cred-1' }]);

    const req = mockRequest('PUT', '/api/repositories/my-repo/credential', { credentialId: null });
    const mock = mockResponse();
    router.handle(req, mock.res);
    await flushAsync();

    assert.strictEqual(mock.statusCode, 200);
    assert.strictEqual(errorLogManager.appendedEntries.length, 1);
    const entry = errorLogManager.appendedEntries[0];
    assert.strictEqual(entry.Source, 'credential-audit');
    assert.strictEqual(entry.Severity, 'audit');
    assert.strictEqual(entry.Operation, 'clear-credential');
});

// ---------------------------------------------------------------------------
// Store errors (WP-018)
// ---------------------------------------------------------------------------

test('DELETE /api/repositories/:id: StoreReadOnlyError from the cascade -> 409, generic error -> 500', () => {
    const cases = [[new StoreReadOnlyError('Store is read-only.'), 409], [new Error('/secret/path'), 500]] as const;
    for (const [err, status] of cases) {
        const { router, manager, repositoryOrchestrator } = buildSut();
        manager.seed([{ Id: 'repo-a', Name: 'A', Url: 'https://example.com/a.git' }]);
        const id = 'repo-a';
        repositoryOrchestrator.deleteRepositoryGlobally = () => { throw err; };
        const mock = mockResponse();
        router.handle(mockRequest('DELETE', `/api/repositories/${id}`), mock.res);
        assert.strictEqual(mock.statusCode, status);
        if (status === 409) assert.equal(JSON.parse(mock.body).error, 'Store is read-only.');
        else assert.equal(JSON.parse(mock.body).error, 'Internal server error.');
    }
});

// ---------------------------------------------------------------------------
// Transport-aware coherence, auto-clear and credential-options
// ---------------------------------------------------------------------------

const GH_TOKEN: GitCredentialEntry = { kind: 'token', id: 'gh-token', label: 'GH', host: 'github.com', token: 'ghp_secret' };
const GL_SSH: GitCredentialEntry = { kind: 'ssh', id: 'gl-ssh', label: 'GL', host: 'gitlab.corp' };
const GL_TOKEN: GitCredentialEntry = { kind: 'token', id: 'gl-token', label: 'GLT', host: 'gitlab.corp', token: 'glpat_secret' };

async function send(router: Router, method: string, url: string, body?: unknown): Promise<MockResponse> {
    const mock = mockResponse();
    router.handle(mockRequest(method, url, body), mock.res);
    await flushAsync();
    // Handlers that spawn git answer after real I/O: wait (bounded) for the response.
    for (let i = 0; i < 300 && !(mock.res as { writableEnded: boolean }).writableEnded; i++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    return mock;
}

test('PUT /:id/credential: rejects a token credential for an SSH URL (transport mismatch)', async () => {
    const { router, manager } = buildSut(makeAppConfig([GL_TOKEN, GL_SSH]));
    manager.seed([{ Id: 'r', Name: 'R', Url: 'git@gitlab.corp:org/r.git' }]);

    const mock = await send(router, 'PUT', '/api/repositories/r/credential', { credentialId: 'gl-token' });

    assert.strictEqual(mock.statusCode, 400);
    assert.strictEqual(manager.getById('r')?.CredentialId, undefined);
});

test('PUT /:id/credential: rejects an ssh credential for an HTTPS URL, accepts it for an SSH URL', async () => {
    const { router, manager } = buildSut(makeAppConfig([GL_SSH]));
    manager.seed([
        { Id: 'h', Name: 'H', Url: 'https://gitlab.corp/org/h.git' },
        { Id: 's', Name: 'S', Url: 'ssh://git@gitlab.corp/org/s.git' },
    ]);

    assert.strictEqual((await send(router, 'PUT', '/api/repositories/h/credential', { credentialId: 'gl-ssh' })).statusCode, 400);
    const ok = await send(router, 'PUT', '/api/repositories/s/credential', { credentialId: 'gl-ssh' });
    assert.strictEqual(ok.statusCode, 200);
    assert.strictEqual(manager.getById('s')?.CredentialId, 'gl-ssh');
});

test('PUT /:id: an edit to an SSH URL clears a pinned token credential with an audit entry', async () => {
    const log = makeMockErrorLogManager();
    const { router, manager } = buildSut(makeAppConfig([GL_TOKEN]), log);
    manager.seed([{ Id: 'r', Name: 'R', Url: 'https://gitlab.corp/org/r.git', CredentialId: 'gl-token' }]);

    const mock = await send(router, 'PUT', '/api/repositories/r', { name: 'R', url: 'git@gitlab.corp:org/r.git' });

    assert.strictEqual(mock.statusCode, 200);
    assert.strictEqual((JSON.parse(mock.body) as Repository).CredentialId, undefined);
    assert.ok(log.appendedEntries.some((e) => e.Severity === 'audit' && e.Operation === 'clear-credential'));
});

test('PUT /:id: an edit to an HTTPS URL clears a pinned ssh credential with an audit entry', async () => {
    const log = makeMockErrorLogManager();
    const { router, manager } = buildSut(makeAppConfig([GL_SSH]), log);
    manager.seed([{ Id: 'r', Name: 'R', Url: 'git@gitlab.corp:org/r.git', CredentialId: 'gl-ssh' }]);

    const mock = await send(router, 'PUT', '/api/repositories/r', { name: 'R', url: 'https://gitlab.corp/org/r.git' });

    assert.strictEqual((JSON.parse(mock.body) as Repository).CredentialId, undefined);
    assert.ok(log.appendedEntries.some((e) => e.Operation === 'clear-credential'));
});

test('PUT /:id: a URL edit that keeps host and transport keeps the credential', async () => {
    const { router, manager } = buildSut(makeAppConfig([GL_SSH]));
    manager.seed([{ Id: 'r', Name: 'R', Url: 'git@gitlab.corp:org/r.git', CredentialId: 'gl-ssh' }]);

    const mock = await send(router, 'PUT', '/api/repositories/r', { name: 'R', url: 'git@gitlab.corp:org/other.git' });

    assert.strictEqual((JSON.parse(mock.body) as Repository).CredentialId, 'gl-ssh');
});

test('credential-options (both endpoints): filter by host plus transport and include kind', async () => {
    const { router, manager } = buildSut(makeAppConfig([GL_TOKEN, GL_SSH, GH_TOKEN]));
    manager.seed([{ Id: 'r', Name: 'R', Url: 'git@gitlab.corp:org/r.git' }]);

    const byId = JSON.parse((await send(router, 'GET', '/api/repositories/r/credential-options')).body) as {
        credentials: Array<Record<string, unknown>>; autoSelected?: string;
    };
    assert.deepEqual(byId.credentials.map((c) => [c['id'], c['kind']]), [['gl-ssh', 'ssh']]);
    assert.strictEqual(byId.autoSelected, 'gl-ssh');
    assert.ok(!('token' in byId.credentials[0]), 'ssh entries carry no token field');

    const byUrl = JSON.parse((await send(router, 'GET', '/api/repositories/credential-options?url=' + encodeURIComponent('https://gitlab.corp/o/r.git'))).body) as {
        credentials: Array<Record<string, unknown>>;
    };
    assert.deepEqual(byUrl.credentials.map((c) => [c['id'], c['kind'], c['token']]), [['gl-token', 'token', '***']]);
});

// ---------------------------------------------------------------------------
// GET /:id/remotes, POST /:id/repoint
// ---------------------------------------------------------------------------

test('GET /:id/remotes: returns { clones, skippedStores }; 404 for an unknown repository', async () => {
    const { router, manager, repoint } = buildSut();
    manager.seed([{ Id: 'r', Name: 'R', Url: 'https://github.com/o/r.git' }]);

    const ok = await send(router, 'GET', '/api/repositories/r/remotes');
    assert.strictEqual(ok.statusCode, 200);
    const body = JSON.parse(ok.body) as { clones: unknown[]; skippedStores: string[] };
    assert.strictEqual(body.clones.length, 1);
    assert.deepEqual(body.skippedStores, ['s1']);
    assert.strictEqual(repoint.calls[0].method, 'listClones');

    assert.strictEqual((await send(router, 'GET', '/api/repositories/ghost/remotes')).statusCode, 404);
});

test('POST /:id/repoint: with target re-points one clone, without re-points all (verify forwarded)', async () => {
    const { router, manager, repoint } = buildSut();
    manager.seed([{ Id: 'r', Name: 'R', Url: 'https://github.com/o/r.git' }]);

    const one = await send(router, 'POST', '/api/repositories/r/repoint', { target: { kind: 'workspace', projectId: 'p', workspaceId: 'w' } });
    assert.strictEqual(one.statusCode, 200);
    assert.strictEqual((JSON.parse(one.body) as { outcome: string }).outcome, 'updated');
    assert.deepEqual(repoint.calls[0], { method: 'repointClone', args: ['r', { kind: 'workspace', projectId: 'p', workspaceId: 'w' }] });

    const all = await send(router, 'POST', '/api/repositories/r/repoint', { verify: true });
    assert.strictEqual(all.statusCode, 200);
    assert.ok(Array.isArray((JSON.parse(all.body) as { clones: unknown[] }).clones));
    assert.deepEqual(repoint.calls[1], { method: 'repointRepository', args: ['r', { verify: true }] });
});

test('POST /:id/repoint: 400 for an invalid target or verify; 404 unknown repo; error mapping', async () => {
    const { router, manager, repoint } = buildSut();
    manager.seed([{ Id: 'r', Name: 'R', Url: 'https://github.com/o/r.git' }]);

    assert.strictEqual((await send(router, 'POST', '/api/repositories/r/repoint', { target: { kind: 'bogus' } })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', '/api/repositories/r/repoint', { verify: 'yes' })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', '/api/repositories/ghost/repoint', {})).statusCode, 404);

    repoint.error = new NotFoundError('no such clone');
    assert.strictEqual((await send(router, 'POST', '/api/repositories/r/repoint', { target: { kind: 'main' } })).statusCode, 404);
    repoint.error = new RemoteOperationError('no credential');
    assert.strictEqual((await send(router, 'POST', '/api/repositories/r/repoint', {})).statusCode, 502);
});

// ---------------------------------------------------------------------------
// POST /:id/switch-credential
// ---------------------------------------------------------------------------

test('POST /:id/switch-credential: returns { repository, clones, skippedStores } from one orchestrator call', async () => {
    const { router, manager, switcher } = buildSut(makeAppConfig([GL_SSH]));
    manager.seed([{ Id: 'r', Name: 'R', Url: 'https://github.com/o/r.git' }]);

    const mock = await send(router, 'POST', '/api/repositories/r/switch-credential', { credentialId: 'gl-ssh', url: 'git@gitlab.corp:o/r.git' });

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ['clones', 'repository', 'skippedStores']);
    assert.deepEqual(switcher.calls, [{ id: 'r', target: { url: 'git@gitlab.corp:o/r.git', credentialId: 'gl-ssh' } }]);
});

test('POST /:id/switch-credential: validation failures are 400 and unknown repository is 404', async () => {
    const { router, manager, switcher } = buildSut(makeAppConfig([GL_SSH]));
    manager.seed([{ Id: 'r', Name: 'R', Url: 'https://github.com/o/r.git' }]);

    assert.strictEqual((await send(router, 'POST', '/api/repositories/r/switch-credential', { url: 'x' })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', '/api/repositories/r/switch-credential', { credentialId: 'gl-ssh' })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', '/api/repositories/r/switch-credential', { credentialId: 'nope', url: 'git@gitlab.corp:o/r.git' })).statusCode, 400);
    assert.strictEqual(switcher.calls.length, 0, 'orchestrator must not be reached for invalid input');

    switcher.error = new Error('Credential "gl-ssh" does not fit the URL: ...');
    const mismatch = await send(router, 'POST', '/api/repositories/r/switch-credential', { credentialId: 'gl-ssh', url: 'https://gitlab.corp/o/r.git' });
    assert.strictEqual(mismatch.statusCode, 400);

    assert.strictEqual((await send(router, 'POST', '/api/repositories/ghost/switch-credential', { credentialId: 'gl-ssh', url: 'x' })).statusCode, 404);
});

// ---------------------------------------------------------------------------
// POST /credential-switch/preview
// ---------------------------------------------------------------------------

test('POST /credential-switch/preview: returns { rows } from planCredentialSwitch()', async () => {
    const { router, manager } = buildSut(makeAppConfig([GL_SSH]));
    manager.seed([{ Id: 'r', Name: 'R', Url: 'https://gitlab.corp/org/r.git' }]);

    const mock = await send(router, 'POST', '/api/repositories/credential-switch/preview', { repositoryIds: ['r'], credentialId: 'gl-ssh' });

    assert.strictEqual(mock.statusCode, 200);
    const body = JSON.parse(mock.body) as { rows: Array<{ repositoryId: string; status: string; proposedUrl: string }> };
    assert.strictEqual(body.rows.length, 1);
    assert.strictEqual(body.rows[0].repositoryId, 'r');
    assert.strictEqual(body.rows[0].status, 'ready');
    assert.ok(body.rows[0].proposedUrl.startsWith('git@gitlab.corp:') || body.rows[0].proposedUrl.startsWith('ssh://'));
});

test('POST /credential-switch/preview: 400 for bad input or unknown credential, 404 for an unknown repository', async () => {
    const { router, manager } = buildSut(makeAppConfig([GL_SSH]));
    manager.seed([{ Id: 'r', Name: 'R', Url: 'https://gitlab.corp/org/r.git' }]);
    const url = '/api/repositories/credential-switch/preview';

    assert.strictEqual((await send(router, 'POST', url, { credentialId: 'gl-ssh' })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', url, { repositoryIds: ['r'] })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', url, { repositoryIds: ['r'], credentialId: 'nope' })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', url, { repositoryIds: ['ghost'], credentialId: 'gl-ssh' })).statusCode, 404);
});

// ---------------------------------------------------------------------------
// POST /connection-test
// ---------------------------------------------------------------------------

/** Runs `fn` with a configurable fake `git` first on PATH. */
async function withFakeGitCommands(commands: Record<string, FakeGitCommand>, fn: () => Promise<void>): Promise<void> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-conn-test-'));
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    setupConfigurableFakeGit(dir, { commands });
    const origPath = process.env.PATH ?? '';
    process.env.PATH = `${dir}:${origPath}`;
    try {
        await fn();
    } finally {
        process.env.PATH = origPath;
    }
}

test('POST /connection-test: a failing probe is categorised, with a hint and a credential-stripped message', async () => {
    await withFakeGitCommands(
        { 'ls-remote': { exitCode: 128, stderr: "fatal: unable to access 'https://ghp_secret@github.com/o/r.git/': The requested URL returned error: 403" } },
        async () => {
            const { router } = buildSut(makeAppConfig([GH_TOKEN]));
            const mock = await send(router, 'POST', '/api/repositories/connection-test', { url: 'https://github.com/o/r.git', credentialId: 'gh-token' });

            assert.strictEqual(mock.statusCode, 200);
            const body = JSON.parse(mock.body) as { ok: boolean; category: string; hint: string; message: string };
            assert.strictEqual(body.ok, false);
            assert.strictEqual(body.category, 'permission-denied');
            assert.ok(body.hint.length > 0);
            assert.ok(!mock.body.includes('ghp_secret'), 'token must never appear in the response');
        },
    );
});

test('POST /connection-test: { repositoryId } for a file:// bare repository returns { ok: true }', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-conn-bare-'));
    process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
    const src = path.join(tmp, 'src');
    fs.mkdirSync(src);
    execSync('git init -b main && git config user.email t@t.local && git config user.name T && git commit --allow-empty -m init', { cwd: src, stdio: 'ignore' });
    const bare = path.join(tmp, 'bare.git');
    execSync(`git clone --bare "${src}" "${bare}"`, { stdio: 'ignore' });

    const { router, manager } = buildSut();
    manager.seed([{ Id: 'local', Name: 'Local', Url: `file://${bare}` }]);

    const mock = await send(router, 'POST', '/api/repositories/connection-test', { repositoryId: 'local' });
    assert.strictEqual(mock.statusCode, 200);
    assert.strictEqual((JSON.parse(mock.body) as { ok: boolean }).ok, true);
});

test('POST /connection-test: disallowed URL, embedded credentials and bad input are 400; unknown repository is 404', async () => {
    const { router } = buildSut(makeAppConfig([GH_TOKEN]));
    const url = '/api/repositories/connection-test';

    assert.strictEqual((await send(router, 'POST', url, { url: 'ext::sh -c touch% /tmp/pwned' })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', url, { url: 'https://tok@github.com/o/r.git' })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', url, {})).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', url, { url: 'https://github.com/o/r.git', credentialId: 'nope' })).statusCode, 400);
    assert.strictEqual((await send(router, 'POST', url, { repositoryId: 'ghost' })).statusCode, 404);
});

test('POST /connection-test: probe timeout constant is 20 seconds', () => {
    assert.strictEqual(CONNECTION_TEST_TIMEOUT_MS, 20_000);
});

test('POST /connection-test: a credential that does not fit the URL yields ok:false without probing', async () => {
    await withFakeGitCommands({ 'ls-remote': {} }, async () => {
        const { router } = buildSut(makeAppConfig([GL_SSH]));
        const mock = await send(router, 'POST', '/api/repositories/connection-test', { url: 'https://gitlab.corp/o/r.git', credentialId: 'gl-ssh' });
        assert.strictEqual(mock.statusCode, 200);
        assert.strictEqual((JSON.parse(mock.body) as { ok: boolean }).ok, false);
    });
});

// ---------------------------------------------------------------------------
// Static POST route registration order
// ---------------------------------------------------------------------------

test('POST static routes are not shadowed by :id routes (decoy repository IDs)', async () => {
    const { router, manager, repoint } = buildSut(makeAppConfig([GL_SSH]));
    manager.seed([
        { Id: 'credential-switch', Name: 'Decoy 1', Url: 'https://gitlab.corp/decoy/one.git' },
        { Id: 'connection-test', Name: 'Decoy 2', Url: 'https://gitlab.corp/decoy/two.git' },
    ]);

    const preview = await send(router, 'POST', '/api/repositories/credential-switch/preview', { repositoryIds: ['credential-switch'], credentialId: 'gl-ssh' });
    assert.strictEqual(preview.statusCode, 200);
    assert.ok(Array.isArray((JSON.parse(preview.body) as { rows: unknown[] }).rows), 'must be the preview shape');

    const conn = await send(router, 'POST', '/api/repositories/connection-test', { url: 'ext::nope' });
    assert.strictEqual(conn.statusCode, 400);
    assert.strictEqual(repoint.calls.length, 0, 'decoy :id routes must not have been reached');
});
