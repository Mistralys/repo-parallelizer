# Server - Architecture Core
_SOURCE: Server infrastructure: router, static serving, polling, request utilities_
# Server infrastructure: router, static serving, polling, request utilities
```
// Structure of documents
└── src/
    └── server/
        └── app-launcher.ts
        └── index.ts
        └── pollingManager.ts
        └── request-guard.ts
        └── requestUtils.ts
        └── router.ts
        └── staticServer.ts

```
###  Path: `/src/server/app-launcher.ts`

```ts
import { spawn } from 'node:child_process';

/**
 * Options accepted by the internal {@link spawnDetached} helper.
 */
interface SpawnDetachedOptions {
    /** Working directory the spawned process should start in. */
    cwd?: string;
}

/**
 * Spawns a detached, fire-and-forget child process and wires up the
 * guard/spawn/event-listener logic shared by every process-launching
 * function in this module.  The spawned process is fully decoupled from the
 * Node.js process: it runs with `detached: true` and `stdio: 'ignore'` so it
 * continues living independently even if the parent exits.
 *
 * Cross-platform notes:
 * - On **Windows** (`process.platform === 'win32'`), `shell: true` is used so
 *   that `.cmd` / `.bat` launchers (e.g. `code.cmd`) are found on PATH and
 *   executed correctly by the Windows shell.
 * - On all other platforms, `shell: false` is used for direct process
 *   execution without an intermediate shell.
 *
 * @param command - The executable to launch (e.g. `"code"`, `"github"`).
 * @param args    - Command-line arguments to pass to the executable.
 * @param options - Optional spawn settings, e.g. a working directory (`cwd`).
 * @returns A promise that resolves once the child process has been successfully
 *   spawned, or rejects with a descriptive error if spawning fails.
 * @throws {Error} If `command` is empty or blank — message:
 *   `'Failed to launch application: command must not be empty.'`
 * @throws {Error} If the OS-level spawn fails (e.g. command not found) — message
 *   format: `'Failed to launch application "<command>": <os-error-message>'`
 */
function spawnDetached(
    command: string,
    args: string[],
    options?: SpawnDetachedOptions,
): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        // Guard against empty command strings early. Node's spawn() throws
        // synchronously for empty filenames, which would bypass the Promise-
        // wrapped `error` event handler and produce an inconsistently formatted
        // rejection.  Failing fast here keeps rejection behaviour uniform for
        // all invalid inputs.
        if (!command.trim()) {
            reject(new Error('Failed to launch application: command must not be empty.'));
            return;
        }

        const useShell = process.platform === 'win32';

        const child = spawn(command, args, {
            shell: useShell,
            detached: true,
            stdio: 'ignore',
            cwd: options?.cwd,
        });

        // `unref()` lets the parent exit without waiting for this child.
        child.unref();

        child.on('spawn', () => {
            resolve();
        });

        child.on('error', (err: Error) => {
            reject(
                new Error(
                    `Failed to launch application "${command}": ${err.message}`,
                ),
            );
        });
    });
}

/**
 * Launches an external application as a detached, fire-and-forget child
 * process. See {@link spawnDetached} for the underlying spawn/event-wiring
 * behaviour.
 *
 * @param command - The executable to launch (e.g. `"code"`, `"github"`).
 * @param args    - Command-line arguments to pass to the executable.
 * @returns A promise that resolves once the child process has been successfully
 *   spawned, or rejects with a descriptive error if spawning fails.
 * @throws {Error} If `command` is empty or blank — message:
 *   `'Failed to launch application: command must not be empty.'`
 * @throws {Error} If the OS-level spawn fails (e.g. command not found) — message
 *   format: `'Failed to launch application "<command>": <os-error-message>'`
 */
export function launchApplication(command: string, args: string[]): Promise<void> {
    return spawnDetached(command, args);
}

/**
 * Resolves the platform-specific terminal command needed to open a native
 * terminal window at the given directory. Pure and side-effect-free so it is
 * unit-testable without spawning a real terminal in CI.
 *
 * - **macOS** (`darwin`): `open -a Terminal <directoryPath>` — the directory
 *   is passed as an argument to `open`, so no `cwd` is needed.
 * - **Windows** (`win32`): `cmd /c start cmd` with the target directory
 *   passed via the spawned process's `cwd` option.
 * - **Other platforms** (Linux and other POSIX systems): `x-terminal-emulator`
 *   (the Debian `update-alternatives` convention) with the target directory
 *   passed via `cwd`.
 *
 * @param directoryPath - The absolute path to open a terminal window at.
 * @param platform - The platform to resolve the command for, typically
 *   `process.platform`.
 * @returns The `{ command, args, cwd }` triple to pass to a spawn function.
 */
export function buildTerminalCommand(
    directoryPath: string,
    platform: NodeJS.Platform,
): { command: string; args: string[]; cwd?: string } {
    if (platform === 'darwin') {
        return { command: 'open', args: ['-a', 'Terminal', directoryPath] };
    }

    if (platform === 'win32') {
        return { command: 'cmd', args: ['/c', 'start', 'cmd'], cwd: directoryPath };
    }

    return { command: 'x-terminal-emulator', args: [], cwd: directoryPath };
}

/**
 * Opens a native terminal window at the given directory, using the
 * platform-appropriate command resolved by {@link buildTerminalCommand}.
 *
 * @param directoryPath - The absolute path to open a terminal window at.
 * @returns A promise that resolves once the terminal process has been
 *   successfully spawned, or rejects with a descriptive error if spawning
 *   fails.
 * @throws {Error} If the OS-level spawn fails (e.g. the terminal command is
 *   not installed) — message format:
 *   `'Failed to launch application "<command>": <os-error-message>'`
 */
export function launchTerminal(directoryPath: string): Promise<void> {
    const { command, args, cwd } = buildTerminalCommand(directoryPath, process.platform);
    return spawnDetached(command, args, { cwd });
}

```
###  Path: `/src/server/index.ts`

```ts
import * as http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '../config/config.types.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import { WorkspaceOrchestrator } from '../orchestration/workspace-orchestrator.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import { RepositoryOrchestrator } from '../orchestration/repository-orchestrator.js';
import { RepositoryInfoSyncOrchestrator } from '../orchestration/repository-info-sync.js';
import { BranchOrchestrator } from '../orchestration/branch-orchestrator.js';
import { ErrorLogManager } from '../error-log/error-log.manager.js';
import { PollingManager } from './pollingManager.js';
import { Router } from './router.js';
import { serveStatic } from './staticServer.js';
import { sendError } from './requestUtils.js';
import { checkLocalRequest } from './request-guard.js';
import { registerRepositoryRoutes } from './routes/repositories.js';
import { registerRepositoryInfoSyncRoutes } from './routes/repository-info-sync.js';
import { registerRepositoryFileRoutes } from './routes/repository-files.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerWorkspaceRoutes } from './routes/workspaces.js';
import { registerBranchRoutes } from './routes/branches.js';
import { registerStatusRoutes } from './routes/status.js';
import { registerConfigRoutes } from './routes/config.js';
import { registerErrorLogRoutes } from './routes/error-log.js';
import { registerNotesRoutes } from './routes/notes.js';
import { registerVersionRoute } from './routes/version.js';
import { registerStoreRoutes } from './routes/stores.js';
import { migrateWorkspaceFiles } from '../orchestration/vscode-workspace.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import { StoreOrchestrator } from '../orchestration/store-orchestrator.js';
import { StoreMaterializeOrchestrator } from '../orchestration/store-materialize-orchestrator.js';
import { getConfigPath } from '../utils/paths.js';

// ---------------------------------------------------------------------------
// Public configuration type
// ---------------------------------------------------------------------------

/**
 * Configuration accepted by `startServer()`.
 *
 * Most fields are pulled directly from `AppConfig`; `serverPort` and
 * `pollIntervalSeconds` can be overridden here so callers (especially tests)
 * can spin up an ephemeral server on port 0 without editing the full config.
 */
export interface ServerConfig {
    /** TCP port to listen on.  Defaults to `config.serverPort ?? 4200`. */
    serverPort?: number;
    /** Absolute path to the directory of static files to serve. */
    staticDir: string;
    /** How often (in seconds) to poll git remotes.  Defaults to 30. */
    pollIntervalSeconds?: number;
    /** Full application config forwarded to managers / orchestrators. */
    appConfig: AppConfig;
    /**
     * Absolute path of `config.json`. Defaults to `getConfigPath()` (which
     * honours `PARALIZER_CONFIG_PATH`). Resolved once in `startServer()` and
     * shared by the store registry, the store routes and the config routes, so
     * every configuration write of one server instance lands in the same file.
     * Tests pass a temporary file to stay off the real `config.json`.
     */
    configPath?: string;
}

// ---------------------------------------------------------------------------
// Module-level state  (one server instance at a time)
// ---------------------------------------------------------------------------
//
// Only a single HTTP server and a single PollingManager can be active per
// Node.js process.  This is intentional for the CLI use case.
//
// **Test authors:** always call `await stopServer()` in an `afterEach` /
// `afterAll` hook to release the port and reset these references before the
// next test suite starts a fresh server.

let _server: http.Server | null = null;
let _pollingManager: PollingManager | null = null;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Wires all server components together, starts listening, and kicks off the
 * background polling loop.
 *
 * The returned promise resolves once the server is actually listening on the
 * chosen port (i.e. after the `listening` event fires).
 *
 * If the port is already in use (`EADDRINUSE`), the promise rejects with a
 * descriptive `Error` and an actionable log message is printed to stderr.
 *
 * Calling `startServer()` while a server is already running throws
 * synchronously.
 *
 * Internally creates an `ErrorLogManager` shared across all subsystems
 * (WorkspaceOrchestrator, BranchOrchestrator, PollingManager, and Router);
 * no external reference is returned.
 */
export function startServer(config: ServerConfig): Promise<void> {
    if (_server !== null) {
        throw new Error('Server is already running. Call stopServer() first.');
    }

    const port = config.serverPort ?? config.appConfig.serverPort ?? 4200;
    const pollInterval = config.pollIntervalSeconds ?? config.appConfig.gitPollingIntervalSeconds ?? 30;

    // ------------------------------------------------------------------
    // Instantiate managers & orchestrators
    // ------------------------------------------------------------------
    const configPath = config.configPath ?? getConfigPath();
    const repoManager = new RepositoryManager(config.appConfig);
    const repositoryFileManager = new RepositoryFileManager(config.appConfig, repoManager);
    const storeRegistry = new StoreRegistry(config.appConfig, { configPath, repositories: repoManager });
    const projectManager = new ProjectManager(config.appConfig, repoManager, storeRegistry);
    const workspaceManager = new WorkspaceManager(projectManager);
    const errorLogManager = new ErrorLogManager(config.appConfig);
    const repositoryInfoSyncOrchestrator = new RepositoryInfoSyncOrchestrator(
        config.appConfig,
        repoManager,
        repositoryFileManager,
        errorLogManager,
    );
    const workspaceArtifactsOrchestrator = new WorkspaceArtifactsOrchestrator(
        config.appConfig,
        projectManager,
        repoManager,
        repositoryInfoSyncOrchestrator,
        errorLogManager,
        repositoryFileManager,
    );
    const workspaceOrchestrator = new WorkspaceOrchestrator(
        config.appConfig,
        projectManager,
        workspaceManager,
        repoManager,
        workspaceArtifactsOrchestrator,
        errorLogManager,
    );
    const repositoryOrchestrator = new RepositoryOrchestrator(
        config.appConfig,
        projectManager,
        repoManager,
        workspaceArtifactsOrchestrator,
        errorLogManager,
        repositoryInfoSyncOrchestrator,
        repositoryFileManager,
    );
    const storeOrchestrator = new StoreOrchestrator({
        registry: storeRegistry,
        projectManager,
        repositories: repoManager,
        errorLogManager,
        locations: config.appConfig,
    });
    const storeMaterializeOrchestrator = new StoreMaterializeOrchestrator({
        registry: storeRegistry,
        projectManager,
        repositoryManager: repoManager,
        workspaceArtifacts: workspaceArtifactsOrchestrator,
        errorLogManager,
        locations: config.appConfig,
    });
    const branchOrchestrator = new BranchOrchestrator(
        config.appConfig,
        projectManager,
        workspaceManager,
        errorLogManager,
    );
    const pollingManager = new PollingManager(
        config.appConfig,
        projectManager,
        workspaceManager,
        undefined,       // fetchStatusFn — use the default real git layer
        errorLogManager,
    );

    // ------------------------------------------------------------------
    // One-time migration: move .code-workspace files from flat layout to
    // per-project subdirectory layout (idempotent, safe to run every startup).
    // ------------------------------------------------------------------
    // `list()` is the merged, de-duplicated view across all stores (unavailable
    // stores are absent), so every visible project's workspace files migrate.
    const projectSlugs = projectManager.list().map((p) => p.Id);
    const migratedCount = migrateWorkspaceFiles(config.appConfig.projectsFolder, projectSlugs);
    if (migratedCount > 0) {
        process.stdout.write(
            `[repo-parallelizer] Migrated ${migratedCount} workspace file(s) to per-project subdirectories.\n`,
        );
    }

    // ------------------------------------------------------------------
    // Startup log: store statuses (reads only; never regenerates anything).
    // ------------------------------------------------------------------
    try {
        const statuses = storeRegistry.listStores().map((store) => `${store.storeId} (${store.status})`);
        process.stdout.write(`[repo-parallelizer] Project stores: ${statuses.join(', ')}.\n`);
    } catch (err) {
        process.stderr.write(
            `[repo-parallelizer] WARNING: could not list the project stores: ${err instanceof Error ? err.message : String(err)}\n`,
        );
    }

    // ------------------------------------------------------------------
    // Build the router and register all route groups
    // ------------------------------------------------------------------
    const router = new Router();
    router.setErrorLogManager(errorLogManager);
    registerRepositoryRoutes(router, repoManager, config.appConfig, workspaceArtifactsOrchestrator, repositoryOrchestrator, errorLogManager);
    registerRepositoryInfoSyncRoutes(router, repoManager, repositoryInfoSyncOrchestrator, workspaceArtifactsOrchestrator, errorLogManager);
    registerRepositoryFileRoutes(router, repoManager, repositoryFileManager, repositoryInfoSyncOrchestrator, workspaceArtifactsOrchestrator, errorLogManager);
    registerProjectRoutes(router, projectManager, workspaceArtifactsOrchestrator, repositoryOrchestrator, errorLogManager, storeOrchestrator);
    registerWorkspaceRoutes(router, workspaceManager, workspaceOrchestrator, config.appConfig, projectManager, errorLogManager, workspaceArtifactsOrchestrator);
    registerBranchRoutes(router, branchOrchestrator, workspaceManager);
    registerStatusRoutes(router, pollingManager, projectManager, workspaceManager, config.appConfig);
    registerStoreRoutes(router, storeOrchestrator, storeMaterializeOrchestrator, storeRegistry);
    registerConfigRoutes({ router, appConfig: config.appConfig, configPath, pollingManager, errorLogManager });
    registerErrorLogRoutes(router, errorLogManager);
    registerNotesRoutes(router, projectManager, workspaceManager);
    registerVersionRoute(router);

    // ------------------------------------------------------------------
    // Create HTTP server with the static-first request pipeline
    // ------------------------------------------------------------------
    const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
        // Cross-site protection runs before anything else (static files included).
        const address = server.address();
        const listeningPort = typeof address === 'object' && address !== null ? address.port : port;
        const rejection = checkLocalRequest(req, listeningPort);
        if (rejection !== null) {
            sendError(res, rejection.status, rejection.message);
            return;
        }

        // Static files are checked first; if the file exists it is served and
        // we return immediately without consulting the router.
        serveStatic(req, res, config.staticDir)
            .then((served) => {
                if (!served) {
                    // Not a static file — hand off to the API router.
                    // The router writes its own 404 when nothing matches.
                    router.handle(req, res);
                }
            })
            .catch(() => {
                // Should not happen (serveStatic only rejects on programmer
                // error), but guard anyway to avoid unhandled-rejection noise.
                sendError(res, 500, 'Internal server error.');
            });
    });

    // ------------------------------------------------------------------
    // Return a promise that resolves on 'listening' and rejects on error
    // ------------------------------------------------------------------
    return new Promise<void>((resolve, reject) => {
        server.once('error', (err: NodeJS.ErrnoException) => {
            if (err.code === 'EADDRINUSE') {
                process.stderr.write(
                    `[repo-parallelizer] ERROR: Port ${port} is already in use.\n` +
                    `  Try a different port by setting "serverPort" in your config.json.\n`,
                );
            }
            reject(err);
        });

        server.listen(port, '127.0.0.1', () => {
            // Store module-level references so stopServer() can reach them.
            _server = server;
            _pollingManager = pollingManager;

            // Kick off the background git polling loop.
            pollingManager.start(pollInterval);

            resolve();
        });
    });
}

/**
 * Gracefully shuts down the HTTP listener and stops the background polling
 * loop.  Resolves when the server has fully closed.
 *
 * Safe to call before any requests have been served.  If no server is
 * currently running this function is a no-op and resolves immediately.
 */
export function stopServer(): Promise<void> {
    // Stop polling immediately (synchronous, safe to call multiple times).
    if (_pollingManager !== null) {
        _pollingManager.stop();
        _pollingManager = null;
    }

    if (_server === null) {
        return Promise.resolve();
    }

    const server = _server;
    _server = null;

    return new Promise<void>((resolve, reject) => {
        server.close((err) => {
            if (err) {
                reject(err);
            } else {
                resolve();
            }
        });
    });
}

```
###  Path: `/src/server/pollingManager.ts`

```ts
import * as path from 'node:path';
import type { AppConfig } from '../config/config.types.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import type { GitStatusInfo } from '../git/git.types.js';
import { fetchAndGetStatus } from '../git/git-status.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import type { ErrorLogContext } from '../error-log/error-log.types.js';
import { StoreUnavailableError } from '../errors.js';

/**
 * Signature of the function used to fetch live status for a single repo path.
 * Exposed as a type alias so tests can substitute a mock without touching the
 * real git layer.
 */
export type FetchStatusFn = (repoPath: string) => Promise<GitStatusInfo>;

/**
 * Small per-repo stagger applied between successive fetch calls within a
 * single poll sweep.  Spreading I/O over 150 ms per repo prevents
 * thundering-herd spikes when a workspace has many repositories.
 */
const STAGGER_MS = 150;

/**
 * Manages a background polling loop that keeps an in-memory cache of
 * `GitStatusInfo` values up-to-date for every repository in every workspace
 * of every project.
 *
 * ## Lifecycle
 *
 * ```
 * const mgr = new PollingManager(
 *     config,
 *     projectManager,
 *     workspaceManager,
 *     undefined,          // fetchStatusFn — omit to use the real git layer
 *     errorLogManager,    // optional; omit to run without error logging
 * );
 * mgr.start(30);            // poll every 30 seconds
 * mgr.getStatus('/path');   // O(1) cache read
 * await mgr.refreshWorkspace('my-project', 'STABLE');  // on-demand refresh
 * mgr.stop();               // cancel the background loop
 * ```
 *
 * ## Staggered fetches
 *
 * Within each poll sweep the manager introduces a small per-repo delay
 * (`STAGGER_MS`) between successive `fetchAndGetStatus` calls so that
 * all repositories are *not* hammered simultaneously.  The stagger is
 * applied in insertion order; no delay is added before the first repo.
 *
 * ## Dependency injection
 *
 * `fetchStatusFn` defaults to the real `fetchAndGetStatus` from the git layer.
 * Tests may pass a mock to avoid real git I/O.
 *
 * `errorLogManager` is an optional `ErrorLogManager` instance.  When provided,
 * fetch failures are logged at warning severity with source `'polling'` and
 * operation `'status-poll'`.  Deduplication ensures at most one log entry per
 * repo path per sweep-to-sweep cycle; entries are cleared when the repo
 * recovers so subsequent failures still produce a log entry.
 */
export class PollingManager {
    /** In-memory cache: absolute repo path → latest status snapshot. */
    private readonly cache = new Map<string, GitStatusInfo>();

    /** Node.js interval handle returned by `setInterval`. */
    private intervalHandle: ReturnType<typeof setInterval> | null = null;

    /** True while a poll sweep is already running (prevents overlap). */
    private sweepInProgress = false;

    /**
     * Tracks repo paths that have already produced an error log entry in the
     * current or most recent sweep cycle.  Prevents flooding the log with
     * repeated entries for persistently unreachable repositories.
     *
     * A path is removed when the repo recovers (successful fetch), so the
     * next failure will produce a fresh log entry.
     */
    private readonly failedPaths = new Set<string>();

    constructor(
        private readonly config: AppConfig,
        private readonly projectManager: ProjectManager,
        private readonly workspaceManager: WorkspaceManager,
        private readonly fetchStatusFn: FetchStatusFn = fetchAndGetStatus,
        private readonly errorLogManager?: ErrorLogManager,
    ) {}

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Starts the background polling loop.
     *
     * If `start()` is called while the loop is already running it is a no-op —
     * the existing interval is preserved and not reset.
     *
     * @param intervalSeconds  How often (in seconds) to run a full poll sweep.
     */
    start(intervalSeconds: number): void {
        if (this.intervalHandle !== null) {
            return; // already running
        }

        const intervalMs = intervalSeconds * 1000;

        this.intervalHandle = setInterval(() => {
            if (this.sweepInProgress) return; // skip overlapping sweeps
            this.sweepInProgress = true;
            this.runSweep().finally(() => {
                this.sweepInProgress = false;
            });
        }, intervalMs);

        // Allow Node.js to exit even if the interval is still active
        if (typeof this.intervalHandle.unref === 'function') {
            this.intervalHandle.unref();
        }
    }

    /**
     * Stops the background polling loop.
     *
     * Any sweep already in progress continues to completion (its cache writes
     * are harmless); no further sweeps will be scheduled after `stop()` returns.
     * Calling `stop()` when the loop is not running is a no-op.
     */
    stop(): void {
        if (this.intervalHandle !== null) {
            clearInterval(this.intervalHandle);
            this.intervalHandle = null;
        }
    }

    /**
     * Restarts the background polling loop with a new interval.
     *
     * Stops the current loop (if running) and immediately starts a new one with
     * `intervalSeconds`.  This is the correct way to apply a live interval change
     * without creating a new `PollingManager` instance.
     *
     * @param intervalSeconds  The new polling interval in seconds.
     */
    restart(intervalSeconds: number): void {
        this.stop();
        this.start(intervalSeconds);
    }

    /**
     * Returns the most recently cached `GitStatusInfo` for the given absolute
     * repo path, or `null` if the repo has not been polled yet.
     */
    getStatus(repoPath: string): GitStatusInfo | null {
        return this.cache.get(repoPath) ?? null;
    }

    /**
     * Fetches live status for every repository in the specified workspace,
     * updates the in-memory cache with the results, and resolves when all
     * fetches have completed.
     *
     * Fetches are staggered by `STAGGER_MS` to avoid hammering the network.
     * Individual fetch failures are swallowed so that a single unreachable
     * repository does not prevent the others from being updated.  When an
     * `ErrorLogManager` is configured, failures are logged (with deduplication).
     *
     * @throws {Error} If the project or workspace does not exist (propagated
     *   from `WorkspaceManager`).
     */
    async refreshWorkspace(projectId: string, workspaceId: string): Promise<void> {
        const repoPaths = this.getRepoPaths(projectId, workspaceId);
        await this.fetchWithStagger(repoPaths);
        this.persistLastActivity();
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    /**
     * Collects the absolute paths of all repositories that belong to the given
     * workspace.  The path convention mirrors `WorkspaceOrchestrator.repoPath()`:
     *   `{projectsFolder}/{projectId}/{workspaceId}/{repoId}`
     */
    private getRepoPaths(projectId: string, workspaceId: string): string[] {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `PollingManager: project "${projectId}" does not exist.`,
            );
        }
        // Validate the workspace exists
        const ws = this.workspaceManager.getById(projectId, workspaceId);
        if (!ws) {
            throw new Error(
                `PollingManager: workspace "${workspaceId}" does not exist in project "${projectId}".`,
            );
        }

        return project.Repositories.map((repoId) =>
            path.join(this.config.projectsFolder, projectId, workspaceId, repoId),
        );
    }

    /**
     * Collects the absolute paths of every repository in every workspace of
     * every visible project of every store. Projects of unavailable stores
     * are skipped (one `info` entry per cycle) and never fail the cycle.
     */
    private getAllRepoPaths(): string[] {
        const repoPaths: string[] = [];
        const skippedProjectIds: string[] = [];
        for (const entry of this.projectManager.list()) {
            let project;
            try {
                project = this.projectManager.getById(entry.Id);
            } catch (err) {
                // A store that became unavailable between list() and getById()
                // must not fail the cycle: skip its project.
                if (err instanceof StoreUnavailableError) {
                    skippedProjectIds.push(entry.Id);
                    continue;
                }
                throw err;
            }
            if (!project) continue;
            for (const workspaceId of Object.keys(project.Workspaces)) {
                for (const repoId of project.Repositories) {
                    repoPaths.push(
                        path.join(
                            this.config.projectsFolder,
                            entry.Id,
                            workspaceId,
                            repoId,
                        ),
                    );
                }
            }
        }
        // One info entry per cycle, however many projects were skipped.
        if (skippedProjectIds.length > 0) {
            this.errorLogManager?.append({
                Severity: 'info',
                Source: 'polling',
                Operation: 'status-poll',
                Context: {},
                Message: `Skipped project(s) in unavailable stores: ${skippedProjectIds.join(', ')}.`,
            });
        }
        return repoPaths;
    }

    /**
     * Iterates the current cache, computes the maximum `lastActivity` ISO
     * timestamp for each project, and calls `projectManager.updateLastActivity()`
     * for every project that has at least one cached entry with a non-null
     * `lastActivity`.
     *
     * Projects where every cached entry has `null` `lastActivity` are skipped.
     * Cache entries whose repo path cannot be parsed by `extractContext()` (i.e.
     * the function returns an empty object with no `ProjectId`) are ignored
     * silently.
     *
     * @remarks
     * The "maximum" timestamp is determined by lexicographic string comparison,
     * which is correct for ISO 8601 strings that share a **consistent timezone
     * offset** (e.g. all `Z`).  All `lastActivity` values originate from git
     * commit timestamps that the git layer normalises to a single offset, so
     * this comparison is safe.  Introducing mixed offsets (e.g. `'Z'` alongside
     * `'+05:00'`) would produce incorrect max results — do not relax the
     * normalisation constraint in the git layer without updating this method.
     */
    private persistLastActivity(): void {
        // Build a per-project map of the maximum lastActivity timestamp.
        const maxByProject = new Map<string, string>();

        for (const [repoPath, status] of this.cache) {
            if (status.lastActivity === null) {
                continue;
            }
            const context = extractContext(repoPath, this.config.projectsFolder);
            if (!context.ProjectId) {
                continue;
            }
            const projectId = context.ProjectId;
            const existing = maxByProject.get(projectId);
            // ISO 8601 strings with a consistent timezone offset (e.g. always 'Z')
            // sort correctly with lexicographic comparison.  All lastActivity values
            // originate from git commit timestamps normalised to a single offset, so
            // this comparison is safe.  Mixed offsets (e.g. 'Z' vs '+05:00') would
            // produce incorrect results — do not relax the normalisation constraint.
            if (existing === undefined || status.lastActivity > existing) {
                maxByProject.set(projectId, status.lastActivity);
            }
        }

        for (const [projectId, maxTimestamp] of maxByProject) {
            this.projectManager.updateLastActivity(projectId, maxTimestamp);
        }
    }

    /**
     * Fetches status for each repo path sequentially with a `STAGGER_MS` delay
     * between calls.  Errors from individual fetches are caught and, when an
     * `ErrorLogManager` is configured, logged at warning severity with
     * deduplication — at most one log entry per repo path per sweep-to-sweep
     * cycle.  A previously failing repo that recovers is removed from the dedup
     * set so that a future failure can produce a new entry.
     */
    private async fetchWithStagger(repoPaths: string[]): Promise<void> {
        for (let i = 0; i < repoPaths.length; i++) {
            if (i > 0) {
                await delay(STAGGER_MS);
            }
            const repoPath = repoPaths[i];
            try {
                const status = await this.fetchStatusFn(repoPath);
                this.cache.set(repoPath, status);
                // Recovery: clear the dedup flag so the next failure is logged.
                this.failedPaths.delete(repoPath);
            } catch (err) {
                // Log at most one warning per repo path per sweep cycle.
                if (this.errorLogManager && !this.failedPaths.has(repoPath)) {
                    const context = extractContext(repoPath, this.config.projectsFolder);
                    const message = err instanceof Error ? err.message : String(err);
                    this.errorLogManager.append({
                        Severity: 'warning',
                        Source: 'polling',
                        Operation: 'status-poll',
                        Context: context,
                        Message: `Failed to fetch status for repository: ${message}`,
                        Details: `Repository path: ${repoPath}`,
                    });
                    this.failedPaths.add(repoPath);
                }
            }
        }
    }

    /**
     * One full poll sweep: fetches staggered status for every repo path across
     * all projects and workspaces.
     */
    private async runSweep(): Promise<void> {
        const repoPaths = this.getAllRepoPaths();
        await this.fetchWithStagger(repoPaths);
        this.persistLastActivity();
    }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function delay(ms: number): Promise<void> {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * Extracts `ProjectId`, `WorkspaceId`, and `RepositoryId` from an absolute
 * repo path by resolving it relative to `projectsFolder` and splitting on the
 * OS path separator.
 *
 * Assumes the convention:
 *   `{projectsFolder}/{projectId}/{workspaceId}/{repoId}`
 *
 * Returns an empty `ErrorLogContext` object if the path cannot be parsed
 * (e.g. the path is not under `projectsFolder`, or has fewer than 3 segments).
 */
function extractContext(
    repoPath: string,
    projectsFolder: string,
): ErrorLogContext {
    const relative = path.relative(projectsFolder, repoPath);
    const segments = relative.split(path.sep).filter(Boolean);
    if (segments.length < 3) {
        return {};
    }
    const [projectId, workspaceId, repositoryId] = segments;
    return {
        ProjectId: projectId,
        WorkspaceId: workspaceId,
        RepositoryId: repositoryId,
    };
}

```
###  Path: `/src/server/request-guard.ts`

```ts
import type { IncomingMessage } from 'node:http';

/** Result of {@link checkLocalRequest}: `null` when the request may proceed. */
export interface RequestRejection {
    status: 403 | 415;
    message: string;
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

/** Host names under which the loopback-bound server may legitimately be addressed. */
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost'];

function firstHeader(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

/**
 * Cross-site protection for the unauthenticated local API.
 *
 * The server binds to 127.0.0.1 only, but any web page the user visits can
 * still send requests to it. Three checks close that gap:
 *  - `Host` must be a loopback name with the server's own port (defeats DNS rebinding).
 *  - A state-changing request (POST/PUT/DELETE/PATCH) carrying an `Origin`
 *    header must come from the app's own origin (defeats cross-site writes).
 *  - A state-changing request must declare `Content-Type: application/json`,
 *    which a cross-site "simple" request cannot do without a CORS preflight
 *    (which this server never grants).
 *
 * @param req  Incoming request.
 * @param port TCP port the server is listening on.
 * @returns `null` when the request is acceptable, otherwise the rejection to send.
 */
export function checkLocalRequest(req: IncomingMessage, port: number): RequestRejection | null {
    const headers = req.headers ?? {};
    const allowedHosts = LOOPBACK_HOSTS.map((h) => `${h}:${port}`);

    const host = firstHeader(headers.host)?.toLowerCase();
    if (host === undefined || !allowedHosts.includes(host)) {
        return { status: 403, message: 'Forbidden: unexpected Host header.' };
    }

    const method = (req.method ?? 'GET').toUpperCase();
    if (!STATE_CHANGING_METHODS.has(method)) {
        return null;
    }

    const origin = firstHeader(headers.origin);
    if (origin !== undefined && !allowedHosts.some((h) => origin.toLowerCase() === `http://${h}`)) {
        return { status: 403, message: 'Forbidden: cross-origin request.' };
    }

    const contentType = firstHeader(headers['content-type']);
    const mediaType = contentType?.split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
        return { status: 415, message: 'Unsupported Media Type: Content-Type must be application/json.' };
    }

    return null;
}

```
###  Path: `/src/server/requestUtils.ts`

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ConflictError, NotFoundError } from '../errors.js';

const BODY_LIMIT = 1 * 1024 * 1024; // 1 MB

/**
 * Reads the body of an IncomingMessage, enforces a 1 MB size limit, and
 * resolves with the parsed JSON object.  Rejects with a descriptive error
 * if the body exceeds the limit or contains malformed JSON.
 */
export function parseJsonBody(req: IncomingMessage): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let settled = false;

        function fail(err: Error): void {
            if (!settled) {
                settled = true;
                reject(err);
            }
        }

        req.on('data', (chunk: Buffer) => {
            if (settled) return;
            totalBytes += chunk.length;
            if (totalBytes > BODY_LIMIT) {
                // Destroy the stream so no further 'data' events fire.
                // We set `settled` before calling destroy() so the 'error'
                // event that some stream implementations emit on destroy does
                // not race against our own rejection.
                settled = true;
                req.destroy();
                reject(new Error(`Request body exceeds the 1 MB limit`));
                return;
            }
            chunks.push(chunk);
        });

        req.on('end', () => {
            if (settled) return;
            const raw = Buffer.concat(chunks).toString('utf8');
            try {
                resolve(JSON.parse(raw));
                settled = true;
            } catch {
                fail(new Error(`Invalid JSON body: ${raw.slice(0, 120)}`));
            }
        });

        req.on('error', (err: Error) => {
            fail(new Error(`Error reading request body: ${err.message}`));
        });
    });
}

/**
 * Writes a JSON response with the given HTTP status code.
 * Always sets `Content-Type: application/json`.
 */
export function sendJson(res: ServerResponse, status: number, data: unknown): void {
    const body = JSON.stringify(data);
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
}

/**
 * Sends a JSON error response with the shape `{ error: string }`.
 */
export function sendError(res: ServerResponse, status: number, message: string): void {
    sendJson(res, status, { error: message });
}

/**
 * Matches `url` against a `:named`-segment pattern (e.g. `/repos/:id/branches/:branch`)
 * and returns an object mapping each named segment to its captured value.
 * Returns `null` when the URL does not match the pattern.
 *
 * Only the **pathname** portion of the URL is compared — query strings and
 * trailing slashes on the pattern side are not supported.
 *
 * Examples:
 *   extractParams('/repos/:id', '/repos/42')         → { id: '42' }
 *   extractParams('/repos/:id', '/repos/42/extra')   → null
 *   extractParams('/repos/:id', '/other/42')         → null
 */
export function extractParams(
    pattern: string,
    url: string,
): Record<string, string> | null {
    // Strip query string from the incoming URL
    const pathname = url.split('?')[0];

    const patternSegments = pattern.split('/');
    const urlSegments = pathname.split('/');

    if (patternSegments.length !== urlSegments.length) {
        return null;
    }

    const params: Record<string, string> = {};

    for (let i = 0; i < patternSegments.length; i++) {
        const p = patternSegments[i];
        const u = urlSegments[i];

        if (p.startsWith(':')) {
            // Named parameter — capture the value
            const name = p.slice(1);
            params[name] = u;
        } else if (p !== u) {
            // Static segment mismatch
            return null;
        }
    }

    return params;
}

/**
 * Narrows an `unknown` value to an object (not null, not an array).
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Maps an error to an HTTP status: `NotFoundError` -> 404, any
 * `ConflictError` -> 409, everything else -> `fallback`.
 */
export function errorStatus(err: unknown, fallback: number): number {
    if (err instanceof NotFoundError) return 404;
    if (err instanceof ConflictError) return 409;
    return fallback;
}

/**
 * Parses the JSON request body as an object. Sends a 400 and returns
 * `undefined` when the body is missing, malformed or not a JSON object
 * (array, scalar, `null`); callers return immediately on `undefined` and
 * validate their own fields afterwards.
 */
export async function readObjectBody(
    req: IncomingMessage,
    res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
    let body: unknown;
    try {
        body = await parseJsonBody(req);
    } catch (err) {
        sendError(res, 400, err instanceof Error ? err.message : 'Invalid request body.');
        return undefined;
    }
    if (!isPlainObject(body)) {
        sendError(res, 400, 'Request body must be a JSON object.');
        return undefined;
    }
    return body;
}

/** Reads a JSON object body with one required string field; sends a 400 and returns `undefined` otherwise. */
export async function readStringField(
    req: IncomingMessage,
    res: ServerResponse,
    field: string,
): Promise<string | undefined> {
    const body = await readObjectBody(req, res);
    if (body === undefined) return undefined;
    const value = body[field];
    if (typeof value !== 'string') {
        sendError(res, 400, `Missing required field: ${field} (string).`);
        return undefined;
    }
    return value;
}

```
###  Path: `/src/server/router.ts`

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import { errorStatus, extractParams, sendError } from './requestUtils.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';

/** Handler function signature used for all registered routes. */
export type RouteHandler = (
    req: IncomingMessage,
    res: ServerResponse,
    params: Record<string, string>,
) => void | Promise<void>;

/** Internal entry stored for each registered route. */
interface RouteEntry {
    method: string;
    pattern: string;
    handler: RouteHandler;
}

/**
 * Lightweight HTTP router for the Node.js built-in `http` server.
 *
 * Register routes with `get`, `post`, `put`, or `delete`, then call
 * `handle(req, res)` from your `http.createServer` callback.
 *
 * Routing rules:
 *  - Exact-method + pattern match  → handler is invoked with extracted params.
 *  - Path matches but wrong method → 405 JSON with correct `Allow` header.
 *  - No path match at all          → 404 JSON.
 *
 * Optionally supply an {@link ErrorLogManager} via {@link Router.setErrorLogManager}
 * to capture unhandled handler failures in the error log.
 *
 * Safety net: a handler that throws (synchronously or by rejecting) without
 * having written a response is answered by the router with
 * `errorStatus(err, 500)`. The message is exposed as the body only for
 * 404/409; any other status gets the fixed `Internal server error.`.
 * A response that was already started or ended is never written again.
 *
 * **Public methods:**
 * - {@link Router.get}, {@link Router.post}, {@link Router.put}, {@link Router.delete} — register route handlers.
 * - {@link Router.handle} — dispatch an incoming request.
 * - {@link Router.setErrorLogManager} — attach an {@link ErrorLogManager} for rejection logging.
 */
export class Router {
    private readonly routes: RouteEntry[] = [];
    private errorLogManager: ErrorLogManager | undefined;

    /**
     * Attaches an {@link ErrorLogManager} to the router.
     *
     * When set, any unhandled rejection from a route handler is appended to the
     * error log with `source: 'route-handler'` and `operation` set to the
     * request URL.
     */
    setErrorLogManager(manager: ErrorLogManager): void {
        this.errorLogManager = manager;
    }

    // ------------------------------------------------------------------
    // Registration helpers
    // ------------------------------------------------------------------

    get(pattern: string, handler: RouteHandler): this {
        return this.register('GET', pattern, handler);
    }

    post(pattern: string, handler: RouteHandler): this {
        return this.register('POST', pattern, handler);
    }

    put(pattern: string, handler: RouteHandler): this {
        return this.register('PUT', pattern, handler);
    }

    delete(pattern: string, handler: RouteHandler): this {
        return this.register('DELETE', pattern, handler);
    }

    private register(method: string, pattern: string, handler: RouteHandler): this {
        this.routes.push({ method, pattern, handler });
        return this;
    }

    // ------------------------------------------------------------------
    // Dispatch
    // ------------------------------------------------------------------

    /**
     * Dispatches the incoming request to the first matching handler.
     *
     * Pass this method as the `http.createServer` callback (or call it from
     * within one):
     *
     * ```ts
     * const server = http.createServer((req, res) => router.handle(req, res));
     * ```
     */
    handle(req: IncomingMessage, res: ServerResponse): void {
        const url = req.url ?? '/';
        const method = (req.method ?? 'GET').toUpperCase();

        // Track which methods are registered for the matched path (for 405).
        const allowedMethods: string[] = [];

        for (const entry of this.routes) {
            const params = extractParams(entry.pattern, url);
            if (params === null) {
                // Path does not match this entry — keep looking.
                continue;
            }

            // Path matched — record the method.
            if (!allowedMethods.includes(entry.method)) {
                allowedMethods.push(entry.method);
            }

            if (entry.method === method) {
                // Full match: invoke the handler. A synchronous throw is
                // joined to the rejection path so both reach the same net.
                let outcome: void | Promise<void>;
                try {
                    outcome = entry.handler(req, res, params);
                } catch (err) {
                    outcome = Promise.reject(err);
                }
                void Promise.resolve(outcome).catch((err: unknown) => {
                    this.handleUncaught(err, url, res);
                });
                return;
            }
        }

        if (allowedMethods.length > 0) {
            // Path is known but the method is not registered → 405.
            res.writeHead(405, {
                'Content-Type': 'application/json',
                Allow: allowedMethods.join(', '),
            });
            res.end(JSON.stringify({ error: `Method ${method} not allowed` }));
            return;
        }

        // No path match at all → 404.
        sendError(res, 404, `Cannot ${method} ${url}`);
    }

    /**
     * Logs a handler failure and, if the handler has not responded yet,
     * answers the request. Never throws.
     */
    private handleUncaught(err: unknown, url: string, res: ServerResponse): void {
        if (this.errorLogManager !== undefined) {
            try {
                const error = err instanceof Error ? err : undefined;
                this.errorLogManager.append({
                    Severity: 'error',
                    Source: 'route-handler',
                    Operation: url,
                    Context: {},
                    Message: error?.message ?? String(err),
                    Details: error?.stack,
                });
            } catch {
                // Logging must never prevent the response below.
            }
        }

        if (res.headersSent || res.writableEnded) {
            return;
        }

        const status = errorStatus(err, 500);
        const message =
            (status === 404 || status === 409) && err instanceof Error
                ? err.message
                : 'Internal server error.';
        try {
            sendError(res, status, message);
        } catch {
            // The connection may be gone; nothing more can be done.
        }
    }
}

```
###  Path: `/src/server/staticServer.ts`

```ts
import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendError } from './requestUtils.js';

// ---------------------------------------------------------------------------
// MIME type map
// ---------------------------------------------------------------------------

const MIME_TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css':  'text/css; charset=utf-8',
    '.js':   'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png':  'image/png',
    '.svg':  'image/svg+xml',
    '.ico':  'image/x-icon',
};

const DEFAULT_MIME = 'application/octet-stream';

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * Serves a static file from `baseDir` for the URL in `req`.
 *
 * - `/` (root) is silently remapped to `index.html`.
 * - A path that resolves outside `baseDir` (directory traversal) gets a 403
 *   **without any filesystem I/O**.
 * - If the resolved file does not exist, `false` is returned so the caller
 *   can fall through to the API router.
 * - Otherwise the file is streamed to the response with an appropriate
 *   `Content-Type` header and `true` is returned.
 *
 * @param req     Incoming HTTP request (only `req.url` is read).
 * @param res     ServerResponse to write to.
 * @param baseDir Absolute path to the static files directory.
 * @returns       `true` if the file was served (or a 403 was sent),
 *                `false` if the file was not found.
 */
export async function serveStatic(
    req: IncomingMessage,
    res: ServerResponse,
    baseDir: string,
): Promise<boolean> {
    // Strip query string and decode percent-encoding.
    const rawUrl = req.url ?? '/';
    let urlPath = rawUrl.split('?')[0];

    // Decode before resolving so %2e%2e won't slip past the prefix check.
    try {
        urlPath = decodeURIComponent(urlPath);
    } catch {
        sendError(res, 400, 'Malformed URL');
        return true;
    }

    // Root → index.html
    if (urlPath === '/' || urlPath === '') {
        urlPath = '/index.html';
    }

    // Resolve to an absolute path (path.join already normalises `..` segments).
    const resolved = path.resolve(baseDir, '.' + urlPath);

    // Guard: the resolved path must still be inside baseDir.
    // We append sep to baseDir so /foo/barbaz doesn't match /foo/bar.
    const safeBase = baseDir.endsWith(path.sep) ? baseDir : baseDir + path.sep;
    if (!resolved.startsWith(safeBase) && resolved !== baseDir) {
        sendError(res, 403, 'Forbidden');
        return true;
    }

    // File existence check (avoids throwing on stat for missing files).
    if (!existsSync(resolved)) {
        return false;
    }

    // Make sure it's a regular file, not a directory.
    const fileStat = await stat(resolved);
    if (!fileStat.isFile()) {
        return false;
    }

    // Determine Content-Type from extension.
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] ?? DEFAULT_MIME;

    const headers: Record<string, string | number> = {
        'Content-Type': contentType,
        'Content-Length': fileStat.size,
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
    };

    if (contentType.startsWith('text/html')) {
        headers['Content-Security-Policy'] = "default-src 'self'; img-src 'self' data:";
    }

    res.writeHead(200, headers);

    await new Promise<void>((resolve, reject) => {
        const stream = createReadStream(resolved);
        stream.pipe(res);
        stream.on('end', resolve);
        stream.on('error', reject);
    });

    return true;
}

```
---
**File Statistics**
- **Size**: 54.88 KB
- **Lines**: 1434
File: `modules/server/architecture-core.md`
