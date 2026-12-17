/**
 * Store lifecycle orchestration: preview, create, connect (trust-gated),
 * edit, registration-only disconnect, repository alias editing, refresh,
 * acknowledge (content review) and project move.
 *
 * Materialize and store-wide regeneration are the separate
 * `StoreMaterializeOrchestrator`; this class needs no repository writes and
 * therefore receives the repositories as a read-only lookup.
 *
 * **Trust gate.** The server has no authentication, so `connectStore`
 * enforces `trustAcknowledged === true` itself; a GUI warning alone would be
 * bypassable by any local caller. Connect, disconnect, create, edit, alias
 * changes and acknowledge are audit-logged (`Source: 'store-audit'`).
 *
 * **Disconnect is registration-only.** It removes the entry from the `stores`
 * list of `config.json` and nothing else: the store folder, the project and
 * workspace files and `stores-state/{id}.json` are never touched, so a later
 * reconnect restores Notes, Activity and aliases.
 *
 * **Write order of `editStore`.** The marker (shared, in the store tree) is
 * written first and the registration mirror (`config.json`) second, so a
 * failing marker write leaves the mirror untouched.
 *
 * Orchestration layer: composes the registry, the model managers and the error log.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MAX_STORE_DESCRIPTION_LENGTH } from '../config/config.constants.js';
import type { AppConfig, StoreRegistrationConfig } from '../config/config.types.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import { NotFoundError, StoreConflictError, StoreReadOnlyError } from '../errors.js';
import { classifyTemplateFile, type FileTemplate } from '../models/template/file-template.js';
import { customFileRelativePath, type CustomFile } from '../models/project/custom-file.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { ProjectData } from '../models/project/project.types.js';
import { FolderProjectStore } from '../models/store/folder-project-store.js';
import type { RepositoryAlias } from '../models/store/repository-alias.js';
import { StoreLocalState } from '../models/store/store-local-state.js';
import { MAX_STORE_NAME_LENGTH, serialiseStoreMarker } from '../models/store/store-marker.js';
import { readStoreMarkerAt } from '../models/store/store-marker-reader.js';
import type { StoreRegistry } from '../models/store/store-registry.js';
import { STORE_DISCONNECT_NOTICE, STORE_TRUST_WARNING } from '../models/store/store-trust.js';
import {
    DEFAULT_STORE_ID,
    STORE_FOLDER_NAME,
    STORE_MARKER_KIND,
    STORE_PROJECTS_DIR,
    STORE_SCHEMA_VERSION,
    type LocalRepositoryLookup,
    type StoreMarker,
    type StoreProblem,
    type StoreStatusCode,
    type StoreSummary,
} from '../models/store/store.types.js';
import { ensureDirectory } from '../storage/json-storage.js';
import { normalizeDescription } from '../utils/description.js';
import { bestEffortRealpath, pathsOverlap } from '../utils/path-guard.js';
import { isValidKebabCase } from '../utils/slug.js';

/** `Source` of every audit entry written by this orchestrator. */
export const STORE_AUDIT_SOURCE = 'store-audit';

/**
 * Appends one `store-audit` entry. Never throws: a failing audit write is
 * reported on stderr and must not fail the audited operation.
 */
export function appendStoreAudit(
    errorLogManager: Pick<ErrorLogManager, 'append'>,
    operation: string,
    storeId: string,
    message: string,
    details: Record<string, unknown> = {},
): void {
    try {
        errorLogManager.append({
            Severity: 'audit',
            Source: STORE_AUDIT_SOURCE,
            Operation: operation,
            Context: {},
            Message: message,
            Details: JSON.stringify({ StoreId: storeId, ...details }),
        });
    } catch (error) {
        process.stderr.write(`[store-audit] could not write the audit entry for "${operation}": ${errorMessage(error)}\n`);
    }
}

/** Statuses of a previewed store in which it may be connected. */
const CONNECTABLE_STATUSES: ReadonlySet<StoreStatusCode> = new Set<StoreStatusCode>([
    'ready',
    'read-only',
    'unsupported-version',
]);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Everything the orchestrator needs; every field is required. */
export interface StoreOrchestratorDeps {
    /** The shared store registry (the same instance `projectManager` uses). */
    registry: StoreRegistry;

    projectManager: ProjectManager;

    /** This machine's repositories, read-only (alias target validation). */
    repositories: LocalRepositoryLookup;

    /** Receives the `store-audit` entries. */
    errorLogManager: ErrorLogManager;

    /** The two folders a store root must not overlap. */
    locations: Pick<AppConfig, 'storageFolder' | 'projectsFolder'>;
}

/** A custom file of a previewed project. */
export interface StorePreviewCustomFile {
    /** Set for a workspace-level file: the one workspace it is written to. Absent for a project file (every workspace). */
    workspace?: string;
    path: string;
    label: string;

    /** True for a script (shebang or executable extension), see `classifyTemplateFile`. */
    executable: boolean;

    /**
     * True when the path is tool configuration that may run code automatically
     * (see `classifyTemplateFile`). A heuristic flag, never a rejection.
     */
    autoExecuting: boolean;
}

/** A file template of a previewed store; classified like a custom file at its default path. */
export interface StorePreviewTemplate {
    id: string;
    /** Default path (`directory/fileName`). */
    path: string;
    label: string;
    executable: boolean;
    autoExecuting: boolean;
}

/** A repository named by a previewed project. */
export interface StorePreviewRepository {
    id: string;
    name: string;
    url: string;
}

/** One project of a previewed store, summarised for the trust decision. */
export interface StorePreviewProject {
    id: string;
    name: string;
    directives: {
        /** Project-wide directives. */
        project: number;
        /** Directives across all workspaces. */
        workspaces: number;
    };
    customFiles: StorePreviewCustomFile[];
    repositories: StorePreviewRepository[];
}

/** A project ID that is already held by another store. */
export interface StoreConflictEntry {
    projectId: string;
    ownerStoreId: string;
}

/** Result of {@link StoreOrchestrator.previewStore}. Nothing is registered or written. */
export interface StorePreview {
    /** The resolved absolute path that was previewed. */
    path: string;

    marker: { id: string; name: string; description?: string };
    status: StoreStatusCode;
    problems: StoreProblem[];
    projects: StorePreviewProject[];

    /** The store's file templates. */
    templates: StorePreviewTemplate[];

    /** Project IDs already held by a registered store other than the one with the marker's ID. */
    conflicts: StoreConflictEntry[];

    /** True when a store with the marker's ID is already registered. */
    idRegistered: boolean;

    /** True when `stores-state/{marker.id}.json` already exists (a reconnect restores it). */
    hasLocalState: boolean;
}

/** Input of {@link StoreOrchestrator.createStore}. */
export interface CreateStoreInput {
    path: string;
    id: string;
    name: string;
    description?: string;
}

/** Input of {@link StoreOrchestrator.editStore}. An empty `description` clears it. */
export interface EditStoreInput {
    name?: string;
    description?: string;
    path?: string;

    /**
     * Must be `true` when `path` re-points the store to a different folder:
     * the new folder's content is brought in just as when connecting.
     */
    trustAcknowledged?: boolean;
}

/**
 * Thrown by {@link StoreOrchestrator.editStore} when a re-point is requested
 * without `trustAcknowledged: true`. Carries the trust text and the preview of
 * the new folder so REST and the CLI can show them and ask again. Deliberately
 * not a `ConflictError`: it is a missing consent, not a state clash.
 */
export class StoreTrustRequiredError extends Error {
    constructor(
        storeId: string,
        /** {@link STORE_TRUST_WARNING}. */
        readonly warning: string,
        /** Preview of the folder the store would be re-pointed to. */
        readonly preview: StorePreview,
    ) {
        super(`Re-pointing store "${storeId}" requires an explicit trust acknowledgement. ${warning}`);
        this.name = 'StoreTrustRequiredError';
    }
}

/** Result of {@link StoreOrchestrator.disconnectStore}. */
export interface StoreDisconnectResult {
    storeId: string;

    /** Project IDs that disappear from this machine's lists. */
    vanishedProjectIds: string[];

    /** {@link STORE_DISCONNECT_NOTICE}: what is left untouched. */
    notice: string;
}

/** A repository alias with its dangling state. */
export interface StoreAliasEntry extends RepositoryAlias {
    /** True when the target repository is no longer registered. */
    dangling: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Validates a store display name. @returns The trimmed name. */
function validateName(value: unknown): string {
    if (typeof value !== 'string') {
        throw new Error('Store name must be a string.');
    }
    const name = value.trim();
    if (name.length < 1 || name.length > MAX_STORE_NAME_LENGTH) {
        throw new Error(`Store name must be 1-${MAX_STORE_NAME_LENGTH} characters.`);
    }
    return name;
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

export class StoreOrchestrator {
    private readonly registry: StoreRegistry;
    private readonly projectManager: ProjectManager;
    private readonly repositories: LocalRepositoryLookup;
    private readonly errorLogManager: ErrorLogManager;
    private readonly locations: Pick<AppConfig, 'storageFolder' | 'projectsFolder'>;

    constructor(deps: StoreOrchestratorDeps) {
        this.registry = deps.registry;
        this.projectManager = deps.projectManager;
        this.repositories = deps.repositories;
        this.errorLogManager = deps.errorLogManager;
        this.locations = deps.locations;
    }

    // -------------------------------------------------------------------------
    // Audit
    // -------------------------------------------------------------------------

    private audit(operation: string, storeId: string, message: string, details: Record<string, unknown> = {}): void {
        appendStoreAudit(this.errorLogManager, operation, storeId, message, details);
    }

    // -------------------------------------------------------------------------
    // Lookup helpers
    // -------------------------------------------------------------------------

    /** @throws {StoreReadOnlyError} For the default store. @throws {NotFoundError} For an unregistered store. */
    private requireRegistration(storeId: string, action: string): StoreRegistrationConfig {
        if (storeId === DEFAULT_STORE_ID) {
            throw new StoreReadOnlyError(`The default store cannot be ${action}.`);
        }
        const registration = this.registry.registrations().find((candidate) => candidate.id === storeId);
        if (registration === undefined) {
            throw new NotFoundError(`Store "${storeId}" is not registered.`);
        }
        return registration;
    }

    private localStateOf(storeId: string): StoreLocalState {
        return new StoreLocalState(this.locations.storageFolder, storeId);
    }

    private openFolder(registration: StoreRegistrationConfig): FolderProjectStore {
        return new FolderProjectStore(
            registration,
            this.localStateOf(registration.id),
            this.repositories,
            this.locations,
        );
    }

    /**
     * Project IDs of `candidateIds` that another store already holds (or, from
     * its last-known snapshot, reserves). `excludeStoreId` is the store being
     * edited, whose own copies are not conflicts.
     */
    private findConflicts(candidateIds: string[], excludeStoreId?: string): StoreConflictEntry[] {
        const conflicts: StoreConflictEntry[] = [];
        for (const projectId of candidateIds) {
            const holder = this.registry.holdersOf(projectId).find((backend) => backend.storeId !== excludeStoreId);
            let ownerStoreId = holder?.storeId;
            if (ownerStoreId === undefined) {
                const location = this.registry.locate(projectId);
                if (location !== undefined && location.storeId !== excludeStoreId) ownerStoreId = location.storeId;
            }
            if (ownerStoreId !== undefined) conflicts.push({ projectId, ownerStoreId });
        }
        return conflicts;
    }

    private throwOnConflicts(conflicts: StoreConflictEntry[]): void {
        if (conflicts.length === 0) return;
        const list = conflicts.map((c) => `"${c.projectId}" (held by store "${c.ownerStoreId}")`).join(', ');
        throw new StoreConflictError(`Project IDs already in use by another store: ${list}.`);
    }

    /** @throws {StoreConflictError} If another registration resolves to the same real folder. */
    private assertPathNotRegistered(root: string, exceptStoreId?: string): void {
        const real = bestEffortRealpath(root);
        for (const registration of this.registry.registrations()) {
            if (registration.id === exceptStoreId) continue;
            if (bestEffortRealpath(path.resolve(registration.path)) === real) {
                throw new StoreConflictError(`The folder "${root}" is already registered as store "${registration.id}".`);
            }
        }
    }

    // -------------------------------------------------------------------------
    // Preview
    // -------------------------------------------------------------------------

    /**
     * Inspects a store folder without registering or writing anything: the
     * marker, a summary of every valid project (for the trust decision), ID
     * conflicts with the registered stores and whether machine-local state
     * already exists for the marker's ID.
     *
     * @throws {Error} If the folder has no readable, supported store marker.
     */
    previewStore(storePath: string): StorePreview {
        if (typeof storePath !== 'string' || storePath.trim() === '') {
            throw new Error('A store path is required.');
        }
        const root = path.resolve(storePath);
        const read = readStoreMarkerAt(root);
        if (!read.ok) {
            throw new Error(
                read.stage === 'read'
                    ? `"${root}" is not a project store: ${read.message}`
                    : `"${root}" is not a usable project store: ${read.message}`,
            );
        }
        const marker = read.marker;
        const backend = this.openFolder({ id: marker.Id, path: root });
        const status = backend.describe();

        const projects: StorePreviewProject[] = [];
        for (const entry of backend.list().entries) {
            const parsed = backend.readStoreSide(entry.Id);
            if (parsed === undefined) continue;
            projects.push(this.summariseProject(parsed.project, parsed.references));
        }

        const templates = backend.listTemplates().templates.map((template) => previewTemplate(template));

        const preview: StorePreview = {
            path: root,
            marker: { id: marker.Id, name: marker.Name },
            status: status.status,
            problems: status.problems,
            projects,
            templates,
            conflicts: this.findConflicts(projects.map((project) => project.id), marker.Id),
            idRegistered: this.registry.registrations().some((registration) => registration.id === marker.Id),
            hasLocalState: fs.existsSync(this.localStateOf(marker.Id).getFilePath()),
        };
        if (marker.Description !== undefined) preview.marker.description = marker.Description;
        return preview;
    }

    private summariseProject(
        project: ProjectData,
        references: ReadonlyArray<{ Id: string; Name: string; Url: string }>,
    ): StorePreviewProject {
        const workspaceDirectives = Object.values(project.Workspaces)
            .reduce((total, workspace) => total + (workspace.Directives?.length ?? 0), 0);
        return {
            id: project.Id,
            name: project.Name,
            directives: { project: project.Directives?.length ?? 0, workspaces: workspaceDirectives },
            customFiles: [
                ...(project.CustomFiles ?? []).map((file) => previewFile(file)),
                ...Object.entries(project.Workspaces).flatMap(([workspaceId, workspace]) =>
                    (workspace.CustomFiles ?? []).map((file) => previewFile(file, workspaceId))),
            ],
            repositories: references.map((ref) => ({ id: ref.Id, name: ref.Name, url: ref.Url })),
        };
    }

    // -------------------------------------------------------------------------
    // Create
    // -------------------------------------------------------------------------

    /**
     * Creates a new store in a new or empty folder, registers it and records
     * its (empty) content as reviewed.
     *
     * Refuses, writing nothing: an invalid ID/name/description, a registered
     * ID, an ID for which machine-local state already exists (a stale overlay
     * would be inherited by the new store), a path overlapping the storage or
     * projects folder, a folder registered already, and a non-empty folder.
     */
    createStore(input: CreateStoreInput): StoreSummary {
        const id = typeof input.id === 'string' ? input.id : '';
        if (!isValidKebabCase(id)) {
            throw new Error('Store ID must be a kebab-case string.');
        }
        if (id === DEFAULT_STORE_ID) {
            throw new Error(`Store ID "${DEFAULT_STORE_ID}" is reserved.`);
        }
        if (typeof input.path !== 'string' || input.path.trim() === '') {
            throw new Error('A store path is required.');
        }

        const marker: StoreMarker = {
            Kind: STORE_MARKER_KIND,
            Id: id,
            Name: validateName(input.name),
            SchemaVersion: STORE_SCHEMA_VERSION,
        };
        const description = normalizeDescription(input.description, MAX_STORE_DESCRIPTION_LENGTH, 'Store');
        if (description !== undefined) marker.Description = description;
        serialiseStoreMarker(marker); // Validates before anything is written.

        if (this.registry.registrations().some((registration) => registration.id === id)) {
            throw new StoreConflictError(`A store with the ID "${id}" is already registered.`);
        }
        if (fs.existsSync(this.localStateOf(id).getFilePath())) {
            throw new StoreConflictError(
                `Machine-local state for a store "${id}" already exists (stores-state/${id}.json); ` +
                'choose another ID, or connect the original store folder to reuse that state.',
            );
        }

        const root = path.resolve(input.path);
        for (const [label, other] of [
            ['storage folder', this.locations.storageFolder],
            ['projects folder', this.locations.projectsFolder],
        ] as const) {
            if (pathsOverlap(root, other)) {
                throw new Error(`The store folder "${root}" overlaps the ${label} "${other}".`);
            }
        }
        this.assertPathNotRegistered(root);

        const rootExisted = fs.existsSync(root);
        if (rootExisted) {
            if (!fs.statSync(root).isDirectory()) {
                throw new Error(`"${root}" is not a folder.`);
            }
            if (fs.readdirSync(root).length > 0) {
                throw new Error(
                    `The folder "${root}" is not empty. A store needs a new or empty folder; ` +
                    'to use an existing store, connect it instead.',
                );
            }
        }

        const registration: StoreRegistrationConfig = { id, path: root };
        if (description !== undefined) registration.description = description;
        try {
            fs.mkdirSync(root, { recursive: true });
            this.openFolder(registration).writeMarker(marker);
            ensureDirectory(path.join(root, STORE_FOLDER_NAME, STORE_PROJECTS_DIR));
            this.registry.registerStore(registration);
            this.registry.acknowledge(id);
            this.registry.refreshSnapshot(id);
        } catch (error) {
            this.rollbackCreate(root, rootExisted, id);
            throw error;
        }

        this.audit('create-store', id, `Created store "${id}" at "${root}".`, { Path: root });
        return this.registry.describe(id);
    }

    /** Removes what a failed {@link createStore} wrote (the folder was empty or new, so this is safe). */
    private rollbackCreate(root: string, rootExisted: boolean, id: string): void {
        try {
            if (this.registry.registrations().some((registration) => registration.id === id)) {
                this.registry.unregisterStore(id);
            }
            fs.rmSync(path.join(root, STORE_FOLDER_NAME), { recursive: true, force: true });
            if (!rootExisted) fs.rmSync(root, { recursive: true, force: true });
        } catch {
            // Best effort: the original error is the one worth reporting.
        }
    }

    // -------------------------------------------------------------------------
    // Connect
    // -------------------------------------------------------------------------

    /**
     * Registers an existing store folder. Requires `trustAcknowledged === true`.
     * All checks run before anything is registered, so a rejection leaves
     * nothing behind.
     *
     * @throws {Error} If trust was not acknowledged, or the folder is not a usable store.
     * @throws {StoreConflictError} If the ID or path is registered already, or any project ID
     *         collides with another store (every collision is listed).
     */
    connectStore(storePath: string, trustAcknowledged: boolean): StoreSummary {
        if (trustAcknowledged !== true) {
            throw new Error(`Connecting a store requires an explicit trust acknowledgement. ${STORE_TRUST_WARNING}`);
        }
        const preview = this.previewStore(storePath);
        const id = preview.marker.id;
        if (preview.idRegistered) {
            throw new StoreConflictError(`A store with the ID "${id}" is already registered.`);
        }
        if (!CONNECTABLE_STATUSES.has(preview.status)) {
            const detail = preview.problems.length > 0 ? ` ${preview.problems[0].message}` : '';
            throw new Error(`The store at "${preview.path}" cannot be connected (status: ${preview.status}).${detail}`);
        }
        this.assertPathNotRegistered(preview.path);
        this.throwOnConflicts(preview.conflicts);

        const registration: StoreRegistrationConfig = { id, path: preview.path };
        if (preview.marker.description !== undefined) registration.description = preview.marker.description;
        this.registry.registerStore(registration);
        try {
            this.registry.acknowledge(id);
            this.registry.refreshSnapshot(id);
        } catch (error) {
            try {
                this.registry.unregisterStore(id);
            } catch {
                // Best effort rollback.
            }
            throw error;
        }

        this.audit('connect-store', id, `Connected store "${id}" at "${preview.path}" (trust acknowledged).`, {
            Path: preview.path,
            ProjectIds: preview.projects.map((project) => project.id),
            Fingerprint: this.registry.fingerprintOf(id),
        });
        return this.registry.describe(id);
    }

    // -------------------------------------------------------------------------
    // Edit
    // -------------------------------------------------------------------------

    /**
     * Changes a store's name and description (the shared marker, then the
     * registration mirror) and/or re-points it to another folder.
     *
     * Name and description are validated before any write. A marker change
     * needs a writable store. A re-point requires the marker at the new path
     * to carry the same ID and no project ID to collide with another store.
     *
     * @throws {NotFoundError} If the store is not registered.
     * @throws {StoreReadOnlyError} For the default store, or when a marker change is needed on a non-writable store.
     * @throws {StoreConflictError} On an ID conflict at the new path.
     * @throws {StoreTrustRequiredError} On a re-point without `trustAcknowledged: true`
     *         (thrown after the preview and conflict checks, before anything is written).
     */
    editStore(storeId: string, changes: EditStoreInput): StoreSummary {
        const registration = this.requireRegistration(storeId, 'edited');

        const name = changes.name === undefined ? undefined : validateName(changes.name);
        let description: string | undefined;
        const descriptionChanged = changes.description !== undefined;
        if (descriptionChanged) {
            description = normalizeDescription(changes.description, MAX_STORE_DESCRIPTION_LENGTH, 'Store');
        }
        if (changes.path !== undefined && (typeof changes.path !== 'string' || changes.path.trim() === '')) {
            throw new Error('A store path must be a non-empty string.');
        }

        let target = registration;
        let repointed = false;
        if (changes.path !== undefined) {
            const newRoot = path.resolve(changes.path);
            if (newRoot !== path.resolve(registration.path)) {
                this.assertPathNotRegistered(newRoot, storeId);
                const preview = this.previewStore(newRoot);
                if (preview.marker.id !== storeId) {
                    throw new Error(
                        `The store at "${newRoot}" has the ID "${preview.marker.id}", not "${storeId}"; it cannot replace this store.`,
                    );
                }
                if (!CONNECTABLE_STATUSES.has(preview.status)) {
                    const detail = preview.problems.length > 0 ? ` ${preview.problems[0].message}` : '';
                    throw new Error(`The store at "${newRoot}" cannot be used (status: ${preview.status}).${detail}`);
                }
                this.throwOnConflicts(this.findConflicts(preview.projects.map((project) => project.id), storeId));
                if (changes.trustAcknowledged !== true) {
                    throw new StoreTrustRequiredError(storeId, STORE_TRUST_WARNING, preview);
                }
                target = { ...registration, path: newRoot };
                repointed = true;
            }
        }

        const backend = this.openFolder(target);
        const currentMarker = backend.getMarker();
        const nextName = name ?? currentMarker?.Name;
        const nextDescription = descriptionChanged ? description : currentMarker?.Description;
        const markerNeedsWrite = currentMarker !== undefined && (
            nextName !== currentMarker.Name || nextDescription !== currentMarker.Description
        );

        if (markerNeedsWrite) {
            const status = backend.describe();
            if (!status.writable) {
                const detail = status.problems.length > 0 ? ` ${status.problems[0].message}` : '';
                throw new StoreReadOnlyError(
                    `Store "${storeId}" is not writable (status: ${status.status}); it cannot be edited.${detail}`,
                );
            }
            const marker: StoreMarker = {
                Kind: STORE_MARKER_KIND,
                Id: storeId,
                Name: nextName as string,
                SchemaVersion: STORE_SCHEMA_VERSION,
            };
            if (nextDescription !== undefined) marker.Description = nextDescription;
            backend.writeMarker(marker); // Marker first: a failure leaves the mirror untouched.
        } else if (currentMarker === undefined && (name !== undefined || descriptionChanged)) {
            const status = backend.describe();
            throw new StoreReadOnlyError(
                `Store "${storeId}" is not writable (status: ${status.status}); it cannot be edited.`,
            );
        }

        if (repointed || markerNeedsWrite || (descriptionChanged && nextDescription !== registration.description)) {
            this.registry.updateRegistration(storeId, {
                ...(repointed ? { path: target.path } : {}),
                description: nextDescription,
            });
        }
        if (repointed) {
            this.registry.acknowledge(storeId);
            this.registry.refreshSnapshot(storeId);
        }

        this.audit('edit-store', storeId, `Edited store "${storeId}".`, {
            ...(name !== undefined ? { Name: name } : {}),
            ...(descriptionChanged ? { DescriptionChanged: true } : {}),
            ...(repointed ? { Path: target.path, TrustAcknowledged: true } : {}),
        });
        return this.registry.describe(storeId);
    }

    // -------------------------------------------------------------------------
    // Disconnect
    // -------------------------------------------------------------------------

    /**
     * Reports what {@link disconnectStore} would do without changing anything:
     * the projects that would disappear from this machine's lists.
     *
     * @throws {NotFoundError} If the store is not registered.
     * @throws {StoreReadOnlyError} For the default store.
     */
    previewDisconnect(storeId: string): StoreDisconnectResult {
        this.requireRegistration(storeId, 'disconnected');

        const vanished = new Set<string>();
        const backend = this.registry.getBackend(storeId);
        for (const entry of backend?.list().entries ?? []) vanished.add(entry.Id);
        const state = this.localStateOf(storeId);
        for (const known of state.getKnownProjects() ?? []) vanished.add(known.Id);

        return { storeId, vanishedProjectIds: [...vanished].sort(), notice: STORE_DISCONNECT_NOTICE };
    }

    /**
     * Removes the registration of a store and nothing else (see the module
     * comment). Never touches the store folder, project files, workspace
     * folders, generated files or `stores-state/`.
     *
     * @throws {NotFoundError} If the store is not registered.
     * @throws {StoreReadOnlyError} For the default store.
     */
    disconnectStore(storeId: string): StoreDisconnectResult {
        const { vanishedProjectIds } = this.previewDisconnect(storeId);

        this.registry.unregisterStore(storeId);

        this.audit('disconnect-store', storeId, `Disconnected store "${storeId}" (registration removed only).`, {
            VanishedProjectIds: vanishedProjectIds,
        });
        return { storeId, vanishedProjectIds, notice: STORE_DISCONNECT_NOTICE };
    }

    // -------------------------------------------------------------------------
    // Aliases
    // -------------------------------------------------------------------------

    /** Aliases of a store, sorted by store repository ID, each flagged when its target is gone. */
    listAliases(storeId: string): StoreAliasEntry[] {
        const map = this.registry.aliasesOf(storeId);
        const dangling = new Set(
            map.findDangling(this.repositories.list()).map((alias) => alias.storeRepositoryId),
        );
        return map.entries().map((alias) => ({ ...alias, dangling: dangling.has(alias.storeRepositoryId) }));
    }

    /**
     * Sets (or replaces) the alias `storeRepositoryId -> localRepositoryId`.
     * Persisted only in the store's machine-local state.
     *
     * @throws {NotFoundError} If the store does not exist or has no local state (the default store).
     * @throws {Error} If `RepositoryAliasMap.validateSet` rejects the alias.
     */
    setAlias(storeId: string, storeRepositoryId: string, localRepositoryId: string): StoreAliasEntry[] {
        const state = this.registry.localStateOf(storeId);
        const map = this.registry.aliasesOf(storeId);
        const check = map.validateSet(storeRepositoryId, localRepositoryId, this.repositories.list());
        if (!check.ok) {
            throw new Error(check.message);
        }
        state.setRepositoryAliases({ ...map.toRecord(), [storeRepositoryId]: localRepositoryId });
        this.audit(
            'set-alias',
            storeId,
            `Set alias "${storeRepositoryId}" -> "${localRepositoryId}" in store "${storeId}".`,
            { StoreRepositoryId: storeRepositoryId, LocalRepositoryId: localRepositoryId },
        );
        return this.listAliases(storeId);
    }

    /**
     * Removes an alias.
     *
     * @throws {NotFoundError} If the store does not exist or the alias is not set.
     */
    removeAlias(storeId: string, storeRepositoryId: string): StoreAliasEntry[] {
        const state = this.registry.localStateOf(storeId);
        const map = this.registry.aliasesOf(storeId);
        if (!map.hasSource(storeRepositoryId)) {
            throw new NotFoundError(`Store "${storeId}" has no alias for "${storeRepositoryId}".`);
        }
        const record = { ...map.toRecord() };
        delete record[storeRepositoryId];
        state.setRepositoryAliases(record);
        this.audit('remove-alias', storeId, `Removed alias "${storeRepositoryId}" from store "${storeId}".`, {
            StoreRepositoryId: storeRepositoryId,
        });
        return this.listAliases(storeId);
    }

    // -------------------------------------------------------------------------
    // Refresh and review
    // -------------------------------------------------------------------------

    /**
     * Refreshes the last-known project snapshot and mirrors the marker's
     * description into the registration. A no-op for the default store.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    refreshStore(storeId: string): StoreSummary {
        this.registry.refreshSnapshot(storeId);
        if (storeId !== DEFAULT_STORE_ID) {
            const registration = this.requireRegistration(storeId, 'refreshed');
            const marker = this.openFolder(registration).getMarker();
            if (marker !== undefined && marker.Description !== registration.description) {
                this.registry.updateRegistration(storeId, { description: marker.Description });
            }
        }
        return this.registry.describe(storeId);
    }

    /**
     * Records the current store content as reviewed, clearing
     * `contentChangedSinceReview`, and audit-logs it.
     *
     * @throws {NotFoundError} If the store does not exist or is the default store.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    acknowledgeStore(storeId: string): StoreSummary {
        this.registry.acknowledge(storeId);
        const fingerprint = this.registry.fingerprintOf(storeId);
        this.audit(
            'acknowledge-store',
            storeId,
            `Marked the content of store "${storeId}" as reviewed (fingerprint ${fingerprint ?? 'n/a'}).`,
            { Fingerprint: fingerprint },
        );
        return this.registry.describe(storeId);
    }

    // -------------------------------------------------------------------------
    // Move
    // -------------------------------------------------------------------------

    /**
     * Moves a project to another store.
     *
     * Audits `move-project` with the project, its source store (read before
     * the move) and the target store.
     *
     * @throws Whatever {@link ProjectManager.moveToStore} throws, unchanged.
     */
    moveProject(projectId: string, targetStoreId: string): ProjectData {
        const sourceStoreId = this.projectManager.getStoreIdOf(projectId);
        const moved = this.projectManager.moveToStore(projectId, targetStoreId);
        this.audit('move-project', targetStoreId, `Moved project "${projectId}" from store "${sourceStoreId}" to "${targetStoreId}".`, {
            ProjectId: projectId,
            SourceStoreId: sourceStoreId,
            TargetStoreId: targetStoreId,
        });
        return moved;
    }
}

function previewFile(file: CustomFile, workspace?: string): StorePreviewCustomFile {
    const filePath = customFileRelativePath(file);
    const entry: StorePreviewCustomFile = {
        path: filePath,
        label: file.Label,
        ...classifyTemplateFile(filePath, file.Content),
    };
    if (workspace !== undefined) entry.workspace = workspace;
    return entry;
}

function previewTemplate(template: FileTemplate): StorePreviewTemplate {
    const filePath = customFileRelativePath(template);
    return { id: template.Id, path: filePath, label: template.Label, ...classifyTemplateFile(filePath, template.Content) };
}
