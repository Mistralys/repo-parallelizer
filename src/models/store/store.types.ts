/**
 * Shared types and constants of the project-store model.
 *
 * This module sits in the model layer: it may import Storage, other models,
 * `src/utils` and `src/git` helpers, never Orchestration.
 *
 * The store registration type is NOT defined here; the single config type
 * `StoreRegistrationConfig` lives in `src/config/config.types.ts`.
 */
import type { RepositoryManager } from '../repository/repository.manager.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** ID of the built-in store. Reserved: no folder store may use it. */
export const DEFAULT_STORE_ID = 'default';

/**
 * Folder inside a store root that holds the shareable files.
 *
 * Deliberately duplicated from `REPOSITORY_INFO_FOLDER_NAME`
 * (`src/orchestration/repository-info.ts`): a model-layer module must not
 * import from Orchestration. `store-folder-name.test.ts` guards against drift.
 */
export const STORE_FOLDER_NAME = '.workspace';

/** File name of the store marker, relative to {@link STORE_FOLDER_NAME}. */
export const STORE_MARKER_FILE = 'store.json';

/** Folder holding one sub-folder per project, relative to {@link STORE_FOLDER_NAME}. */
export const STORE_PROJECTS_DIR = 'projects';

/** Current `store.json` schema version. */
export const STORE_SCHEMA_VERSION = 1;

/** Git pathspec (relative to the store root) that Milestone 3 stages and commits. */
export const STORE_TRACKED_PATHSPEC = '.workspace';

/** Folder in the storage folder holding machine-local per-store state files. */
export const STORE_LOCAL_STATE_DIR = 'stores-state';

/** Value of the `Kind` field in every valid `store.json`. */
export const STORE_MARKER_KIND = 'paralizer-store';

/** Problem code: a path inside the store tree is a symlink or escapes the root. */
export const STORE_PATH_REFUSED = 'path-refused';

// ---------------------------------------------------------------------------
// Status and problems
// ---------------------------------------------------------------------------

/** The kind of a store backend. */
export type StoreKind = 'default' | 'folder';

/**
 * Runtime status of a store. Only `ready` is writable.
 * `unsupported-version`, `path-conflict` and `read-only` stores stay readable.
 */
export type StoreStatusCode =
    | 'ready'
    | 'unavailable'
    | 'invalid-marker'
    | 'unsupported-version'
    | 'path-conflict'
    | 'read-only';

/**
 * Statuses of a store whose projects cannot be read at all (as opposed to the
 * readable-but-not-writable ones). Every caller that must tell "unavailable"
 * from "read-only" uses this set, so a new store-aware caller cannot forget one.
 */
export const UNAVAILABLE_STORE_STATUSES: ReadonlySet<StoreStatusCode> = new Set<StoreStatusCode>([
    'unavailable',
    'invalid-marker',
]);

/** Whether `status` is one of {@link UNAVAILABLE_STORE_STATUSES}. */
export function isUnavailableStoreStatus(status: StoreStatusCode): boolean {
    return UNAVAILABLE_STORE_STATUSES.has(status);
}

/** A problem found while reading a store or one of its projects. */
export interface StoreProblem {
    /** Machine-readable problem code (e.g. `invalid-project`, `alias-collision`). */
    code: string;

    /** The affected project, when the problem is project-specific. */
    projectId?: string;

    /** Human-readable description. */
    message: string;
}

// ---------------------------------------------------------------------------
// Backend and summary
// ---------------------------------------------------------------------------

/** Status snapshot reported by a store backend. */
export interface BackendStatus {
    storeId: string;
    kind: StoreKind;

    /** Absolute path: the storage folder for the default store, the store root for a folder store. */
    rootPath: string;

    status: StoreStatusCode;
    writable: boolean;
    problems: StoreProblem[];
}

/** A store as presented to the GUI and CLI. */
export interface StoreSummary extends BackendStatus {
    name: string;
    description?: string;

    /** Number of project IDs in conflict with another store. */
    conflicts: number;

    /** Number of repository aliases whose target is no longer registered. */
    danglingAliases: number;

    /** True when the store content changed since the user last reviewed it. */
    contentChangedSinceReview: boolean;

    /** Path of a quarantined (corrupt) local-state file, when one exists. */
    localStateQuarantinePath?: string;
}

// ---------------------------------------------------------------------------
// Marker
// ---------------------------------------------------------------------------

/** Parsed content of a store's `store.json`. */
export interface StoreMarker {
    /** Always {@link STORE_MARKER_KIND}. */
    Kind: typeof STORE_MARKER_KIND;

    /** Kebab-case store ID, never {@link DEFAULT_STORE_ID}. */
    Id: string;

    /** Display name, 1-120 characters, not required to be unique. */
    Name: string;

    /** Optional shared description. */
    Description?: string;

    SchemaVersion: number;
}

// ---------------------------------------------------------------------------
// Local repositories and machine-local project state
// ---------------------------------------------------------------------------

/** Read-only view of this machine's registered repositories. */
export type LocalRepositoryLookup = Pick<RepositoryManager, 'list' | 'getById'>;

/** Machine-local project state, never written to a store tree. */
export interface ProjectLocalState {
    LastActivity?: string;

    /** Notes keyed by workspace ID. */
    Notes: Record<string, string>;
}

/**
 * A partial update of {@link ProjectLocalState}.
 *
 * **Merge semantics:**
 * - An absent field or key leaves the stored value unchanged.
 * - `Notes[wid] = string` sets that workspace's note (the empty string included).
 * - `Notes[wid] = null` deletes that workspace's entry.
 * - Other workspace keys are untouched.
 * - `LastActivity` equal to the stored value is a no-op that writes nothing.
 * - A workspace re-key is one patch `{ Notes: { [oldId]: null, [newId]: text } }`,
 *   applied in a single write.
 */
export interface ProjectLocalStatePatch {
    LastActivity?: string;
    Notes?: Record<string, string | null>;
}
