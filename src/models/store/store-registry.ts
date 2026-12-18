/**
 * The store registry: builds the project-store backends (the built-in default
 * store first, then the registered folder stores in `config.stores` order,
 * which is the priority order), reports their status and merges their
 * projects into one shadow-aware view.
 *
 * **No cache.** When `options.configPath` is set, every call re-reads the
 * `stores` key of `config.json` (via `parseStores()`), so an external edit
 * (CLI, hand edit) is picked up without a restart. If that re-read fails the
 * registry falls back to the in-memory `config.stores` and logs one warning
 * per distinct error. Without `configPath` the in-memory `config.stores` is
 * the only source and mutations change only it: nothing is persisted, so
 * `saveConfigField()`'s tool-root default is never reached by accident.
 *
 * **Reads never write.** Listing stores or projects leaves every
 * `stores-state/` file untouched. The last-known-projects snapshot is written
 * only by {@link StoreRegistry.refreshSnapshot}, which write actions and the
 * explicit refresh call.
 *
 * Model layer: imports Storage, other models and `src/utils`, never Orchestration.
 */
import * as path from 'node:path';
import type { AppConfig, StoreRegistrationConfig } from '../../config/config.types.js';
import { parseStores, saveConfigField } from '../../config/config.js';
import { NotFoundError, StoreUnavailableError } from '../../errors.js';
import { readJsonFile } from '../../storage/json-storage.js';
import { bestEffortRealpath } from '../../utils/path-guard.js';
import type { ProjectIndexEntry } from '../project/project.types.js';
import { RepositoryManager } from '../repository/repository.manager.js';
import { DefaultProjectStore } from './default-project-store.js';
import { FolderProjectStore } from './folder-project-store.js';
import type { ProjectStoreBackend } from './project-store-backend.js';
import { RepositoryAliasMap } from './repository-alias.js';
import { StoreLocalState, type KnownProject } from './store-local-state.js';
import {
    DEFAULT_STORE_ID,
    type LocalRepositoryLookup,
    type StoreProblem,
    type StoreStatusCode,
    type StoreSummary,
} from './store.types.js';

/** Display name of the built-in store. */
export const DEFAULT_STORE_NAME = 'Default store';

/** Options of {@link StoreRegistry}. */
export interface StoreRegistryOptions {
    /**
     * Absolute path of `config.json`. When set, `stores` is re-read from it on
     * every call and mutations are persisted to it. When omitted, the registry
     * works on the in-memory `config.stores` only.
     */
    configPath?: string;

    /**
     * This machine's registered repositories: the single source for every
     * backend and alias check. Defaults to `new RepositoryManager(config)`.
     */
    repositories?: LocalRepositoryLookup;

    /** Receives configuration warnings (once per distinct message). Defaults to `console.warn`. */
    warn?: (message: string) => void;
}

/** A visible project together with the store that owns it. */
export interface StoreProjectEntry extends ProjectIndexEntry {
    StoreId: string;
}

/** A project ID present in more than one store. */
export interface StoreIdConflict {
    projectId: string;

    /** The first store in priority order: the only copy that is read and written. */
    ownerStoreId: string;

    /** The later stores holding the same ID; never read, written or regenerated. */
    shadowedStoreIds: string[];
}

/** Result of {@link StoreRegistry.listAllProjects}. */
export interface MergedProjectList {
    entries: StoreProjectEntry[];
    conflicts: StoreIdConflict[];
}

/** Where a project lives, see {@link StoreRegistry.locate}. */
export type ProjectLocation =
    | { kind: 'visible'; storeId: string; backend: ProjectStoreBackend }
    | { kind: 'unavailable'; storeId: string; rootPath: string; status: StoreStatusCode };

/** Editable fields of a registration (the ID is the key and never changes). */
export type StoreRegistrationChanges = Partial<Omit<StoreRegistrationConfig, 'id'>>;

/** Options of {@link StoreRegistry.refreshSnapshot}. */
export interface RefreshSnapshotOptions {
    /**
     * The store content fingerprint ({@link StoreRegistry.fingerprintOf})
     * captured immediately before Paralizer's own write. The reviewed
     * fingerprint is advanced to the new content only when it equalled this
     * value, so an own write never hides a foreign change.
     */
    fingerprintBefore?: string;
}

/** One backend together with the data the registry derived for it. */
interface BackendEntry {
    backend: ProjectStoreBackend;

    /** `undefined` for the default store. */
    registration?: StoreRegistrationConfig;
    localState?: StoreLocalState;
}

/** Statuses in which a store's projects are visible. */
const VISIBLE_STATUSES: ReadonlySet<StoreStatusCode> = new Set<StoreStatusCode>([
    'ready',
    'unsupported-version',
    'path-conflict',
    'read-only',
]);

export class StoreRegistry {
    private readonly repositories: LocalRepositoryLookup;
    private readonly configPath: string | undefined;
    private readonly warn: (message: string) => void;
    private readonly warned = new Set<string>();

    constructor(
        private readonly config: AppConfig,
        options: StoreRegistryOptions = {},
    ) {
        this.configPath = options.configPath;
        this.repositories = options.repositories ?? new RepositoryManager(config);
        this.warn = options.warn ?? ((message: string): void => console.warn(message));
    }

    // -------------------------------------------------------------------------
    // Registrations
    // -------------------------------------------------------------------------

    /**
     * The current registrations in priority order. Re-read from `config.json`
     * on every call when a `configPath` is set; falls back to the in-memory
     * list (one warning per distinct error) when the file cannot be used.
     */
    registrations(): StoreRegistrationConfig[] {
        if (this.configPath !== undefined) {
            try {
                const raw = readJsonFile<Record<string, unknown>>(this.configPath);
                return parseStores(raw['stores']) ?? [];
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (!this.warned.has(message)) {
                    this.warned.add(message);
                    this.warn(
                        `Could not re-read the store registrations from "${this.configPath}"; ` +
                        `using the list loaded at startup. ${message}`,
                    );
                }
            }
        }
        return (this.config.stores ?? []).map((registration) => ({ ...registration }));
    }

    /**
     * Registers a store (appended: lowest priority).
     *
     * @throws {Error} On an invalid registration, a duplicate ID or a duplicate path.
     */
    registerStore(registration: StoreRegistrationConfig): void {
        this.persist(parseStores([...this.registrations(), registration]) ?? []);
    }

    /**
     * Changes the path and/or description of a registration. A `description`
     * of `undefined` removes the field.
     *
     * @throws {NotFoundError} If the store is not registered.
     * @throws {Error} On an invalid result (e.g. a duplicate path).
     */
    updateRegistration(storeId: string, changes: StoreRegistrationChanges): void {
        const current = this.registrations();
        const index = current.findIndex((registration) => registration.id === storeId);
        if (index === -1) {
            throw new NotFoundError(`Store "${storeId}" is not registered.`);
        }
        const merged: StoreRegistrationConfig = { ...current[index] };
        for (const key of ['path', 'description'] as const) {
            if (!Object.prototype.hasOwnProperty.call(changes, key)) continue;
            const value = changes[key];
            if (value === undefined) delete merged[key];
            else (merged as unknown as Record<string, unknown>)[key] = value;
        }
        current[index] = merged;
        this.persist(parseStores(current) ?? []);
    }

    /**
     * Removes the registration only. The store folder, its content and the
     * machine-local state under `stores-state/` are left untouched.
     *
     * @returns The removed registration.
     * @throws {NotFoundError} If the store is not registered.
     */
    unregisterStore(storeId: string): StoreRegistrationConfig {
        const current = this.registrations();
        const removed = current.find((registration) => registration.id === storeId);
        if (removed === undefined) {
            throw new NotFoundError(`Store "${storeId}" is not registered.`);
        }
        this.persist(current.filter((registration) => registration.id !== storeId));
        return removed;
    }

    /**
     * Persists the list: to `config.json` when a `configPath` is set, then
     * into the shared `AppConfig` object in place so other holders agree.
     */
    private persist(stores: StoreRegistrationConfig[]): void {
        if (this.configPath !== undefined) {
            saveConfigField('stores', stores, this.configPath);
        }
        this.config.stores = stores;
    }

    // -------------------------------------------------------------------------
    // Backends
    // -------------------------------------------------------------------------

    /** Builds every backend: the default store first, then the registrations in order. */
    private buildEntries(): BackendEntry[] {
        const entries: BackendEntry[] = [{ backend: new DefaultProjectStore(this.config) }];
        const firstOwnerOfRealPath = new Map<string, string>();
        for (const registration of this.registrations()) {
            const realPath = bestEffortRealpath(path.resolve(registration.path));
            const duplicateOf = firstOwnerOfRealPath.get(realPath);
            if (duplicateOf === undefined) firstOwnerOfRealPath.set(realPath, registration.id);

            const localState = new StoreLocalState(this.config.storageFolder, registration.id);
            const backend = new FolderProjectStore(registration, localState, this.repositories, {
                storageFolder: this.config.storageFolder,
                projectsFolder: this.config.projectsFolder,
                ...(duplicateOf !== undefined ? { duplicateOf } : {}),
            });
            entries.push({ backend, registration, localState });
        }
        return entries;
    }

    private entryOf(storeId: string): BackendEntry | undefined {
        return this.buildEntries().find((entry) => entry.backend.storeId === storeId);
    }

    private requireEntry(storeId: string): BackendEntry {
        const entry = this.entryOf(storeId);
        if (entry === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        return entry;
    }

    /** The backend of a store, or `undefined` for an unknown store ID. */
    getBackend(storeId: string): ProjectStoreBackend | undefined {
        return this.entryOf(storeId)?.backend;
    }

    private static isVisible(entry: BackendEntry): boolean {
        return VISIBLE_STATUSES.has(entry.backend.describe().status);
    }

    // -------------------------------------------------------------------------
    // Projects
    // -------------------------------------------------------------------------

    /**
     * All visible projects, merged and shadow-aware: the first store in
     * priority order owns an ID, later copies are shadowed (never listed,
     * read or written) and reported as conflicts.
     */
    listAllProjects(): MergedProjectList {
        return this.mergeProjects(this.buildEntries());
    }

    private mergeProjects(entries: BackendEntry[]): MergedProjectList {
        const merged: StoreProjectEntry[] = [];
        const owners = new Map<string, StoreIdConflict | string>();
        const conflicts: StoreIdConflict[] = [];
        for (const entry of entries) {
            for (const project of entry.backend.list().entries) {
                const owner = owners.get(project.Id);
                if (owner === undefined) {
                    owners.set(project.Id, entry.backend.storeId);
                    merged.push({ ...project, StoreId: entry.backend.storeId });
                } else if (typeof owner === 'string') {
                    const conflict: StoreIdConflict = {
                        projectId: project.Id,
                        ownerStoreId: owner,
                        shadowedStoreIds: [entry.backend.storeId],
                    };
                    owners.set(project.Id, conflict);
                    conflicts.push(conflict);
                } else {
                    owner.shadowedStoreIds.push(entry.backend.storeId);
                }
            }
        }
        return { entries: merged, conflicts };
    }

    /** Project IDs that exist in more than one store. */
    findConflicts(): StoreIdConflict[] {
        return this.listAllProjects().conflicts;
    }

    /**
     * Where a project lives. A visible project resolves to its owning backend
     * (first store in priority order). A project known only from the
     * last-known snapshot of a registered store that is currently not
     * readable resolves to `unavailable`, so the caller can raise
     * `StoreUnavailableError` instead of a misleading "not found".
     */
    locate(projectId: string): ProjectLocation | undefined {
        const entries = this.buildEntries();
        for (const entry of entries) {
            if (StoreRegistry.isVisible(entry) && entry.backend.has(projectId)) {
                return { kind: 'visible', storeId: entry.backend.storeId, backend: entry.backend };
            }
        }
        for (const entry of entries) {
            const { status, rootPath } = entry.backend.describe();
            if (VISIBLE_STATUSES.has(status) || entry.localState === undefined) continue;
            if (entry.localState.getKnownProjects()?.some((known) => known.Id === projectId)) {
                return { kind: 'unavailable', storeId: entry.backend.storeId, rootPath, status };
            }
        }
        return undefined;
    }

    /** All visible backends holding a project ID (more than one only mid-move or on an ID conflict). */
    holdersOf(projectId: string): ProjectStoreBackend[] {
        return this.buildEntries()
            .filter((entry) => StoreRegistry.isVisible(entry) && entry.backend.has(projectId))
            .map((entry) => entry.backend);
    }

    /** The backend owning a visible project; `undefined` when unknown or its store is unavailable (see {@link locate}). */
    backendOf(projectId: string): ProjectStoreBackend | undefined {
        const location = this.locate(projectId);
        return location?.kind === 'visible' ? location.backend : undefined;
    }

    /**
     * The store holding (or, from the last-known snapshot, reserving) a
     * project ID, or `undefined` when the ID is free. Disconnected stores
     * reserve nothing.
     */
    findIdOwner(id: string): string | undefined {
        return this.locate(id)?.storeId;
    }

    /** True when any visible store holds the ID or a registered, unreadable store last knew it. */
    isIdTaken(id: string): boolean {
        return this.findIdOwner(id) !== undefined;
    }

    // -------------------------------------------------------------------------
    // Stores
    // -------------------------------------------------------------------------

    /** Summaries of all stores, the default store first. */
    listStores(): StoreSummary[] {
        const entries = this.buildEntries();
        const { conflicts } = this.mergeProjects(entries);
        return entries.map((entry) => this.summarise(entry, conflicts));
    }

    /**
     * Summary of one store.
     *
     * @throws {NotFoundError} If the store does not exist.
     */
    describe(storeId: string): StoreSummary {
        const entries = this.buildEntries();
        const entry = entries.find((candidate) => candidate.backend.storeId === storeId);
        if (entry === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        return this.summarise(entry, this.mergeProjects(entries).conflicts);
    }

    private summarise(entry: BackendEntry, conflicts: StoreIdConflict[]): StoreSummary {
        const { backend, registration, localState } = entry;
        const status = backend.describe();
        const storeConflicts = conflicts.filter(
            (conflict) => conflict.ownerStoreId === backend.storeId || conflict.shadowedStoreIds.includes(backend.storeId),
        ).length;

        if (!(backend instanceof FolderProjectStore) || registration === undefined || localState === undefined) {
            return {
                ...status,
                name: DEFAULT_STORE_NAME,
                conflicts: storeConflicts,
                danglingAliases: 0,
                contentChangedSinceReview: false,
            };
        }

        const marker = backend.getMarker();
        const problems: StoreProblem[] = [...status.problems, ...backend.list().problems];
        const reviewed = localState.getReviewedFingerprint();
        const current = reviewed === undefined ? undefined : backend.computeContentFingerprint();
        const description = marker?.Description ?? registration.description;
        const quarantinePath = localState.getQuarantinePath();

        const summary: StoreSummary = {
            ...status,
            problems,
            name: marker?.Name ?? registration.id,
            conflicts: storeConflicts,
            danglingAliases: new RepositoryAliasMap(localState.getRepositoryAliases())
                .findDangling(this.repositories.list()).length,
            contentChangedSinceReview: reviewed !== undefined && current !== undefined && reviewed !== current,
        };
        if (description !== undefined) summary.description = description;
        if (quarantinePath !== undefined) summary.localStateQuarantinePath = quarantinePath;
        return summary;
    }

    // -------------------------------------------------------------------------
    // Machine-local state
    // -------------------------------------------------------------------------

    /**
     * The repository alias map of a store (empty for the default store).
     *
     * @throws {NotFoundError} If the store does not exist.
     */
    aliasesOf(storeId: string): RepositoryAliasMap {
        const entry = this.requireEntry(storeId);
        if (entry.localState === undefined) return new RepositoryAliasMap();
        return new RepositoryAliasMap(entry.localState.getRepositoryAliases());
    }

    /**
     * The machine-local state of a folder store.
     *
     * @throws {NotFoundError} If the store does not exist or is the default store (which keeps its state inline).
     */
    localStateOf(storeId: string): StoreLocalState {
        const entry = this.requireEntry(storeId);
        if (entry.localState === undefined) {
            throw new NotFoundError(`Store "${storeId}" has no separate local state; its state is kept inline.`);
        }
        return entry.localState;
    }

    // -------------------------------------------------------------------------
    // Snapshot and review state
    // -------------------------------------------------------------------------

    /**
     * Content fingerprint of a folder store, `undefined` for the default store
     * or when the store cannot be read. Capture it before an own write and
     * pass it as {@link RefreshSnapshotOptions.fingerprintBefore} afterwards.
     *
     * @throws {NotFoundError} If the store does not exist.
     */
    fingerprintOf(storeId: string): string | undefined {
        const { backend } = this.requireEntry(storeId);
        return backend instanceof FolderProjectStore ? backend.computeContentFingerprint() : undefined;
    }

    /**
     * Runs a write `action` against a store under the own-write protocol: for a
     * folder store the content fingerprint is captured first and the snapshot
     * refreshed afterwards, so the user's own write never flags the store as
     * changed since review. For the default store (or an unreadable store) the
     * action simply runs. Every write to a store's content should go through
     * this method.
     *
     * @returns Whatever `action` returns.
     * @throws {NotFoundError} If the store does not exist.
     */
    runOwnWrite<T>(storeId: string, action: () => T): T {
        const { backend } = this.requireEntry(storeId);
        if (!(backend instanceof FolderProjectStore)) return action();
        const fingerprintBefore = this.fingerprintOf(storeId);
        const result = action();
        this.refreshSnapshot(storeId, fingerprintBefore !== undefined ? { fingerprintBefore } : {});
        return result;
    }

    /**
     * Explicit write: stores the last-known project list of a folder store
     * (the reservation source while the store is unavailable) and advances
     * the reviewed fingerprint when it matched before the write. A no-op for
     * the default store. Called by write actions and the explicit refresh,
     * never by listing.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    refreshSnapshot(storeId: string, options: RefreshSnapshotOptions = {}): void {
        const { backend, localState } = this.requireEntry(storeId);
        if (!(backend instanceof FolderProjectStore) || localState === undefined) return;

        const status = backend.describe();
        if (!VISIBLE_STATUSES.has(status.status)) {
            throw new StoreUnavailableError(
                `Store "${storeId}" is not available at "${status.rootPath}" (${status.status}); its snapshot cannot be refreshed.`,
            );
        }
        const known: KnownProject[] = backend.list().entries.map((entry) => ({ Id: entry.Id, Name: entry.Name }));
        localState.setKnownProjects(known);

        if (options.fingerprintBefore !== undefined && localState.getReviewedFingerprint() === options.fingerprintBefore) {
            const after = backend.computeContentFingerprint();
            if (after !== undefined) localState.setReviewedFingerprint(after);
        }
    }

    /**
     * Records the current store content as reviewed (create, connect and the
     * explicit acknowledgement).
     *
     * @throws {NotFoundError} If the store does not exist or is the default store.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    acknowledge(storeId: string): void {
        const { backend, localState } = this.requireEntry(storeId);
        if (!(backend instanceof FolderProjectStore) || localState === undefined) {
            throw new NotFoundError(`Store "${storeId}" is not a folder store and has nothing to review.`);
        }
        const fingerprint = backend.computeContentFingerprint();
        if (fingerprint === undefined) {
            throw new StoreUnavailableError(`Store "${storeId}" is not available; it cannot be reviewed.`);
        }
        localState.setReviewedFingerprint(fingerprint);
    }
}
