/**
 * Builds the object graph the store-aware CLI commands (`storage`,
 * `regenerate`) share, so the two default-deps factories cannot drift apart.
 *
 * The {@link StoreRegistry} is created with an explicit `configPath`
 * (`getConfigPath()`, which honours `PARALIZER_CONFIG_PATH`), so store
 * registrations made from the CLI are persisted to - and read back from - the
 * same file the configuration was loaded from.
 */
import { loadConfig } from '../config/config.js';
import { ErrorLogManager } from '../error-log/error-log.manager.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import { RepositoryInfoSyncOrchestrator } from '../orchestration/repository-info-sync.js';
import { StoreOrchestrator } from '../orchestration/store-orchestrator.js';
import { StoreMaterializeOrchestrator } from '../orchestration/store-materialize-orchestrator.js';
import { getConfigPath } from '../utils/paths.js';

/** The collaborators built by {@link createStoreServices}. */
export interface StoreServices {
    registry: StoreRegistry;
    projectManager: ProjectManager;
    artifacts: WorkspaceArtifactsOrchestrator;
    storeOrchestrator: StoreOrchestrator;
    materializeOrchestrator: StoreMaterializeOrchestrator;
}

/**
 * Loads `config.json` and wires the registry, managers and both store orchestrators.
 *
 * @throws {Error} If the config cannot be loaded.
 */
export function createStoreServices(): StoreServices {
    const config = loadConfig();
    const configPath = getConfigPath();
    const repoManager = new RepositoryManager(config);
    const repositoryFileManager = new RepositoryFileManager(config, repoManager);
    const registry = new StoreRegistry(config, { configPath, repositories: repoManager });
    const projectManager = new ProjectManager(config, repoManager, registry);
    const errorLogManager = new ErrorLogManager(config);
    const repositoryInfoSync = new RepositoryInfoSyncOrchestrator(
        config, repoManager, repositoryFileManager, errorLogManager,
    );
    const artifacts = new WorkspaceArtifactsOrchestrator(
        config, projectManager, repoManager, repositoryInfoSync, errorLogManager, repositoryFileManager,
    );
    const storeOrchestrator = new StoreOrchestrator({
        registry, projectManager, repositories: repoManager, errorLogManager, locations: config,
    });
    const materializeOrchestrator = new StoreMaterializeOrchestrator({
        registry,
        projectManager,
        repositoryManager: repoManager,
        workspaceArtifacts: artifacts,
        errorLogManager,
        locations: config,
    });
    return { registry, projectManager, artifacts, storeOrchestrator, materializeOrchestrator };
}
