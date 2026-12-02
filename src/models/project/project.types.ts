import type { BaseStore } from '../../storage/storage.types.js';
import type { CustomFile } from './custom-file.js';
import type { AgentDirective } from './directive.js';

/**
 * Represents a single workspace within a project.
 * Workspace IDs are uppercase alphabetic strings (e.g. "STABLE", "DEV").
 */
export interface ProjectWorkspace {
    /** Human-readable description of this workspace. */
    Description: string;

    /** ISO 8601 timestamp when this workspace was created. */
    DateCreated: string;

    /** ISO 8601 timestamp when this workspace was last modified. */
    DateModified: string;

    /** Optional free-text notes about this workspace. */
    Notes?: string;

    /**
     * Agent directives that apply to this workspace only. Optional; absent
     * means none. Travels with the workspace on rename. No `SCHEMA_VERSION`
     * bump was needed.
     */
    Directives?: AgentDirective[];

    /**
     * Custom files written into this workspace's folder only (the project's
     * own `CustomFiles` go into every workspace). Optional; absent means
     * none. Travels with the workspace on rename. No `SCHEMA_VERSION` bump
     * was needed.
     */
    CustomFiles?: CustomFile[];
}

/**
 * Full project data. In the built-in default store it is the per-project JSON
 * file at `{STORAGE_FOLDER}/projects/{id}.json`; folder stores persist it in
 * their own layout. Persistence is delegated to the owning store backend
 * through `ProjectManager` and the store registry.
 */
export interface ProjectData {
    /** Unique kebab-case project identifier. */
    Id: string;

    /** Human-readable display name. */
    Name: string;

    /** Short description of the project. */
    Description: string;

    /** ISO 8601 timestamp when this project was created. */
    DateCreated: string;

    /** ISO 8601 timestamp when this project was last modified. */
    DateModified: string;

    /** Ordered list of repository IDs tracked by this project. */
    Repositories: string[];

    /**
     * Map of workspace ID to workspace data.
     * Always contains at least the "STABLE" workspace.
     */
    Workspaces: Record<string, ProjectWorkspace>;

    /**
     * Custom files copied into every workspace of this project. Optional and
     * absent on projects created before the feature existed (treat as `[]`);
     * adding it needed no `SCHEMA_VERSION` bump.
     */
    CustomFiles?: CustomFile[];

    /**
     * Agent directives that apply to every workspace of this project.
     * Optional and absent on older projects (treat as `[]`); adding it needed
     * no `SCHEMA_VERSION` bump.
     */
    Directives?: AgentDirective[];

    /**
     * Optional "Role / relations" text per repository, keyed by repository
     * ID. Absent on older projects (treat as `{}`); adding it needed no
     * `SCHEMA_VERSION` bump.
     */
    RepositoryRoles?: Record<string, string>;

    /**
     * ISO 8601 timestamp of the most recent activity recorded against this
     * project (e.g. a branch push or workspace operation). Updated by
     * `ProjectManager.updateLastActivity()`. Does NOT affect `DateModified`.
     */
    LastActivity?: string;

    /** @see BaseStore.SchemaVersion for versioning policy. */
    SchemaVersion: number;
}

/**
 * Lightweight summary entry stored in the project index.
 */
export interface ProjectIndexEntry {
    /** Unique kebab-case project identifier. */
    Id: string;

    /** Human-readable display name. */
    Name: string;

    /**
     * ID of the store owning the project (`default` for the built-in store).
     * Set on entries returned by `ProjectManager.list()`; absent in the
     * default store's persisted index.
     */
    StoreId?: string;
}

/**
 * Top-level shape of the projects-index.json storage file.
 */
export interface ProjectIndex extends BaseStore {
    Projects: ProjectIndexEntry[];
}
