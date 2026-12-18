import * as http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '../config/config.types.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import { createTemplateAuditListener } from '../orchestration/template-audit.js';
import { TemplateManager } from '../models/template/template.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import { WorkspaceOrchestrator } from '../orchestration/workspace-orchestrator.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import { RepositoryOrchestrator } from '../orchestration/repository-orchestrator.js';
import { RepositoryInfoSyncOrchestrator } from '../orchestration/repository-info-sync.js';
import { BranchOrchestrator } from '../orchestration/branch-orchestrator.js';
import { RemoteRepointOrchestrator } from '../orchestration/remote-repoint.js';
import { CredentialSwitchOrchestrator } from '../orchestration/credential-switch.js';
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
import { registerVariableRoutes } from './routes/variables.js';
import { registerStoreRoutes } from './routes/stores.js';
import { registerTemplateRoutes } from './routes/templates.js';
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
    const templateManager = new TemplateManager(storeRegistry, undefined, createTemplateAuditListener(errorLogManager));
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
    const remoteRepointOrchestrator = new RemoteRepointOrchestrator(
        config.appConfig,
        projectManager,
        repoManager,
        repositoryInfoSyncOrchestrator,
        errorLogManager,
    );
    const credentialSwitchOrchestrator = new CredentialSwitchOrchestrator(
        config.appConfig,
        repoManager,
        workspaceArtifactsOrchestrator,
        remoteRepointOrchestrator,
        errorLogManager,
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
    registerRepositoryRoutes(router, repoManager, config.appConfig, workspaceArtifactsOrchestrator, repositoryOrchestrator, remoteRepointOrchestrator, credentialSwitchOrchestrator, errorLogManager);
    registerRepositoryInfoSyncRoutes(router, repoManager, repositoryInfoSyncOrchestrator, workspaceArtifactsOrchestrator, errorLogManager);
    registerRepositoryFileRoutes(router, repoManager, repositoryFileManager, repositoryInfoSyncOrchestrator, workspaceArtifactsOrchestrator, errorLogManager);
    registerProjectRoutes(router, projectManager, workspaceArtifactsOrchestrator, repositoryOrchestrator, errorLogManager, storeOrchestrator, templateManager, config.appConfig);
    registerWorkspaceRoutes(router, workspaceManager, workspaceOrchestrator, config.appConfig, projectManager, errorLogManager, workspaceArtifactsOrchestrator, undefined, undefined, templateManager);
    registerBranchRoutes(router, branchOrchestrator, workspaceManager);
    registerStatusRoutes(router, pollingManager, projectManager, workspaceManager, config.appConfig);
    registerStoreRoutes(router, storeOrchestrator, storeMaterializeOrchestrator, storeRegistry);
    registerTemplateRoutes(router, templateManager, projectManager);
    registerConfigRoutes({ router, appConfig: config.appConfig, configPath, pollingManager, errorLogManager });
    registerErrorLogRoutes(router, errorLogManager);
    registerNotesRoutes(router, projectManager, workspaceManager);
    registerVersionRoute(router);
    registerVariableRoutes(router);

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
