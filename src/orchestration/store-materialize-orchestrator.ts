/**
 * Store materialize and store-wide regeneration.
 *
 * **Materialize** re-creates a store's projects on this machine: every
 * repository reference of every project is classified against this machine's
 * repositories and the store's machine-local alias map
 * (`planRepositoryResolution`), and `applyMaterialize` registers the missing
 * repositories and records the aliases the user chose. Nothing is ever
 * guessed: blocked rows without a (valid) resolution stay blocked and are
 * reported, and an existing local repository is never modified. Repositories
 * are created from the store's Id/Name/Description/Url only after the
 * safe-URL check; no credential is created (the user assigns one through the
 * existing credential UI). Cloning workspaces stays the per-workspace "setup"
 * action; the apply result lists the workspaces not yet set up here.
 *
 * **Regeneration** (`regenerateStore`) calls `regenerateWorkspace` once per
 * workspace, each in its own try/catch, so one failing workspace or project
 * never stops the rest. (`regenerateProject` stops at the first failing
 * workspace; `refreshProjectIndexes` skips custom files and `.code-workspace`.)
 *
 * Orchestration layer: composes the registry, the model managers, the
 * artefact choke-point and the error log. The lifecycle flows live in
 * `StoreOrchestrator`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../config/config.types.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import { NotFoundError, StoreUnavailableError } from '../errors.js';
import { remoteUrlsMatch } from '../git/git-remote.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { RepositoryManager } from '../models/repository/repository.manager.js';
import { FolderProjectStore } from '../models/store/folder-project-store.js';
import type { ProjectStoreBackend } from '../models/store/project-store-backend.js';
import { RepositoryAliasMap } from '../models/store/repository-alias.js';
import {
    isSafeStoreRepositoryUrl,
    planRepositoryResolution,
    type RepositoryReference,
    type RepositoryResolutionRow,
    type ResolutionAction,
    type ResolutionStatus,
} from '../models/store/repository-reference.js';
import type { StoreRegistry } from '../models/store/store-registry.js';
import { isUnavailableStoreStatus } from '../models/store/store.types.js';
import { isValidKebabCase } from '../utils/slug.js';
import { STORE_AUDIT_SOURCE } from './store-orchestrator.js';
import type { WorkspaceArtifactsOrchestrator } from './workspace-artifacts.js';
import { renderFailureMessage } from './custom-files.js';

/** `Source` of the warning entries written when a workspace regeneration fails. */
export const STORE_REGENERATE_SOURCE = 'store-regenerate';

/** `workspaceId` of a `failed` entry that concerns a whole project, not one workspace. */
export const STORE_REGENERATE_PROJECT_WORKSPACE_ID = '*';

/** Help text shown with the materialize preview: the one known classification limit. */
export const MATERIALIZE_URL_LIMIT_HELP =
    'Known limit: the SCP form of a remote (git@host:path) and its https:// form are treated as different URLs, ' +
    'so such a pair is classified "create" instead of "blocked-url-conflict". Check the URL column and, when the ' +
    'remote is already registered under the other form, choose "alias" to that repository by hand.';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Everything the orchestrator needs; every field is required. */
export interface StoreMaterializeOrchestratorDeps {
    /** The shared store registry (the same instance `projectManager` uses). */
    registry: StoreRegistry;

    projectManager: ProjectManager;

    /** This machine's repositories; materialize registers missing ones here. */
    repositoryManager: RepositoryManager;

    /** The artefact choke-point used by {@link StoreMaterializeOrchestrator.regenerateStore}. */
    workspaceArtifacts: WorkspaceArtifactsOrchestrator;

    /** Receives the `store-audit` and `store-regenerate` entries. */
    errorLogManager: ErrorLogManager;

    /** Where the workspace folders live (the "not yet set up" listing). */
    locations: Pick<AppConfig, 'projectsFolder'>;
}

/** The resolution rows of one project of the store. */
export interface MaterializePreviewProject {
    projectId: string;
    rows: RepositoryResolutionRow[];
}

/** A row the user should look at although nothing is blocked. */
export interface MaterializeWarning {
    storeRepositoryId: string;
    code: 'alias-url-differs' | 'conflicting-references';
    message: string;
}

/** Result of {@link StoreMaterializeOrchestrator.previewMaterialize}. Nothing is written. */
export interface MaterializePreview {
    storeId: string;

    /** One entry per project of the store, in store order. */
    projects: MaterializePreviewProject[];

    warnings: MaterializeWarning[];

    /** States the SCP-versus-https limit ({@link MATERIALIZE_URL_LIMIT_HELP}). */
    help: string;
}

/** A user's decision for one blocked, unresolvable or `create` row. */
export interface MaterializeResolution {
    storeRepositoryId: string;
    action: ResolutionAction;
    localId: string;
}

export type MaterializeOutcome =
    /** `match` or `aliased`: nothing to do. */
    | 'unchanged'
    /** Registered under the store's own ID (a `create` row). */
    | 'created'
    /** Aliased to an existing local repository. */
    | 'aliased'
    /** Registered under another local ID and aliased. */
    | 'created-as'
    /** A blocked or unresolvable row without an accepted resolution. */
    | 'blocked';

/** What `applyMaterialize` did with one store repository ID. */
export interface MaterializeRowResult {
    storeRepositoryId: string;

    /** Classification before any change. */
    status: ResolutionStatus;

    outcome: MaterializeOutcome;

    /** The local repository the store ID resolves to afterwards, when it does. */
    localId?: string;

    /** Why the row stays blocked (a rejected resolution or an unsatisfied row). */
    reason?: string;
}

/** A workspace of a store project that has not (fully) been set up on this machine. */
export interface NotSetUpWorkspace {
    projectId: string;
    workspaceId: string;

    /** Project repository IDs without a clone in this workspace. */
    missingRepositoryIds: string[];
}

/** Per-project outcome of {@link StoreMaterializeOrchestrator.regenerateStore}. */
export interface StoreRegenerateProjectResult {
    projectId: string;

    /** Workspaces that were regenerated without error. */
    refreshed: string[];

    /** Workspaces whose regeneration threw; `workspaceId` is `'*'` for a whole project. */
    failed: { workspaceId: string; error: string }[];

    /**
     * Custom files that could not be rendered, per workspace. Such a workspace
     * still counts as refreshed. Always present; empty when nothing failed.
     */
    renderFailures: { workspaceId: string; path: string; message: string }[];
}

export interface StoreRegenerateResult {
    projects: StoreRegenerateProjectResult[];
}

/** Result of {@link StoreMaterializeOrchestrator.applyMaterialize}. */
export interface MaterializeApplyResult {
    storeId: string;
    rows: MaterializeRowResult[];

    /** Best-effort regeneration after the apply; `undefined` when it could not start. */
    regenerate?: StoreRegenerateResult;

    /** Set when {@link regenerate} could not start (for example the store became unavailable). */
    regenerateError?: string;

    /** Workspaces still to be set up here (cloning is the existing per-workspace action). */
    notSetUp: NotSetUpWorkspace[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Result of {@link parseMaterializeResolutions}. */
export type ParseMaterializeResolutionsResult =
    | { ok: true; resolutions: MaterializeResolution[] }
    | { ok: false; message: string };

const MATERIALIZE_ACTIONS: ReadonlyArray<ResolutionAction> = ['alias', 'create-as'];

/**
 * Validates the shape of an untrusted resolutions list (an HTTP body field or
 * built CLI input): an array whose every element is a plain object with a
 * string `storeRepositoryId`, an allowed `action` and a string `localId`.
 * The values themselves are judged later by `applyMaterialize`, which keeps a
 * row blocked with a reason; this only guarantees the shape.
 */
export function parseMaterializeResolutions(value: unknown): ParseMaterializeResolutionsResult {
    if (!Array.isArray(value)) {
        return { ok: false, message: 'Field resolutions must be an array.' };
    }
    const resolutions: MaterializeResolution[] = [];
    for (const [index, element] of value.entries()) {
        const where = `resolutions[${index}]`;
        if (typeof element !== 'object' || element === null || Array.isArray(element)) {
            return { ok: false, message: `${where} must be an object.` };
        }
        const record = element as Record<string, unknown>;
        if (typeof record['storeRepositoryId'] !== 'string') {
            return { ok: false, message: `${where}.storeRepositoryId must be a string.` };
        }
        if (typeof record['action'] !== 'string' || !MATERIALIZE_ACTIONS.includes(record['action'] as ResolutionAction)) {
            return { ok: false, message: `${where}.action must be one of: ${MATERIALIZE_ACTIONS.join(', ')}.` };
        }
        if (typeof record['localId'] !== 'string') {
            return { ok: false, message: `${where}.localId must be a string.` };
        }
        resolutions.push({
            storeRepositoryId: record['storeRepositoryId'],
            action: record['action'] as ResolutionAction,
            localId: record['localId'],
        });
    }
    return { ok: true, resolutions };
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

export class StoreMaterializeOrchestrator {
    private readonly registry: StoreRegistry;
    private readonly projectManager: ProjectManager;
    private readonly repositoryManager: RepositoryManager;
    private readonly workspaceArtifacts: WorkspaceArtifactsOrchestrator;
    private readonly errorLogManager: ErrorLogManager;
    private readonly locations: Pick<AppConfig, 'projectsFolder'>;

    constructor(deps: StoreMaterializeOrchestratorDeps) {
        this.registry = deps.registry;
        this.projectManager = deps.projectManager;
        this.repositoryManager = deps.repositoryManager;
        this.workspaceArtifacts = deps.workspaceArtifacts;
        this.errorLogManager = deps.errorLogManager;
        this.locations = deps.locations;
    }

    // -------------------------------------------------------------------------
    // Logging
    // -------------------------------------------------------------------------

    private log(
        severity: 'audit' | 'warning',
        source: string,
        operation: string,
        message: string,
        details: Record<string, unknown>,
    ): void {
        try {
            this.errorLogManager.append({
                Severity: severity,
                Source: source,
                Operation: operation,
                Context: {},
                Message: message,
                Details: JSON.stringify(details),
            });
        } catch (error) {
            process.stderr.write(`[${source}] could not write the entry for "${operation}": ${errorMessage(error)}\n`);
        }
    }

    // -------------------------------------------------------------------------
    // Reading the store
    // -------------------------------------------------------------------------

    /**
     * References of every project of the store (store-side IDs), per project.
     * The default store carries no references, so it yields no rows.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    private readReferences(storeId: string): Array<{ projectId: string; references: RepositoryReference[] }> {
        const backend = this.requireReadableBackend(storeId);
        if (!(backend instanceof FolderProjectStore)) return [];

        const result: Array<{ projectId: string; references: RepositoryReference[] }> = [];
        for (const entry of backend.list().entries) {
            const parsed = backend.readStoreSide(entry.Id);
            if (parsed === undefined) continue;
            result.push({ projectId: entry.Id, references: parsed.references });
        }
        return result;
    }

    /**
     * The backend of a store whose projects can be read (the default store
     * qualifies; it is simply not a folder store).
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store folder is missing or its marker is invalid.
     */
    private requireReadableBackend(storeId: string): ProjectStoreBackend {
        const backend = this.registry.getBackend(storeId);
        if (backend === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        const status = backend.describe();
        if (isUnavailableStoreStatus(status.status)) {
            throw new StoreUnavailableError(
                `Store "${storeId}" is not available at "${status.rootPath}" (status: ${status.status}).`,
            );
        }
        return backend;
    }

    /** The first reference seen per store repository ID, in order. */
    private static uniqueReferences(
        projects: ReadonlyArray<{ projectId: string; references: RepositoryReference[] }>,
    ): { references: RepositoryReference[]; warnings: MaterializeWarning[] } {
        const byId = new Map<string, RepositoryReference>();
        const warnings: MaterializeWarning[] = [];
        for (const { projectId, references } of projects) {
            for (const reference of references) {
                const known = byId.get(reference.Id);
                if (known === undefined) {
                    byId.set(reference.Id, reference);
                } else if (known.Url !== reference.Url) {
                    warnings.push({
                        storeRepositoryId: reference.Id,
                        code: 'conflicting-references',
                        message:
                            `Project "${projectId}" lists "${reference.Id}" with another URL than an earlier project; ` +
                            'the first URL is used for the whole store.',
                    });
                }
            }
        }
        return { references: [...byId.values()], warnings };
    }

    // -------------------------------------------------------------------------
    // Preview
    // -------------------------------------------------------------------------

    /**
     * Classifies every reference of every project of the store as `match`,
     * `aliased`, `create`, `blocked-id-conflict`, `blocked-url-conflict` or
     * `unresolvable`, with suggested resolutions. Writes nothing.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    previewMaterialize(storeId: string): MaterializePreview {
        const projects = this.readReferences(storeId);
        const aliases = this.registry.aliasesOf(storeId);
        const localRepositories = this.repositoryManager.list();

        const warnings = StoreMaterializeOrchestrator.uniqueReferences(projects).warnings;
        const urlWarned = new Set<string>();
        const previewProjects: MaterializePreviewProject[] = projects.map(({ projectId, references }) => {
            const rows = planRepositoryResolution(references, localRepositories, aliases);
            for (const row of rows) {
                if (row.status === 'aliased' && row.urlDiffers === true && !urlWarned.has(row.storeRepositoryId)) {
                    urlWarned.add(row.storeRepositoryId);
                    warnings.push({
                        storeRepositoryId: row.storeRepositoryId,
                        code: 'alias-url-differs',
                        message:
                            `"${row.storeRepositoryId}" is aliased to "${row.localId}", whose URL differs from the ` +
                            "store's URL. This is allowed as an explicit choice; check that it is the same repository.",
                    });
                }
            }
            return { projectId, rows };
        });

        return { storeId, projects: previewProjects, warnings, help: MATERIALIZE_URL_LIMIT_HELP };
    }

    // -------------------------------------------------------------------------
    // Apply
    // -------------------------------------------------------------------------

    /**
     * Applies the materialize plan: `create` rows register the repository
     * (store Id/Name/Description/Url, safe URL only, no credential);
     * `resolutions` settle blocked, `unresolvable` and `create` rows through an
     * alias or a registration under another local ID. A rejected resolution
     * leaves its row blocked with the reason; rows without a resolution stay
     * blocked. Existing local repositories are never modified. Afterwards the
     * store's projects are regenerated best-effort.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    applyMaterialize(storeId: string, resolutions: ReadonlyArray<MaterializeResolution> = []): MaterializeApplyResult {
        const projects = this.readReferences(storeId);
        const { references } = StoreMaterializeOrchestrator.uniqueReferences(projects);
        const plan = planRepositoryResolution(references, this.repositoryManager.list(), this.registry.aliasesOf(storeId));

        const chosen = new Map<string, MaterializeResolution>();
        const rejected = new Map<string, string>();
        const planned = new Set(plan.map((row) => row.storeRepositoryId));
        for (const resolution of Array.isArray(resolutions) ? resolutions : []) {
            const id = resolution?.storeRepositoryId;
            if (typeof id !== 'string' || !planned.has(id)) {
                // No row to attach the reason to; it is reported through the row-less rejection below.
                rejected.set(String(id), `No repository reference "${String(id)}" exists in store "${storeId}".`);
            } else if (chosen.has(id)) {
                rejected.set(id, `More than one resolution was given for "${id}".`);
            } else {
                chosen.set(id, resolution);
            }
        }

        const rows = plan.map((row) => {
            const rejectedEarly = rejected.get(row.storeRepositoryId);
            if (rejectedEarly !== undefined) {
                return this.blocked(row, rejectedEarly);
            }
            return this.applyRow(storeId, row, chosen.get(row.storeRepositoryId));
        });
        for (const [id, reason] of rejected) {
            if (!planned.has(id)) {
                rows.push({ storeRepositoryId: id, status: 'unresolvable', outcome: 'blocked', reason });
            }
        }

        this.log('audit', STORE_AUDIT_SOURCE, 'materialize-store', `Materialized store "${storeId}".`, {
            StoreId: storeId,
            Outcomes: rows.map((row) => ({
                StoreRepositoryId: row.storeRepositoryId,
                Outcome: row.outcome,
                ...(row.localId !== undefined ? { LocalId: row.localId } : {}),
            })),
        });

        const result: MaterializeApplyResult = { storeId, rows, notSetUp: [] };
        try {
            result.regenerate = this.regenerateStore(storeId);
        } catch (error) {
            result.regenerateError = errorMessage(error);
        }
        result.notSetUp = this.listNotSetUp(storeId);
        return result;
    }

    private blocked(row: RepositoryResolutionRow, reason?: string): MaterializeRowResult {
        const result: MaterializeRowResult = { storeRepositoryId: row.storeRepositoryId, status: row.status, outcome: 'blocked' };
        if (reason !== undefined) result.reason = reason;
        return result;
    }

    private applyRow(
        storeId: string,
        row: RepositoryResolutionRow,
        resolution: MaterializeResolution | undefined,
    ): MaterializeRowResult {
        const base = { storeRepositoryId: row.storeRepositoryId, status: row.status };
        if (row.status === 'match' || row.status === 'aliased') {
            if (resolution !== undefined) {
                return this.blocked(row, `"${row.storeRepositoryId}" is already resolved; a resolution cannot replace it.`);
            }
            return { ...base, outcome: 'unchanged', localId: row.localId };
        }

        try {
            if (resolution === undefined) {
                if (row.status === 'create') return this.createRepository(row.reference, row);
                return this.blocked(row);
            }
            if (typeof resolution.localId !== 'string' || !isValidKebabCase(resolution.localId)) {
                return this.blocked(row, `Local ID "${String(resolution.localId)}" must be a valid kebab-case string.`);
            }
            if (!row.allowedActions.includes(resolution.action)) {
                return this.blocked(row, `The action "${String(resolution.action)}" is not allowed for "${row.storeRepositoryId}".`);
            }
            return resolution.action === 'alias'
                ? this.resolveByAlias(storeId, row, resolution.localId)
                : this.resolveByCreateAs(storeId, row, resolution.localId);
        } catch (error) {
            return this.blocked(row, errorMessage(error));
        }
    }

    /** Registers the reference under its own ID (a `create` row). */
    private createRepository(reference: RepositoryReference, row: RepositoryResolutionRow): MaterializeRowResult {
        if (!isSafeStoreRepositoryUrl(reference.Url)) {
            return this.blocked(row, `The URL of "${reference.Id}" is not safe to register.`);
        }
        const repo = this.repositoryManager.add(this.addParams(reference, reference.Id));
        return { storeRepositoryId: row.storeRepositoryId, status: row.status, outcome: 'created', localId: repo.Id };
    }

    private addParams(reference: RepositoryReference, id: string) {
        const params: { url: string; name: string; id: string; description?: string } = {
            url: reference.Url, name: reference.Name, id,
        };
        if (reference.Description !== undefined) params.description = reference.Description;
        return params;
    }

    private resolveByAlias(storeId: string, row: RepositoryResolutionRow, localId: string): MaterializeRowResult {
        this.setAlias(storeId, row.storeRepositoryId, localId, this.repositoryManager.list());
        return { storeRepositoryId: row.storeRepositoryId, status: row.status, outcome: 'aliased', localId };
    }

    private resolveByCreateAs(storeId: string, row: RepositoryResolutionRow, localId: string): MaterializeRowResult {
        const reference = row.reference;
        if (!isSafeStoreRepositoryUrl(reference.Url)) {
            return this.blocked(row, `The URL of "${reference.Id}" is not safe to register.`);
        }
        const local = this.repositoryManager.list();
        if (local.some((repo) => repo.Id === localId)) {
            return this.blocked(row, `Local ID "${localId}" is already in use.`);
        }
        const sameUrl = local.find((repo) => remoteUrlsMatch(repo.Url, reference.Url));
        if (sameUrl !== undefined) {
            return this.blocked(row, `The URL is already registered as "${sameUrl.Id}"; alias to it instead.`);
        }

        const sameId = localId === row.storeRepositoryId;
        if (!sameId) {
            // Validate against the repository that is about to exist, before registering anything.
            const check = this.registry.aliasesOf(storeId).validateSet(row.storeRepositoryId, localId, [...local, { Id: localId }]);
            if (!check.ok) return this.blocked(row, check.message);
        }

        const created = this.repositoryManager.add(this.addParams(reference, localId));
        if (!sameId) {
            try {
                this.setAlias(storeId, row.storeRepositoryId, localId, this.repositoryManager.list());
            } catch (error) {
                try {
                    this.repositoryManager.remove(created.Id); // Undo our own registration only.
                } catch {
                    // Best effort: the original error is the one worth reporting.
                }
                throw error;
            }
        }
        return {
            storeRepositoryId: row.storeRepositoryId,
            status: row.status,
            outcome: sameId ? 'created' : 'created-as',
            localId: created.Id,
        };
    }

    /** @throws {Error} If `RepositoryAliasMap.validateSet` rejects the alias. */
    private setAlias(
        storeId: string,
        storeRepositoryId: string,
        localRepositoryId: string,
        localRepositories: ReadonlyArray<{ Id: string }>,
    ): void {
        const state = this.registry.localStateOf(storeId);
        const map: RepositoryAliasMap = this.registry.aliasesOf(storeId);
        const check = map.validateSet(storeRepositoryId, localRepositoryId, localRepositories);
        if (!check.ok) throw new Error(check.message);
        state.setRepositoryAliases({ ...map.toRecord(), [storeRepositoryId]: localRepositoryId });
        this.log(
            'audit',
            STORE_AUDIT_SOURCE,
            'set-alias',
            `Set alias "${storeRepositoryId}" -> "${localRepositoryId}" in store "${storeId}" (materialize).`,
            { StoreId: storeId, StoreRepositoryId: storeRepositoryId, LocalRepositoryId: localRepositoryId },
        );
    }

    // -------------------------------------------------------------------------
    // Regeneration
    // -------------------------------------------------------------------------

    /**
     * Regenerates the full artefact set of every workspace of every project of
     * the store. Each workspace runs in its own try/catch: a failing workspace
     * is reported and the rest continue. A project whose data cannot be read is
     * reported with an empty `refreshed` and one `failed` entry with
     * `workspaceId: '*'`. Projects shadowed by another store are skipped.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store is unavailable. Never throws for a single project or workspace.
     */
    regenerateStore(storeId: string): StoreRegenerateResult {
        const backend = this.requireReadableBackend(storeId);

        const projects: StoreRegenerateProjectResult[] = [];
        for (const entry of backend.list().entries) {
            const result: StoreRegenerateProjectResult = { projectId: entry.Id, refreshed: [], failed: [], renderFailures: [] };
            projects.push(result);

            let workspaceIds: string[];
            try {
                if (this.projectManager.getStoreIdOf(entry.Id) !== storeId) {
                    projects.pop(); // Shadowed by an earlier store: not this store's project to regenerate.
                    continue;
                }
                const project = this.projectManager.getById(entry.Id);
                if (project === undefined) throw new Error(`Project "${entry.Id}" could not be read.`);
                workspaceIds = Object.keys(project.Workspaces);
            } catch (error) {
                result.failed.push({ workspaceId: STORE_REGENERATE_PROJECT_WORKSPACE_ID, error: errorMessage(error) });
                this.logRegenerateFailure(storeId, entry.Id, STORE_REGENERATE_PROJECT_WORKSPACE_ID, error);
                continue;
            }

            for (const workspaceId of workspaceIds) {
                try {
                    const regenerated = this.workspaceArtifacts.regenerateWorkspace(entry.Id, workspaceId);
                    result.refreshed.push(workspaceId);
                    for (const failure of regenerated.customFiles.failed) {
                        result.renderFailures.push({
                            workspaceId,
                            path: failure.path,
                            message: renderFailureMessage(failure),
                        });
                    }
                } catch (error) {
                    result.failed.push({ workspaceId, error: errorMessage(error) });
                    this.logRegenerateFailure(storeId, entry.Id, workspaceId, error);
                }
            }
        }

        this.log('audit', STORE_AUDIT_SOURCE, 'regenerate-store', `Regenerated store "${storeId}".`, {
            StoreId: storeId,
            Projects: projects.length,
            Refreshed: projects.reduce((sum, p) => sum + p.refreshed.length, 0),
            Failed: projects.reduce((sum, p) => sum + p.failed.length, 0),
        });
        return { projects };
    }

    private logRegenerateFailure(storeId: string, projectId: string, workspaceId: string, error: unknown): void {
        this.log(
            'warning',
            STORE_REGENERATE_SOURCE,
            'regenerate-store',
            `Regenerating ${projectId}/${workspaceId} in store "${storeId}" failed: ${errorMessage(error)}`,
            { StoreId: storeId, ProjectId: projectId, WorkspaceId: workspaceId },
        );
    }

    // -------------------------------------------------------------------------
    // Not-set-up listing
    // -------------------------------------------------------------------------

    /** Workspaces of the store's projects that lack a clone of at least one repository. Best effort. */
    private listNotSetUp(storeId: string): NotSetUpWorkspace[] {
        const result: NotSetUpWorkspace[] = [];
        let entries: Array<{ Id: string }>;
        try {
            entries = this.registry.getBackend(storeId)?.list().entries ?? [];
        } catch {
            return result;
        }
        for (const entry of entries) {
            try {
                if (this.projectManager.getStoreIdOf(entry.Id) !== storeId) continue;
                const project = this.projectManager.getById(entry.Id);
                if (project === undefined) continue;
                for (const workspaceId of Object.keys(project.Workspaces)) {
                    const missing = project.Repositories.filter((repositoryId) => !fs.existsSync(
                        path.join(this.locations.projectsFolder, entry.Id, workspaceId, repositoryId, '.git'),
                    ));
                    if (missing.length > 0) {
                        result.push({ projectId: entry.Id, workspaceId, missingRepositoryIds: missing });
                    }
                }
            } catch {
                // Unreadable project: regenerateStore already reported it.
            }
        }
        return result;
    }
}
