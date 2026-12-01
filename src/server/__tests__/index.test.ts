/**
 * Tests for the server entry point (src/server/index.ts).
 *
 * Unit tests mock heavy dependencies (managers, pollingManager) so no real
 * disk I/O or git I/O is performed.  The integration smoke test spins up a
 * real Node.js HTTP server on an ephemeral port (port 0) to verify end-to-end
 * behaviour.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { createHash } from 'node:crypto';
import { getConfigPath } from '../../utils/paths.js';
import { startServer, stopServer } from '../index.js';
import type { ServerConfig } from '../index.js';
import type { AppConfig } from '../../config/config.types.js';

// ---------------------------------------------------------------------------
// Helpers: minimal on-disk storage so managers don't throw
// ---------------------------------------------------------------------------

/**
 * Creates a temporary directory tree with the minimum files that
 * RepositoryManager, ProjectManager, and WorkspaceManager need to not throw
 * when they try to read their storage files.
 *
 * Returns { storageDir, projectsDir, staticDir, cleanup }.
 */
function makeTempDirs(): {
    storageDir: string;
    projectsDir: string;
    staticDir: string;
    cleanup: () => void;
} {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'srv-test-'));

    const storageDir = path.join(root, 'storage');
    const projectsDir = path.join(root, 'projects');
    const staticDir = path.join(root, 'static');

    fs.mkdirSync(storageDir, { recursive: true });
    fs.mkdirSync(projectsDir, { recursive: true });
    fs.mkdirSync(staticDir, { recursive: true });

    // Seed the storage files that the managers read on first access.
    fs.writeFileSync(
        path.join(storageDir, 'repositories.json'),
        JSON.stringify({ Repositories: [], SchemaVersion: 1 }),
    );
    fs.mkdirSync(path.join(storageDir, 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(storageDir, 'projects-index.json'),
        JSON.stringify({ Projects: [], SchemaVersion: 1 }),
    );

    // A simple static file for the smoke test.
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<html>hello</html>');

    return {
        storageDir,
        projectsDir,
        staticDir,
        cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
    };
}

function makeAppConfig(storageDir: string, projectsDir: string): AppConfig {
    return {
        projectsFolder: projectsDir,
        storageFolder: storageDir,
        cloneDepth: 1,
        serverPort: 4200,
        gitPollingIntervalSeconds: 60,
        notesCardHeight: 220,
        notesColumns: 2,
    };
}

// ---------------------------------------------------------------------------
// After each test: ensure server is stopped (prevents port conflicts)
// ---------------------------------------------------------------------------

afterEach(async () => {
    await stopServer();
});

// ---------------------------------------------------------------------------
// 1. startServer resolves once listening
// ---------------------------------------------------------------------------

test('startServer resolves once the server is listening on port 0', async () => {
    const { storageDir, projectsDir, staticDir, cleanup } = makeTempDirs();
    try {
        const appConfig = makeAppConfig(storageDir, projectsDir);
        const config: ServerConfig = {
            serverPort: 0,      // ephemeral port
            staticDir,
            pollIntervalSeconds: 3600,
            appConfig,
        };

        // Should not throw or time out.
        await startServer(config);

        // If we get here the promise resolved — that is the acceptance criterion.
        assert.ok(true, 'startServer resolved');
    } finally {
        cleanup();
    }
});

// ---------------------------------------------------------------------------
// 2. stopServer resolves without throwing even before any requests
// ---------------------------------------------------------------------------

test('stopServer resolves without throwing when called before any requests', async () => {
    const { storageDir, projectsDir, staticDir, cleanup } = makeTempDirs();
    try {
        const appConfig = makeAppConfig(storageDir, projectsDir);
        const config: ServerConfig = {
            serverPort: 0,
            staticDir,
            pollIntervalSeconds: 3600,
            appConfig,
        };

        await startServer(config);
        await assert.doesNotReject(stopServer(), 'stopServer should not reject');
    } finally {
        cleanup();
    }
});

// ---------------------------------------------------------------------------
// 3. stopServer is a no-op when no server is running
// ---------------------------------------------------------------------------

test('stopServer is a no-op and resolves when no server is running', async () => {
    // No startServer() call — stopServer() should just resolve.
    await assert.doesNotReject(stopServer(), 'stopServer no-op should not reject');
});

// ---------------------------------------------------------------------------
// 4. EADDRINUSE — second bind on the same port is rejected with EADDRINUSE
// ---------------------------------------------------------------------------

test('startServer rejects with EADDRINUSE when the port is already bound', async () => {
    const { storageDir, projectsDir, staticDir, cleanup } = makeTempDirs();
    // Grab a real port so we can bind something else to it first.
    const blocker = http.createServer();
    await new Promise<void>((res) => blocker.listen(0, '127.0.0.1', res));
    const boundPort = (blocker.address() as AddressInfo).port;

    try {
        const appConfig = makeAppConfig(storageDir, projectsDir);
        const config: ServerConfig = {
            serverPort: boundPort,
            staticDir,
            pollIntervalSeconds: 3600,
            appConfig,
        };

        await assert.rejects(
            startServer(config),
            (err: NodeJS.ErrnoException) => {
                assert.strictEqual(err.code, 'EADDRINUSE');
                return true;
            },
            'Expected EADDRINUSE error',
        );
    } finally {
        await new Promise<void>((res) => blocker.close(() => res()));
        cleanup();
    }
});

// ---------------------------------------------------------------------------
// 5. 404 JSON response for unmatched routes
// ---------------------------------------------------------------------------

test('unmatched request returns 404 JSON', async () => {
    const { storageDir, projectsDir, staticDir, cleanup } = makeTempDirs();
    try {
        const appConfig = makeAppConfig(storageDir, projectsDir);
        const config: ServerConfig = {
            serverPort: 0,
            staticDir,
            pollIntervalSeconds: 3600,
            appConfig,
        };

        await startServer(config);

        // We need the actual bound port.  The module doesn't expose it directly,
        // so we reach through the Node.js http module — but since we don't have
        // a handle, we probe a known-unused path through the server we just
        // started.  The easiest approach: re-read the address after listening.
        // We use port 0, so we must find the bound port another way.
        // Strategy: catch from the address using the global server handle by
        // binding a second listener attempt at port 0 first, then inferring
        // the port from a real request.  Simplest: just use the integration
        // smoke test pattern below and test this there.
        //
        // For this standalone test we start on a fixed free port.
        await stopServer();

        // Restart on a fixed free port (high ephemeral range).
        const freePort = await getFreePort();
        const config2: ServerConfig = { ...config, serverPort: freePort };
        await startServer(config2);

        const body = await httpGet(freePort, '/this/does/not/exist');
        assert.strictEqual(body.status, 404);
        const parsed = JSON.parse(body.text) as { error: string };
        assert.ok(typeof parsed.error === 'string' && parsed.error.length > 0);
    } finally {
        cleanup();
    }
});

// ---------------------------------------------------------------------------
// 6. Integration smoke test
//    - Starts server on an ephemeral port (port=0 → OS-assigned)
//    - Issues one static file request (/index.html)  → 200 HTML
//    - Issues one API request (/api/repositories)     → 200 JSON []
//    - Stops the server
// ---------------------------------------------------------------------------

test('Integration: static request + API request + stopServer', async () => {
    const { storageDir, projectsDir, staticDir, cleanup } = makeTempDirs();
    try {
        const appConfig = makeAppConfig(storageDir, projectsDir);
        const freePort = await getFreePort();

        const config: ServerConfig = {
            serverPort: freePort,
            staticDir,
            pollIntervalSeconds: 3600,
            appConfig,
        };

        await startServer(config);

        // --- Static file request ---
        const staticResp = await httpGet(freePort, '/index.html');
        assert.strictEqual(staticResp.status, 200, 'Static file should return 200');
        assert.ok(
            (staticResp.headers['content-type'] ?? '').startsWith('text/html'),
            'Static file should have text/html content-type',
        );
        assert.ok(staticResp.text.includes('hello'), 'Static file body mismatch');

        // --- API request ---
        const apiResp = await httpGet(freePort, '/api/repositories');
        assert.strictEqual(apiResp.status, 200, 'API route should return 200');
        assert.ok(
            (apiResp.headers['content-type'] ?? '').includes('application/json'),
            'API route should return application/json',
        );
        const data = JSON.parse(apiResp.text) as unknown[];
        assert.ok(Array.isArray(data), 'GET /api/repositories should return an array');

        // --- Version endpoint request ---
        const versionResp = await httpGet(freePort, '/api/version');
        assert.strictEqual(versionResp.status, 200, 'Version route should return 200');
        assert.ok(
            (versionResp.headers['content-type'] ?? '').includes('application/json'),
            'Version route should return application/json',
        );
        const versionData = JSON.parse(versionResp.text) as { appVersion?: unknown; guiVersion?: unknown };
        assert.strictEqual(typeof versionData.appVersion, 'string', 'appVersion should be a string');
        assert.strictEqual(typeof versionData.guiVersion, 'string', 'guiVersion should be a string');
        assert.deepStrictEqual(
            Object.keys(versionData).sort(),
            ['appVersion', 'guiVersion'],
            'GET /api/version response shape should be unchanged: { appVersion, guiVersion }',
        );

        // --- Stop ---
        await assert.doesNotReject(stopServer(), 'stopServer should resolve cleanly');
    } finally {
        cleanup();
    }
});

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

interface HttpGetResult {
    status: number;
    headers: Record<string, string>;
    text: string;
}

/** Issues a GET request to localhost on the given port. */
function httpGet(port: number, urlPath: string): Promise<HttpGetResult> {
    return new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
                resolve({
                    status: res.statusCode ?? 0,
                    headers: res.headers as Record<string, string>,
                    text: Buffer.concat(chunks).toString('utf8'),
                });
            });
        });
        req.on('error', reject);
    });
}

/** Finds a free TCP port by binding to port 0 and immediately closing. */
function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const srv = http.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const port = (srv.address() as AddressInfo).port;
            srv.close((err) => {
                if (err) reject(err);
                else resolve(port);
            });
        });
        srv.on('error', reject);
    });
}

// ---------------------------------------------------------------------------
// T-11: server wires repositoryFileManager into the artefact orchestrator
// ---------------------------------------------------------------------------

test('T-11: server passes repositoryFileManager to WorkspaceArtifactsOrchestrator', () => {
    // The harness cannot drive regeneration through startServer(), so assert on
    // the construction site in the source (tests run from dist/ with cwd = repo root).
    const source = fs.readFileSync(path.join(process.cwd(), 'src', 'server', 'index.ts'), 'utf8');
    const match = /new WorkspaceArtifactsOrchestrator\(([\s\S]*?)\n    \);/.exec(source);
    assert.ok(match, 'construction site not found');
    const args = match[1].split(',').map((a) => a.trim()).filter(Boolean);
    assert.equal(args[5], 'repositoryFileManager');
});

// ---------------------------------------------------------------------------
// 7. Project stores (WP-019): explicit configPath, folder store, unavailable store
// ---------------------------------------------------------------------------

function hashFile(file: string): string {
    return fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : 'absent';
}

function writeStoreFolder(root: string, id: string): void {
    fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
    fs.writeFileSync(
        path.join(root, '.workspace', 'store.json'),
        JSON.stringify({ Kind: 'paralizer-store', Id: id, Name: `Store ${id}`, SchemaVersion: 1 }),
    );
}

async function httpJson(
    port: number,
    method: string,
    urlPath: string,
    body?: unknown,
): Promise<{ status: number; json: any }> {
    return new Promise((resolve, reject) => {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const req = http.request(
            {
                host: '127.0.0.1',
                port,
                path: urlPath,
                method,
                headers: payload === undefined ? { 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on('data', (c: Buffer) => chunks.push(c));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    resolve({ status: res.statusCode ?? 0, json: text === '' ? undefined : JSON.parse(text) });
                });
            },
        );
        req.on('error', reject);
        if (payload !== undefined) req.write(payload);
        req.end();
    });
}

test('startServer with a temp configPath: configured folder store and an unavailable store are served; startup logs statuses; real config untouched', async () => {
    const { storageDir, projectsDir, staticDir, cleanup } = makeTempDirs();
    const realConfigHash = hashFile(getConfigPath());
    const written: string[] = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    try {
        const teamRoot = path.join(path.dirname(storageDir), 'store-team');
        writeStoreFolder(teamRoot, 'team');
        const missingRoot = path.join(path.dirname(storageDir), 'store-missing');
        const configPath = path.join(path.dirname(storageDir), 'config.json');
        const stores = [{ id: 'team', path: teamRoot }, { id: 'gone', path: missingRoot }];
        fs.writeFileSync(configPath, JSON.stringify({ stores }, null, 2));
        const appConfig: AppConfig = { ...makeAppConfig(storageDir, projectsDir), stores };

        const freePort = await getFreePort();
        process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
            written.push(String(chunk));
            return (originalWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
        }) as typeof process.stdout.write;
        try {
            await startServer({ serverPort: freePort, staticDir, pollIntervalSeconds: 3600, appConfig, configPath });
        } finally {
            process.stdout.write = originalWrite;
        }

        const startupLine = written.find((line) => line.includes('Project stores:'));
        assert.ok(startupLine !== undefined, 'a startup line lists the store statuses');
        assert.match(startupLine, /default \(ready\)/);
        assert.match(startupLine, /team \(ready\)/);
        assert.match(startupLine, /gone \(unavailable\)/);

        const list = await httpJson(freePort, 'GET', '/api/stores');
        assert.strictEqual(list.status, 200);
        const byId = Object.fromEntries(list.json.map((s: { storeId: string; status: string }) => [s.storeId, s.status]));
        assert.deepStrictEqual(byId, { default: 'ready', team: 'ready', gone: 'unavailable' });

        // No auto-regeneration: nothing was written into the projects folder.
        assert.deepStrictEqual(fs.readdirSync(projectsDir), []);

        // A REST disconnect writes the temp config only.
        const del = await httpJson(freePort, 'DELETE', '/api/stores/gone');
        assert.strictEqual(del.status, 200);
        const saved = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { stores: Array<{ id: string }> };
        assert.deepStrictEqual(saved.stores.map((s) => s.id), ['team']);
        assert.strictEqual(hashFile(getConfigPath()), realConfigHash, 'the real config.json is unchanged');

        // A config route writes the very same temp file.
        const poll = await httpJson(freePort, 'PUT', '/api/config/polling', { seconds: 120 });
        assert.strictEqual(poll.status, 200);
        const after = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { gitPollingIntervalSeconds?: number; stores: unknown[] };
        assert.strictEqual(after.gitPollingIntervalSeconds, 120);
        assert.strictEqual(after.stores.length, 1);
        assert.strictEqual(hashFile(getConfigPath()), realConfigHash, 'the real config.json is still unchanged');
    } finally {
        process.stdout.write = originalWrite;
        cleanup();
    }
});

test('GET /api/projects/..%2Frepositories answers 404 on a running server', async () => {
    const { storageDir, projectsDir, staticDir, cleanup } = makeTempDirs();
    try {
        const configPath = path.join(path.dirname(storageDir), 'config.json');
        fs.writeFileSync(configPath, JSON.stringify({}));
        const freePort = await getFreePort();
        await startServer({
            serverPort: freePort,
            staticDir,
            pollIntervalSeconds: 3600,
            appConfig: makeAppConfig(storageDir, projectsDir),
            configPath,
        });
        const res = await httpJson(freePort, 'GET', '/api/projects/..%2Frepositories');
        assert.strictEqual(res.status, 404);
    } finally {
        cleanup();
    }
});

// ---------------------------------------------------------------------------
// T-30: request guard against a live server
// ---------------------------------------------------------------------------

/** Issues a request with fully caller-controlled headers and returns the status code. */
function rawStatus(
    port: number,
    method: string,
    urlPath: string,
    headers: Record<string, string>,
    payload?: string,
): Promise<number> {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
        });
        req.on('error', reject);
        if (payload !== undefined) req.write(payload);
        req.end();
    });
}

test('T-30: request guard on a live server (foreign Host, text/plain, Origin null, same-origin JSON)', async () => {
    const { storageDir, projectsDir, staticDir, cleanup } = makeTempDirs();
    try {
        const configPath = path.join(path.dirname(storageDir), 'config.json');
        fs.writeFileSync(configPath, JSON.stringify({}));
        const freePort = await getFreePort();
        await startServer({
            serverPort: freePort,
            staticDir,
            pollIntervalSeconds: 3600,
            appConfig: makeAppConfig(storageDir, projectsDir),
            configPath,
        });
        const body = JSON.stringify({});
        const json = { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) };

        assert.strictEqual(await rawStatus(freePort, 'GET', '/api/stores', { Host: 'evil.example' }), 403, 'foreign Host');
        assert.strictEqual(
            await rawStatus(freePort, 'POST', '/api/stores/connect', { Host: `127.0.0.1:${freePort}`, 'Content-Type': 'text/plain', 'Content-Length': String(Buffer.byteLength(body)) }, body),
            415,
            'text/plain POST',
        );
        assert.strictEqual(
            await rawStatus(freePort, 'POST', '/api/stores/connect', { ...json, Host: `127.0.0.1:${freePort}`, Origin: 'null' }, body),
            403,
            'Origin: null POST',
        );
        const same = await rawStatus(
            freePort,
            'POST',
            '/api/stores/connect',
            { ...json, Host: `127.0.0.1:${freePort}`, Origin: `http://127.0.0.1:${freePort}` },
            body,
        );
        assert.ok(same !== 403 && same !== 415, `same-origin JSON POST passes the guard (got ${same})`);
    } finally {
        cleanup();
    }
});
