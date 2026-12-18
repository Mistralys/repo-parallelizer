import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../../config/config.types.js';
import { toKebabCase, isValidKebabCase, isValidWorkspaceId } from '../../utils/slug.js';
import { NotFoundError, StoreReadOnlyError, StoreUnavailableError } from '../../errors.js';
import { hasOwnKey, getOwn } from '../../utils/own-property.js';
// `import type` used here intentionally: RepositoryManager is injected via the constructor
// and never constructed inside this module, so no runtime import is needed. TypeScript
// erases the type import entirely, avoiding any potential circular-reference warning.
import type { RepositoryManager } from '../repository/repository.manager.js';
import type { ProjectData, ProjectIndexEntry, ProjectWorkspace } from './project.types.js';
import { StoreRegistry } from '../store/store-registry.js';
import type { ProjectStoreBackend } from '../store/project-store-backend.js';
import type { ProjectLocalStatePatch } from '../store/store.types.js';
import { DEFAULT_STORE_ID, isUnavailableStoreStatus } from '../store/store.types.js';
import { STABLE_WORKSPACE_ID } from '../workspace/workspace.types.js';
import { MAX_PROJECT_DESCRIPTION_LENGTH, MAX_PROJECT_NAME_LENGTH } from '../../config/config.constants.js';
import { assertMaxLength } from '../../utils/description.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateDirectiveInput, type AgentDirective, type AgentDirectiveInput, type DirectiveScope } from './directive.js';
import { validateRepositoryRole } from './repository-role.js';
import { validateCustomFileInput, defaultLineEndingFor, type CustomFile, type CustomFileInput } from './custom-file.js';
import { assertVariableUsage } from '../variables/variable-usage.js';
import { isBuiltinVariableName } from '../variables/builtin-variables.js';
import type { FileTemplate } from '../template/file-template.js';

const SCHEMA_VERSION = 1;


/**
 * Rejects a project name that is blank after trimming or over the length cap.
 * The value itself is stored untrimmed.
 */
function assertProjectName(name: unknown): void {
    if (typeof name !== 'string' || name.trim() === '') {
        throw new Error('Project name must not be empty.');
    }
    assertMaxLength(name, MAX_PROJECT_NAME_LENGTH, 'Project name');
}

/** Rejects a project description over the length cap; the value is stored untrimmed. */
function assertProjectDescription(description: unknown): void {
    if (typeof description !== 'string') {
        throw new Error('Project description must be a string.');
    }
    assertMaxLength(description, MAX_PROJECT_DESCRIPTION_LENGTH, 'Project description');
}

/** Owner of a custom file list: a project, or one workspace of a project. */
export type CustomFileOwner =
    | { kind: 'project'; projectId: string }
    | { kind: 'workspace'; projectId: string; workspaceId: string };

/** How {@link ProjectManager.transferCustomFile} treats the source. */
export type CustomFileTransferMode = 'copy' | 'move';

/**
 * Provides CRUD operations over the persisted projects of all project stores.
 *
 * Persistence is delegated to the backend owning each project, resolved
 * through the {@link StoreRegistry}: the built-in default store (the legacy
 * `projects-index.json` + `projects/{id}.json` layout, byte-identical) or a
 * registered folder store. The public API is unchanged; callers never deal
 * with backends.
 *
 * Every public method is stateless — it re-reads from disk on each call so
 * that concurrent writes from other processes are always reflected.
 */
export class ProjectManager {
    private readonly registry: StoreRegistry;

    /**
     * @param registry Optional store registry. Defaults to a registry over the
     *   in-memory `config.stores` that shares the `repositoryManager` held here.
     */
    constructor(
        private readonly config: AppConfig,
        private readonly repositoryManager: RepositoryManager,
        registry?: StoreRegistry,
    ) {
        this.registry = registry ?? new StoreRegistry(config, { repositories: repositoryManager });
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    /**
     * Reads a project from its owning backend.
     *
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    private loadProject(id: string): ProjectData | undefined {
        const located = this.requireLocatedBackend(id);
        return located?.read(id);
    }

    /**
     * Resolves the backend owning a visible project.
     *
     * @param notFoundMessage  Message of the `NotFoundError` thrown for an
     *                         unknown project; when omitted `undefined` is
     *                         returned instead of throwing.
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    private requireLocatedBackend(id: string, notFoundMessage: string): ProjectStoreBackend;
    private requireLocatedBackend(id: string): ProjectStoreBackend | undefined;
    private requireLocatedBackend(id: string, notFoundMessage?: string): ProjectStoreBackend | undefined {
        const location = this.registry.locate(id);
        if (location === undefined) {
            if (notFoundMessage !== undefined) {
                throw new NotFoundError(notFoundMessage);
            }
            return undefined;
        }
        if (location.kind === 'unavailable') {
            throw this.unavailableError(id, location.storeId, location.rootPath, location.status);
        }
        return location.backend;
    }

    private unavailableError(projectId: string, storeId: string, rootPath: string, status: string): StoreUnavailableError {
        return new StoreUnavailableError(
            `Project "${projectId}" lives in store "${storeId}", which is unavailable at "${rootPath}" (status: ${status}).`,
        );
    }

    /** Persists a project through its owning backend (and refreshes a folder store's snapshot). */
    private saveProject(data: ProjectData): void {
        const backend = this.registry.backendOf(data.Id);
        if (backend === undefined) {
            throw new NotFoundError(`Cannot save: project with ID "${data.Id}" does not exist.`);
        }
        this.withSnapshot(backend, () => backend.write(data));
    }

    /** Runs a write on a backend under the registry's own-write protocol (folder stores refresh their snapshot). */
    private withSnapshot(backend: ProjectStoreBackend, action: () => void): void {
        this.registry.runOwnWrite(backend.storeId, action);
    }

    /**
     * Resolves a store for a write.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     * @throws {StoreReadOnlyError} If the store is readable but not writable.
     */
    private requireWritableStore(storeId: string): ProjectStoreBackend {
        const backend = this.registry.getBackend(storeId);
        if (backend === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        const status = backend.describe();
        if (status.writable) {
            return backend;
        }
        if (isUnavailableStoreStatus(status.status)) {
            throw new StoreUnavailableError(
                `Store "${storeId}" is not available at "${status.rootPath}" (status: ${status.status}).`,
            );
        }
        throw new StoreReadOnlyError(
            `Store "${storeId}" is read-only (status: ${status.status}); it cannot take a write.`,
        );
    }

    /**
     * Fails when `id` cannot be used for a project, see {@link assertIdFree}.
     * `lead` lets the callers keep their established message wording
     * (e.g. `A project`, `Cannot rename: a project`).
     */
    private checkIdFree(id: string, lead: string): void {
        const owner = this.registry.findIdOwner(id);
        if (owner !== undefined) {
            throw new Error(`${lead} with ID "${id}" already exists in store "${owner}".`);
        }
        const folder = path.join(this.config.projectsFolder, id);
        if (fs.existsSync(folder)) {
            throw new Error(
                `Project ID "${id}" cannot be used: an orphaned workspace folder exists at ${folder}, ` +
                `possibly from a disconnected store. Remove the folder or reconnect that store.`,
            );
        }
    }

    private now(): string {
        return new Date().toISOString();
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Returns all visible projects of all stores, each tagged with the ID of
     * its owning store (`StoreId`). Projects of unavailable stores are absent.
     */
    list(): ProjectIndexEntry[] {
        return this.registry.listAllProjects().entries;
    }

    /**
     * Reads and returns the full project data, or `undefined` if not found.
     *
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    getById(id: string): ProjectData | undefined {
        return this.loadProject(id);
    }

    /**
     * Returns the ID of the store owning a project: `default` for a
     * default-store project, the registered ID for a folder-store project.
     * Also answers for a project whose store is currently unavailable.
     *
     * @throws {NotFoundError} If no store knows the project.
     */
    getStoreIdOf(projectId: string): string {
        const location = this.registry.locate(projectId);
        if (location === undefined) {
            throw new NotFoundError(`Project with ID "${projectId}" does not exist.`);
        }
        return location.storeId;
    }

    /**
     * Pre-check for callers that do irreversible filesystem work before the
     * project write: verifies the owning store can take a write, without
     * writing anything.
     *
     * @throws {NotFoundError} If the project does not exist.
     * @throws {StoreUnavailableError} If the owning store is unavailable.
     * @throws {StoreReadOnlyError} If the owning store is readable but not writable.
     */
    assertWritable(projectId: string): void {
        const backend = this.requireLocatedBackend(projectId, `Project with ID "${projectId}" does not exist.`);
        const status = backend.describe();
        if (!status.writable) {
            throw new StoreReadOnlyError(
                `Project "${projectId}" lives in store "${backend.storeId}", which is read-only ` +
                `(status: ${status.status}).`,
            );
        }
    }

    /**
     * Lists the registered stores whose projects are currently invisible
     * (status `unavailable` or `invalid-marker`). Lets cascading callers
     * (e.g. global repository deletion) report which stores they could not
     * check instead of silently ignoring them.
     */
    listUnavailableStores(): Array<{ storeId: string; rootPath: string; status: string }> {
        return this.registry
            .listStores()
            .filter((store) => isUnavailableStoreStatus(store.status))
            .map((store) => ({ storeId: store.storeId, rootPath: store.rootPath, status: store.status }));
    }

    /**
     * Verifies that a project ID can be taken. Writes nothing and never
     * touches the workspace folder.
     *
     * Fails when any store owns the ID (a visible project, or an unavailable
     * registered store's last-known project), or when `{projectsFolder}/{id}`
     * exists without a visible owner (an orphaned workspace folder, e.g. left
     * by a disconnected store). Called by `create` and by `rename` for the
     * target ID.
     *
     * @throws {Error} If the ID is not valid kebab-case, is owned, or its
     *   workspace folder is orphaned.
     */
    assertIdFree(id: string): void {
        if (!isValidKebabCase(id)) {
            throw new Error(
                `Invalid project ID "${id}": must be a valid kebab-case string ` +
                `(lowercase alphanumeric segments separated by single hyphens).`
            );
        }
        this.checkIdFree(id, 'A project');
    }

    /**
     * Creates a new project.
     *
     * - When `id` is omitted, it is generated from `name` via `toKebabCase()`.
     * - When `id` is provided explicitly it is validated via `isValidKebabCase()`
     *   after trimming. Path-traversal sequences and invalid formats are rejected.
     * - Validates that all `repositoryIds` exist via the RepositoryManager.
     * - Auto-creates a STABLE workspace with correct timestamps.
     * - Saves the project file and updates the project index.
     *
     * @throws {Error} If the explicit `id` is not valid kebab-case.
     * @throws {Error} If `name` produces an empty slug and no `id` was given.
     * @throws {Error} If any repository ID does not exist.
     * @throws {Error} If a project with the resolved ID already exists in any
     *   store, or an orphaned workspace folder reserves it (see {@link assertIdFree}).
     * @throws {NotFoundError} If `storeId` names an unknown store.
     * @throws {StoreUnavailableError|StoreReadOnlyError} If the target store cannot take a write.
     *
     * @param storeId Target store; the default store when omitted.
     */
    create(
        name: string,
        repositoryIds: string[],
        description?: string,
        id?: string,
        storeId?: string,
    ): ProjectData {
        assertProjectName(name);
        if (description !== undefined) assertProjectDescription(description);

        let resolvedId = id;
        if (resolvedId) {
            resolvedId = resolvedId.trim();
            if (!isValidKebabCase(resolvedId)) {
                throw new Error(
                    `Invalid project ID "${resolvedId}": must be a valid kebab-case string ` +
                    `(lowercase alphanumeric segments separated by single hyphens).`
                );
            }
        } else {
            resolvedId = toKebabCase(name);
            if (resolvedId === '') {
                throw new Error(
                    `Cannot generate a project ID from name "${name}": the name produced an empty slug. ` +
                    `Please provide an explicit ID.`
                );
            }
        }

        for (const repoId of repositoryIds) {
            if (!this.repositoryManager.exists(repoId)) {
                throw new Error(`Repository with ID "${repoId}" does not exist.`);
            }
        }

        const backend = this.requireWritableStore(storeId ?? DEFAULT_STORE_ID);
        this.checkIdFree(resolvedId, 'A project');

        const timestamp = this.now();
        const project: ProjectData = {
            Id: resolvedId,
            Name: name,
            Description: description ?? '',
            DateCreated: timestamp,
            DateModified: timestamp,
            Repositories: [...repositoryIds],
            Workspaces: {
                [STABLE_WORKSPACE_ID]: {
                    Description: 'Stable workspace',
                    DateCreated: timestamp,
                    DateModified: timestamp,
                },
            },
            SchemaVersion: SCHEMA_VERSION,
        };

        this.withSnapshot(backend, () => backend.write(project));
        return project;
    }

    /**
     * Updates mutable project fields (`Name` and/or `Description`).
     * Always updates `DateModified`. The backend keeps its index in sync when `Name` changes.
     *
     * @throws {Error} If no project with the given ID exists.
     */
    update(id: string, changes: { Name?: string; Description?: string }): ProjectData {
        const project = this.loadProject(id);
        if (!project) {
            throw new NotFoundError(`Cannot update: project with ID "${id}" does not exist.`);
        }

        if (changes.Description !== undefined) assertProjectDescription(changes.Description);
        if (changes.Name !== undefined) {
            assertProjectName(changes.Name);
            project.Name = changes.Name;
        }
        if (changes.Description !== undefined) {
            project.Description = changes.Description;
        }
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    /**
     * Renames a project by changing its ID.
     *
     * - Validates `newId` via `isValidKebabCase()` after trimming.
     * - Updates the `Id` field inside the project data and updates `DateModified`.
     * - Re-keys the project in its owning store (the store never changes).
     * - Rejects an ID owned by another store or reserved by an orphaned
     *   workspace folder (see {@link assertIdFree}).
     *
     * @throws {Error} If `newId` is not valid kebab-case.
     * @throws {Error} If no project with `oldId` exists.
     * @throws {Error} If a project with `newId` already exists.
     */
    rename(oldId: string, newId: string): ProjectData {
        newId = newId.trim();
        if (!isValidKebabCase(newId)) {
            throw new Error(
                `Invalid project ID "${newId}": must be a valid kebab-case string ` +
                `(lowercase alphanumeric segments separated by single hyphens).`
            );
        }

        const notFound = `Cannot rename: project with ID "${oldId}" does not exist.`;
        const backend = this.requireLocatedBackend(oldId, notFound);
        const project = backend.read(oldId);
        if (!project) {
            throw new NotFoundError(notFound);
        }
        this.checkIdFree(newId, 'Cannot rename: a project');

        project.Id = newId;
        project.DateModified = this.now();

        // The backend writes the new copy first so no data is lost if a later
        // step fails, and carries the machine-local state to the new ID.
        this.withSnapshot(backend, () => backend.rename(oldId, project));

        return project;
    }

    /**
     * Removes a project (and its machine-local state) from its owning store.
     *
     * @throws {NotFoundError} If no project with the given ID exists.
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     * @throws {StoreReadOnlyError} If the owning store is not writable.
     */
    remove(id: string): void {
        const backend = this.requireLocatedBackend(id, `Cannot remove: project with ID "${id}" does not exist.`);
        this.withSnapshot(backend, () => backend.remove(id));
    }

    /**
     * Adds a repository to the project's repository list.
     * Updates `DateModified`.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the repository ID does not exist.
     * @throws {Error} If the repository is already listed in the project.
     */
    addRepository(projectId: string, repositoryId: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot addRepository: project with ID "${projectId}" does not exist.`);
        }

        if (!this.repositoryManager.exists(repositoryId)) {
            throw new NotFoundError(`Repository with ID "${repositoryId}" does not exist.`);
        }

        if (project.Repositories.includes(repositoryId)) {
            throw new Error(
                `Repository "${repositoryId}" is already listed in project "${projectId}".`
            );
        }

        project.Repositories.push(repositoryId);
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    /**
     * Removes a repository from the project's repository list.
     * Updates `DateModified`.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the repository is not listed in the project.
     */
    removeRepository(projectId: string, repositoryId: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot removeRepository: project with ID "${projectId}" does not exist.`);
        }

        const idx = project.Repositories.indexOf(repositoryId);
        if (idx === -1) {
            throw new Error(
                `Repository "${repositoryId}" is not listed in project "${projectId}".`
            );
        }

        project.Repositories.splice(idx, 1);
        if (project.RepositoryRoles && hasOwnKey(project.RepositoryRoles, repositoryId)) {
            delete project.RepositoryRoles[repositoryId];
            this.pruneRoles(project);
        }
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    // -------------------------------------------------------------------------
    // Repository roles
    // -------------------------------------------------------------------------

    /**
     * Returns the project's repository roles as a map of repository ID to
     * role text (empty object when none).
     *
     * @throws {NotFoundError} If the project does not exist.
     */
    getRepositoryRoles(projectId: string): Record<string, string> {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot get repository roles: project with ID "${projectId}" does not exist.`);
        }
        return { ...(project.RepositoryRoles ?? {}) };
    }

    /**
     * Sets, replaces or (with empty text) clears the role of a repository.
     * Text is validated via `validateRepositoryRole()`. Updates `DateModified`.
     *
     * @returns The stored role text, or `''` when the role was cleared.
     * @throws {NotFoundError} If the project does not exist.
     * @throws {Error} If the repository is not listed in the project, or the
     *   text is invalid.
     */
    setRepositoryRole(projectId: string, repositoryId: string, text: string): string {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot set repository role: project with ID "${projectId}" does not exist.`);
        }
        if (!project.Repositories.includes(repositoryId)) {
            throw new NotFoundError(`Repository "${repositoryId}" is not listed in project "${projectId}".`);
        }

        const role = validateRepositoryRole(text);
        const roles: Record<string, string> = { ...(project.RepositoryRoles ?? {}) };
        if (role === '') {
            delete roles[repositoryId];
        } else {
            roles[repositoryId] = role;
        }

        project.RepositoryRoles = roles;
        this.pruneRoles(project);
        project.DateModified = this.now();
        this.saveProject(project);
        return role;
    }

    /** Drops an empty `RepositoryRoles` map so it is never persisted as `{}`. */
    private pruneRoles(project: ProjectData): void {
        if (project.RepositoryRoles && Object.keys(project.RepositoryRoles).length === 0) {
            delete project.RepositoryRoles;
        }
    }

    // -------------------------------------------------------------------------
    // Custom files
    // -------------------------------------------------------------------------

    /**
     * Returns the project's custom files (empty array when none).
     *
     * @throws {NotFoundError} If the project does not exist.
     */
    listCustomFiles(projectId: string): CustomFile[] {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot list custom files: project with ID "${projectId}" does not exist.`);
        }
        return project.CustomFiles ?? [];
    }

    /**
     * Adds a custom file. Input is validated and normalised via
     * `validateCustomFileInput()`.
     *
     * @throws {NotFoundError} If the project does not exist.
     * @throws {Error} If validation fails (message is user-presentable).
     */
    addCustomFile(projectId: string, input: CustomFileInput): CustomFile {
        return this.addCustomFileWith(projectId, input, true);
    }

    /**
     * Shared body of `addCustomFile`. `applyLineEndingDefault` fills an
     * omitted `LineEnding` from the file name; transfers and template copies
     * pass `false` so the source value (or its absence) is carried unchanged.
     */
    private addCustomFileWith(projectId: string, input: CustomFileInput, applyLineEndingDefault: boolean): CustomFile {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot add custom file: project with ID "${projectId}" does not exist.`);
        }

        const files = project.CustomFiles ?? [];
        const valid = validateCustomFileInput(input, [...files, ...this.allWorkspaceFiles(project)]);
        assertVariableUsage(valid.Content, isBuiltinVariableName);
        const now = this.now();
        const file: CustomFile = {
            Id: randomUUID(),
            ...valid,
            ...(applyLineEndingDefault && valid.LineEnding === undefined ? { LineEnding: defaultLineEndingFor(valid.FileName) } : {}),
            DateModified: now,
        };

        project.CustomFiles = [...files, file];
        project.DateModified = now;
        this.saveProject(project);
        return file;
    }

    /**
     * Replaces the editable fields of a custom file.
     *
     * @returns The previous and updated definitions, so the caller can clean
     *   up the old on-disk path when the location changed.
     * @throws {NotFoundError} If the project or the custom file does not exist.
     * @throws {Error} If validation fails.
     */
    updateCustomFile(
        projectId: string,
        fileId: string,
        input: CustomFileInput,
    ): { previous: CustomFile; updated: CustomFile } {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot update custom file: project with ID "${projectId}" does not exist.`);
        }

        const files = project.CustomFiles ?? [];
        const idx = files.findIndex((f) => f.Id === fileId);
        if (idx === -1) {
            throw new NotFoundError(`Custom file "${fileId}" does not exist in project "${projectId}".`);
        }

        const valid = validateCustomFileInput(
            input,
            [...files.filter((f) => f.Id !== fileId), ...this.allWorkspaceFiles(project)],
        );
        assertVariableUsage(valid.Content, isBuiltinVariableName);
        const now = this.now();
        const previous = files[idx];
        const updated: CustomFile = {
            Id: fileId,
            ...valid,
            ...(valid.LineEnding === undefined && previous.LineEnding !== undefined ? { LineEnding: previous.LineEnding } : {}),
            DateModified: now,
        };

        project.CustomFiles = files.map((f, i) => (i === idx ? updated : f));
        project.DateModified = now;
        this.saveProject(project);
        return { previous, updated };
    }

    /**
     * Removes a custom file definition and returns it, so the caller can
     * delete its copies from the workspaces.
     *
     * @throws {NotFoundError} If the project or the custom file does not exist.
     */
    removeCustomFile(projectId: string, fileId: string): CustomFile {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot remove custom file: project with ID "${projectId}" does not exist.`);
        }

        const files = project.CustomFiles ?? [];
        const removed = files.find((f) => f.Id === fileId);
        if (!removed) {
            throw new NotFoundError(`Custom file "${fileId}" does not exist in project "${projectId}".`);
        }

        project.CustomFiles = files.filter((f) => f.Id !== fileId);
        project.DateModified = this.now();
        this.saveProject(project);
        return removed;
    }

    // -------------------------------------------------------------------------
    // Workspace-level custom files
    // -------------------------------------------------------------------------

    /** Every workspace-level custom file of the project (project-level add/update must not collide with them). */
    private allWorkspaceFiles(project: ProjectData): CustomFile[] {
        return Object.values(project.Workspaces).flatMap((ws) => ws.CustomFiles ?? []);
    }

    /**
     * Loads a project and one of its workspaces for a workspace-file operation.
     *
     * @throws {NotFoundError} If the project or the workspace does not exist.
     */
    private requireWorkspaceForFiles(
        projectId: string,
        workspaceId: string,
        action: string,
    ): { project: ProjectData; workspace: ProjectWorkspace } {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot ${action}: project with ID "${projectId}" does not exist.`);
        }
        const workspace = getOwn(project.Workspaces, workspaceId);
        if (!workspace) {
            throw new NotFoundError(`Cannot ${action}: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        return { project, workspace };
    }

    /**
     * Returns the custom files of one workspace (empty array when none).
     *
     * @throws {NotFoundError} If the project or the workspace does not exist.
     */
    listWorkspaceCustomFiles(projectId: string, workspaceId: string): CustomFile[] {
        return this.requireWorkspaceForFiles(projectId, workspaceId, 'list workspace custom files').workspace.CustomFiles ?? [];
    }

    /**
     * Adds a custom file that is written to this workspace only. Validated
     * like a project file; its path must also differ from every project
     * custom file and from the workspace's other files.
     *
     * @throws {NotFoundError} If the project or the workspace does not exist.
     * @throws {Error} If validation fails (message is user-presentable).
     */
    addWorkspaceCustomFile(projectId: string, workspaceId: string, input: CustomFileInput): CustomFile {
        return this.addWorkspaceCustomFileWith(projectId, workspaceId, input, true);
    }

    /** Shared body of `addWorkspaceCustomFile`; see `addCustomFileWith`. */
    private addWorkspaceCustomFileWith(
        projectId: string,
        workspaceId: string,
        input: CustomFileInput,
        applyLineEndingDefault: boolean,
    ): CustomFile {
        const { project, workspace } = this.requireWorkspaceForFiles(projectId, workspaceId, 'add workspace custom file');
        const files = workspace.CustomFiles ?? [];
        const valid = validateCustomFileInput(input, [...files, ...(project.CustomFiles ?? [])]);
        assertVariableUsage(valid.Content, isBuiltinVariableName);
        const now = this.now();
        const file: CustomFile = {
            Id: randomUUID(),
            ...valid,
            ...(applyLineEndingDefault && valid.LineEnding === undefined ? { LineEnding: defaultLineEndingFor(valid.FileName) } : {}),
            DateModified: now,
        };

        workspace.CustomFiles = [...files, file];
        workspace.DateModified = now;
        project.DateModified = now;
        this.saveProject(project);
        return file;
    }

    /**
     * Replaces the editable fields of a workspace custom file.
     *
     * @returns The previous and updated definitions (the caller removes the
     *   old copy when the location changed).
     * @throws {NotFoundError} If the project, workspace or file does not exist.
     * @throws {Error} If validation fails.
     */
    updateWorkspaceCustomFile(
        projectId: string,
        workspaceId: string,
        fileId: string,
        input: CustomFileInput,
    ): { previous: CustomFile; updated: CustomFile } {
        const { project, workspace } = this.requireWorkspaceForFiles(projectId, workspaceId, 'update workspace custom file');
        const files = workspace.CustomFiles ?? [];
        const idx = files.findIndex((f) => f.Id === fileId);
        if (idx === -1) {
            throw new NotFoundError(`Custom file "${fileId}" does not exist in workspace "${workspaceId}" of project "${projectId}".`);
        }

        const valid = validateCustomFileInput(
            input,
            [...files.filter((f) => f.Id !== fileId), ...(project.CustomFiles ?? [])],
        );
        assertVariableUsage(valid.Content, isBuiltinVariableName);
        const now = this.now();
        const previous = files[idx];
        const updated: CustomFile = {
            Id: fileId,
            ...valid,
            ...(valid.LineEnding === undefined && previous.LineEnding !== undefined ? { LineEnding: previous.LineEnding } : {}),
            DateModified: now,
        };

        workspace.CustomFiles = files.map((f, i) => (i === idx ? updated : f));
        workspace.DateModified = now;
        project.DateModified = now;
        this.saveProject(project);
        return { previous, updated };
    }

    /**
     * Removes a workspace custom file definition and returns it, so the
     * caller can delete its copy from the workspace folder.
     *
     * @throws {NotFoundError} If the project, workspace or file does not exist.
     */
    removeWorkspaceCustomFile(projectId: string, workspaceId: string, fileId: string): CustomFile {
        const { project, workspace } = this.requireWorkspaceForFiles(projectId, workspaceId, 'remove workspace custom file');
        const files = workspace.CustomFiles ?? [];
        const removed = files.find((f) => f.Id === fileId);
        if (!removed) {
            throw new NotFoundError(`Custom file "${fileId}" does not exist in workspace "${workspaceId}" of project "${projectId}".`);
        }

        const now = this.now();
        workspace.CustomFiles = files.filter((f) => f.Id !== fileId);
        workspace.DateModified = now;
        project.DateModified = now;
        this.saveProject(project);
        return removed;
    }

    // -------------------------------------------------------------------------
    // Custom file transfer (copy / move between owners of the same level)
    // -------------------------------------------------------------------------

    /**
     * Copies or moves a custom file to another owner of the *same level*
     * (project to another project, workspace to another workspace of the same
     * project). The target is validated exactly like an add, so path
     * collisions, reserved names and limits are reported the same way. A copy
     * gets a fresh `Id`; a move is "add to the target, then remove from the
     * source", so a failure leaves the source untouched.
     *
     * Owner-agnostic on purpose: the source is just "a definition looked up on
     * an owner", so another source kind (e.g. a file template) can feed the
     * same target path later.
     *
     * @param overrides Optional new `Directory` / `FileName` for the target.
     * @returns The created file and — for a move — the removed source, so the
     *   caller can delete the source's on-disk copies.
     * @throws {NotFoundError} If a project, workspace or the file does not exist.
     * @throws {Error} If the levels differ, a move targets its own owner, or validation fails.
     */
    transferCustomFile(
        source: CustomFileOwner,
        fileId: string,
        target: CustomFileOwner,
        mode: CustomFileTransferMode,
        overrides: { Directory?: string; FileName?: string } = {},
    ): { created: CustomFile; removed?: CustomFile } {
        if (mode !== 'copy' && mode !== 'move') {
            throw new Error('Transfer mode must be "copy" or "move".');
        }
        if (source.kind !== target.kind) {
            throw new Error('A custom file can only be transferred within its own level (project to project, workspace to workspace).');
        }
        if (source.kind === 'workspace' && target.kind === 'workspace' && source.projectId !== target.projectId) {
            throw new Error('A workspace custom file can only be transferred to a workspace of the same project.');
        }
        const sameOwner = source.projectId === target.projectId
            && (source.kind === 'project' || (target.kind === 'workspace' && source.workspaceId === target.workspaceId));
        if (mode === 'move' && sameOwner) {
            throw new Error('Choose a different target to move the file to — edit the file to change its path.');
        }

        const original = this.listFilesOf(source).find((f) => f.Id === fileId);
        if (!original) {
            throw new NotFoundError(`Custom file "${fileId}" does not exist in the source.`);
        }

        const input: CustomFileInput = {
            Directory: overrides.Directory ?? original.Directory,
            FileName: overrides.FileName ?? original.FileName,
            Label: original.Label,
            Description: original.Description,
            Content: original.Content,
            ListInAgents: original.ListInAgents,
            ...(original.LineEnding !== undefined ? { LineEnding: original.LineEnding } : {}),
        };
        const created = this.addFileTo(target, input, false);
        if (mode === 'copy') return { created };

        const removed = this.removeFileFrom(source, fileId);
        return { created, removed };
    }

    /**
     * Creates a custom file from an already-resolved template: the template's
     * label, description, content (verbatim) and `ListInAgents` flag, at the
     * given path. The copy gets a fresh `Id` and carries no reference back to
     * the template, so it is independent afterwards.
     *
     * Reading, policy checks and risk classification are the caller's job; this
     * only builds and adds the file, so collisions, reserved names and limits
     * are reported exactly as for the add methods.
     *
     * @param template Template as read from its store.
     * @param target   Project or workspace that receives the file.
     * @param filePath Final `directory` and `fileName` (the caller resolved any override).
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If validation, collision or limit checks fail.
     */
    createCustomFileFromTemplate(
        template: FileTemplate,
        target: CustomFileOwner,
        filePath: { directory: string; fileName: string },
    ): CustomFile {
        return this.addFileTo(target, {
            Directory: filePath.directory,
            FileName: filePath.fileName,
            Label: template.Label,
            Description: template.Description,
            Content: template.Content,
            ListInAgents: template.ListInAgents,
            ...(template.LineEnding !== undefined ? { LineEnding: template.LineEnding } : {}),
        }, false);
    }

    /** Custom files of an owner (project or workspace level). */
    private listFilesOf(owner: CustomFileOwner): CustomFile[] {
        return owner.kind === 'project'
            ? this.listCustomFiles(owner.projectId)
            : this.listWorkspaceCustomFiles(owner.projectId, owner.workspaceId);
    }

    /**
     * Adds a custom file to an owner; validation, collisions and limits are
     * those of the add methods. Copies never get the line-ending default.
     */
    private addFileTo(owner: CustomFileOwner, input: CustomFileInput, applyLineEndingDefault: boolean): CustomFile {
        return owner.kind === 'project'
            ? this.addCustomFileWith(owner.projectId, input, applyLineEndingDefault)
            : this.addWorkspaceCustomFileWith(owner.projectId, owner.workspaceId, input, applyLineEndingDefault);
    }

    /** Removes a custom file from an owner and returns the removed definition. */
    private removeFileFrom(owner: CustomFileOwner, fileId: string): CustomFile {
        return owner.kind === 'project'
            ? this.removeCustomFile(owner.projectId, fileId)
            : this.removeWorkspaceCustomFile(owner.projectId, owner.workspaceId, fileId);
    }

    // -------------------------------------------------------------------------
    // Agent directives
    // -------------------------------------------------------------------------

    /**
     * Resolves the directive list and its owner for a scope. Returns the
     * project plus accessors so callers share one scope-resolution path.
     *
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If a workspace scope has a blank `workspaceId`, or the
     *   scope kind is unknown.
     */
    private resolveDirectiveScope(projectId: string, scope: DirectiveScope, action: string): {
        project: ProjectData;
        get: () => AgentDirective[];
        set: (list: AgentDirective[], now: string) => void;
    } {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot ${action}: project with ID "${projectId}" does not exist.`);
        }
        const kind = (scope as { kind?: unknown } | undefined)?.kind;
        if (kind === 'project') {
            return {
                project,
                get: () => project.Directives ?? [],
                set: (list) => { project.Directives = list; },
            };
        }
        if (kind === 'workspace') {
            const workspaceId = (scope as { workspaceId?: unknown }).workspaceId;
            if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
                throw new Error('A workspace ID is required for a workspace-scoped directive.');
            }
            const ws = getOwn(project.Workspaces, workspaceId);
            if (!ws) {
                throw new NotFoundError(`Cannot ${action}: workspace "${workspaceId}" does not exist in project "${projectId}".`);
            }
            return {
                project,
                get: () => ws.Directives ?? [],
                set: (list, now) => { ws.Directives = list; ws.DateModified = now; },
            };
        }
        throw new Error('A directive scope is required: "project" or "workspace".');
    }

    /**
     * Returns the directives of a scope (empty array when none).
     *
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If the scope is invalid (e.g. blank workspace ID).
     */
    listDirectives(projectId: string, scope: DirectiveScope): AgentDirective[] {
        return this.resolveDirectiveScope(projectId, scope, 'list directives').get();
    }

    /**
     * Adds a directive to a scope. Input is validated via `validateDirectiveInput()`.
     *
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If the scope or the input is invalid.
     */
    addDirective(projectId: string, scope: DirectiveScope, input: AgentDirectiveInput): AgentDirective {
        const ctx = this.resolveDirectiveScope(projectId, scope, 'add directive');
        const list = ctx.get();
        const valid = validateDirectiveInput(input, list);
        const now = this.now();
        const directive: AgentDirective = { Id: randomUUID(), ...valid, DateModified: now };

        ctx.set([...list, directive], now);
        ctx.project.DateModified = now;
        this.saveProject(ctx.project);
        return directive;
    }

    /**
     * Replaces the text of a directive.
     *
     * @throws {NotFoundError} If the project, workspace or directive does not exist.
     * @throws {Error} If the scope or the input is invalid.
     */
    updateDirective(
        projectId: string,
        scope: DirectiveScope,
        directiveId: string,
        input: AgentDirectiveInput,
    ): AgentDirective {
        const ctx = this.resolveDirectiveScope(projectId, scope, 'update directive');
        const list = ctx.get();
        const idx = list.findIndex((d) => d.Id === directiveId);
        if (idx === -1) {
            throw new NotFoundError(`Directive "${directiveId}" does not exist in project "${projectId}".`);
        }

        const valid = validateDirectiveInput(input, list.filter((d) => d.Id !== directiveId));
        const now = this.now();
        const updated: AgentDirective = { Id: directiveId, ...valid, DateModified: now };

        ctx.set(list.map((d, i) => (i === idx ? updated : d)), now);
        ctx.project.DateModified = now;
        this.saveProject(ctx.project);
        return updated;
    }

    /**
     * Removes a directive and returns it.
     *
     * @throws {NotFoundError} If the project, workspace or directive does not exist.
     * @throws {Error} If the scope is invalid.
     */
    removeDirective(projectId: string, scope: DirectiveScope, directiveId: string): AgentDirective {
        const ctx = this.resolveDirectiveScope(projectId, scope, 'remove directive');
        const list = ctx.get();
        const removed = list.find((d) => d.Id === directiveId);
        if (!removed) {
            throw new NotFoundError(`Directive "${directiveId}" does not exist in project "${projectId}".`);
        }

        const now = this.now();
        ctx.set(list.filter((d) => d.Id !== directiveId), now);
        ctx.project.DateModified = now;
        this.saveProject(ctx.project);
        return removed;
    }

    /**
     * Updates the `LastActivity` timestamp on a project without touching
     * `DateModified`.
     *
     * - Delegates to the owning backend's `writeLocalState`, which writes
     *   nothing when `value` already equals the stored `LastActivity`.
     * - Silently returns when the project ID does not exist or its store is
     *   unavailable (polling must not fail).
     *
     * @param id    The project ID to update.
     * @param value An ISO 8601 timestamp string (e.g. `"2024-03-15T12:34:56.000Z"`).
     *   In practice this value is always sourced from `GitStatusInfo.lastActivity`,
     *   which is derived from a git commit timestamp and normalised to a consistent
     *   UTC offset by the git layer.  No format validation is performed here — the
     *   caller is responsible for passing a well-formed ISO 8601 string.
     * @returns void — intentionally does not return the updated project.
     *   Use `getById()` if you need the full project data after the update.
     */
    updateLastActivity(id: string, value: string): void {
        try {
            const backend = this.registry.backendOf(id);
            if (backend === undefined) {
                return;
            }
            backend.writeLocalState(id, { LastActivity: value });
        } catch (err) {
            if (err instanceof StoreUnavailableError) {
                return;
            }
            throw err;
        }
    }

    // -------------------------------------------------------------------------
    // Workspace storage helpers (used exclusively by WorkspaceManager)
    // -------------------------------------------------------------------------

    /**
     * Adds a new workspace entry to the project's Workspaces map and persists it.
     * No format or uniqueness validation is performed — WorkspaceManager is
     * responsible for all business-rule checks before calling this method.
     *
     * @throws {Error} If the project does not exist.
     */
    addWorkspace(projectId: string, workspaceId: string, workspace: ProjectWorkspace): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot addWorkspace: project with ID "${projectId}" does not exist.`);
        }
        if (!isValidWorkspaceId(workspaceId)) {
            throw new Error(`Cannot addWorkspace: invalid workspace ID "${workspaceId}".`);
        }
        project.Workspaces[workspaceId] = workspace;
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    /**
     * Applies partial field updates to an existing workspace entry and persists the project.
     *
     * **Intentional design:** No workspace-existence check is performed here.
     * `WorkspaceManager.update()` always validates that the workspace exists
     * before calling this helper, so the check is not duplicated at the storage
     * layer. This helper is package-internal (used exclusively by
     * WorkspaceManager) — callers that bypass WorkspaceManager must perform
     * their own existence check before invoking this method.
     *
     * Note: `renameWorkspace()` does include a defensive null guard because it
     * also needs to access the workspace entry to move it — the guard there
     * serves a structural role, not just a validation one.
     *
     * @throws {Error} If the project does not exist.
     */
    updateWorkspace(
        projectId: string,
        workspaceId: string,
        changes: Partial<Pick<ProjectWorkspace, 'Description' | 'DateModified' | 'Notes'>>,
    ): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot updateWorkspace: project with ID "${projectId}" does not exist.`);
        }
        const ws = getOwn(project.Workspaces, workspaceId);
        if (!ws) {
            throw new NotFoundError(`Cannot updateWorkspace: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        if (changes.Description !== undefined) {
            ws.Description = changes.Description;
        }
        if (changes.Notes !== undefined) {
            ws.Notes = changes.Notes;
        }
        if (changes.DateModified !== undefined) {
            ws.DateModified = changes.DateModified;
        }
        project.DateModified = this.now();
        this.saveProject(project);
        if (changes.Notes !== undefined) {
            // A folder store keeps Notes machine-local: the shared write above
            // ignored them, so they go to the overlay.
            this.applyLocalNotes(projectId, { [workspaceId]: changes.Notes });
        }
        return project;
    }

    /**
     * Sets a workspace's Notes, the explicit Notes-only operation.
     *
     * - Folder-store project: writes only the machine-local overlay
     *   (`writeLocalState`); no `DateModified` is bumped and `project.json`
     *   stays byte-identical.
     * - Default-store project: today's load-modify-save, bumping the workspace
     *   and project `DateModified`.
     *
     * @returns The project including the new note.
     * @throws {NotFoundError} If the project or the workspace does not exist.
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    setWorkspaceNotes(projectId: string, workspaceId: string, notes: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot setWorkspaceNotes: project with ID "${projectId}" does not exist.`);
        }
        const ws = getOwn(project.Workspaces, workspaceId);
        if (!ws) {
            throw new NotFoundError(`Cannot setWorkspaceNotes: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        const backend = this.registry.backendOf(projectId);
        if (backend === undefined) {
            throw new NotFoundError(`Cannot setWorkspaceNotes: project with ID "${projectId}" does not exist.`);
        }
        ws.Notes = notes;
        if (backend.kind === 'folder') {
            backend.writeLocalState(projectId, { Notes: { [workspaceId]: notes } });
            return project;
        }
        const now = this.now();
        ws.DateModified = now;
        project.DateModified = now;
        this.saveProject(project);
        return project;
    }

    /**
     * Applies a Notes patch to the machine-local overlay when the project
     * lives in a folder store; a default-store project keeps Notes inline in
     * the record, so nothing extra is needed there.
     */
    private applyLocalNotes(projectId: string, notes: Record<string, string | null>): void {
        const backend = this.registry.backendOf(projectId);
        if (backend === undefined || backend.kind !== 'folder') {
            return;
        }
        backend.writeLocalState(projectId, { Notes: notes });
    }

    /**
     * Removes a workspace entry from the project's Workspaces map and persists the project.
     * No STABLE-protection check is performed — WorkspaceManager handles that.
     *
     * @throws {Error} If the project does not exist.
     */
    removeWorkspace(projectId: string, workspaceId: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot removeWorkspace: project with ID "${projectId}" does not exist.`);
        }
        if (!hasOwnKey(project.Workspaces, workspaceId)) {
            throw new NotFoundError(`Cannot removeWorkspace: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete project.Workspaces[workspaceId];
        project.DateModified = this.now();
        this.saveProject(project);
        this.applyLocalNotes(projectId, { [workspaceId]: null });
        return project;
    }

    /**
     * Renames a workspace key in the Workspaces map, updates the entry's
     * `DateModified` to the supplied timestamp, and persists the project.
     * Uniqueness checks stay with WorkspaceManager; the new ID's format is
     * re-validated here so a direct caller cannot write an invalid key.
     *
     * @throws {Error} If `newId` is not a valid workspace ID.
     * @throws {Error} If the project does not exist.
     */
    renameWorkspace(
        projectId: string,
        oldId: string,
        newId: string,
        dateModified: string,
    ): ProjectData {
        if (!isValidWorkspaceId(newId)) {
            throw new Error(`Cannot renameWorkspace: invalid workspace ID "${newId}".`);
        }
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot renameWorkspace: project with ID "${projectId}" does not exist.`);
        }
        const ws = getOwn(project.Workspaces, oldId);
        if (!ws) {
            throw new NotFoundError(`Cannot renameWorkspace: workspace "${oldId}" does not exist in project "${projectId}".`);
        }
        ws.DateModified = dateModified;
        project.Workspaces[newId] = ws;
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete project.Workspaces[oldId];
        project.DateModified = this.now();
        this.saveProject(project);
        // Shared record first, then the overlay re-key in one patch. A failing
        // overlay write propagates and leaves the note under the old key.
        const rekey: Record<string, string | null> = { [oldId]: null };
        if (typeof ws.Notes === 'string') {
            rekey[newId] = ws.Notes;
        }
        this.applyLocalNotes(projectId, rekey);
        return project;
    }

    // -------------------------------------------------------------------------
    // Moving between stores
    // -------------------------------------------------------------------------

    /**
     * Moves a project to another store: copy, verify, then delete the source.
     * Workspace folders and generated files are untouched; Notes and
     * `LastActivity` follow the project.
     *
     * A failure after the copy leaves the project in both stores; calling
     * `moveToStore` again with the same target resumes idempotently. A
     * verification failure removes the partial target copy.
     *
     * @throws {NotFoundError} If the project or the target store does not exist.
     * @throws {Error} If the project already lives in the target store.
     * @throws {StoreUnavailableError|StoreReadOnlyError} If the target is not `ready`, or the source cannot be deleted from.
     * @throws {StoreConflictError} If the target's alias map collides with a repository of the project.
     */
    moveToStore(projectId: string, targetStoreId: string): ProjectData {
        const target = this.registry.getBackend(targetStoreId);
        if (target === undefined) {
            throw new NotFoundError(`Store "${targetStoreId}" does not exist.`);
        }
        const located = this.requireLocatedBackend(
            projectId,
            `Cannot move: project with ID "${projectId}" does not exist.`,
        );

        // An interrupted earlier move leaves the project in the source and the target.
        let source = located;
        if (source.storeId === targetStoreId) {
            const other = this.registry.holdersOf(projectId).find((b) => b.storeId !== targetStoreId);
            if (other === undefined) {
                throw new Error(`Project "${projectId}" already lives in store "${targetStoreId}".`);
            }
            source = other;
        }

        const targetStatus = target.describe();
        if (targetStatus.status !== 'ready') {
            if (isUnavailableStoreStatus(targetStatus.status)) {
                throw new StoreUnavailableError(
                    `Store "${targetStoreId}" is not available at "${targetStatus.rootPath}" (status: ${targetStatus.status}).`,
                );
            }
            throw new StoreReadOnlyError(
                `Store "${targetStoreId}" is not ready (status: ${targetStatus.status}); it cannot receive a project.`,
            );
        }
        if (!source.describe().writable) {
            throw new StoreReadOnlyError(
                `Project "${projectId}" lives in store "${source.storeId}", which is read-only; it cannot be moved out.`,
            );
        }

        const data = source.read(projectId);
        if (data === undefined) {
            throw new NotFoundError(`Cannot move: project with ID "${projectId}" does not exist.`);
        }
        const localState = source.readLocalState(projectId);

        // Copy. A folder target ignores machine-local fields in `write`, so the
        // local state is applied explicitly; the default store keeps it inline.
        // A collision throws from `write` before anything is written or deleted.
        this.withSnapshot(target, () => {
            target.write(data);
            const patch: ProjectLocalStatePatch = { Notes: { ...localState.Notes } };
            if (localState.LastActivity !== undefined) {
                patch.LastActivity = localState.LastActivity;
            }
            target.writeLocalState(projectId, patch);
        });

        // Verify.
        const copy = target.read(projectId);
        const copyState = target.readLocalState(projectId);
        const verified =
            copy !== undefined &&
            isDeepStrictEqual(ProjectManager.sharedView(copy), ProjectManager.sharedView(data)) &&
            isDeepStrictEqual({ ...copyState.Notes }, { ...localState.Notes }) &&
            copyState.LastActivity === localState.LastActivity;
        if (!verified) {
            this.withSnapshot(target, () => target.remove(projectId));
            throw new Error(
                `Cannot move project "${projectId}" to store "${targetStoreId}": the copy did not match the original. ` +
                `The partial copy was removed and the project is unchanged.`,
            );
        }

        // Delete the source.
        this.withSnapshot(source, () => source.remove(projectId));
        return copy;
    }

    /** A project without its machine-local fields, for comparing shared content. */
    private static sharedView(project: ProjectData): unknown {
        const view = JSON.parse(JSON.stringify(project)) as ProjectData;
        delete view.LastActivity;
        for (const ws of Object.values(view.Workspaces)) {
            delete ws.Notes;
        }
        return view;
    }
}
