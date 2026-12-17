/**
 * Builds the object graph the CLI command groups share, in two layers, so the
 * default-deps factories cannot drift apart.
 *
 * - **Core layer** ({@link createCoreServices}): config, managers, the store
 *   registry, the artefact orchestrator and the error log. Used by every
 *   group (`custom-files`, `directives`, `repo-files`, `repo-roles`,
 *   `storage`, `regenerate`, `remotes`).
 * - **Store layer** ({@link createStoreServices}): the core graph plus the two
 *   store orchestrators. Used by `storage` and `regenerate` only.
 *
 * The {@link StoreRegistry} is created with an explicit `configPath`
 * (`getConfigPath()`, which honours `PARALIZER_CONFIG_PATH`), so every group
 * sees the stores registered in - and persists registrations to - the same
 * file the configuration was loaded from.
 *
 * **Constructors must stay side-effect free:** the only I/O these factories
 * perform is `loadConfig()`, so building the graph for a command that touches
 * a fraction of it costs nothing and cannot fail on unrelated state.
 */
import { loadConfig } from '../config/config.js';
import type { AppConfig } from '../config/config.types.js';
import { ErrorLogManager } from '../error-log/error-log.manager.js';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import { ProjectManager } from '../models/project/project.manager.js';
import { TemplateManager } from '../models/template/template.manager.js';
import { StoreRegistry } from '../models/store/store-registry.js';
import { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import { RepositoryInfoSyncOrchestrator } from '../orchestration/repository-info-sync.js';
import { RemoteRepointOrchestrator } from '../orchestration/remote-repoint.js';
import { CredentialSwitchOrchestrator } from '../orchestration/credential-switch.js';
import { StoreOrchestrator } from '../orchestration/store-orchestrator.js';
import { StoreMaterializeOrchestrator } from '../orchestration/store-materialize-orchestrator.js';
import { createTemplateAuditListener } from '../orchestration/template-audit.js';
import { getConfigPath } from '../utils/paths.js';

/** The collaborators built by {@link createCoreServices}. */
export interface CoreServices {
    config: AppConfig;
    repositoryManager: RepositoryManager;
    repositoryFileManager: RepositoryFileManager;
    registry: StoreRegistry;
    projectManager: ProjectManager;
    templateManager: TemplateManager;
    errorLogManager: ErrorLogManager;
    repositoryInfoSync: RepositoryInfoSyncOrchestrator;
    artifacts: WorkspaceArtifactsOrchestrator;
    remoteRepoint: RemoteRepointOrchestrator;
    credentialSwitch: CredentialSwitchOrchestrator;
}

/** The collaborators built by {@link createStoreServices}: the core graph plus the store orchestrators. */
export interface StoreServices extends CoreServices {
    storeOrchestrator: StoreOrchestrator;
    materializeOrchestrator: StoreMaterializeOrchestrator;
}

/**
 * Loads `config.json` and wires the registry, managers, error log and
 * artefact orchestrator shared by all CLI groups.
 *
 * @throws {Error} If the config cannot be loaded.
 */
export function createCoreServices(): CoreServices {
    const config = loadConfig();
    const configPath = getConfigPath();
    const repositoryManager = new RepositoryManager(config);
    const repositoryFileManager = new RepositoryFileManager(config, repositoryManager);
    const registry = new StoreRegistry(config, { configPath, repositories: repositoryManager });
    const projectManager = new ProjectManager(config, repositoryManager, registry);
    const errorLogManager = new ErrorLogManager(config);
    const templateManager = new TemplateManager(registry, undefined, createTemplateAuditListener(errorLogManager));
    const repositoryInfoSync = new RepositoryInfoSyncOrchestrator(
        config, repositoryManager, repositoryFileManager, errorLogManager,
    );
    const artifacts = new WorkspaceArtifactsOrchestrator(
        config, projectManager, repositoryManager, repositoryInfoSync, errorLogManager, repositoryFileManager,
    );
    const remoteRepoint = new RemoteRepointOrchestrator(
        config, projectManager, repositoryManager, repositoryInfoSync, errorLogManager,
    );
    const credentialSwitch = new CredentialSwitchOrchestrator(
        config, repositoryManager, artifacts, remoteRepoint, errorLogManager,
    );
    return {
        config,
        repositoryManager,
        repositoryFileManager,
        registry,
        projectManager,
        templateManager,
        errorLogManager,
        repositoryInfoSync,
        artifacts,
        remoteRepoint,
        credentialSwitch,
    };
}

/**
 * Builds the core graph and adds both store orchestrators.
 *
 * @throws {Error} If the config cannot be loaded.
 */
export function createStoreServices(): StoreServices {
    const core = createCoreServices();
    const storeOrchestrator = new StoreOrchestrator({
        registry: core.registry,
        projectManager: core.projectManager,
        repositories: core.repositoryManager,
        errorLogManager: core.errorLogManager,
        locations: core.config,
    });
    const materializeOrchestrator = new StoreMaterializeOrchestrator({
        registry: core.registry,
        projectManager: core.projectManager,
        repositoryManager: core.repositoryManager,
        workspaceArtifacts: core.artifacts,
        errorLogManager: core.errorLogManager,
        locations: core.config,
    });
    return { ...core, storeOrchestrator, materializeOrchestrator };
}
