/**
 * Persistence contract of a project store.
 *
 * Two implementations exist: `DefaultProjectStore` (the built-in storage
 * folder) and, later, a folder store. Callers never touch project files
 * directly; they go through a backend.
 */
import type { TemplateStoreBackend } from './template-store-backend.js';
import type { ProjectData, ProjectIndexEntry } from '../project/project.types.js';
import type {
    BackendStatus,
    ProjectLocalState,
    ProjectLocalStatePatch,
    StoreKind,
    StoreProblem,
} from './store.types.js';

/** Result of {@link ProjectStoreBackend.list}. */
export interface ProjectStoreListResult {
    entries: ProjectIndexEntry[];
    problems: StoreProblem[];
}

export interface ProjectStoreBackend extends TemplateStoreBackend {
    /** ID of the store this backend serves. */
    readonly storeId: string;

    readonly kind: StoreKind;

    /** Lists the projects of this store in stable (persisted) order. */
    list(): ProjectStoreListResult;

    /** Whether a project with this ID exists. An invalid ID is simply absent. */
    has(id: string): boolean;

    /**
     * Reads a project: shared fields composed with the machine-local state.
     * Returns `undefined` when the project does not exist (or the ID is invalid).
     */
    read(id: string): ProjectData | undefined;

    /**
     * Persists a project (shared fields; a folder store ignores machine-local
     * fields in `data` and builds repository references itself).
     *
     * @throws {Error} If `data.Id` is not a valid project ID.
     */
    write(data: ProjectData): void;

    /** Reads the machine-local state of a project; empty state when absent. */
    readLocalState(id: string): ProjectLocalState;

    /**
     * Merges a patch into the machine-local state of a project (semantics are
     * documented on {@link ProjectLocalStatePatch}). Silent for an unknown project.
     *
     * @throws {Error} If `id` is not a valid project ID.
     */
    writeLocalState(id: string, patch: ProjectLocalStatePatch): void;

    /**
     * Removes the project and its machine-local state.
     *
     * @throws {NotFoundError} If the project does not exist.
     * @throws {Error} If `id` is not a valid project ID.
     */
    remove(id: string): void;

    /**
     * Re-keys a project from `oldId` to `data.Id`, writing `data` under the new
     * ID and carrying the machine-local state along.
     *
     * @throws {NotFoundError} If `oldId` does not exist.
     * @throws {Error} If either ID is invalid or `data.Id` already exists.
     */
    rename(oldId: string, data: ProjectData): void;

    /** Status snapshot of this store. */
    describe(): BackendStatus;
}
