# Orchestration - Architecture
_SOURCE: Orchestrator types and implementation classes_
# Orchestrator types and implementation classes
```
// Structure of documents
└── src/
    └── orchestration/
        └── branch-orchestrator.ts
        └── custom-files.ts
        └── health.types.ts
        └── orchestration.types.ts
        └── project-orchestrator.ts
        └── remote-auth.ts
        └── repository-files.ts
        └── repository-info-sync.ts
        └── repository-info.ts
        └── repository-main-folder.ts
        └── repository-orchestrator.ts
        └── store-materialize-orchestrator.ts
        └── store-orchestrator.ts
        └── vscode-workspace.ts
        └── workspace-artifacts.ts
        └── workspace-health.ts
        └── workspace-index.ts
        └── workspace-orchestrator.ts

```
###  Path: `/src/orchestration/branch-orchestrator.ts`

```ts
import * as path from 'node:path';
import type { AppConfig } from '../config/config.types.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import {
    branchExists,
    createBranch,
    fetchRemote,
    listBranches,
    switchBranch,
} from '../git/git-branch.js';
import type { BranchInfo } from '../git/git.types.js';
import { FETCH_TIMEOUT_MS } from './orchestration.types.js';
import type { BranchSwitchResult } from './orchestration.types.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';

/**
 * High-level orchestrator for branch operations across all repositories in a
 * workspace. Composes the stateless git layer with data-model reads/writes.
 */
export class BranchOrchestrator {
    constructor(
        private readonly config: AppConfig,
        private readonly projectManager: ProjectManager,
        private readonly workspaceManager: WorkspaceManager,
        private readonly errorLogManager?: ErrorLogManager,
    ) {}

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private repoPath(projectId: string, workspaceId: string, repoId: string): string {
        return path.join(this.config.projectsFolder, projectId, workspaceId, repoId);
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Fetches from remote and returns the full branch list for every repository
     * in the workspace.
     *
     * Fetch failures (no network, no remote configured, etc.) are silently
     * ignored so that the branch list always reflects at least the locally
     * known state of each repository.
     *
     * @param projectId   - Project ID.
     * @param workspaceId - Workspace ID.
     * @returns A map of repository ID to branch info arrays.
     *
     * @throws {Error} If the project does not exist.
     */
    async getAvailableBranches(
        projectId: string,
        workspaceId: string,
    ): Promise<Map<string, BranchInfo[]>> {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `Cannot get branches: project "${projectId}" does not exist.`
            );
        }

        const result = new Map<string, BranchInfo[]>();

        await Promise.all(
            project.Repositories.map(async (repoId) => {
                const repoDir = this.repoPath(projectId, workspaceId, repoId);
                // Best-effort fetch: failures are swallowed so listing always works.
                await fetchRemote(repoDir, 'origin', FETCH_TIMEOUT_MS).catch(() => undefined);
                const branches = await listBranches(repoDir);
                result.set(repoId, branches);
            }),
        );

        return result;
    }

    /**
     * Compiles a deduplicated, case-insensitive, sorted list of branch names
     * from across all repositories in the map.
     *
     * Remote-tracking branch names (e.g. `origin/main`) are normalised to their
     * short form (e.g. `main`) so that a branch known both locally and as a
     * remote-tracking ref appears only once. The first-seen casing is preserved.
     *
     * @param branchMap - Map returned by `getAvailableBranches()`.
     * @returns Sorted, deduplicated branch name list for use in UI suggestions.
     */
    compileBranchSuggestions(branchMap: Map<string, BranchInfo[]>): string[] {
        // lowercase canonical name → first-seen display name
        const seen = new Map<string, string>();

        for (const branches of branchMap.values()) {
            for (const branch of branches) {
                // Normalise remote-tracking refs: "origin/main" → "main"
                const name = branch.isRemote
                    ? branch.name.slice(branch.name.indexOf('/') + 1)
                    : branch.name;

                const lower = name.toLowerCase();
                if (!seen.has(lower)) {
                    seen.set(lower, name);
                }
            }
        }

        return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
    }

    /**
     * Switches each repository in the workspace to the specified branch.
     *
     * For each `repoId → branchName` entry in `branchAssignments`:
     * - If the branch does not exist locally **or** as a remote-tracking ref,
     *   it is created with `git switch -c`.
     * - If the branch already exists (locally or remotely), the repository is
     *   switched to it with `git switch`.
     *
     * The workspace's `DateModified` timestamp is updated only if at least one
     * repository branch-switch succeeded. When every operation fails, the
     * timestamp is left unchanged to avoid recording a modification that never
     * actually happened.
     *
     * @param projectId        - Project ID.
     * @param workspaceId      - Workspace ID.
     * @param branchAssignments - Map of repository ID to target branch name.
     * @returns Structured result with per-repository outcomes.
     *
     * @throws {Error} When the project or workspace does not exist. Unlike
     *   {@link getAvailableBranches}, this method does **not** validate project
     *   or workspace existence before iterating `branchAssignments`. Any error
     *   surfaces only when `workspaceManager.update()` is called at the very
     *   end — after all per-repository operations have already completed.
     * @remarks If `errorLogManager` is injected and `errorLogManager.append()`
     *   itself throws (e.g. disk full when writing `error-log.json`), that
     *   exception propagates out of the `Promise.all` callback and converts a
     *   per-repository branch-switch failure into a full rejection of this
     *   method. Logging exceptions are **not** swallowed.
     */
    async switchBranches(
        projectId: string,
        workspaceId: string,
        branchAssignments: Record<string, string>,
    ): Promise<BranchSwitchResult> {
        const results: BranchSwitchResult['results'] = {};

        await Promise.all(
            Object.entries(branchAssignments).map(async ([repoId, branchName]) => {
                const repoDir = this.repoPath(projectId, workspaceId, repoId);
                try {
                    const existsLocally = await branchExists(repoDir, branchName);
                    const existsRemotely = existsLocally
                        ? false
                        : await branchExists(repoDir, branchName, 'origin');

                    const gitResult =
                        existsLocally || existsRemotely
                            ? await switchBranch(repoDir, branchName)
                            : await createBranch(repoDir, branchName);

                    if (gitResult.exitCode === 0) {
                        results[repoId] = { success: true, conflict: false };
                    } else {
                        const combinedOutput = gitResult.stderr + '\n' + gitResult.stdout;
                        const hasConflict =
                            /conflict/i.test(combinedOutput) ||
                            /overwritten by (checkout|switch)/i.test(combinedOutput);
                        const errorMessage = gitResult.stderr.trim() || `git exited with code ${gitResult.exitCode}`;
                        this.errorLogManager?.append({
                            Severity: 'error',
                            Source: 'branch-switch',
                            Operation: 'branch-switch',
                            Context: { ProjectId: projectId, WorkspaceId: workspaceId, RepositoryId: repoId },
                            Message: errorMessage,
                        });
                        results[repoId] = {
                            success: false,
                            conflict: hasConflict,
                            error: errorMessage,
                        };
                    }
                } catch (err) {
                    const errorMessage = (err as Error).message;
                    this.errorLogManager?.append({
                        Severity: 'error',
                        Source: 'branch-switch',
                        Operation: 'branch-switch',
                        Context: { ProjectId: projectId, WorkspaceId: workspaceId, RepositoryId: repoId },
                        Message: errorMessage,
                    });
                    results[repoId] = {
                        success: false,
                        conflict: false,
                        error: errorMessage,
                    };
                }
            }),
        );

        // Only update DateModified when at least one branch switch succeeded.
        const anySuccess = Object.values(results).some((r) => r.success);
        if (anySuccess) {
            this.workspaceManager.update(projectId, workspaceId, {});
        }

        return { results };
    }
}

```
###  Path: `/src/orchestration/custom-files.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { guardedFileTarget, pruneEmptyParents } from '../utils/path-guard.js';
import {
    applyLineEndingPolicy,
    customFileRelativePath,
    isExecutableFile,
    RESERVED_ROOT_FILE_NAMES,
    type CustomFile,
} from '../models/project/custom-file.js';

/**
 * Writes and removes a project's custom files inside a workspace folder.
 *
 * Every target goes through the same guard chain as the generated index files
 * (lexical containment → realpath symlink-escape → directory-shape) against
 * the *workspace folder* as root, so a custom file can never be written
 * outside the workspace — not via `..`, not via a symlink planted in a
 * sub-folder. A target that fails a guard is reported in `skipped` and never
 * throws.
 *
 * The workspace folder must already exist: like the index files, custom files
 * are a no-op for an uninitialised workspace (no `mkdir` of the root).
 *
 * Local edits to a copy are intentionally overwritten on every sync — the
 * project definition is the single source of truth.
 */

/** Result of a write or remove pass. Values are workspace-relative paths. */
export interface CustomFilesResult {
    written: string[];
    skipped: string[];
}

function workspaceFolderOf(projectsFolder: string, projectId: string, workspaceId: string): string {
    return path.join(projectsFolder, projectId, workspaceId);
}

/**
 * Syncs `files` into one workspace: creates missing directories, overwrites
 * the content, and applies the executable bit (POSIX only — on Windows
 * `chmod` has no effect and scripts run by extension).
 *
 * Files whose first path segment is a repository folder, or that collide
 * with a generated root index file, are skipped as a defence-in-depth
 * counterpart to the save-time validation (a repository may have been added
 * to the project after the file was defined).
 */
export function writeCustomFiles(
    projectsFolder: string,
    projectId: string,
    workspaceId: string,
    files: readonly CustomFile[],
    repositoryIds: readonly string[],
): CustomFilesResult {
    const workspaceFolder = workspaceFolderOf(projectsFolder, projectId, workspaceId);
    const result: CustomFilesResult = { written: [], skipped: [] };

    if (!fs.existsSync(workspaceFolder)) return result;

    const repoNames = new Set(repositoryIds.map((id) => id.toLowerCase()));

    for (const file of files) {
        const rel = customFileRelativePath(file);
        const first = rel.split('/')[0].toLowerCase();

        const reserved = file.Directory === ''
            && RESERVED_ROOT_FILE_NAMES.some((n) => n.toLowerCase() === file.FileName.toLowerCase());
        if (reserved || repoNames.has(first)) {
            result.skipped.push(rel);
            continue;
        }

        const target = guardedFileTarget(workspaceFolder, rel);
        if (target === null) {
            result.skipped.push(rel);
            continue;
        }

        try {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            // Re-check after mkdir: a directory component may have been a symlink created in between.
            if (guardedFileTarget(workspaceFolder, rel) === null) {
                result.skipped.push(rel);
                continue;
            }
            fs.writeFileSync(target, applyLineEndingPolicy(file.FileName, file.Content), 'utf8');
            if (process.platform !== 'win32') {
                fs.chmodSync(target, isExecutableFile(file.FileName, file.Content) ? 0o755 : 0o644);
            }
            result.written.push(rel);
        } catch {
            result.skipped.push(rel);
        }
    }

    return result;
}

/**
 * Deletes the copy of `file` from one workspace, then prunes any directories
 * that became empty (stopping at the workspace root, which is never removed).
 * Tolerates a missing file or workspace as a silent no-op.
 *
 * @returns `true` when a file was deleted.
 */
export function removeCustomFileCopy(
    projectsFolder: string,
    projectId: string,
    workspaceId: string,
    file: CustomFile,
): boolean {
    const workspaceFolder = workspaceFolderOf(projectsFolder, projectId, workspaceId);
    if (!fs.existsSync(workspaceFolder)) return false;

    const target = guardedFileTarget(workspaceFolder, customFileRelativePath(file));
    if (target === null) return false;

    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(target);
    } catch {
        return false;
    }
    if (!stat.isFile() && !stat.isSymbolicLink()) return false;

    fs.rmSync(target);

    // Prune empty parents up to (not including) the workspace root.
    pruneEmptyParents(path.dirname(target), workspaceFolder);
    return true;
}

```
###  Path: `/src/orchestration/health.types.ts`

```ts
/**
 * Generic health-check issue and report shapes shared across every health
 * report producer in the orchestration layer (e.g. workspace health,
 * repository-info sync health). Keeping a single shape here avoids the GUI
 * health-alert component and the documentation diverging across multiple
 * near-identical per-domain types.
 */
export interface HealthIssue {
    type: string;
    severity: 'error' | 'warning';
    message: string;
    fixAction: string;
    repositoryId?: string;
}

export interface HealthReport {
    healthy: boolean;
    issues: HealthIssue[];
}

```
###  Path: `/src/orchestration/orchestration.types.ts`

```ts
/**
 * Timeout applied to `cloneRepository()` calls in orchestrators.
 * Generous default to accommodate large repositories on slow connections.
 * Extract to `AppConfig` in a future phase if user-configurability is needed.
 */
export const CLONE_TIMEOUT_MS = 120_000;

/**
 * Timeout applied to `fetchAndGetStatus()` calls in orchestrators.
 * Shorter than clone timeout because fetches are incremental.
 */
export const FETCH_TIMEOUT_MS = 30_000;

/**
 * Timeout applied to `pushHead()` calls in orchestrators.
 * Pushes are typically small (a single commit touching a handful of
 * synced files), so this is shorter than `CLONE_TIMEOUT_MS` but allows more
 * headroom than `FETCH_TIMEOUT_MS` for a slow or congested remote.
 */
export const PUSH_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------
// Orchestration result types
// ---------------------------------------------------------------------------

/**
 * Per-repository outcome of a clone operation performed by an orchestrator.
 */
export interface OrchestrationRepoResult {
    /** The repository ID this outcome pertains to. */
    repositoryId: string;

    /** True when the operation completed without error. */
    success: boolean;

    /** Human-readable error description when `success` is false. */
    error?: string;
}

/**
 * Aggregate result returned by orchestration operations that act on
 * multiple repositories (e.g. workspace creation, addRepositoryToProject).
 */
export interface OrchestrationResult {
    /** Per-repository outcomes, one entry per repository processed. */
    results: OrchestrationRepoResult[];
}

// ---------------------------------------------------------------------------
// Repository orchestration result types
// ---------------------------------------------------------------------------

/**
 * Per-workspace clone outcome produced by `RepositoryOrchestrator.addRepositoryToProject()`.
 */
export interface WorkspaceCloneResult {
    /** The workspace ID this outcome pertains to. */
    workspaceId: string;

    /** True when the clone operation completed without error. */
    success: boolean;

    /** Human-readable error description when `success` is false. */
    error?: string;
}

/**
 * Aggregate result returned by `RepositoryOrchestrator.addRepositoryToProject()`.
 */
export interface AddRepositoryResult {
    /** Per-workspace clone outcomes, one entry per workspace processed. */
    workspaceResults: WorkspaceCloneResult[];
}

// ---------------------------------------------------------------------------
// Branch switch result types
// ---------------------------------------------------------------------------

/**
 * Per-repository outcome of a branch-switch operation.
 */
export interface BranchSwitchRepoResult {
    /** True when the branch switch completed without error. */
    success: boolean;

    /** True when the operation encountered a merge conflict. */
    conflict: boolean;

    /** Human-readable error description when `success` is false. */
    error?: string;
}

/**
 * Aggregate result returned by `BranchOrchestrator.switchBranches()`.
 * Keyed by repository ID so callers can look up individual outcomes directly.
 */
export interface BranchSwitchResult {
    /**
     * Per-repository branch-switch outcomes, keyed by repository ID.
     * Every repository included in `branchAssignments` will have an entry here.
     */
    results: Record<string, BranchSwitchRepoResult>;
}

```
###  Path: `/src/orchestration/project-orchestrator.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../config/config.types.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import { STABLE_WORKSPACE_ID } from '../models/workspace/workspace.types.js';
import type { WorkspaceOrchestrator } from './workspace-orchestrator.js';
import type { WorkspaceArtifactsOrchestrator } from './workspace-artifacts.js';
import type { OrchestrationResult } from './orchestration.types.js';

/**
 * High-level orchestrator for project lifecycle operations.
 * Composes the stateless filesystem layer with data-model reads/writes
 * delegated to ProjectManager, and workspace filesystem work delegated
 * to WorkspaceOrchestrator.
 *
 * Responsibility split:
 * - ProjectManager: business-rule validation and data persistence.
 * - WorkspaceOrchestrator: workspace folder management, repository cloning,
 *   and VS Code workspace file generation.
 * - ProjectOrchestrator: project folder management, cascading VS Code file
 *   cleanup/regeneration across all workspaces.
 *
 * ## Project creation flow
 *
 * `createProject()` calls `ProjectManager.create()` (which auto-creates the
 * STABLE workspace data entry), then delegates filesystem setup for the STABLE
 * workspace to `WorkspaceOrchestrator.createWorkspace()`.
 *
 * ## Path-traversal guard
 *
 * `deleteProject()` validates that the computed project path remains under
 * `config.projectsFolder` before performing any recursive deletion.
 */
export class ProjectOrchestrator {
    constructor(
        private readonly config: AppConfig,
        private readonly projectManager: ProjectManager,
        private readonly workspaceOrchestrator: WorkspaceOrchestrator,
        private readonly workspaceArtifacts: WorkspaceArtifactsOrchestrator,
    ) {}

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private projectFolder(projectId: string): string {
        return path.join(this.config.projectsFolder, projectId);
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Creates a new project: creates the data entry (including the STABLE
     * workspace record), creates the project folder on disk, and delegates
     * STABLE workspace creation (repository cloning and VS Code file generation)
     * to the WorkspaceOrchestrator.
     *
     * @returns Clone results for the repositories in the STABLE workspace.
     * @throws {Error} If `ProjectManager.create()` validation fails (invalid ID,
     *   unknown repository IDs, duplicate project, etc.).
     */
    async createProject(
        name: string,
        repositoryIds: string[],
        description?: string,
        id?: string,
    ): Promise<OrchestrationResult> {
        const project = this.projectManager.create(name, repositoryIds, description, id);

        try {
            // Create the project root folder before delegating to the workspace
            // orchestrator so that the project directory exists beforehand.
            fs.mkdirSync(this.projectFolder(project.Id), { recursive: true });

            return await this.workspaceOrchestrator.createWorkspace(project.Id, STABLE_WORKSPACE_ID);
        } catch (error) {
            // Roll back the data entry so no orphaned record is left behind.
            this.projectManager.remove(project.Id);
            throw error;
        }
    }

    /**
     * Deletes a project: removes the project folder on disk (recursively),
     * removes all associated VS Code workspace files, and removes the project
     * data entry from the store.
     *
     * The project folder is silently skipped if it does not exist on disk.
     *
     * @throws {Error} If no project with the given ID exists.
     * @throws {Error} If the computed project path is not under `projectsFolder`
     *   (path-traversal guard).
     * @throws {StoreUnavailableError|StoreReadOnlyError} If the project's store
     *   cannot take a write; thrown before anything is removed.
     */
    deleteProject(projectId: string): void {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `Cannot delete project: project with ID "${projectId}" does not exist.`
            );
        }

        // Guards-before-write: the folder removal below is irreversible, so a
        // read-only or unavailable store must be rejected first.
        this.projectManager.assertWritable(projectId);

        const projectFolder = this.projectFolder(projectId);
        const resolvedProjectFolder = path.resolve(projectFolder);
        const resolvedProjectsFolder = path.resolve(this.config.projectsFolder);

        if (!resolvedProjectFolder.startsWith(resolvedProjectsFolder + path.sep)) {
            throw new Error(
                `Security check failed: project path "${resolvedProjectFolder}" is not under ` +
                `projectsFolder "${resolvedProjectsFolder}".`
            );
        }

        // Remove the project folder (contains all workspace sub-folders and repository clones).
        if (fs.existsSync(projectFolder)) {
            fs.rmSync(projectFolder, { recursive: true, force: true });
        }

        // Remove the full artefact set (VS Code workspace file + generated
        // index files) for each workspace in the project.
        for (const workspaceId of Object.keys(project.Workspaces)) {
            this.workspaceArtifacts.removeWorkspace(projectId, workspaceId);
        }

        // Remove the project data entry and update the project index.
        // ProjectManager.remove() handles both the project JSON file and the index.
        this.projectManager.remove(projectId);
    }

    /**
     * Renames a project: updates the data entry and project JSON filename via
     * `ProjectManager.rename()`, renames the project folder on disk, and
     * recreates all VS Code workspace files using the new project ID and updated
     * folder paths.
     *
     * The project folder rename is skipped if the folder does not exist on disk.
     * Old VS Code workspace files are replaced with newly generated ones that
     * reference the renamed project path.
     *
     * @throws {Error} If `newId` is not valid kebab-case.
     * @throws {Error} If no project with `oldId` exists.
     * @throws {Error} If a project with `newId` already exists.
     */
    renameProject(oldId: string, newId: string): void {
        // Read existing project data before renaming so we have the workspace
        // list and repository list available for VS Code file regeneration.
        const project = this.projectManager.getById(oldId);
        if (!project) {
            throw new Error(
                `Cannot rename project: project with ID "${oldId}" does not exist.`
            );
        }

        // Path-traversal guard: compute the destination path and verify it stays
        // under projectsFolder before modifying any data or filesystem state.
        const oldProjectFolder = this.projectFolder(oldId);
        const newProjectFolder = this.projectFolder(newId);
        const resolvedNewProjectFolder = path.resolve(newProjectFolder);
        const resolvedProjectsFolder = path.resolve(this.config.projectsFolder);
        if (!resolvedNewProjectFolder.startsWith(resolvedProjectsFolder + path.sep)) {
            throw new Error(
                `Security check failed: new project path "${resolvedNewProjectFolder}" is not under ` +
                `projectsFolder "${resolvedProjectsFolder}"`
            );
        }

        // Update data entry (renames the project JSON file, updates index, updates DateModified).
        const renamedProject = this.projectManager.rename(oldId, newId);

        // Rename the project folder on disk.
        if (fs.existsSync(oldProjectFolder)) {
            fs.renameSync(oldProjectFolder, newProjectFolder);
        }

        // For each workspace: regenerate the full artefact set under the new
        // project ID (the project data entry and the on-disk folder have
        // already been renamed above, so the choke-point resolves the new
        // paths correctly), then remove the stale artefact set at the old
        // project path.
        for (const workspaceId of Object.keys(renamedProject.Workspaces)) {
            this.workspaceArtifacts.regenerateWorkspace(newId, workspaceId);
            this.workspaceArtifacts.removeWorkspace(oldId, workspaceId);
        }
    }
}

```
###  Path: `/src/orchestration/remote-auth.ts`

```ts
import { resolveCredential, injectCredentialToken, extractHost } from '../git/git-credentials.js';
import type { GitCredentialEntry } from '../config/config.types.js';
import type { Repository } from '../models/repository/repository.types.js';

/**
 * Result of {@link resolveRemoteAuth}.
 *
 * - `ok: true`  — a git-ready `url` was produced (an authenticated HTTPS URL when
 *   a credential was resolved, the plain repository URL for SSH or an
 *   unauthenticated HTTPS host).
 * - `ok: false` — an HTTPS URL requires a credential and none resolved; `host`
 *   and `message` describe the failure for logging/display.
 *
 * **SECURITY — do not persist or propagate `url`:** The `url` field on the
 * success variant may contain an embedded credential token (see
 * {@link injectCredentialToken}). It must be consumed immediately by the git
 * call that needs it (e.g. `git clone`, `git remote set-url`) and must never be
 * stored on disk, logged, returned across an API/HTTP boundary, or otherwise
 * retained beyond the single git invocation it was resolved for.
 */
export type RemoteAuthResolution =
    | { ok: true; url: string; credential: GitCredentialEntry | null }
    | { ok: false; host: string; message: string };

/**
 * Resolves the git-ready remote URL (with credential injected, when required)
 * for a repository, following the same resolve/inject/explain sequence
 * previously duplicated in `WorkspaceOrchestrator.createWorkspace()` and
 * `RepositoryOrchestrator.addRepositoryToProject()`.
 *
 * Behavior (identical to the former inline block):
 * 1. Resolve a matching credential via {@link resolveCredential}.
 * 2. SSH URLs (and other non-HTTPS URLs) never require a credential —
 *    `extractHost()` returns `null` for them, so they resolve successfully
 *    with `credential: null` and the original URL unchanged.
 * 3. An HTTPS URL with no resolvable credential fails with a descriptive
 *    message identifying the required host, rather than letting an
 *    unauthenticated clone fail with an unhelpful git error.
 * 4. An HTTPS URL with a resolved credential has the token injected via
 *    {@link injectCredentialToken}.
 *
 * @param repo        The repository whose remote URL should be resolved.
 * @param credentials The full array of configured credential entries.
 * @returns A {@link RemoteAuthResolution} describing the git-ready URL, or the
 *   failure host/message when no credential resolves for an HTTPS host.
 */
export function resolveRemoteAuth(
    repo: Repository,
    credentials: GitCredentialEntry[],
): RemoteAuthResolution {
    const credential = resolveCredential(repo.Url, credentials, repo.CredentialId);
    const host = extractHost(repo.Url);

    // When no credential resolves for an HTTPS URL, report a descriptive
    // error rather than attempting an unauthenticated clone that would
    // likely fail with an unhelpful git error message.
    if (credential === null && host !== null) {
        return {
            ok: false,
            host,
            message:
                `Repository '${repo.Name}' requires a credential for host '${host}'. ` +
                `Please select a credential in the repository settings.`,
        };
    }

    const url = credential !== null
        ? injectCredentialToken(repo.Url, credential.token)
        : repo.Url;

    return { ok: true, url, credential };
}

```
###  Path: `/src/orchestration/repository-files.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { guardedFileTarget, pruneEmptyParents } from '../utils/path-guard.js';
import { checkPathSegment, isExecutableFile, applyLineEndingPolicy } from '../models/file-definition.js';
import {
    REPOSITORY_FILE_MAX_CONTENT_BYTES,
    RESERVED_REPOSITORY_FILE_SEGMENTS,
    repositoryFileMetadataProblem,
    repositoryFileRelativePath,
    type RepositoryFile,
} from '../models/repository/repository-file.js';
import { REPOSITORY_INFO_FOLDER_NAME } from './repository-info.js';

/**
 * Reads and writes the managed clone's `.workspace/files/` folder — the
 * committed-to-git counterpart of `RepositoryFileManager`'s data layer
 * (Milestone 2). Mirrors `custom-files.ts`'s writer pattern (same guard chain
 * via `guardedFileTarget()`/`pruneEmptyParents()`), but diverges where the
 * two features differ: these files are committed, so the writer is
 * write-only-if-changed and deletes by set difference against the data set,
 * rather than unconditionally overwriting and tracking a single previous
 * definition.
 *
 * Pure filesystem module — no manager or git access. Callers (the sync
 * orchestrator) resolve `mainFolder` and drive git.
 */

/** Folder name, relative to `.workspace/`, holding repository files. */
export const REPOSITORY_FILES_FOLDER_NAME = 'files';

/** Fixed problem marker used when a regular file cannot be read at all. */
const PROBLEM_UNREADABLE = 'File could not be read.';

/** Problem message used when two folder files share the same path once lowercased. */
const PROBLEM_CASE_COLLISION = 'Another file under `files/` uses the same path with different letter case.';

/** Metadata fields read from `info.json`'s `Files` entries, keyed by `Path` (case-insensitive). */
export interface RepositoryFileMetadataEntry {
    Path: string;
    Label: string;
    Description: string;
    Executable: boolean;
    ListInAgents: boolean;
}

/** The metadata half of a {@link RepositoryFolderFile} — same shape minus `Path`. */
export interface RepositoryFolderFileMetadata {
    Label: string;
    Description: string;
    Executable: boolean;
    ListInAgents: boolean;
}

/**
 * One regular file found under `.workspace/files/`, joined with its `info.json`
 * metadata (or defaults, when unlisted).
 */
export interface RepositoryFolderFile {
    /** Path relative to `.workspace/files/`, `/`-separated. */
    path: string;

    /**
     * The file's content. UTF-8 decoded text when `contentKind` is `'text'`.
     * When `contentKind` is `'raw'`, this holds the raw bytes decoded as
     * latin1 — a lossless, 1-byte-per-character encoding — so
     * {@link canonicalFilesForHash} can reconstruct the exact original bytes
     * for hashing. Empty when `contentKind` is `'unreadable'`.
     */
    content: string;

    /**
     * How `content` was decoded from disk — independent of whether the file
     * can be imported (`problem`). `'text'` is utf8-decoded (set even when a
     * `'text'` file also carries a metadata or case-collision `problem`,
     * since those problems do not change how the bytes were read);
     * `'raw'` is latin1-decoded (path-segment, oversized, or binary
     * problems); `'unreadable'` means the file could not be read at all and
     * `content` is empty. {@link canonicalFilesForHash} branches on this
     * field, not on `problem`.
     */
    contentKind: 'text' | 'raw' | 'unreadable';

    metadata: RepositoryFolderFileMetadata;

    /** Human-readable reason the file cannot be treated as a normal repository file, if any. */
    problem?: string;
}

/** Result of {@link readRepositoryFilesFolder}. */
export interface ReadRepositoryFilesFolderResult {
    /** Every regular file found, with or without a `problem`. */
    files: RepositoryFolderFile[];
    /** Paths (relative, `/`-separated) of symlinks and any other non-regular entry found under `files/`. */
    unsafeEntries: string[];
}

/** One row of {@link canonicalFilesForHash}'s output. */
export type RepositoryFileHashEntry = [
    path: string,
    label: string,
    description: string,
    executable: boolean,
    listInAgents: boolean,
    contentHash: string,
];

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

function filesFolderPath(mainFolder: string): string {
    return path.join(mainFolder, REPOSITORY_INFO_FOLDER_NAME, REPOSITORY_FILES_FOLDER_NAME);
}

// ---------------------------------------------------------------------------
// Folder walk (shared by the reader and the writer's delete pass)
// ---------------------------------------------------------------------------

interface FolderWalkResult {
    /** Relative, `/`-separated paths of every regular file found. */
    regularFiles: string[];
    /** Relative, `/`-separated paths of every symlink or other non-regular entry found. */
    unsafeEntries: string[];
}

/**
 * Walks `root` recursively without ever following a symlink: a directory
 * entry that is itself a symlink is reported in `unsafeEntries` and never
 * descended into, whether it points to a file or a directory. Any entry that
 * is neither a regular file, a directory, nor a symlink (a FIFO, socket, or
 * device file) is also reported in `unsafeEntries`. Returns empty results
 * when `root` does not exist.
 */
function walkFilesFolder(root: string): FolderWalkResult {
    const regularFiles: string[] = [];
    const unsafeEntries: string[] = [];

    function walk(dir: string, relPrefix: string): void {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }

        for (const entry of entries) {
            const rel = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`;

            if (entry.isSymbolicLink()) {
                unsafeEntries.push(rel);
                continue;
            }
            if (entry.isDirectory()) {
                walk(path.join(dir, entry.name), rel);
                continue;
            }
            if (entry.isFile()) {
                regularFiles.push(rel);
                continue;
            }
            unsafeEntries.push(rel);
        }
    }

    if (fs.existsSync(root)) {
        walk(root, '');
    }
    return { regularFiles, unsafeEntries };
}

/**
 * Checks every `/`-separated segment of `relPath` against the shared
 * path-segment safety rules and the reserved `.git` segment (any depth,
 * case-insensitive). Returns the first problem message found, or `undefined`
 * when every segment is safe.
 */
function pathProblem(relPath: string): string | undefined {
    for (const segment of relPath.split('/')) {
        const problem = checkPathSegment(segment, 'Path');
        if (problem) return problem;
        if (RESERVED_REPOSITORY_FILE_SEGMENTS.some((reserved) => reserved.toLowerCase() === segment.toLowerCase())) {
            return `"${segment}" is a reserved path segment and cannot be used inside the \`.workspace/files/\` folder.`;
        }
    }
    return undefined;
}

function defaultMetadataFor(
    fileName: string,
    content: string,
    meta: RepositoryFileMetadataEntry | undefined,
): RepositoryFolderFileMetadata {
    if (meta) {
        return { Label: meta.Label, Description: meta.Description, Executable: meta.Executable, ListInAgents: meta.ListInAgents };
    }
    return { Label: fileName, Description: '', Executable: isExecutableFile(fileName, content), ListInAgents: false };
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

/**
 * Reads every regular file under `<mainFolder>/.workspace/files/`, joined
 * with `metadata` (typically `info.json`'s `Files` array) by case-insensitive
 * path.
 *
 * - A file on disk without a matching metadata entry gets defaults: `Label`
 *   is the file name, `Description` is empty, `Executable` is resolved via
 *   `isExecutableFile()`, and `ListInAgents` is `false`.
 * - A metadata entry without a matching file on disk is ignored.
 * - A regular file that breaks the model rules (an invalid or reserved path
 *   segment, content over the size limit, embedded binary data) or cannot be
 *   read at all is still returned, with `problem` set — never dropped. This
 *   is what keeps {@link canonicalFilesForHash} able to detect that the file
 *   changed, rather than silently treating it as absent.
 * - A `'text'` file (one with no path/size/binary/unreadable problem) whose
 *   joined or defaulted metadata fails `repositoryFileMetadataProblem()`
 *   (an over-length or empty `Label`, or an over-length `Description`) is
 *   also returned with `problem` set — `content`/`contentKind` are left as
 *   `'text'`, since the bytes themselves were read fine.
 * - A `'text'` file with no earlier problem whose path collides with another
 *   folder file's path once both are lowercased also gets `problem` set,
 *   for the same reason — the file system allows both to exist
 *   side by side, but they cannot both be imported as the same `Path`.
 * - Symlinks and any other non-regular entry are reported only in
 *   `unsafeEntries`, never read and never followed.
 *
 * @param mainFolder Absolute path to the repository's managed main folder.
 * @param metadata   The repository's `info.json` `Files` metadata (or `[]`).
 */
export function readRepositoryFilesFolder(
    mainFolder: string,
    metadata: readonly RepositoryFileMetadataEntry[],
): ReadRepositoryFilesFolderResult {
    const root = filesFolderPath(mainFolder);
    const { regularFiles, unsafeEntries } = walkFilesFolder(root);

    const metadataByPath = new Map<string, RepositoryFileMetadataEntry>();
    for (const entry of metadata) {
        metadataByPath.set(entry.Path.toLowerCase(), entry);
    }

    const lowercasedPathCounts = new Map<string, number>();
    for (const relPath of regularFiles) {
        const key = relPath.toLowerCase();
        lowercasedPathCounts.set(key, (lowercasedPathCounts.get(key) ?? 0) + 1);
    }

    const files: RepositoryFolderFile[] = regularFiles.map((relPath): RepositoryFolderFile => {
        const meta = metadataByPath.get(relPath.toLowerCase());
        const fileName = relPath.split('/').pop() as string;
        const absPath = path.join(root, ...relPath.split('/'));

        let raw: Buffer;
        try {
            raw = fs.readFileSync(absPath);
        } catch {
            return {
                path: relPath,
                content: '',
                contentKind: 'unreadable',
                metadata: defaultMetadataFor(fileName, '', meta),
                problem: PROBLEM_UNREADABLE,
            };
        }

        const segmentProblem = pathProblem(relPath);
        if (segmentProblem) {
            const rawContent = raw.toString('latin1');
            return {
                path: relPath,
                content: rawContent,
                contentKind: 'raw',
                metadata: defaultMetadataFor(fileName, rawContent, meta),
                problem: segmentProblem,
            };
        }

        if (raw.length > REPOSITORY_FILE_MAX_CONTENT_BYTES) {
            const rawContent = raw.toString('latin1');
            return {
                path: relPath,
                content: rawContent,
                contentKind: 'raw',
                metadata: defaultMetadataFor(fileName, rawContent, meta),
                problem: `File exceeds the maximum size of ${REPOSITORY_FILE_MAX_CONTENT_BYTES / 1024} KB.`,
            };
        }

        if (raw.includes(0)) {
            const rawContent = raw.toString('latin1');
            return {
                path: relPath,
                content: rawContent,
                contentKind: 'raw',
                metadata: defaultMetadataFor(fileName, rawContent, meta),
                problem: 'File must be plain text (binary data is not supported).',
            };
        }

        const content = raw.toString('utf8');
        const fileMetadata = defaultMetadataFor(fileName, content, meta);

        const metadataProblem = repositoryFileMetadataProblem(fileMetadata);
        if (metadataProblem) {
            return { path: relPath, content, contentKind: 'text', metadata: fileMetadata, problem: metadataProblem };
        }

        if ((lowercasedPathCounts.get(relPath.toLowerCase()) ?? 0) > 1) {
            return { path: relPath, content, contentKind: 'text', metadata: fileMetadata, problem: PROBLEM_CASE_COLLISION };
        }

        return { path: relPath, content, contentKind: 'text', metadata: fileMetadata };
    });

    return { files, unsafeEntries };
}

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

/** Result of {@link writeRepositoryFiles}. Values are `.workspace/files/`-relative paths. */
export interface WriteRepositoryFilesResult {
    /** Files whose content or executable mode was written (i.e. it had changed). */
    written: string[];
    /** Regular files deleted because they were no longer in the data set. */
    removed: string[];
    /**
     * Targets refused by the guard chain, and existing entries the delete
     * pass declined to touch (symlinks, other non-regular entries, or
     * anything it could not safely re-check). Each path appears at most
     * once, in first-encountered order, even when more than one pass (e.g.
     * the write loop's guard refusal and the delete pass's `unsafeEntries`)
     * would otherwise report the same path.
     */
    skipped: string[];
}

/**
 * Syncs `files` into `<mainFolder>/.workspace/files/`: creates missing
 * directories, writes content and the POSIX executable mode only when they
 * differ from what is already on disk, and deletes every regular file under
 * `files/` that is not in `files` (the "delete by set difference" pass).
 *
 * Every write target goes through the same guard chain as `custom-files.ts`'s
 * writer (lexical containment → realpath symlink-escape → directory-shape),
 * re-checked after `mkdir` in case a directory component was replaced by a
 * symlink in between. A target that fails a guard is reported in `skipped`
 * and never throws.
 *
 * The delete pass re-confirms each candidate with `lstat` immediately before
 * removal and only ever removes a plain regular file — never a symlink or any
 * other non-regular entry, which are left in place and reported in `skipped`
 * instead, so a teammate's commit under `files/` that sync does not yet
 * understand is never silently destroyed. Directories left empty by a
 * deletion are pruned upward, stopping at (and never removing) `files/`
 * itself.
 *
 * The executable mode is set (via `chmod`) only on POSIX platforms — on
 * Windows the permission bit has no effect and scripts run by extension.
 *
 * @param mainFolder Absolute path to the repository's managed main folder.
 * @param files      The repository's current files, from `RepositoryFileManager.list()`.
 */
export function writeRepositoryFiles(
    mainFolder: string,
    files: readonly RepositoryFile[],
): WriteRepositoryFilesResult {
    const root = filesFolderPath(mainFolder);
    const result: WriteRepositoryFilesResult = { written: [], removed: [], skipped: [] };
    const skippedSeen = new Set<string>();
    const pushSkipped = (rel: string): void => {
        if (skippedSeen.has(rel)) return;
        skippedSeen.add(rel);
        result.skipped.push(rel);
    };
    const expectedAbsolutePaths = new Set<string>();

    for (const file of files) {
        const rel = repositoryFileRelativePath(file);

        try {
            // `root` (`.workspace/files/`) may not exist yet on the very first
            // write, so `guardedFileTarget()` cannot be called before it does
            // (it would reject every target). Resolve the target lexically
            // first, purely to know which directory to create, then run the
            // full guard chain once `root` exists — unlike `custom-files.ts`'s
            // writer, whose workspace-folder root is guaranteed to already
            // exist, here the pre-mkdir guard would have nothing to check
            // against.
            const lexicalTarget = path.resolve(root, ...rel.split('/'));
            fs.mkdirSync(path.dirname(lexicalTarget), { recursive: true });

            const target = guardedFileTarget(root, rel);
            if (target === null) {
                pushSkipped(rel);
                continue;
            }

            expectedAbsolutePaths.add(target);

            const desiredContent = applyLineEndingPolicy(file.FileName, file.Content);
            let contentChanged = !fs.existsSync(target);
            if (!contentChanged) {
                try {
                    contentChanged = fs.readFileSync(target, 'utf8') !== desiredContent;
                } catch {
                    contentChanged = true;
                }
            }
            if (contentChanged) {
                fs.writeFileSync(target, desiredContent, 'utf8');
            }

            let modeChanged = false;
            if (process.platform !== 'win32') {
                const desiredMode = file.Executable ? 0o755 : 0o644;
                let currentMode: number | undefined;
                try {
                    currentMode = fs.statSync(target).mode & 0o777;
                } catch {
                    currentMode = undefined;
                }
                if (currentMode !== desiredMode) {
                    fs.chmodSync(target, desiredMode);
                    modeChanged = true;
                }
            }

            if (contentChanged || modeChanged) {
                result.written.push(rel);
            }
        } catch {
            pushSkipped(rel);
        }
    }

    // Delete pass: remove every regular file under `files/` not in the data set.
    const { regularFiles, unsafeEntries } = walkFilesFolder(root);
    for (const rel of unsafeEntries) pushSkipped(rel);

    const parentsToPrune: string[] = [];
    for (const relPath of regularFiles) {
        const absPath = path.resolve(root, ...relPath.split('/'));
        if (expectedAbsolutePaths.has(absPath)) continue;

        try {
            const stat = fs.lstatSync(absPath);
            if (!stat.isFile()) {
                pushSkipped(relPath);
                continue;
            }
            fs.rmSync(absPath);
            result.removed.push(relPath);
            parentsToPrune.push(path.dirname(absPath));
        } catch {
            pushSkipped(relPath);
        }
    }

    for (const parent of parentsToPrune) {
        pruneEmptyParents(parent, root);
    }

    return result;
}

// ---------------------------------------------------------------------------
// Canonical hash input
// ---------------------------------------------------------------------------

/**
 * Builds the canonical, order-independent representation of `files` used to
 * hash a repository's file set (folded into `repository-info.ts`'s
 * `hashRepositoryInfoPayload()` by a later work package).
 *
 * Every entry in `files` counts — including a `problem` file — so that a
 * teammate's committed binary, oversized, invalid-path, or unreadable file
 * always changes the hash and surfaces as `incoming` (or `conflict`) rather
 * than being silently treated as unchanged (and, because the delete pass
 * only ever runs in a `write-required` state, never reaching deletion without
 * an explicit import decision). The hash branches on `contentKind` — how the
 * content was decoded — rather than on whether `problem` is set, so that a
 * `'text'` file which also carries a metadata or case-collision `problem`
 * hashes identically to the same file without that problem:
 * - `contentKind: 'text'` hashes `sha256` of the LF-normalised content, so a
 *   Windows `core.autocrlf` checkout never looks like an incoming change.
 * - `contentKind: 'raw'` hashes `sha256` of the raw bytes (`content` decoded
 *   as latin1) — no line-ending normalisation, since the content is not
 *   necessarily text.
 * - `contentKind: 'unreadable'` contributes the fixed string `'unreadable'`
 *   in place of a content hash, since its bytes could not be read at all.
 *
 * `files` must already exclude symlinks and other non-regular entries (see
 * {@link readRepositoryFilesFolder}'s `unsafeEntries`) — they cannot be
 * represented as data and are never part of this hash.
 *
 * The result is sorted by lowercased `path`, so the hash is independent of
 * filesystem iteration order.
 */
export function canonicalFilesForHash(files: readonly RepositoryFolderFile[]): RepositoryFileHashEntry[] {
    const entries: RepositoryFileHashEntry[] = files.map((file) => {
        let contentHash: string;
        if (file.contentKind === 'unreadable') {
            contentHash = 'unreadable';
        } else if (file.contentKind === 'raw') {
            contentHash = crypto.createHash('sha256').update(Buffer.from(file.content, 'latin1')).digest('hex');
        } else {
            const normalised = file.content.replace(/\r\n|\r/g, '\n');
            contentHash = crypto.createHash('sha256').update(normalised, 'utf8').digest('hex');
        }

        return [
            file.path,
            file.metadata.Label,
            file.metadata.Description,
            file.metadata.Executable,
            file.metadata.ListInAgents,
            contentHash,
        ];
    });

    return entries.sort((a, b) => {
        const left = a[0].toLowerCase();
        const right = b[0].toLowerCase();
        return left < right ? -1 : left > right ? 1 : 0;
    });
}

```
###  Path: `/src/orchestration/repository-info-sync.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runGit } from '../git/git-cli.js';
import { ConflictError } from '../errors.js';
import { stripEmbeddedCredentials } from '../git/git-credentials.js';
import { FILTER_UNSUPPORTED_WARNING } from '../git/git-clone.js';
import {
    setRemoteUrl,
    fetchBranch,
    pushHead,
    mergeFastForward,
    countAheadBehind,
    changedPathsBetween,
} from '../git/git-remote.js';
import {
    stagePaths,
    getIndexModes,
    setIndexExecutable,
    getStagedPaths,
    commitStaged,
} from '../git/git-commit.js';
import { NotFoundError } from '../errors.js';
import { FETCH_TIMEOUT_MS, PUSH_TIMEOUT_MS } from './orchestration.types.js';
import { INFO_COMMIT_AUTHOR_NAME, INFO_COMMIT_AUTHOR_EMAIL } from '../config/config.constants.js';
import { resolveRemoteAuth } from './remote-auth.js';
import {
    REPOSITORY_INFO_FOLDER_NAME,
    REPOSITORY_INFO_FILE_NAME,
    REPOSITORY_INFO_README_FILE_NAME,
    buildRepositoryInfoPayload,
    buildInformationalUrl,
    hashRepositoryInfoPayload,
    readRepositoryInfoFile,
    renderRepositoryInfoFile,
    evaluateRepositoryInfoSync,
    diffRepositoryInfo,
    diffRepositoryFiles,
    resolveFileImportAction,
    writeRepositoryInfoFile,
    writeRepositoryInfoReadme,
    infoFolderPathspec,
    type RepositoryInfoPayload,
    type RepositoryInfoReadResult,
    type RepositoryInfoFileEntry,
    type RepositoryInfoSyncState,
    type RepositoryInfoFieldDiff,
    type RepositoryInfoImportField,
    type RepositoryFileDiff,
    type RepositoryFileImportAction,
    type RepositoryFileImportSelection,
} from './repository-info.js';
import {
    readRepositoryFilesFolder,
    writeRepositoryFiles,
    canonicalFilesForHash,
    REPOSITORY_FILES_FOLDER_NAME,
    type RepositoryFolderFile,
    type RepositoryFileMetadataEntry,
    type WriteRepositoryFilesResult,
} from './repository-files.js';
import {
    resolveMainFolderPath,
    inspectMainFolder,
    createManagedClone,
    removeManagedClone,
    deriveMainFolderIssues,
    isMainFolderUsable,
    MainFolderPreconditionError,
    type MainFolderInspection,
} from './repository-main-folder.js';
import { guardedFileTarget } from '../utils/path-guard.js';
import {
    repositoryFileRelativePath,
    validateRepositoryFileSet,
    type RepositoryFile,
} from '../models/repository/repository-file.js';
import type { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import type { HealthIssue, HealthReport } from './health.types.js';
import type { AppConfig } from '../config/config.types.js';
import type { RepositoryManager } from '../models/repository/repository.manager.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import type { Repository, RepositoryInfoSyncSettings } from '../models/repository/repository.types.js';

// ---------------------------------------------------------------------------
// Files helpers — bridge RepositoryFileManager's data layer (model, real
// `Content`) and `repository-files.ts`'s folder layer (reader/writer/hash).
// ---------------------------------------------------------------------------

/** Converts a repository's stored files (`RepositoryFileManager.list()`) into the shape `canonicalFilesForHash()` expects. */
function toFolderFiles(files: readonly RepositoryFile[]): RepositoryFolderFile[] {
    return files.map((file) => ({
        path: repositoryFileRelativePath(file),
        content: file.Content,
        contentKind: 'text',
        metadata: {
            Label: file.Label,
            Description: file.Description,
            Executable: file.Executable,
            ListInAgents: file.ListInAgents,
        },
    }));
}

/** Builds the synced payload for `repo`'s own data, including its current files. */
function buildLocalPayload(repo: Repository, localFiles: readonly RepositoryFile[]): RepositoryInfoPayload {
    const hashEntries = canonicalFilesForHash(toFolderFiles(localFiles));
    return buildRepositoryInfoPayload(repo, hashEntries);
}

/**
 * Reads `.workspace/files/` under `mainFolder` (via `readRepositoryFilesFolder()`),
 * keyed by `payload`'s own `Files` metadata, and returns both the raw
 * per-file folder reads (content, metadata, `problem`) and
 * `canonicalFilesForHash()`'s hashed tuples converted into
 * {@link RepositoryInfoFileEntry} objects. The single read both
 * {@link withFolderFileHashesAndFiles} (which every sync-state evaluation
 * needs) and the import preview/apply flow (which also needs each file's raw
 * content and `problem`, to build the per-file diff and apply `add`/
 * `overwrite`) are built from.
 */
function readFolderFiles(
    mainFolder: string,
    payload: RepositoryInfoPayload,
): { folderFiles: RepositoryFolderFile[]; hashedEntries: RepositoryInfoFileEntry[] } {
    const metadata: RepositoryFileMetadataEntry[] = (payload.Files ?? []).map((f) => ({
        Path: f.Path,
        Label: f.Label,
        Description: f.Description,
        Executable: f.Executable,
        ListInAgents: f.ListInAgents,
    }));

    const { files: folderFiles } = readRepositoryFilesFolder(mainFolder, metadata);
    const hashEntries = canonicalFilesForHash(folderFiles);
    const hashedEntries: RepositoryInfoFileEntry[] = hashEntries.map(
        ([entryPath, label, description, executable, listInAgents, contentHash]) => ({
            Path: entryPath,
            Label: label,
            Description: description,
            Executable: executable,
            ListInAgents: listInAgents,
            ContentHash: contentHash,
        }),
    );

    return { folderFiles, hashedEntries };
}

/**
 * Reconstructs `raw`'s payload with real per-file content hashes (see
 * {@link readFolderFiles}), additionally returning the raw per-file folder
 * reads for callers (the import preview/apply flow) that need each file's
 * actual content and `problem` alongside the hashed payload.
 * `readRepositoryInfoFile()` alone can never populate `ContentHash` (it only
 * ever parses `info.json`, which never stores content) — this is what makes
 * the folder-side hash sensitive to an incoming file's actual content, not
 * just its metadata.
 *
 * A non-`'ok'` read (absent/invalid/unsupported-schema) is returned
 * unchanged, with no folder files — there is no payload to reconstruct.
 */
function withFolderFileHashesAndFiles(
    mainFolder: string,
    raw: RepositoryInfoReadResult,
): { read: RepositoryInfoReadResult; folderFiles: RepositoryFolderFile[] } {
    if (raw.status !== 'ok' || !raw.payload) {
        return { read: raw, folderFiles: [] };
    }

    const { folderFiles, hashedEntries } = readFolderFiles(mainFolder, raw.payload);
    return { read: { ...raw, payload: { ...raw.payload, Files: hashedEntries } }, folderFiles };
}

/** Convenience wrapper over {@link withFolderFileHashesAndFiles} for callers that only need the hashed payload. */
function withFolderFileHashes(mainFolder: string, raw: RepositoryInfoReadResult): RepositoryInfoReadResult {
    return withFolderFileHashesAndFiles(mainFolder, raw).read;
}

/**
 * Joins `diffRepositoryFiles()`'s pure diff against `folderFiles`' `problem`
 * data (see {@link RepositoryFileDiff.problem}), by case-insensitive path.
 * `local-only` entries never get a `problem` — that data only ever comes
 * from the folder side.
 */
function buildFileDiffs(
    local: readonly RepositoryInfoFileEntry[],
    folder: readonly RepositoryInfoFileEntry[],
    folderFiles: readonly RepositoryFolderFile[],
): RepositoryFileDiff[] {
    const problemsByPath = new Map<string, string>();
    for (const file of folderFiles) {
        if (file.problem !== undefined) {
            problemsByPath.set(file.path.toLowerCase(), file.problem);
        }
    }

    return diffRepositoryFiles(local, folder).map((diff) => {
        const problem = problemsByPath.get(diff.path.toLowerCase());
        return problem !== undefined ? { ...diff, problem } : diff;
    });
}

/** Splits a `.workspace/files/`-relative path (`repositoryFileRelativePath()`'s output) back into `Directory`/`FileName`. */
function splitFileRelativePath(relPath: string): { directory: string; fileName: string } {
    const slashIndex = relPath.lastIndexOf('/');
    return slashIndex === -1
        ? { directory: '', fileName: relPath }
        : { directory: relPath.slice(0, slashIndex), fileName: relPath.slice(slashIndex + 1) };
}

/**
 * Ties the pure `repository-info.ts` module and the git-backed
 * `repository-main-folder.ts` module together into the public operations the
 * GUI/REST layer drives: a synchronous, filesystem-only sync usable from the
 * existing artefact choke-point, plus the async settings/refresh/import/
 * commit-and-push/recreate operations, each serialised per repository via
 * {@link RepositoryInfoSyncOrchestrator.runLocked}.
 *
 * `syncRepository()` is the only method intended to run on every artefact
 * regeneration; every other method performs real git I/O and is only ever
 * invoked from an explicit user action (settings toggle, refresh button,
 * import dialog, commit & push, or a health-issue fix action).
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Result of a single {@link RepositoryInfoSyncOrchestrator.syncRepository} call. */
export interface RepositoryInfoSyncResult {
    state: RepositoryInfoSyncState;
    /** `true` when `.workspace/info.json` was actually (re)written to disk during this call. */
    written: boolean;
}

/** Status returned by {@link RepositoryInfoSyncOrchestrator.getStatus} and every mutating async method. */
export interface RepositoryInfoSyncStatus {
    enabled: boolean;
    /** `null` only when sync is disabled; otherwise always populated, even when the folder is missing/unusable. */
    mainFolder: (MainFolderInspection & { path: string }) | null;
    state: RepositoryInfoSyncState;
    pendingChanges: string[];
    lastSyncedAt?: string;
    defaultCommitMessage: string;
    health: HealthReport;
}

/** Input accepted by {@link RepositoryInfoSyncOrchestrator.saveSettings}. */
export interface RepositoryInfoSyncSettingsInput {
    enabled: boolean;
    discardPendingChanges?: boolean;
}

/** Result of {@link RepositoryInfoSyncOrchestrator.commitAndPush}. */
export interface CommitPushResult {
    committed: boolean;
    pushed: boolean;
    commitSha?: string;
    filterFallback?: boolean;
}

/**
 * {@link RepositoryInfoSyncStatus}, extended with `filterFallback` for the
 * three methods that perform a clone or fetch of their own and may therefore
 * have fallen back to a full transfer (`saveSettings()` on enable, `refresh()`,
 * `recreateManagedClone()`). `filterFallback` is `true` only when that
 * clone/fetch fell back; it is omitted (not `false`) otherwise. Mirrors the
 * existing {@link CommitPushResult} precedent. Never present on
 * {@link RepositoryInfoSyncOrchestrator.getStatus}'s result, which performs no
 * clone or fetch of its own.
 */
export type RepositoryInfoSyncRemoteStatus = RepositoryInfoSyncStatus & { filterFallback?: boolean };

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Thrown when an operation's precondition is not met (wrong state, wrong branch, nothing pending, etc). Message is credential-stripped. */
export class SyncPreconditionError extends ConflictError {
    constructor(message: string) {
        super(message);
        this.name = 'SyncPreconditionError';
    }
}

/** Thrown when disabling sync or recreating the managed clone would discard pending changes, and the caller did not opt in via `discardPendingChanges`. */
export class PendingChangesError extends ConflictError {
    constructor(message: string) {
        super(message);
        this.name = 'PendingChangesError';
    }
}

/** Thrown for a remote git failure (clone/fetch/push/commit/merge). Message is always credential-stripped. */
export class RemoteOperationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'RemoteOperationError';
    }
}

// ---------------------------------------------------------------------------
// Default commit message
// ---------------------------------------------------------------------------

/**
 * Maps `pendingChanges` (relative paths, as reported by `inspectMainFolder()`'s
 * `pendingChanges` / `getPathStatus()` scoped to `.workspace/`) onto the
 * change areas named in the default commit message, in a fixed order with no
 * duplicates: `info.json` for `.workspace/info.json`, `README` for
 * `.workspace/README.md`, and `files` for any path under
 * `.workspace/files/`. Any other pending path (there should be none, since
 * the pathspec is already scoped to `.workspace/`) is silently ignored —
 * this is a display helper, not a validator.
 *
 * @param pendingChanges The pending change paths to describe.
 */
export function describeInfoChangeAreas(pendingChanges: readonly string[]): string[] {
    const infoJsonPath = `${REPOSITORY_INFO_FOLDER_NAME}/${REPOSITORY_INFO_FILE_NAME}`;
    const readmePath = `${REPOSITORY_INFO_FOLDER_NAME}/${REPOSITORY_INFO_README_FILE_NAME}`;
    const filesPrefix = `${REPOSITORY_INFO_FOLDER_NAME}/${REPOSITORY_FILES_FOLDER_NAME}/`;

    const areas: string[] = [];
    if (pendingChanges.includes(infoJsonPath)) {
        areas.push('info.json');
    }
    if (pendingChanges.includes(readmePath)) {
        areas.push('README');
    }
    if (pendingChanges.some((p) => p.startsWith(filesPrefix))) {
        areas.push('files');
    }

    return areas;
}

/**
 * Builds the default commit message offered by the Commit & Push dialog,
 * well within `MAX_INFO_COMMIT_MESSAGE_LENGTH`. With no pending changes (or
 * none that map to a known area), the message is exactly M1's
 * `Update .workspace for "{repoId}" via Paralizer`; otherwise the areas
 * (see {@link describeInfoChangeAreas}) are appended in parentheses, e.g.
 * `Update .workspace for "{repoId}" via Paralizer (info.json, files)`.
 *
 * @param pendingChanges The pending change paths to describe, as reported by
 *                       the current sync status. Defaults to `[]`, which
 *                       keeps every pre-Milestone-2 call site compiling and
 *                       behaving identically.
 */
export function buildDefaultInfoCommitMessage(repositoryId: string, pendingChanges: readonly string[] = []): string {
    const base = `Update ${REPOSITORY_INFO_FOLDER_NAME} for "${repositoryId}" via Paralizer`;
    const areas = describeInfoChangeAreas(pendingChanges);
    return areas.length > 0 ? `${base} (${areas.join(', ')})` : base;
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

export class RepositoryInfoSyncOrchestrator {
    /**
     * Per-repository async mutex: maps a repository ID to a promise that
     * resolves once every operation queued for it so far has settled (success
     * or failure). See {@link runLocked}.
     */
    private readonly locks = new Map<string, Promise<unknown>>();

    constructor(
        private readonly config: AppConfig,
        private readonly repositoryManager: RepositoryManager,
        private readonly repositoryFileManager: RepositoryFileManager,
        private readonly errorLogManager?: ErrorLogManager,
    ) {}

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private getRepoOrThrow(repositoryId: string): Repository {
        const repo = this.repositoryManager.getById(repositoryId);
        if (!repo) {
            throw new NotFoundError(`Repository with ID "${repositoryId}" does not exist.`);
        }
        return repo;
    }

    /**
     * Throws {@link SyncPreconditionError} when info sync is not enabled for
     * the repository; otherwise returns normally. A thin, reusable guard for
     * the mutation surfaces built on this orchestrator (REST routes, CLI
     * commands) that need the same precondition every async method here
     * already enforces for itself.
     *
     * @throws {NotFoundError} If no repository with this ID exists.
     * @throws {SyncPreconditionError} Info sync is not enabled.
     */
    assertSyncEnabled(repositoryId: string): void {
        const repo = this.getRepoOrThrow(repositoryId);
        if (!repo.InfoSync?.Enabled) {
            throw new SyncPreconditionError(`Info sync is not enabled for repository "${repositoryId}".`);
        }
    }

    /**
     * Serialises every git-backed operation (`saveSettings`, `refresh`,
     * `applyImport`, `commitAndPush`, `recreateManagedClone`) on the same
     * repository, so two concurrent GUI requests can never run `git` commands
     * against the same working copy at once (which would otherwise race on
     * `.git/index.lock`).
     *
     * `fn` always runs after every previously queued operation for the same
     * `repositoryId` has settled, regardless of whether that prior operation
     * succeeded or failed. The map entry is removed once no further operation
     * is queued behind it, so the map does not grow unbounded over a long
     * server lifetime.
     *
     * Public (formerly private `withRepositoryLock`) so the mutation surfaces
     * built on top of this orchestrator (REST routes, CLI commands) can
     * serialise their own multi-step operations (e.g. a file add followed by
     * a folder write) behind the same per-repository lock this orchestrator
     * itself uses.
     */
    runLocked<T>(repositoryId: string, fn: () => Promise<T>): Promise<T> {
        const prior = this.locks.get(repositoryId) ?? Promise.resolve();
        const result = prior.then(fn, fn);
        const bookkeeping = result.then(
            () => undefined,
            () => undefined,
        );
        this.locks.set(repositoryId, bookkeeping);
        void bookkeeping.finally(() => {
            if (this.locks.get(repositoryId) === bookkeeping) {
                this.locks.delete(repositoryId);
            }
        });
        return result;
    }

    /**
     * Builds the health report for `getStatus()`: remaps the main folder's
     * generic issue types onto the `info-sync-*` vocabulary this module owns,
     * adds sync-state-derived issues (only meaningful when the folder is
     * usable), a files-folder health sweep (Milestone 2 — also only
     * meaningful when the folder is usable), and a credential-availability
     * check (meaningful regardless of folder usability, since it blocks every
     * async operation this orchestrator offers).
     *
     * @param mainFolder Absolute path to the repository's managed main
     *   folder — only read from when `usable` (never written to).
     */
    private buildHealthReport(
        repo: Repository,
        inspection: MainFolderInspection,
        usable: boolean,
        state: RepositoryInfoSyncState,
        mainFolder: string,
    ): HealthReport {
        const issues: HealthIssue[] = [];

        for (const issue of deriveMainFolderIssues(inspection)) {
            let type: string;
            switch (issue.type) {
                case 'main-folder-missing':
                case 'main-folder-not-git':
                    type = 'info-sync-main-folder-missing';
                    break;
                case 'main-folder-remote-mismatch':
                    type = 'info-sync-remote-mismatch';
                    break;
                case 'main-folder-wrong-branch':
                    type = 'info-sync-wrong-branch';
                    break;
                default:
                    type = issue.type;
            }
            issues.push({ ...issue, type, repositoryId: repo.Id });
        }

        if (usable) {
            if (inspection.behind > 0) {
                issues.push({
                    type: 'info-sync-behind-remote',
                    severity: 'warning',
                    message: `The managed main folder is ${inspection.behind} commit(s) behind the remote.`,
                    fixAction: 'refresh',
                    repositoryId: repo.Id,
                });
            }

            if (inspection.pendingChanges.length > 0) {
                issues.push({
                    type: 'info-sync-pending-changes',
                    severity: 'warning',
                    message: `The managed main folder has ${inspection.pendingChanges.length} pending change(s) to commit.`,
                    fixAction: 'commit-push',
                    repositoryId: repo.Id,
                });
            }

            if (state === 'incoming') {
                issues.push({
                    type: 'info-sync-import-available',
                    severity: 'warning',
                    message: 'An incoming change to the repository info is available to import.',
                    fixAction: 'import',
                    repositoryId: repo.Id,
                });
            } else if (state === 'conflict') {
                issues.push({
                    type: 'info-sync-conflict',
                    severity: 'warning',
                    message: 'The repository info file and Paralizer\'s data have both changed since the last sync.',
                    fixAction: 'import',
                    repositoryId: repo.Id,
                });
            } else if (state === 'invalid-file') {
                issues.push({
                    type: 'info-sync-invalid-file',
                    severity: 'error',
                    message: 'The repository info file is not valid and cannot be read.',
                    fixAction: 'none',
                    repositoryId: repo.Id,
                });
            } else if (state === 'id-mismatch') {
                issues.push({
                    type: 'info-sync-id-mismatch',
                    severity: 'error',
                    message: 'The repository info file belongs to a different repository ID.',
                    fixAction: 'none',
                    repositoryId: repo.Id,
                });
            } else if (state === 'unsupported-schema') {
                issues.push({
                    type: 'info-sync-unsupported-schema',
                    severity: 'warning',
                    message: 'The repository info file was written by a newer version of Paralizer.',
                    fixAction: 'none',
                    repositoryId: repo.Id,
                });
            }

            issues.push(...this.buildFilesHealthIssues(repo, mainFolder));
        }

        const credentials = this.config.gitCredentials ?? [];
        const authResolution = resolveRemoteAuth(repo, credentials);
        if (!authResolution.ok) {
            issues.push({
                type: 'info-sync-credential-missing',
                severity: 'warning',
                message: authResolution.message,
                fixAction: 'configure-credential',
                repositoryId: repo.Id,
            });
        }

        return { healthy: issues.length === 0, issues };
    }

    /**
     * Milestone 2 files-folder health sweep, called only when the main
     * folder is usable. Purely read-only (no write, including no dry-run
     * `mkdir`): every check is a `fs` read/stat, so calling this from
     * `getStatus()` on every poll never mutates the managed clone.
     *
     * - `info-sync-files-unsafe-entry` — a symlink or other non-regular
     *   entry sits under `files/` ({@link readRepositoryFilesFolder}'s
     *   `unsafeEntries`); it is never followed, read or deleted, so it stays
     *   reported until a human removes it.
     * - `info-sync-files-invalid-incoming` — a regular file under `files/`
     *   carries any {@link RepositoryFolderFile} `problem` (binary, oversized,
     *   unreadable, an invalid/reserved path segment, a metadata violation, or
     *   a case collision with another folder file); resolving it requires
     *   looking at the incoming change, hence `fixAction: 'import'`.
     * - `info-sync-files-write-skipped` — one of the repository's own files
     *   (`RepositoryFileManager.list()`) resolves to a write target that the
     *   shared guard chain ({@link guardedFileTarget}) refuses (a symlink
     *   escape, or a path segment already occupied by a plain file) — the
     *   same check `writeRepositoryFiles()` itself applies before writing,
     *   run here without writing so a refusal surfaces even outside a sync.
     */
    private buildFilesHealthIssues(repo: Repository, mainFolder: string): HealthIssue[] {
        const issues: HealthIssue[] = [];

        const localFiles = this.repositoryFileManager.list(repo.Id);
        const metadata: RepositoryFileMetadataEntry[] = localFiles.map((f) => ({
            Path: repositoryFileRelativePath(f),
            Label: f.Label,
            Description: f.Description,
            Executable: f.Executable,
            ListInAgents: f.ListInAgents,
        }));
        const { files: folderFiles, unsafeEntries } = readRepositoryFilesFolder(mainFolder, metadata);

        if (unsafeEntries.length > 0) {
            issues.push({
                type: 'info-sync-files-unsafe-entry',
                severity: 'warning',
                message: `${unsafeEntries.length} symlink or other non-regular entr${unsafeEntries.length === 1 ? 'y' : 'ies'} ` +
                    `found under the \`files/\` folder and left untouched: ${unsafeEntries.join(', ')}.`,
                fixAction: 'none',
                repositoryId: repo.Id,
            });
        }

        const invalidFiles = folderFiles.filter((f) => f.problem !== undefined);
        if (invalidFiles.length > 0) {
            issues.push({
                type: 'info-sync-files-invalid-incoming',
                severity: 'warning',
                message: `${invalidFiles.length} file(s) under the \`files/\` folder cannot be synced as-is: ` +
                    `${invalidFiles.map((f) => `${f.path} (${f.problem})`).join('; ')}.`,
                fixAction: 'import',
                repositoryId: repo.Id,
            });
        }

        const filesRoot = path.join(mainFolder, REPOSITORY_INFO_FOLDER_NAME, REPOSITORY_FILES_FOLDER_NAME);
        const skippedTargets = localFiles
            .map((f) => repositoryFileRelativePath(f))
            .filter((rel) => guardedFileTarget(filesRoot, rel) === null);
        if (skippedTargets.length > 0) {
            issues.push({
                type: 'info-sync-files-write-skipped',
                severity: 'warning',
                message: `${skippedTargets.length} file(s) could not be written under the \`files/\` folder because ` +
                    `the write target was refused: ${skippedTargets.join(', ')}.`,
                fixAction: 'none',
                repositoryId: repo.Id,
            });
        }

        return issues;
    }

    /**
     * Logs the write-pass outcome of a {@link writeRepositoryFiles} call: a
     * `warning` entry listing `result.skipped` (refused write targets and
     * untouched unsafe entries) when non-empty, and an `info` entry listing
     * `result.removed` (files deleted because they left the data set) when
     * non-empty. Does nothing when both lists are empty, or when no
     * `errorLogManager` was injected.
     *
     * Logging the write transition itself (rather than a health issue's
     * first appearance) needs no persisted "last seen" fingerprint and
     * naturally covers both a sync and an import write from the same choke
     * point.
     *
     * @param operation `'sync-files'` from {@link syncRepository}, `'import'`
     *   from {@link applyImport} — both call sites of this helper.
     */
    private logFilesWriteOutcome(
        repositoryId: string,
        result: WriteRepositoryFilesResult,
        operation: 'sync-files' | 'import',
    ): void {
        if (!this.errorLogManager) {
            return;
        }

        if (result.skipped.length > 0) {
            this.errorLogManager.append({
                Severity: 'warning',
                Source: 'workspace-info',
                Operation: operation,
                Context: { RepositoryId: repositoryId },
                Message: `${result.skipped.length} file(s) under the \`files/\` folder could not be written for ` +
                    `repository "${repositoryId}": ${result.skipped.join(', ')}.`,
            });
        }

        if (result.removed.length > 0) {
            this.errorLogManager.append({
                Severity: 'info',
                Source: 'workspace-info',
                Operation: operation,
                Context: { RepositoryId: repositoryId },
                Message: `${result.removed.length} file(s) removed from the \`files/\` folder for repository ` +
                    `"${repositoryId}": ${result.removed.join(', ')}.`,
            });
        }
    }

    // -------------------------------------------------------------------------
    // Synchronous, filesystem-only sync — safe to call from the artefact choke-point
    // -------------------------------------------------------------------------

    /**
     * Synchronous and filesystem-only: resolves the managed main folder,
     * short-circuits when sync is disabled or the folder is unavailable,
     * otherwise reads/hashes/evaluates and writes `.workspace/info.json`,
     * then the repository's files under `.workspace/files/` (Milestone 2),
     * each only when its content actually differs. Safe to call repeatedly
     * (a small file read, a files-folder read, and a hash per call when
     * nothing changed), which is what lets it run inside the existing
     * synchronous artefact choke-point (`WorkspaceArtifactsOrchestrator`,
     * WP-008) without making every regenerate caller async.
     *
     * Never throws for an ordinary "nothing to do" outcome (disabled, no main
     * folder yet); only a genuinely unexpected failure (e.g. `NotFoundError`
     * for an unknown repository ID, or a filesystem error from `fs`) escapes.
     *
     * @param repositoryId The repository whose `.workspace/info.json` should be synced.
     */
    syncRepository(repositoryId: string): RepositoryInfoSyncResult {
        const repo = this.getRepoOrThrow(repositoryId);

        if (!repo.InfoSync?.Enabled) {
            return { state: 'disabled', written: false };
        }

        const mainFolder = resolveMainFolderPath(this.config, repositoryId);
        if (!fs.existsSync(path.join(mainFolder, '.git'))) {
            return { state: 'main-folder-unavailable', written: false };
        }

        const localFiles = this.repositoryFileManager.list(repositoryId);
        const dataPayload = buildLocalPayload(repo, localFiles);
        const dataHash = hashRepositoryInfoPayload(dataPayload);
        const folderRead = withFolderFileHashes(mainFolder, readRepositoryInfoFile(mainFolder));
        const state = evaluateRepositoryInfoSync({
            dataHash,
            folder: folderRead,
            lastWrittenHash: repo.InfoSync.LastWrittenHash,
            repositoryId,
        });

        let written = false;

        if (state === 'write-required') {
            const informationalUrl = buildInformationalUrl(repo);
            const content = renderRepositoryInfoFile(dataPayload, informationalUrl, folderRead.raw);
            written = writeRepositoryInfoFile(mainFolder, content).written;
            const filesWriteResult = writeRepositoryFiles(mainFolder, localFiles);
            this.logFilesWriteOutcome(repositoryId, filesWriteResult, 'sync-files');
            this.repositoryManager.recordInfoSyncWrite(repositoryId, dataHash);
        } else if (state === 'in-sync' && repo.InfoSync.LastWrittenHash !== dataHash) {
            // Stale or missing baseline on an otherwise-matching file: record
            // the hash as the new baseline without writing anything.
            this.repositoryManager.recordInfoSyncWrite(repositoryId, dataHash);
        }

        // The README is generated, not data: write it whenever it differs,
        // independent of the decision table above, except in the states where
        // doing so would be premature or wrong (see repository-info.ts docs).
        const readmeExcludedStates: RepositoryInfoSyncState[] = [
            'disabled',
            'main-folder-unavailable',
            'id-mismatch',
            'incoming',
            'conflict',
        ];
        if (!readmeExcludedStates.includes(state)) {
            writeRepositoryInfoReadme(mainFolder);
        }

        return { state, written };
    }

    // -------------------------------------------------------------------------
    // Status (async, no network calls)
    // -------------------------------------------------------------------------

    /**
     * Combines `inspectMainFolder()`, the evaluated sync state and the
     * derived health report. Makes no network calls — `inspectMainFolder()`
     * reads local git state only (no fetch).
     *
     * @param repositoryId The repository to report status for.
     * @throws {NotFoundError} If no repository with this ID exists.
     */
    async getStatus(repositoryId: string): Promise<RepositoryInfoSyncStatus> {
        const repo = this.getRepoOrThrow(repositoryId);

        if (!repo.InfoSync?.Enabled) {
            return {
                enabled: false,
                mainFolder: null,
                state: 'disabled',
                pendingChanges: [],
                defaultCommitMessage: buildDefaultInfoCommitMessage(repositoryId),
                health: { healthy: true, issues: [] },
            };
        }

        const mainFolder = resolveMainFolderPath(this.config, repositoryId);
        const inspection = await inspectMainFolder(mainFolder, repo.Url);
        const usable = isMainFolderUsable(inspection);

        let state: RepositoryInfoSyncState;
        if (!usable) {
            state = 'main-folder-unavailable';
        } else {
            const localFiles = this.repositoryFileManager.list(repositoryId);
            const dataPayload = buildLocalPayload(repo, localFiles);
            const dataHash = hashRepositoryInfoPayload(dataPayload);
            const folderRead = withFolderFileHashes(mainFolder, readRepositoryInfoFile(mainFolder));
            state = evaluateRepositoryInfoSync({
                dataHash,
                folder: folderRead,
                lastWrittenHash: repo.InfoSync.LastWrittenHash,
                repositoryId,
            });
        }

        const health = this.buildHealthReport(repo, inspection, usable, state, mainFolder);

        return {
            enabled: true,
            mainFolder: { ...inspection, path: mainFolder },
            state,
            pendingChanges: inspection.pendingChanges,
            lastSyncedAt: repo.InfoSync.LastSyncedAt,
            defaultCommitMessage: buildDefaultInfoCommitMessage(repositoryId, inspection.pendingChanges),
            health,
        };
    }

    // -------------------------------------------------------------------------
    // Settings (enable / disable)
    // -------------------------------------------------------------------------

    /**
     * Enables or disables info sync for a repository.
     *
     * **Disabling:** refuses with {@link PendingChangesError} when the
     * managed clone has pending changes, unless `input.discardPendingChanges`
     * is `true`; otherwise removes the managed clone and clears `InfoSync`
     * entirely (so `LastWrittenHash` never survives a disable/re-enable
     * cycle).
     *
     * **Enabling:** creates the managed clone (an async git clone) and
     * persists `{ Enabled: true }` with no hash — only after the clone
     * succeeds, so a failed enable leaves no `InfoSync` setting behind.
     *
     * Either way, `syncRepository()` runs before the status is returned.
     *
     * @throws {NotFoundError} If no repository with this ID exists.
     * @throws {PendingChangesError} Disabling with pending changes, not discarded.
     * @throws {RemoteOperationError} No credential resolves, or the clone fails.
     * @throws {SyncPreconditionError} The remote has no commits / no resolvable default branch.
     */
    async saveSettings(
        repositoryId: string,
        input: RepositoryInfoSyncSettingsInput,
    ): Promise<RepositoryInfoSyncRemoteStatus> {
        return this.runLocked(repositoryId, async () => {
            const repo = this.getRepoOrThrow(repositoryId);
            const currentlyEnabled = repo.InfoSync?.Enabled ?? false;
            let filterFallback = false;

            if (!input.enabled) {
                if (currentlyEnabled) {
                    const mainFolder = resolveMainFolderPath(this.config, repositoryId);
                    const inspection = await inspectMainFolder(mainFolder, repo.Url);
                    if (inspection.pendingChanges.length > 0 && !input.discardPendingChanges) {
                        throw new PendingChangesError(
                            `Cannot disable info sync for repository "${repositoryId}": the managed main folder ` +
                            `has pending changes. Pass discardPendingChanges to proceed.`,
                        );
                    }

                    removeManagedClone(this.config, repositoryId);

                    this.errorLogManager?.append({
                        Severity: 'info',
                        Source: 'workspace-info',
                        Operation: 'remove-main-folder',
                        Context: { RepositoryId: repositoryId },
                        Message: `Info sync disabled for repository "${repositoryId}"; managed main folder removed.`,
                    });
                }

                this.repositoryManager.setInfoSyncSettings(repositoryId, null);
            } else if (!currentlyEnabled) {
                const credentials = this.config.gitCredentials ?? [];
                const authResolution = resolveRemoteAuth(repo, credentials);
                if (!authResolution.ok) {
                    throw new RemoteOperationError(authResolution.message);
                }

                try {
                    const cloneResult = await createManagedClone(this.config, repo, authResolution.url);
                    filterFallback = cloneResult.filterFallback;
                } catch (err) {
                    if (err instanceof MainFolderPreconditionError) {
                        throw new SyncPreconditionError(err.message);
                    }
                    throw new RemoteOperationError(err instanceof Error ? err.message : String(err));
                }

                // Persist only after the clone succeeds, so a failed enable
                // leaves no InfoSync setting (and no partial clone) behind.
                this.repositoryManager.setInfoSyncSettings(repositoryId, { Enabled: true });

                if (filterFallback) {
                    this.errorLogManager?.append({
                        Severity: 'warning',
                        Source: 'workspace-info',
                        Operation: 'clone-main-folder',
                        Context: { RepositoryId: repositoryId },
                        Message: `Server does not support partial-clone filtering for repository ` +
                            `"${repositoryId}"; a full clone was used instead.`,
                    });
                }

                this.errorLogManager?.append({
                    Severity: 'info',
                    Source: 'workspace-info',
                    Operation: 'clone-main-folder',
                    Context: { RepositoryId: repositoryId },
                    Message: `Managed main folder created for repository "${repositoryId}".`,
                });
            }

            this.syncRepository(repositoryId);
            const status = await this.getStatus(repositoryId);
            return filterFallback ? { ...status, filterFallback: true } : status;
        });
    }

    // -------------------------------------------------------------------------
    // Refresh
    // -------------------------------------------------------------------------

    /**
     * Re-points `origin` at the current authenticated URL, fetches the
     * default branch, fast-forwards when behind and nothing is pending, then
     * runs `syncRepository()`.
     *
     * @throws {NotFoundError} If no repository with this ID exists.
     * @throws {SyncPreconditionError} Sync is not enabled, or the main folder is unusable.
     * @throws {RemoteOperationError} No credential resolves, or the fetch/fast-forward fails.
     */
    async refresh(repositoryId: string): Promise<RepositoryInfoSyncRemoteStatus> {
        return this.runLocked(repositoryId, async () => {
            const repo = this.getRepoOrThrow(repositoryId);
            if (!repo.InfoSync?.Enabled) {
                throw new SyncPreconditionError(`Info sync is not enabled for repository "${repositoryId}".`);
            }
            let filterFallback = false;

            const mainFolder = resolveMainFolderPath(this.config, repositoryId);
            const inspectionBefore = await inspectMainFolder(mainFolder, repo.Url);
            if (!isMainFolderUsable(inspectionBefore)) {
                throw new SyncPreconditionError(
                    `Cannot refresh: the managed main folder for repository "${repositoryId}" is unavailable.`,
                );
            }

            const credentials = this.config.gitCredentials ?? [];
            const authResolution = resolveRemoteAuth(repo, credentials);
            if (!authResolution.ok) {
                throw new RemoteOperationError(authResolution.message);
            }

            const setUrlResult = await setRemoteUrl(mainFolder, authResolution.url);
            if (setUrlResult.exitCode !== 0) {
                throw new RemoteOperationError(
                    `Failed to configure the remote for repository "${repositoryId}": ` +
                    stripEmbeddedCredentials(setUrlResult.stderr.trim()),
                );
            }

            const defaultBranch = inspectionBefore.defaultBranch!;
            const fetchResult = await fetchBranch(mainFolder, defaultBranch, {
                filter: 'blob:none',
                timeoutMs: FETCH_TIMEOUT_MS,
            });
            if (fetchResult.exitCode !== 0) {
                throw new RemoteOperationError(
                    `Failed to fetch for repository "${repositoryId}": ` +
                    stripEmbeddedCredentials(fetchResult.stderr.trim()),
                );
            }

            if (fetchResult.stderr.includes(FILTER_UNSUPPORTED_WARNING)) {
                filterFallback = true;
                this.errorLogManager?.append({
                    Severity: 'warning',
                    Source: 'workspace-info',
                    Operation: 'refresh',
                    Context: { RepositoryId: repositoryId },
                    Message: `Server does not support partial-clone filtering for repository ` +
                        `"${repositoryId}"; a full fetch was used instead.`,
                });
            }

            const inspectionAfterFetch = await inspectMainFolder(mainFolder, repo.Url);
            if (inspectionAfterFetch.behind > 0 && inspectionAfterFetch.pendingChanges.length === 0) {
                const mergeResult = await mergeFastForward(mainFolder, defaultBranch);
                if (mergeResult.exitCode !== 0) {
                    throw new RemoteOperationError(
                        `Failed to fast-forward repository "${repositoryId}": ` +
                        stripEmbeddedCredentials(mergeResult.stderr.trim()),
                    );
                }
            }

            this.syncRepository(repositoryId);

            this.errorLogManager?.append({
                Severity: 'info',
                Source: 'workspace-info',
                Operation: 'refresh',
                Context: { RepositoryId: repositoryId },
                Message: `Refreshed the managed main folder for repository "${repositoryId}".`,
            });

            const status = await this.getStatus(repositoryId);
            return filterFallback ? { ...status, filterFallback: true } : status;
        });
    }

    // -------------------------------------------------------------------------
    // Import
    // -------------------------------------------------------------------------

    /**
     * Returns the per-field diff for the import dialog. Requires state
     * `incoming` or `conflict` (which, per `evaluateRepositoryInfoSync()`'s
     * decision table, already guarantees the file reads `ok` and its `Id`
     * matches `repositoryId` — both are implied preconditions, not re-checked
     * separately here).
     *
     * @throws {NotFoundError} If no repository with this ID exists.
     * @throws {SyncPreconditionError} Sync is not enabled, the main folder is
     *   unusable, or the state is not `incoming`/`conflict`.
     */
    async getImportPreview(
        repositoryId: string,
    ): Promise<{ state: RepositoryInfoSyncState; fields: RepositoryInfoFieldDiff[]; files: RepositoryFileDiff[] }> {
        const repo = this.getRepoOrThrow(repositoryId);
        if (!repo.InfoSync?.Enabled) {
            throw new SyncPreconditionError(`Info sync is not enabled for repository "${repositoryId}".`);
        }

        const mainFolder = resolveMainFolderPath(this.config, repositoryId);
        const inspection = await inspectMainFolder(mainFolder, repo.Url);
        if (!isMainFolderUsable(inspection)) {
            throw new SyncPreconditionError(
                `Cannot preview import: the managed main folder for repository "${repositoryId}" is unavailable.`,
            );
        }

        const localFiles = this.repositoryFileManager.list(repositoryId);
        const dataPayload = buildLocalPayload(repo, localFiles);
        const dataHash = hashRepositoryInfoPayload(dataPayload);
        const { read: folderRead, folderFiles } = withFolderFileHashesAndFiles(mainFolder, readRepositoryInfoFile(mainFolder));
        const state = evaluateRepositoryInfoSync({
            dataHash,
            folder: folderRead,
            lastWrittenHash: repo.InfoSync.LastWrittenHash,
            repositoryId,
        });

        if (state !== 'incoming' && state !== 'conflict') {
            throw new SyncPreconditionError(
                `Cannot preview import: info sync state must be "incoming" or "conflict" (current: "${state}").`,
            );
        }

        const fields = diffRepositoryInfo(dataPayload, folderRead.payload!);
        const files = buildFileDiffs(dataPayload.Files ?? [], folderRead.payload!.Files ?? [], folderFiles);
        return { state, fields, files };
    }

    /**
     * Applies the selected fields and per-file actions from the incoming
     * file onto the repository's data, writes the merged result back
     * (write-only-if-changed) and records the hash. An empty/omitted
     * `fields` or `files` array is valid — it keeps every local value, still
     * rewrites the file from Paralizer's data, and resolves the state to
     * `in-sync`.
     *
     * Files are resolved per diff via `resolveFileImportAction()`
     * (`repository-info.ts`) — a path in `input.files` not omitted from the
     * request, or defaulted otherwise. `filesMutated` is `true` when at least
     * one resolved action is `'add'`, `'overwrite'` or `'delete'`; `'discard'`/
     * `'keep'` alone leave it `false`. Only when `filesMutated` is the
     * resulting file set validated via `validateRepositoryFileSet()` — before
     * any mutation (including the fields update below), so a rejected set
     * leaves nothing behind, and its normalised output is what gets applied
     * and written. A field-only import (`filesMutated` is `false`) therefore
     * never validates the untouched stored set — a legacy row that already
     * breaks a rule does not block an unrelated field import.
     *
     * Fields are applied through `RepositoryManager.update()`, which
     * enforces the description length limit, and runs after file validation
     * so a rejected file set never leaves a partial import (fields applied,
     * files not) behind. Files are then applied in one
     * `RepositoryFileManager.replaceAll()` call — only when `filesMutated` —
     * with `'add'` creating a new file from the incoming folder content,
     * `'overwrite'` replacing an existing file's content/metadata in place
     * (keeping its `Id`), `'delete'` removing a local-only file, and
     * `'discard'`/`'keep'` no-ops on Paralizer's own data (the discarded or
     * superseded file is removed from the managed clone by the merged write
     * below, exactly like M1's `write-required` delete pass, and the file
     * store is left unwritten). Any refused or removed `files/` write from
     * the merged write is logged via `logFilesWriteOutcome()`.
     *
     * Never touches `Url`, `CredentialId`, or the managed clone directly —
     * `Url` is informational only and is not an importable field.
     *
     * @throws {NotFoundError} If no repository with this ID exists.
     * @throws {SyncPreconditionError} Sync is not enabled, the main folder is
     *   unusable, or re-evaluating the state no longer requires an import
     *   (e.g. another request already resolved it).
     * @throws {Error} `input.files` names a path outside the current import
     *   diff, or requests an action `resolveFileImportAction()` rejects
     *   (unsupported for the diff's kind, or disallowed on a `problem` file).
     * @throws {Error} The resulting file set fails `validateRepositoryFileSet()`
     *   (the 64-file count cap, case-insensitive path uniqueness, or any
     *   per-file rule) when the import adds, overwrites or deletes a file —
     *   including when the offending file is an untouched, already-stored
     *   one; the message names it. Nothing is mutated.
     */
    async applyImport(
        repositoryId: string,
        input: { fields: RepositoryInfoImportField[]; files?: RepositoryFileImportSelection[] },
    ): Promise<RepositoryInfoSyncStatus> {
        return this.runLocked(repositoryId, async () => {
            const repo = this.getRepoOrThrow(repositoryId);
            if (!repo.InfoSync?.Enabled) {
                throw new SyncPreconditionError(`Info sync is not enabled for repository "${repositoryId}".`);
            }

            const mainFolder = resolveMainFolderPath(this.config, repositoryId);
            const inspection = await inspectMainFolder(mainFolder, repo.Url);
            if (!isMainFolderUsable(inspection)) {
                throw new SyncPreconditionError(
                    `Cannot apply import: the managed main folder for repository "${repositoryId}" is unavailable.`,
                );
            }

            // Re-read and re-validate: the state must still call for an
            // import — a concurrent caller (serialised behind this one by
            // runLocked) may already have resolved it.
            const localFiles = this.repositoryFileManager.list(repositoryId);
            const dataPayload = buildLocalPayload(repo, localFiles);
            const dataHash = hashRepositoryInfoPayload(dataPayload);
            const { read: folderRead, folderFiles } = withFolderFileHashesAndFiles(mainFolder, readRepositoryInfoFile(mainFolder));
            const state = evaluateRepositoryInfoSync({
                dataHash,
                folder: folderRead,
                lastWrittenHash: repo.InfoSync.LastWrittenHash,
                repositoryId,
            });

            if (state !== 'incoming' && state !== 'conflict') {
                throw new SyncPreconditionError(
                    `Cannot apply import: info sync state must be "incoming" or "conflict" (current: "${state}").`,
                );
            }

            const incoming = folderRead.payload!;
            const fields = input.fields;
            const selectedName = fields.includes('Name');
            const selectedDescription = fields.includes('Description');

            // Resolve and validate every file diff's action up front — before
            // the repository-fields mutation below — so a bad `files`
            // selection (an unknown path, or an action `resolveFileImportAction()`
            // rejects) never leaves a partial import behind (fields applied,
            // files not).
            const fileDiffs = buildFileDiffs(dataPayload.Files ?? [], incoming.Files ?? [], folderFiles);
            const diffPathsLower = new Set(fileDiffs.map((d) => d.path.toLowerCase()));
            const selectionByPath = new Map<string, RepositoryFileImportAction>();
            for (const selection of input.files ?? []) {
                if (!diffPathsLower.has(selection.path.toLowerCase())) {
                    throw new Error(
                        `Cannot apply import: file "${selection.path}" is not part of the current import diff.`,
                    );
                }
                selectionByPath.set(selection.path.toLowerCase(), selection.action);
            }

            const resolvedActions = fileDiffs.map((diff) => ({
                diff,
                action: resolveFileImportAction(diff, selectionByPath.get(diff.path.toLowerCase())),
            }));

            const folderFilesByPath = new Map<string, RepositoryFolderFile>();
            for (const file of folderFiles) {
                folderFilesByPath.set(file.path.toLowerCase(), file);
            }
            const localFilesByPath = new Map<string, RepositoryFile>();
            for (const file of localFiles) {
                localFilesByPath.set(repositoryFileRelativePath(file).toLowerCase(), file);
            }

            let resultFiles: RepositoryFile[] = [...localFiles];
            const now = new Date().toISOString();

            for (const { diff, action } of resolvedActions) {
                const lowerPath = diff.path.toLowerCase();

                if (action === 'add') {
                    const folderFile = folderFilesByPath.get(lowerPath)!;
                    const { directory, fileName } = splitFileRelativePath(diff.path);
                    resultFiles.push({
                        Id: randomUUID(),
                        Directory: directory,
                        FileName: fileName,
                        Label: folderFile.metadata.Label,
                        Description: folderFile.metadata.Description,
                        Content: folderFile.content,
                        Executable: folderFile.metadata.Executable,
                        ListInAgents: folderFile.metadata.ListInAgents,
                        DateModified: now,
                    });
                } else if (action === 'overwrite') {
                    const folderFile = folderFilesByPath.get(lowerPath)!;
                    const existing = localFilesByPath.get(lowerPath)!;
                    const index = resultFiles.findIndex((f) => f.Id === existing.Id);
                    resultFiles[index] = {
                        ...existing,
                        Label: folderFile.metadata.Label,
                        Description: folderFile.metadata.Description,
                        Content: folderFile.content,
                        Executable: folderFile.metadata.Executable,
                        ListInAgents: folderFile.metadata.ListInAgents,
                        DateModified: now,
                    };
                } else if (action === 'delete') {
                    const existing = localFilesByPath.get(lowerPath)!;
                    const index = resultFiles.findIndex((f) => f.Id === existing.Id);
                    if (index !== -1) {
                        resultFiles.splice(index, 1);
                    }
                }
                // 'discard' and 'keep' leave resultFiles untouched.
            }

            // `filesMutated` gates both the pre-check below and the
            // `replaceAll()` choke point further down, so the two always agree
            // on when the resulting set needs validating: an import that adds,
            // overwrites or deletes a file can introduce new/changed file data
            // and must be validated before anything is mutated; a field-only
            // import (every action `'keep'`/`'discard'`) leaves `resultFiles`
            // identical to the stored set and must not fail on a legacy row it
            // never touches.
            const filesMutated = resolvedActions.some(
                ({ action }) => action === 'add' || action === 'overwrite' || action === 'delete',
            );

            if (filesMutated) {
                // Validate and normalise before any mutation (including the
                // fields update below) — a validation failure here must leave
                // the repository's fields, file store, managed clone and
                // recorded hash all untouched.
                resultFiles = validateRepositoryFileSet(resultFiles);
            }

            let updatedRepo = repo;
            if (selectedName || selectedDescription) {
                updatedRepo = this.repositoryManager.update(repositoryId, {
                    name: selectedName ? incoming.Name : repo.Name,
                    description: selectedDescription ? incoming.Description : (repo.Description ?? ''),
                });
            }

            if (filesMutated) {
                this.repositoryFileManager.replaceAll(repositoryId, resultFiles);
            }

            const mergedPayload = buildLocalPayload(updatedRepo, resultFiles);
            const mergedHash = hashRepositoryInfoPayload(mergedPayload);
            const informationalUrl = buildInformationalUrl(updatedRepo);
            const content = renderRepositoryInfoFile(mergedPayload, informationalUrl, folderRead.raw);
            writeRepositoryInfoFile(mainFolder, content);
            const filesWriteResult = writeRepositoryFiles(mainFolder, resultFiles);
            this.logFilesWriteOutcome(repositoryId, filesWriteResult, 'import');
            writeRepositoryInfoReadme(mainFolder);
            this.repositoryManager.recordInfoSyncWrite(repositoryId, mergedHash);

            const fileActionsDescription = resolvedActions.length > 0
                ? resolvedActions.map(({ diff, action }) => `${action}: ${diff.path}`).join(', ')
                : '(none)';

            this.errorLogManager?.append({
                Severity: 'audit',
                Source: 'workspace-info',
                Operation: 'import',
                Context: { RepositoryId: repositoryId },
                Message: `Imported repository info field(s) [${fields.join(', ') || '(none — kept local values)'}] ` +
                    `and file action(s) [${fileActionsDescription}] for repository "${repositoryId}".`,
            });

            return this.getStatus(repositoryId);
        });
    }

    // -------------------------------------------------------------------------
    // Commit & Push
    // -------------------------------------------------------------------------

    /**
     * Commits and pushes pending `.workspace/` changes in the managed main
     * folder.
     *
     * Refuses with {@link SyncPreconditionError} when the folder is
     * unavailable, the checkout is not on the default branch, the sync state
     * is `incoming`/`conflict`/`invalid-file`/`id-mismatch`/`unsupported-schema`,
     * or there is nothing pending. Otherwise re-points `origin`, fetches, and
     * — when behind — refuses if the upstream change touches the info folder
     * (import first) or fast-forwards. The commit is scoped to the info
     * folder via a pathspec and always carries the fixed Paralizer identity.
     * Every surfaced git error is credential-stripped; a push rejected for
     * lack of permission gets an explanatory hint appended.
     *
     * @throws {NotFoundError} If no repository with this ID exists.
     * @throws {SyncPreconditionError} A precondition above is not met.
     * @throws {RemoteOperationError} No credential resolves, or a git command fails.
     */
    async commitAndPush(
        repositoryId: string,
        options: { message?: string } = {},
    ): Promise<CommitPushResult> {
        return this.runLocked(repositoryId, async () => {
            const repo = this.getRepoOrThrow(repositoryId);
            if (!repo.InfoSync?.Enabled) {
                throw new SyncPreconditionError(`Info sync is not enabled for repository "${repositoryId}".`);
            }

            const mainFolder = resolveMainFolderPath(this.config, repositoryId);
            const inspection = await inspectMainFolder(mainFolder, repo.Url);

            if (!isMainFolderUsable(inspection)) {
                throw new SyncPreconditionError(
                    `Cannot commit & push: the managed main folder for repository "${repositoryId}" is unavailable.`,
                );
            }

            if (inspection.defaultBranch === null || inspection.currentBranch !== inspection.defaultBranch) {
                throw new SyncPreconditionError(
                    'Cannot commit & push: the managed main folder is not checked out on the default branch.',
                );
            }

            const localFiles = this.repositoryFileManager.list(repositoryId);
            const dataPayload = buildLocalPayload(repo, localFiles);
            const dataHash = hashRepositoryInfoPayload(dataPayload);
            const folderRead = withFolderFileHashes(mainFolder, readRepositoryInfoFile(mainFolder));
            const state = evaluateRepositoryInfoSync({
                dataHash,
                folder: folderRead,
                lastWrittenHash: repo.InfoSync.LastWrittenHash,
                repositoryId,
            });

            const blockedStates: RepositoryInfoSyncState[] = [
                'incoming',
                'conflict',
                'invalid-file',
                'id-mismatch',
                'unsupported-schema',
            ];
            if (blockedStates.includes(state)) {
                throw new SyncPreconditionError(`Cannot commit & push: info sync state is "${state}".`);
            }

            if (inspection.pendingChanges.length === 0) {
                throw new SyncPreconditionError('Cannot commit & push: there are no pending changes to commit.');
            }

            const credentials = this.config.gitCredentials ?? [];
            const authResolution = resolveRemoteAuth(repo, credentials);
            if (!authResolution.ok) {
                throw new RemoteOperationError(authResolution.message);
            }

            const defaultBranch = inspection.defaultBranch;

            const setUrlResult = await setRemoteUrl(mainFolder, authResolution.url);
            if (setUrlResult.exitCode !== 0) {
                throw new RemoteOperationError(
                    `Failed to configure the remote for repository "${repositoryId}": ` +
                    stripEmbeddedCredentials(setUrlResult.stderr.trim()),
                );
            }

            const fetchResult = await fetchBranch(mainFolder, defaultBranch, {
                filter: 'blob:none',
                timeoutMs: FETCH_TIMEOUT_MS,
            });
            if (fetchResult.exitCode !== 0) {
                throw new RemoteOperationError(
                    `Failed to fetch for repository "${repositoryId}": ` +
                    stripEmbeddedCredentials(fetchResult.stderr.trim()),
                );
            }

            const filterFallback = fetchResult.stderr.includes(FILTER_UNSUPPORTED_WARNING);

            const aheadBehind = await countAheadBehind(mainFolder, defaultBranch);
            if (aheadBehind.behind > 0) {
                // changedPathsBetween() diffs the whole tree (it has no
                // pathspec parameter) — filter its result to the info folder
                // ourselves rather than relying on it to scope the diff.
                const changedPaths = await changedPathsBetween(
                    mainFolder,
                    'HEAD',
                    `refs/remotes/origin/${defaultBranch}`,
                );
                const infoPrefix = `${REPOSITORY_INFO_FOLDER_NAME}/`;
                const touchesInfoFolder = changedPaths.some(
                    (p) => p === REPOSITORY_INFO_FOLDER_NAME || p.startsWith(infoPrefix),
                );
                if (touchesInfoFolder) {
                    throw new SyncPreconditionError(
                        'Cannot commit & push: upstream changed the info folder. Import the incoming changes first.',
                    );
                }

                const mergeResult = await mergeFastForward(mainFolder, defaultBranch);
                if (mergeResult.exitCode !== 0) {
                    throw new RemoteOperationError(
                        `Failed to fast-forward repository "${repositoryId}": ` +
                        stripEmbeddedCredentials(mergeResult.stderr.trim()),
                    );
                }
            }

            const stageResult = await stagePaths(mainFolder, infoFolderPathspec());
            if (stageResult.exitCode !== 0) {
                throw new RemoteOperationError(
                    `Failed to stage changes for repository "${repositoryId}": ` +
                    stripEmbeddedCredentials(stageResult.stderr.trim()),
                );
            }

            // The managed clone is Paralizer's alone — anything staged
            // outside its own info-sync artefacts is unexpected and should
            // abort rather than be silently committed.
            const infoFolderPrefix = `${REPOSITORY_INFO_FOLDER_NAME}/`;
            const stagedPaths = await getStagedPaths(mainFolder);
            const pathOutsideInfoFolder = stagedPaths.find(
                (p) => p !== REPOSITORY_INFO_FOLDER_NAME && !p.startsWith(infoFolderPrefix),
            );
            if (pathOutsideInfoFolder !== undefined) {
                throw new SyncPreconditionError(
                    `Cannot commit & push: a staged path lies outside "${REPOSITORY_INFO_FOLDER_NAME}/" ` +
                    `("${pathOutsideInfoFolder}").`,
                );
            }

            // Fix up the executable bit on the staged index for repository
            // files: `update-index --chmod` is the only cross-platform way
            // to commit it (see `setIndexExecutable()`'s docs) — a newly
            // staged file's index mode otherwise reflects the working tree's
            // actual file mode (or `core.filemode`'s default when that is
            // unreliable), not necessarily `RepositoryFile.Executable`.
            const filesPathspec = `${REPOSITORY_INFO_FOLDER_NAME}/${REPOSITORY_FILES_FOLDER_NAME}`;
            const indexModes = await getIndexModes(mainFolder, filesPathspec);
            const toMarkExecutable: string[] = [];
            const toClearExecutable: string[] = [];
            for (const file of localFiles) {
                const indexPath = `${filesPathspec}/${repositoryFileRelativePath(file)}`;
                const currentMode = indexModes.get(indexPath);
                if (currentMode === undefined) {
                    // Not staged — either unchanged since the last commit
                    // (already has the correct mode) or not yet written to
                    // the managed clone at all.
                    continue;
                }

                const isCurrentlyExecutable = currentMode === '100755';
                if (file.Executable && !isCurrentlyExecutable) {
                    toMarkExecutable.push(indexPath);
                } else if (!file.Executable && isCurrentlyExecutable) {
                    toClearExecutable.push(indexPath);
                }
            }

            for (const [paths, executable] of [[toMarkExecutable, true], [toClearExecutable, false]] as const) {
                const chmodResult = await setIndexExecutable(mainFolder, paths, executable);
                if (chmodResult.exitCode !== 0) {
                    throw new RemoteOperationError(
                        `Failed to set the executable bit for repository "${repositoryId}": ` +
                        stripEmbeddedCredentials(chmodResult.stderr.trim()),
                    );
                }
            }

            const trimmedMessage = options.message?.trim();
            const commitMessage = trimmedMessage && trimmedMessage.length > 0
                ? trimmedMessage
                : buildDefaultInfoCommitMessage(repositoryId, inspection.pendingChanges);

            const commitResult = await commitStaged(
                mainFolder,
                commitMessage,
                { name: INFO_COMMIT_AUTHOR_NAME, email: INFO_COMMIT_AUTHOR_EMAIL },
            );
            if (commitResult.exitCode !== 0) {
                throw new RemoteOperationError(
                    `Failed to commit changes for repository "${repositoryId}": ` +
                    stripEmbeddedCredentials(commitResult.stderr.trim()),
                );
            }

            const commitShaResult = await runGit(['rev-parse', 'HEAD'], mainFolder);
            const commitSha = commitShaResult.exitCode === 0 ? commitShaResult.stdout.trim() : undefined;

            const pushResult = await pushHead(mainFolder, defaultBranch, PUSH_TIMEOUT_MS);
            if (pushResult.exitCode !== 0) {
                const strippedStderr = stripEmbeddedCredentials(pushResult.stderr.trim());
                const isPermissionDenied = /\b403\b|permission denied|denied\b/i.test(strippedStderr);
                const hint = isPermissionDenied
                    ? ' The configured credential may not have write access to this repository.'
                    : '';
                throw new RemoteOperationError(
                    `Failed to push changes for repository "${repositoryId}": ${strippedStderr}${hint}`,
                );
            }

            // Best-effort re-fetch to update the tracking ref; the push
            // already succeeded, so a failure here is logged, not thrown.
            const refetchResult = await fetchBranch(mainFolder, defaultBranch, {
                filter: 'blob:none',
                timeoutMs: FETCH_TIMEOUT_MS,
            });
            if (refetchResult.exitCode !== 0) {
                this.errorLogManager?.append({
                    Severity: 'warning',
                    Source: 'workspace-info',
                    Operation: 'commit-push',
                    Context: { RepositoryId: repositoryId },
                    Message: `Pushed successfully for repository "${repositoryId}" but the follow-up fetch failed: ` +
                        stripEmbeddedCredentials(refetchResult.stderr.trim()),
                });
            }

            this.errorLogManager?.append({
                Severity: 'audit',
                Source: 'workspace-info',
                Operation: 'commit-push',
                Context: { RepositoryId: repositoryId },
                Message: `Committed and pushed "${REPOSITORY_INFO_FOLDER_NAME}" changes for repository ` +
                    `"${repositoryId}"${commitSha ? ` (commit ${commitSha})` : ''}.`,
            });

            return { committed: true, pushed: true, commitSha, filterFallback };
        });
    }

    // -------------------------------------------------------------------------
    // Recreate / remove
    // -------------------------------------------------------------------------

    /**
     * Removes and re-clones the managed main folder. Refuses with
     * {@link PendingChangesError} when it has pending changes, unless
     * `discardPendingChanges` is `true`. Clears `LastWrittenHash` (the new
     * clone is a fresh, baseline-less folder, so a differing file routes
     * through the import dialog rather than being silently treated as
     * `in-sync` against a stale hash), preserving `LastSyncedAt` otherwise.
     *
     * @throws {NotFoundError} If no repository with this ID exists.
     * @throws {SyncPreconditionError} Sync is not enabled on this repository,
     *   or the remote has no commits / no resolvable default branch.
     * @throws {PendingChangesError} Pending changes exist and were not discarded.
     * @throws {RemoteOperationError} No credential resolves, or the clone fails.
     */
    async recreateManagedClone(
        repositoryId: string,
        options: { discardPendingChanges?: boolean } = {},
    ): Promise<RepositoryInfoSyncRemoteStatus> {
        return this.runLocked(repositoryId, async () => {
            const repo = this.getRepoOrThrow(repositoryId);
            if (!repo.InfoSync?.Enabled) {
                throw new SyncPreconditionError(`Info sync is not enabled for repository "${repositoryId}".`);
            }

            const mainFolder = resolveMainFolderPath(this.config, repositoryId);
            const inspection = await inspectMainFolder(mainFolder, repo.Url);
            if (inspection.pendingChanges.length > 0 && !options.discardPendingChanges) {
                throw new PendingChangesError(
                    `Cannot recreate the managed main folder for repository "${repositoryId}": it has pending ` +
                    'changes. Pass discardPendingChanges to proceed.',
                );
            }

            removeManagedClone(this.config, repositoryId);

            const preservedSettings: RepositoryInfoSyncSettings = { Enabled: true };
            if (repo.InfoSync.LastSyncedAt !== undefined) {
                preservedSettings.LastSyncedAt = repo.InfoSync.LastSyncedAt;
            }
            this.repositoryManager.setInfoSyncSettings(repositoryId, preservedSettings);

            const credentials = this.config.gitCredentials ?? [];
            const authResolution = resolveRemoteAuth(repo, credentials);
            if (!authResolution.ok) {
                throw new RemoteOperationError(authResolution.message);
            }

            let filterFallback = false;
            try {
                const cloneResult = await createManagedClone(this.config, repo, authResolution.url);
                filterFallback = cloneResult.filterFallback;
            } catch (err) {
                if (err instanceof MainFolderPreconditionError) {
                    throw new SyncPreconditionError(err.message);
                }
                throw new RemoteOperationError(err instanceof Error ? err.message : String(err));
            }

            if (filterFallback) {
                this.errorLogManager?.append({
                    Severity: 'warning',
                    Source: 'workspace-info',
                    Operation: 'clone-main-folder',
                    Context: { RepositoryId: repositoryId },
                    Message: `Server does not support partial-clone filtering for repository ` +
                        `"${repositoryId}"; a full clone was used instead.`,
                });
            }

            this.errorLogManager?.append({
                Severity: 'info',
                Source: 'workspace-info',
                Operation: 'clone-main-folder',
                Context: { RepositoryId: repositoryId },
                Message: `Managed main folder recreated for repository "${repositoryId}".`,
            });

            this.syncRepository(repositoryId);
            const status = await this.getStatus(repositoryId);
            return filterFallback ? { ...status, filterFallback: true } : status;
        });
    }

    /**
     * Synchronously removes the managed main folder, with no settings
     * mutation and no git operations beyond the filesystem removal already
     * performed by `removeManagedClone()`. Used by the deletion cascade
     * (`RepositoryOrchestrator.deleteRepositoryGlobally()`, WP-010) after the
     * repository's data entry has already been removed, so there is no
     * `InfoSync` setting left to clear.
     */
    removeManagedFolder(repositoryId: string): void {
        removeManagedClone(this.config, repositoryId);
    }
}

```
###  Path: `/src/orchestration/repository-info.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import {
    isLexicallyContained,
    resolveRootRealPath,
    escapesRootViaRealpath,
} from '../utils/path-guard.js';
import { stripEmbeddedCredentials } from '../git/git-credentials.js';
import type { Repository } from '../models/repository/repository.types.js';
// Type-only: `repository-files.ts` imports `REPOSITORY_INFO_FOLDER_NAME` (a
// runtime value) from this module, so only a type-only import back is safe —
// it is erased at compile time and never creates a runtime circular import.
import type { RepositoryFileHashEntry } from './repository-files.js';

/**
 * Pure, filesystem-only module for the per-repository `.workspace/info.json`
 * sync file and its companion `README.md`: rendering, parsing, hashing,
 * diffing and sync-state evaluation. Mirrors `workspace-index.ts`'s
 * pure-module pattern — no manager or git access; callers (the sync
 * orchestrator in `repository-info-sync.ts`) resolve paths and drive git.
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Folder name, relative to the managed main folder, holding the sync artefacts. */
export const REPOSITORY_INFO_FOLDER_NAME = '.workspace';

/** File name of the sync data file inside {@link REPOSITORY_INFO_FOLDER_NAME}. */
export const REPOSITORY_INFO_FILE_NAME = 'info.json';

/** File name of the generated explanatory README inside {@link REPOSITORY_INFO_FOLDER_NAME}. */
export const REPOSITORY_INFO_README_FILE_NAME = 'README.md';

/**
 * Current schema version written to every `info.json`. A file whose
 * `SchemaVersion` exceeds this value was written by a newer Paralizer and is
 * classified `unsupported-schema` by {@link readRepositoryInfoFile} rather
 * than risking a destructive downgrade-rewrite.
 */
export const REPOSITORY_INFO_SCHEMA_VERSION = 1;

/** Top-level keys this module knows about; anything else is preserved verbatim on rewrite. */
const KNOWN_TOP_LEVEL_KEYS = new Set(['SchemaVersion', 'Id', 'Name', 'Url', 'Description', 'Settings', 'Files']);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Metadata persisted for a single file in `info.json`'s `Files` array — no
 * content and no `ContentHash` (content lives under `.workspace/files/`,
 * read and hashed by `repository-files.ts`; `info.json` only ever carries
 * the labelling metadata).
 */
export type RepositoryInfoFileMetadata = Pick<RepositoryInfoFileEntry, 'Path' | 'Label' | 'Description' | 'Executable' | 'ListInAgents'>;

/**
 * One file within `RepositoryInfoPayload.Files`. `ContentHash` is populated
 * in memory only, from `canonicalFilesForHash()` (`repository-files.ts`) —
 * it is never written to `info.json` (see {@link RepositoryInfoFileMetadata}).
 * A read directly from `info.json` (via {@link readRepositoryInfoFile}) has
 * no way to know the real content hash — it is set to `''` there, and it is
 * the caller's responsibility (joining with `readRepositoryFilesFolder()` /
 * `canonicalFilesForHash()`) to rebuild a fully-populated entry before
 * hashing a folder-side payload.
 */
export interface RepositoryInfoFileEntry {
    Path: string;
    Label: string;
    Description: string;
    Executable: boolean;
    ListInAgents: boolean;
    ContentHash: string;
}

/**
 * Persisted shape of `.workspace/info.json`. Carries an index signature
 * because an older Paralizer must preserve top-level keys written by a
 * newer one that it does not itself know about (see
 * {@link renderRepositoryInfoFile}).
 */
export interface RepositoryInfoFile {
    SchemaVersion: number;
    Id: string;
    Name: string;
    /** Informational only — never hashed, diffed or imported. See module docs. */
    Url?: string;
    Description: string;
    Settings: Record<string, unknown>;
    /** Per-file metadata, sorted by `Path`. Absent on an un-upgraded M1 file — treated the same as `[]`. */
    Files?: RepositoryInfoFileMetadata[];
    [key: string]: unknown;
}

/** The synced field set: everything that participates in the hash, diff and import. */
export interface RepositoryInfoPayload {
    Id: string;
    Name: string;
    Description: string;
    /** Optional (and treated as `[]` wherever read) so every pre-Milestone-2 payload literal stays valid. */
    Files?: RepositoryInfoFileEntry[];
}

/** Result of {@link readRepositoryInfoFile}. */
export interface RepositoryInfoReadResult {
    status: 'absent' | 'ok' | 'invalid' | 'unsupported-schema';
    /** Present when `status === 'ok'`. */
    payload?: RepositoryInfoPayload;
    /** Present when `status === 'ok'` — the full parsed record, for unknown-key preservation on rewrite. */
    raw?: RepositoryInfoFile;
    /** Present when `status === 'invalid'` — a human-readable diagnostic. */
    error?: string;
}

/**
 * Sync state returned by {@link evaluateRepositoryInfoSync}. `'disabled'` and
 * `'main-folder-unavailable'` are short-circuit states applied by the caller
 * (the sync orchestrator) before this module's evaluation ever runs.
 */
export type RepositoryInfoSyncState =
    | 'disabled'
    | 'main-folder-unavailable'
    | 'in-sync'
    | 'write-required'
    | 'incoming'
    | 'conflict'
    | 'invalid-file'
    | 'id-mismatch'
    | 'unsupported-schema';

/** Synced fields offered for import. A string-literal union, extendable when a future field is synced. */
export type RepositoryInfoImportField = 'Name' | 'Description';

/** A single differing field between the current repository data and the folder's incoming file, for the import dialog. */
export interface RepositoryInfoFieldDiff {
    field: RepositoryInfoImportField;
    current: string;
    incoming: string;
}

/** One field that differs between the local and folder sides of a `'changed'` {@link RepositoryFileDiff}. */
export interface RepositoryFileFieldChange {
    field: 'Label' | 'Description' | 'Executable' | 'ListInAgents' | 'Content';
    local: string | boolean;
    incoming: string | boolean;
}

/**
 * A single differing file between the local (Paralizer data) and folder
 * (incoming) file sets, for the import dialog. See {@link diffRepositoryFiles}.
 */
export interface RepositoryFileDiff {
    path: string;
    /**
     * `'incoming-only'` — present in the folder, not locally (a teammate
     * added it). `'local-only'` — present locally, not in the folder (a
     * teammate removed it, or it has not been pushed yet). `'changed'` —
     * present on both sides with at least one differing field.
     */
    kind: 'incoming-only' | 'local-only' | 'changed';
    /** Present only for `kind === 'changed'` — the specific fields that differ. */
    changes?: RepositoryFileFieldChange[];
    /**
     * Set when the folder-side file cannot be treated as a normal repository
     * file (binary, oversized, unreadable, or an invalid/reserved path
     * segment — see `readRepositoryFilesFolder()`'s `problem`). Never set for
     * `kind === 'local-only'`, since that data only ever comes from the
     * folder side. Joined onto the pure diff by the caller
     * (`RepositoryInfoSyncOrchestrator`), which is the only place that reads
     * the folder's actual files — this module stays filesystem-free.
     */
    problem?: string;
}

/** Every valid value for a single per-file decision in `applyImport()`'s `files` request. */
export type RepositoryFileImportAction = 'add' | 'discard' | 'keep' | 'delete' | 'overwrite';

/** A single per-file import decision in an `applyImport()` request. */
export interface RepositoryFileImportSelection {
    path: string;
    action: RepositoryFileImportAction;
}

/** The actions allowed for a diff of each kind — `applyImport()`'s action table. */
const ALLOWED_FILE_IMPORT_ACTIONS: Record<RepositoryFileDiff['kind'], readonly RepositoryFileImportAction[]> = {
    'incoming-only': ['add', 'discard'],
    'local-only': ['keep', 'delete'],
    changed: ['overwrite', 'keep'],
};

/**
 * The action a diff resolves to when its path is omitted from an
 * `applyImport()` request (or no selection is passed at all). Always the
 * side that keeps Paralizer's own data — `discard` for `incoming-only`,
 * `keep` otherwise — mirroring the existing "an omitted field keeps the
 * local value" rule for `fields`. It is also always the one safe action for
 * a `problem` diff (see {@link resolveFileImportAction}), so the two rules
 * share this single source of truth.
 */
export function defaultFileImportAction(kind: RepositoryFileDiff['kind']): RepositoryFileImportAction {
    return kind === 'incoming-only' ? 'discard' : 'keep';
}

/**
 * Resolves the action to apply for a single file diff, validating it against
 * `applyImport()`'s action table.
 *
 * @param diff      The file diff being resolved (see {@link diffRepositoryFiles}).
 * @param requested The caller's selection for this path, or `undefined` when
 *                  the path was omitted from the request — resolved to
 *                  {@link defaultFileImportAction}.
 * @throws {Error} `requested` is not one of the actions allowed for
 *   `diff.kind`, or `diff.problem` is set and the resolved action is not the
 *   one safe, non-destructive action for that kind (`discard` for
 *   `incoming-only`, `keep` for `changed`).
 */
export function resolveFileImportAction(
    diff: RepositoryFileDiff,
    requested: RepositoryFileImportAction | undefined,
): RepositoryFileImportAction {
    const action = requested ?? defaultFileImportAction(diff.kind);
    const allowed = ALLOWED_FILE_IMPORT_ACTIONS[diff.kind];

    if (!allowed.includes(action)) {
        throw new Error(
            `Unsupported import action "${action}" for file "${diff.path}" (kind "${diff.kind}"). ` +
            `Allowed actions: ${allowed.join(', ')}.`,
        );
    }

    const safeAction = defaultFileImportAction(diff.kind);
    if (diff.problem !== undefined && action !== safeAction) {
        throw new Error(
            `File "${diff.path}" cannot be imported as-is (${diff.problem}) — only "${safeAction}" is allowed.`,
        );
    }

    return action;
}

/** Parameters for {@link evaluateRepositoryInfoSync}. */
export interface EvaluateRepositoryInfoSyncParams {
    /** Hash of Paralizer's current data for this repository (see {@link hashRepositoryInfoPayload}). */
    dataHash: string;
    /** The folder's current read result (see {@link readRepositoryInfoFile}). */
    folder: RepositoryInfoReadResult;
    /** The hash recorded as of the last write/accept, or `undefined` when none has ever been recorded. */
    lastWrittenHash?: string;
    /** The repository's own ID, compared against the folder file's `Id` for mismatch detection. */
    repositoryId: string;
}

// ---------------------------------------------------------------------------
// Payload / hashing
// ---------------------------------------------------------------------------

/** Sorts a file-entry array by lowercased `Path`, independent of filesystem/iteration order (mirrors `canonicalFilesForHash()`'s own sort). Returns a new array; never mutates `files`. */
function sortFilesByPath<T extends { Path: string }>(files: readonly T[]): T[] {
    return [...files].sort((a, b) => {
        const left = a.Path.toLowerCase();
        const right = b.Path.toLowerCase();
        return left < right ? -1 : left > right ? 1 : 0;
    });
}

/**
 * Builds the synced payload for a repository: `Id`, `Name`, `Description`
 * (`''` when the repository has none set), and `Files` — converted from
 * `canonicalFilesForHash()`'s tuples (`repository-files.ts`) into
 * {@link RepositoryInfoFileEntry} objects and sorted by `Path`.
 *
 * @param repo  The repository to build the payload for.
 * @param files The repository's current files' canonical hash entries (see
 *              `canonicalFilesForHash()`), or `[]` for a repository with no
 *              files (the default — keeps every existing call site that
 *              predates Milestone 2 compiling and behaving identically).
 */
export function buildRepositoryInfoPayload(
    repo: Repository,
    files: readonly RepositoryFileHashEntry[] = [],
): RepositoryInfoPayload {
    const entries: RepositoryInfoFileEntry[] = files.map(([path, label, description, executable, listInAgents, contentHash]) => ({
        Path: path,
        Label: label,
        Description: description,
        Executable: executable,
        ListInAgents: listInAgents,
        ContentHash: contentHash,
    }));

    return {
        Id: repo.Id,
        Name: repo.Name,
        Description: repo.Description ?? '',
        Files: sortFilesByPath(entries),
    };
}

/**
 * Builds the informational `Url` value written to `info.json`: the
 * repository's registered URL with any embedded credential stripped. Never
 * hashed, diffed or imported — see the module-level `Url` note.
 */
export function buildInformationalUrl(repo: Repository): string {
    return stripEmbeddedCredentials(repo.Url);
}

/**
 * Hashes the synced payload (`Id`, `Name`, `Description`, `Files` — `Url`
 * excluded) with SHA-256, so formatting-only edits to the file never
 * register as a data change and an `Url`-only difference never affects the
 * sync state.
 *
 * **Compatibility rule:** when `payload.Files` is empty, the hash is
 * byte-identical to Milestone 1's — `sha256(JSON.stringify([Id, Name,
 * Description]))`, with no fourth element at all — so a repository that has
 * no files keeps its existing M1 baseline valid across the upgrade (no
 * spurious `conflict`). Only when `Files` is non-empty is a fourth element
 * appended: the `canonicalFilesForHash()`-shaped tuples (`[Path, Label,
 * Description, Executable, ListInAgents, ContentHash]`), sorted by `Path` so
 * the hash never depends on the order `Files` happened to be built in.
 */
export function hashRepositoryInfoPayload(payload: RepositoryInfoPayload): string {
    const files = payload.Files ?? [];
    const base: unknown[] = [payload.Id, payload.Name, payload.Description];
    if (files.length > 0) {
        const tuples = sortFilesByPath(files).map((f) => [f.Path, f.Label, f.Description, f.Executable, f.ListInAgents, f.ContentHash]);
        base.push(tuples);
    }
    const json = JSON.stringify(base);
    return crypto.createHash('sha256').update(json).digest('hex');
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

function infoFolderPath(mainFolder: string): string {
    return path.join(mainFolder, REPOSITORY_INFO_FOLDER_NAME);
}

function infoFilePath(mainFolder: string): string {
    return path.join(infoFolderPath(mainFolder), REPOSITORY_INFO_FILE_NAME);
}

function readmeFilePath(mainFolder: string): string {
    return path.join(infoFolderPath(mainFolder), REPOSITORY_INFO_README_FILE_NAME);
}

/**
 * Reads and classifies `.workspace/info.json` under `mainFolder`.
 *
 * - **absent** — the file does not exist. Never an error; sync creates it.
 * - **invalid** — unparseable JSON, a non-object/array top level, a
 *   non-numeric `SchemaVersion`, a missing/non-string `Id`/`Name`/`Description`,
 *   a malformed `Files` (not an array, or an entry missing a string
 *   `Path`/`Label`/`Description` or boolean `Executable`/`ListInAgents`), or
 *   two `Files` entries sharing the same lowercased `Path` (a case-only
 *   duplicate, which would otherwise collapse silently in every downstream
 *   lowercased-path map).
 * - **unsupported-schema** — `SchemaVersion` exceeds
 *   {@link REPOSITORY_INFO_SCHEMA_VERSION} (written by a newer Paralizer).
 * - **ok** — `payload` (the synced fields) and `raw` (the full parsed
 *   record, for unknown-key preservation on rewrite) are both populated.
 *   `Url` is read but never validated: a missing or non-string `Url` does
 *   not make the file `invalid` (see the module-level `Url` note). An absent
 *   `Files` (an un-upgraded M1 file) is treated as `[]`. Every parsed entry's
 *   `ContentHash` is set to `''` — `info.json` never stores one; see
 *   {@link RepositoryInfoFileEntry}.
 *
 * @param mainFolder - Absolute path to the repository's managed main folder.
 */
export function readRepositoryInfoFile(mainFolder: string): RepositoryInfoReadResult {
    const filePath = infoFilePath(mainFolder);

    let raw: string;
    try {
        raw = fs.readFileSync(filePath, 'utf8');
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return { status: 'absent' };
        }
        return { status: 'invalid', error: `Cannot read info.json: ${(err as Error).message}` };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        return { status: 'invalid', error: `info.json is not valid JSON: ${(err as Error).message}` };
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { status: 'invalid', error: 'info.json must be a JSON object.' };
    }

    const record = parsed as Record<string, unknown>;

    const schemaVersion = record['SchemaVersion'];
    if (typeof schemaVersion !== 'number') {
        return { status: 'invalid', error: 'info.json is missing a numeric "SchemaVersion" field.' };
    }
    if (schemaVersion > REPOSITORY_INFO_SCHEMA_VERSION) {
        return { status: 'unsupported-schema' };
    }

    const id = record['Id'];
    const name = record['Name'];
    const description = record['Description'];
    if (typeof id !== 'string' || typeof name !== 'string' || typeof description !== 'string') {
        return { status: 'invalid', error: 'info.json is missing a string "Id", "Name" or "Description" field.' };
    }

    const filesRaw = record['Files'];
    const files: RepositoryInfoFileEntry[] = [];
    if (filesRaw !== undefined) {
        if (!Array.isArray(filesRaw)) {
            return { status: 'invalid', error: 'info.json\'s "Files" field must be an array.' };
        }
        for (const entry of filesRaw) {
            if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
                return { status: 'invalid', error: 'info.json\'s "Files" entries must be objects.' };
            }
            const e = entry as Record<string, unknown>;
            if (
                typeof e['Path'] !== 'string' ||
                typeof e['Label'] !== 'string' ||
                typeof e['Description'] !== 'string' ||
                typeof e['Executable'] !== 'boolean' ||
                typeof e['ListInAgents'] !== 'boolean'
            ) {
                return {
                    status: 'invalid',
                    error: 'info.json\'s "Files" entries must have a string "Path"/"Label"/"Description" and a boolean "Executable"/"ListInAgents".',
                };
            }
            files.push({
                Path: e['Path'],
                Label: e['Label'],
                Description: e['Description'],
                Executable: e['Executable'],
                ListInAgents: e['ListInAgents'],
                ContentHash: '',
            });
        }

        const seenByLowerPath = new Map<string, string>();
        for (const entry of files) {
            const lowerPath = entry.Path.toLowerCase();
            const previousPath = seenByLowerPath.get(lowerPath);
            if (previousPath !== undefined) {
                return {
                    status: 'invalid',
                    error: `info.json's "Files" entries "${previousPath}" and "${entry.Path}" collide on the same path, differing only by case.`,
                };
            }
            seenByLowerPath.set(lowerPath, entry.Path);
        }
    }

    return {
        status: 'ok',
        payload: { Id: id, Name: name, Description: description, Files: files },
        raw: record as unknown as RepositoryInfoFile,
    };
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

/** Returns the top-level keys of `existingRaw` that this module does not itself manage, for preservation on rewrite. */
function extractUnknownTopLevelKeys(existingRaw?: RepositoryInfoFile): Record<string, unknown> {
    if (!existingRaw) return {};
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(existingRaw)) {
        if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
            result[key] = existingRaw[key];
        }
    }
    return result;
}

/**
 * Renders the content string for `.workspace/info.json`.
 *
 * `SchemaVersion` is always the current {@link REPOSITORY_INFO_SCHEMA_VERSION}.
 * Unknown top-level keys and an unrecognised (or absent) `Settings` value in
 * `existingRaw` are preserved verbatim, so an older Paralizer never strips
 * data written by a newer one. `Url` is always written from
 * `informationalUrl` — never read back from `existingRaw`. `Files` is always
 * rendered from `payload.Files`, sorted by `Path`, as exactly `Path`,
 * `Label`, `Description`, `Executable` and `ListInAgents` per entry — never
 * `ContentHash` or any content — and `[]` when `payload.Files` is empty;
 * `Files` is in {@link KNOWN_TOP_LEVEL_KEYS}, so it is never also duplicated
 * via `extractUnknownTopLevelKeys()`.
 *
 * @param payload          The synced fields to write (`Id`, `Name`, `Description`, `Files`).
 * @param informationalUrl The informational `Url` value (see {@link buildInformationalUrl}).
 * @param existingRaw      The previously parsed file, when one exists, for unknown-key preservation.
 */
export function renderRepositoryInfoFile(
    payload: RepositoryInfoPayload,
    informationalUrl: string,
    existingRaw?: RepositoryInfoFile,
): string {
    const existingSettings = existingRaw?.['Settings'];
    const settings: Record<string, unknown> =
        existingSettings !== null && typeof existingSettings === 'object' && !Array.isArray(existingSettings)
            ? (existingSettings as Record<string, unknown>)
            : {};

    const files: RepositoryInfoFileMetadata[] = sortFilesByPath(payload.Files ?? []).map((f) => ({
        Path: f.Path,
        Label: f.Label,
        Description: f.Description,
        Executable: f.Executable,
        ListInAgents: f.ListInAgents,
    }));

    const file: RepositoryInfoFile = {
        SchemaVersion: REPOSITORY_INFO_SCHEMA_VERSION,
        Id: payload.Id,
        Name: payload.Name,
        Url: informationalUrl,
        Description: payload.Description,
        Settings: settings,
        Files: files,
        ...extractUnknownTopLevelKeys(existingRaw),
    };

    return `${JSON.stringify(file, null, 4)}\n`;
}

/**
 * Renders the fixed, machine-independent text of `.workspace/README.md`.
 *
 * Contains no absolute path or install location — it points readers to the
 * `AGENTS.md` at the root of the surrounding workspace folder instead, which
 * carries the Paralizer CLI section. Deterministic: identical on every
 * machine, so it never causes cross-machine churn and never affects the
 * sync hash (the README is generated, not data). Includes a fixed `files/`
 * section (Milestone 2) describing the sibling `.workspace/files/` folder.
 */
export function renderRepositoryInfoReadme(): string {
    return [
        `# ${REPOSITORY_INFO_FOLDER_NAME}`,
        '',
        'This folder holds repository information for multi-repository workspaces, ' +
        'managed by the Paralizer tool.',
        '',
        `\`${REPOSITORY_INFO_FILE_NAME}\` is generated: its \`Name\`, \`Description\`, \`Url\` and \`Files\` fields ` +
        'are written by Paralizer from the data it holds. Manual edits are overwritten on the next ' +
        'sync unless made through Paralizer.',
        '',
        'Credentials and other machine-local settings are never stored here.',
        '',
        'Changes made in this folder are reviewed and committed by the repository owners, like any ' +
        'other change.',
        '',
        'To find Paralizer: see the `AGENTS.md` file at the root of the surrounding workspace folder ' +
        '— it carries a "Paralizer CLI" section describing where it is installed and how to use it.',
        '',
        '## files/',
        '',
        'The sibling `files/` folder holds small per-repository files — such as wrapper scripts — that ' +
        'Paralizer syncs through git, alongside this repository, for every teammate working on it.',
        '',
        'These files are delivered through git only: Paralizer never pushes or pulls them over any other ' +
        'channel. Commit and push them like any other change, and pull to pick up a teammate\'s addition.',
        '',
        'Every file under `files/` is maintained by Paralizer: a manual edit made directly in this folder ' +
        'is overwritten on the next sync unless made through Paralizer.',
        '',
        'A script under `files/` marked executable can be run directly, e.g. `sh .workspace/files/<name>.sh`, ' +
        'from the repository root.',
        '',
        `Each file's label, description and flags are listed in \`${REPOSITORY_INFO_FILE_NAME}\`'s \`Files\` array.`,
        '',
        '_This file is generated by Paralizer and overwritten on every sync._',
    ].join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Sync-state evaluation
// ---------------------------------------------------------------------------

/**
 * Implements the sync decision table, driven by the hash only (so an `Url`-
 * only difference between the folder's file and Paralizer's data evaluates
 * as `in-sync`).
 *
 * | Folder file status | Condition | State |
 * |---|---|---|
 * | absent | — | `write-required` |
 * | invalid | — | `invalid-file` |
 * | unsupported-schema | — | `unsupported-schema` |
 * | ok | `Id` ≠ `repositoryId` | `id-mismatch` |
 * | ok | folderHash = dataHash | `in-sync` |
 * | ok | no baseline (`lastWrittenHash` unset) | `conflict` |
 * | ok | folder = baseline, data ≠ baseline | `write-required` (local edit) |
 * | ok | folder ≠ baseline, data = baseline | `incoming` |
 * | ok | folder ≠ baseline, data ≠ baseline | `conflict` |
 *
 * Recording the hash as a new baseline when an `in-sync` folder's hash
 * differs from a stale `lastWrittenHash` is the caller's responsibility —
 * this function only ever returns the state.
 *
 * `'disabled'` and `'main-folder-unavailable'` are never returned here: the
 * caller applies those as short-circuit states before ever calling this
 * function (sync disabled, or the main folder missing/unusable).
 */
export function evaluateRepositoryInfoSync(params: EvaluateRepositoryInfoSyncParams): RepositoryInfoSyncState {
    const { dataHash, folder, lastWrittenHash, repositoryId } = params;

    if (folder.status === 'absent') return 'write-required';
    if (folder.status === 'invalid') return 'invalid-file';
    if (folder.status === 'unsupported-schema') return 'unsupported-schema';

    // folder.status === 'ok'
    const payload = folder.payload as RepositoryInfoPayload;
    if (payload.Id !== repositoryId) return 'id-mismatch';

    const folderHash = hashRepositoryInfoPayload(payload);
    if (folderHash === dataHash) return 'in-sync';

    if (lastWrittenHash === undefined) return 'conflict';

    const folderMatchesBaseline = folderHash === lastWrittenHash;
    const dataMatchesBaseline = dataHash === lastWrittenHash;

    if (folderMatchesBaseline && !dataMatchesBaseline) return 'write-required';
    if (!folderMatchesBaseline && dataMatchesBaseline) return 'incoming';
    return 'conflict';
}

/**
 * Compares the current repository payload against an incoming (folder) one,
 * for the import dialog. Only `Name` and `Description` are compared — `Url`
 * is informational only and never offered for import.
 */
export function diffRepositoryInfo(
    current: RepositoryInfoPayload,
    incoming: RepositoryInfoPayload,
): RepositoryInfoFieldDiff[] {
    const diffs: RepositoryInfoFieldDiff[] = [];
    if (current.Name !== incoming.Name) {
        diffs.push({ field: 'Name', current: current.Name, incoming: incoming.Name });
    }
    if (current.Description !== incoming.Description) {
        diffs.push({ field: 'Description', current: current.Description, incoming: incoming.Description });
    }
    return diffs;
}

/**
 * Compares the local (Paralizer data) and folder (incoming) file sets, for
 * the import dialog.
 *
 * - A path present only in `folder` is reported `'incoming-only'` (a
 *   teammate added it).
 * - A path present only in `local` is reported `'local-only'` (a teammate
 *   removed it, or it has not been pushed/pulled yet).
 * - A path present on both sides with any differing field (`Label`,
 *   `Description`, `Executable`, `ListInAgents` or `ContentHash`, reported
 *   as `'Content'`) is reported `'changed'`, with every differing field
 *   listed in `changes`.
 * - A path present on both sides with every field equal produces no entry
 *   at all — in particular, since `ContentHash` is computed from
 *   `canonicalFilesForHash()`'s LF-normalised content, a CRLF-only
 *   difference never surfaces, and since `Executable` here is the metadata
 *   flag (not a raw filesystem mode bit), a file-mode-only difference never
 *   surfaces either.
 *
 * Paths are matched case-insensitively (mirroring `readRepositoryFilesFolder()`),
 * but `path` in the result is always the original-cased value from `folder`
 * when present, otherwise from `local`.
 *
 * @param local  The repository's current files (see {@link buildRepositoryInfoPayload}'s `Files`).
 * @param folder The folder's incoming files, built the same way from the folder's actual content.
 */
export function diffRepositoryFiles(
    local: readonly RepositoryInfoFileEntry[],
    folder: readonly RepositoryInfoFileEntry[],
): RepositoryFileDiff[] {
    const localByPath = new Map<string, RepositoryInfoFileEntry>();
    for (const entry of local) {
        localByPath.set(entry.Path.toLowerCase(), entry);
    }
    const folderByPath = new Map<string, RepositoryInfoFileEntry>();
    for (const entry of folder) {
        folderByPath.set(entry.Path.toLowerCase(), entry);
    }

    const diffs: RepositoryFileDiff[] = [];

    for (const [lowerPath, folderEntry] of folderByPath) {
        const localEntry = localByPath.get(lowerPath);
        if (localEntry === undefined) {
            diffs.push({ path: folderEntry.Path, kind: 'incoming-only' });
            continue;
        }

        const changes: RepositoryFileFieldChange[] = [];
        if (localEntry.Label !== folderEntry.Label) {
            changes.push({ field: 'Label', local: localEntry.Label, incoming: folderEntry.Label });
        }
        if (localEntry.Description !== folderEntry.Description) {
            changes.push({ field: 'Description', local: localEntry.Description, incoming: folderEntry.Description });
        }
        if (localEntry.Executable !== folderEntry.Executable) {
            changes.push({ field: 'Executable', local: localEntry.Executable, incoming: folderEntry.Executable });
        }
        if (localEntry.ListInAgents !== folderEntry.ListInAgents) {
            changes.push({ field: 'ListInAgents', local: localEntry.ListInAgents, incoming: folderEntry.ListInAgents });
        }
        if (localEntry.ContentHash !== folderEntry.ContentHash) {
            changes.push({ field: 'Content', local: localEntry.ContentHash, incoming: folderEntry.ContentHash });
        }

        if (changes.length > 0) {
            diffs.push({ path: folderEntry.Path, kind: 'changed', changes });
        }
    }

    for (const [lowerPath, localEntry] of localByPath) {
        if (!folderByPath.has(lowerPath)) {
            diffs.push({ path: localEntry.Path, kind: 'local-only' });
        }
    }

    return diffs;
}

// ---------------------------------------------------------------------------
// Write guard chain
// ---------------------------------------------------------------------------

/** Returns true when `targetPath` exists on disk as a plain file (not a directory). */
function isFileShaped(targetPath: string): boolean {
    try {
        return fs.statSync(targetPath).isFile();
    } catch {
        return false;
    }
}

/**
 * Shared guard-chain-and-write-only-if-changed implementation for
 * {@link writeRepositoryInfoFile} and {@link writeRepositoryInfoReadme}.
 *
 * Guard chain (root = `mainFolder`): lexical containment → realpath
 * symlink-escape → directory-shape check on the info folder (rejects a
 * `.workspace` name already occupied by a plain file, which would make
 * `mkdir` fail). A target that fails any guard is reported as not written,
 * never throws.
 */
function writeGuarded(mainFolder: string, targetPath: string, content: string): { written: boolean } {
    const resolvedMainFolder = path.resolve(mainFolder);
    const realMainFolder = resolveRootRealPath(mainFolder);
    const resolvedTarget = path.resolve(targetPath);

    if (!isLexicallyContained(resolvedTarget, resolvedMainFolder)) {
        return { written: false };
    }

    if (escapesRootViaRealpath(resolvedTarget, realMainFolder)) {
        return { written: false };
    }

    const folderPath = infoFolderPath(mainFolder);
    if (isFileShaped(folderPath)) {
        return { written: false };
    }

    fs.mkdirSync(folderPath, { recursive: true });

    let existing: string | null = null;
    if (fs.existsSync(targetPath)) {
        try {
            existing = fs.readFileSync(targetPath, 'utf8');
        } catch {
            // Unreadable existing file — treat conservatively as not writable
            // rather than risking clobbering something we cannot inspect.
            return { written: false };
        }
    }

    if (existing === content) {
        return { written: false };
    }

    fs.writeFileSync(targetPath, content, 'utf8');
    return { written: true };
}

/**
 * Writes `content` to `.workspace/info.json` under `mainFolder`, through the
 * guard chain described at {@link writeGuarded}, and only when the rendered
 * bytes differ from the existing file (so an unchanged second write leaves
 * the file's mtime untouched and `git status --porcelain` clean).
 *
 * @param mainFolder - Absolute path to the repository's managed main folder.
 * @param content    - The rendered file content (see {@link renderRepositoryInfoFile}).
 */
export function writeRepositoryInfoFile(mainFolder: string, content: string): { written: boolean } {
    return writeGuarded(mainFolder, infoFilePath(mainFolder), content);
}

/**
 * Writes the generated `.workspace/README.md` under `mainFolder`, through
 * the same guard chain and write-only-if-changed rule as
 * {@link writeRepositoryInfoFile}. The content is always
 * {@link renderRepositoryInfoReadme}'s fixed text — a hand-edited README is
 * silently overwritten on the next call where it differs.
 *
 * @param mainFolder - Absolute path to the repository's managed main folder.
 */
export function writeRepositoryInfoReadme(mainFolder: string): { written: boolean } {
    return writeGuarded(mainFolder, readmeFilePath(mainFolder), renderRepositoryInfoReadme());
}

/**
 * Returns the info folder's pathspec, suitable for scoping a git status,
 * staging or commit command to this module's files (e.g. `git status
 * --porcelain -- .workspace/`).
 */
export function infoFolderPathspec(): string {
    return `${REPOSITORY_INFO_FOLDER_NAME}/`;
}

```
###  Path: `/src/orchestration/repository-main-folder.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ConflictError } from '../errors.js';
import { cloneRepository, setSparseCheckout, FILTER_UNSUPPORTED_WARNING } from '../git/git-clone.js';
import { getCurrentBranch, getDefaultBranch, switchBranch, branchExists } from '../git/git-branch.js';
import { getRemoteUrl, remoteUrlsMatch, countAheadBehind } from '../git/git-remote.js';
import { getPathStatus } from '../git/git-commit.js';
import { stripEmbeddedCredentials } from '../git/git-credentials.js';
import { isLexicallyContained, resolveRootRealPath, escapesRootViaRealpath } from '../utils/path-guard.js';
import { infoFolderPathspec, REPOSITORY_INFO_FOLDER_NAME } from './repository-info.js';
import { CLONE_TIMEOUT_MS } from './orchestration.types.js';
import type { HealthIssue } from './health.types.js';
import type { AppConfig } from '../config/config.types.js';
import type { Repository } from '../models/repository/repository.types.js';

/**
 * Resolves and git-inspects the managed main folder — the Paralizer-managed
 * partial/sparse clone that is the *only* location Paralizer ever reads or
 * writes `.workspace/` from, kept separate from any clone the user already
 * has under `projectsFolder`. Creation, removal, and read-only inspection of
 * that clone all live here; the sync orchestrator (`repository-info-sync.ts`,
 * WP-007) drives these functions and the pure `repository-info.ts` module
 * together.
 */

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** Directory name, relative to `AppConfig.storageFolder`, holding every managed main folder clone. */
export const MANAGED_MAIN_FOLDER_DIR = 'repositories';

/**
 * Returns the root directory under which every repository's managed main
 * folder clone lives: `{storageFolder}/repositories/`.
 */
export function getManagedMainFolderRoot(config: Pick<AppConfig, 'storageFolder'>): string {
    return path.join(config.storageFolder, MANAGED_MAIN_FOLDER_DIR);
}

/**
 * Resolves the managed main folder path for a single repository:
 * `{storageFolder}/repositories/{repoId}/`.
 *
 * Deliberately takes only `config` and `repoId` — there is no user-supplied
 * path or "mode" field anywhere in this sync feature (see
 * `RepositoryInfoSyncSettings` in `repository.types.ts`), so there is nothing
 * else this function could accept without silently growing a second,
 * unsanctioned way to point at a main folder.
 */
export function resolveMainFolderPath(config: Pick<AppConfig, 'storageFolder'>, repoId: string): string {
    return path.join(getManagedMainFolderRoot(config), repoId);
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Thrown by {@link createManagedClone} for a git failure that is not a
 * precondition violation (e.g. the remote is unreachable, authentication was
 * rejected). The message is always credential-stripped.
 */
export class MainFolderGitError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'MainFolderGitError';
    }
}

/**
 * Thrown by {@link createManagedClone} when the remote cannot support a
 * managed clone regardless of retrying (e.g. an empty repository with no
 * commits, or a default branch that does not resolve to any remote-tracking
 * ref). The message is always credential-stripped and phrased as an
 * actionable instruction ("push an initial commit first") rather than an
 * opaque low-level git error.
 */
export class MainFolderPreconditionError extends ConflictError {
    constructor(message: string) {
        super(message);
        this.name = 'MainFolderPreconditionError';
    }
}

// ---------------------------------------------------------------------------
// Inspection
// ---------------------------------------------------------------------------

/**
 * Snapshot of the managed main folder's git state, as reported by
 * {@link inspectMainFolder}.
 */
export interface MainFolderInspection {
    /** Whether the folder exists on disk at all. */
    exists: boolean;
    /** Whether the folder is a git repository (has a `.git` entry). Always `false` when `exists` is `false`. */
    isGitRepository: boolean;
    /** The configured `origin` remote URL, credential-stripped. `null` when not a git repository. */
    remoteUrl: string | null;
    /** Whether `remoteUrl` matches the repository's registered URL (via {@link remoteUrlsMatch}). `false` when not a git repository. */
    remoteMatches: boolean;
    /** The currently checked-out branch, or `null` for detached HEAD or when not a git repository. */
    currentBranch: string | null;
    /** The repository's resolved default branch, or `null` when not a git repository. */
    defaultBranch: string | null;
    /** Commits `HEAD` is ahead of `refs/remotes/origin/<defaultBranch>`. `0` when not a git repository. */
    ahead: number;
    /** Commits `HEAD` is behind `refs/remotes/origin/<defaultBranch>`. `0` when not a git repository. */
    behind: number;
    /** Paths reported by `git status --porcelain`, scoped to the `.workspace/` info folder only. Empty when not a git repository. */
    pendingChanges: string[];
}

/** A `MainFolderInspection` for a folder that does not exist (or is not a git repository), shared by both short-circuit branches of {@link inspectMainFolder}. */
function emptyInspection(exists: boolean): MainFolderInspection {
    return {
        exists,
        isGitRepository: false,
        remoteUrl: null,
        remoteMatches: false,
        currentBranch: null,
        defaultBranch: null,
        ahead: 0,
        behind: 0,
        pendingChanges: [],
    };
}

/**
 * Git-inspects the managed main folder at `folder`.
 *
 * Skips git entirely (no sub-processes spawned) when the folder does not
 * exist, or exists but has no `.git` entry — both are ordinary states (sync
 * disabled, or a clone that failed/was never created), not errors.
 *
 * Otherwise runs the independent read-only git calls (`getRemoteUrl()`,
 * `getCurrentBranch()`, `getDefaultBranch()`, `getPathStatus()` scoped to the
 * info folder) in parallel, then computes `ahead`/`behind` against
 * `refs/remotes/origin/<defaultBranch>` once `defaultBranch` is known.
 *
 * @param folder  Absolute path to the managed main folder (see {@link resolveMainFolderPath}).
 * @param repoUrl The repository's registered URL, compared against the
 *                folder's configured `origin` via {@link remoteUrlsMatch}.
 */
export async function inspectMainFolder(folder: string, repoUrl: string): Promise<MainFolderInspection> {
    const exists = fs.existsSync(folder);
    if (!exists) {
        return emptyInspection(false);
    }

    const isGitRepository = fs.existsSync(path.join(folder, '.git'));
    if (!isGitRepository) {
        return emptyInspection(true);
    }

    const [rawRemoteUrl, currentBranch, defaultBranch, pendingEntries] = await Promise.all([
        getRemoteUrl(folder),
        getCurrentBranch(folder),
        getDefaultBranch(folder),
        getPathStatus(folder, infoFolderPathspec()),
    ]);

    const { ahead, behind } = await countAheadBehind(folder, defaultBranch);

    return {
        exists: true,
        isGitRepository: true,
        remoteUrl: rawRemoteUrl !== null ? stripEmbeddedCredentials(rawRemoteUrl) : null,
        remoteMatches: rawRemoteUrl !== null && remoteUrlsMatch(rawRemoteUrl, repoUrl),
        currentBranch,
        defaultBranch,
        ahead,
        behind,
        pendingChanges: pendingEntries.map((entry) => entry.path),
    };
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

/**
 * Derives main-folder-level health issues from an inspection: a missing
 * folder, a folder that is not a git repository, a configured remote that
 * does not match the repository's registered URL, and a checkout that is not
 * on the resolved default branch.
 *
 * Scoped to the main folder itself — sync-state issues (e.g. an incoming
 * change available for import) are derived from `evaluateRepositoryInfoSync()`
 * in `repository-info.ts` by the sync orchestrator (WP-007), not here.
 *
 * @param inspection The result of {@link inspectMainFolder}.
 */
export function deriveMainFolderIssues(inspection: MainFolderInspection): HealthIssue[] {
    const issues: HealthIssue[] = [];

    if (!inspection.exists) {
        issues.push({
            type: 'main-folder-missing',
            severity: 'warning',
            message: 'The managed main folder does not exist.',
            fixAction: 'recreate-main-folder',
        });
        return issues;
    }

    if (!inspection.isGitRepository) {
        issues.push({
            type: 'main-folder-not-git',
            severity: 'error',
            message: 'The managed main folder exists but is not a git repository.',
            fixAction: 'recreate-main-folder',
        });
        return issues;
    }

    if (!inspection.remoteMatches) {
        issues.push({
            type: 'main-folder-remote-mismatch',
            severity: 'error',
            message: 'The managed main folder\'s remote does not match the repository\'s registered URL.',
            fixAction: 'recreate-main-folder',
        });
    }

    if (inspection.defaultBranch !== null && inspection.currentBranch !== inspection.defaultBranch) {
        issues.push({
            type: 'main-folder-wrong-branch',
            severity: 'warning',
            message: `The managed main folder is checked out on "${inspection.currentBranch ?? '(detached HEAD)'}" instead of the default branch "${inspection.defaultBranch}".`,
            fixAction: 'recreate-main-folder',
        });
    }

    return issues;
}

/**
 * Whether the managed main folder is in a state the sync orchestrator can
 * read from and write to: it exists, is a git repository, and its remote
 * matches the repository's registered URL.
 *
 * Deliberately does **not** require being on the default branch — a wrong
 * branch is reported as a health issue (see {@link deriveMainFolderIssues})
 * but still permits a read-only sync evaluation; only `commitAndPush()`
 * (WP-007) refuses outright when off the default branch.
 */
export function isMainFolderUsable(inspection: MainFolderInspection): boolean {
    return inspection.exists && inspection.isGitRepository && inspection.remoteMatches;
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

/** Result of a successful {@link createManagedClone} call. */
export interface CreateManagedCloneResult {
    /** Absolute path to the newly created managed main folder. */
    path: string;
    /** The repository's resolved default branch, now checked out. */
    defaultBranch: string;
    /** `true` when the server did not support partial-clone filtering and a full clone was used instead. */
    filterFallback: boolean;
}

/**
 * Guards a repository's managed main folder destination against path
 * traversal, by the same two-layer check (strict-descendant lexical
 * containment, then a realpath symlink-escape check) as
 * `removeRepositoryFromProject()` in `repository-orchestrator.ts` — shared by
 * {@link createManagedClone} and {@link removeManagedClone} so a planted
 * symlink (or a `repoId` that resolves outside the managed root) cannot
 * redirect either a clone destination or a deletion target outside it.
 *
 * Deliberately does NOT permit equality with the managed root (unlike the
 * shared `isLexicallyContained()` helper's equality-permitting contract,
 * which suits a writer path but not this create/delete path).
 *
 * `resolveRootRealPath()` falls back to a non-realpath'd form when the root
 * does not exist yet, which would otherwise disagree with the target's own
 * realpath resolution (via its deepest *existing* ancestor) whenever that
 * ancestor sits behind a symlink the still-missing root does not — exactly
 * the case for a repository's very first `createManagedClone()` call, before
 * `{storageFolder}/repositories/` has ever been created. `ensureRootExists`
 * creates the managed root first so its own realpath resolves consistently
 * with the target's; `createManagedClone()` passes `true` (the clone is
 * about to create a folder under it anyway), `removeManagedClone()` leaves
 * it `false` to preserve its "no filesystem touch on refusal" contract.
 *
 * @param config           Supplies `storageFolder` (via {@link getManagedMainFolderRoot}).
 * @param repoId           The repository whose managed main folder destination to guard.
 * @param ensureRootExists When `true`, creates the managed root directory
 *                         first (`mkdirSync(..., { recursive: true })`) so
 *                         the realpath check is accurate even before any
 *                         repository has ever been cloned.
 * @returns The resolved destination path when the guard passes, or `null`
 *   when either layer rejects it.
 */
function guardedManagedFolderDestination(
    config: Pick<AppConfig, 'storageFolder'>,
    repoId: string,
    ensureRootExists = false,
): string | null {
    const managedRoot = getManagedMainFolderRoot(config);
    if (ensureRootExists) {
        fs.mkdirSync(managedRoot, { recursive: true });
    }
    const destination = resolveMainFolderPath(config, repoId);

    const resolvedRoot = path.resolve(managedRoot);
    const realRoot = resolveRootRealPath(managedRoot);
    const resolvedDestination = path.resolve(destination);

    // Path-traversal guard, layer 1: strict-descendant lexical check.
    if (!isLexicallyContained(resolvedDestination, resolvedRoot) || resolvedDestination === resolvedRoot) {
        return null;
    }

    // Path-traversal guard, layer 2: realpath symlink-escape check. Catches a
    // planted symlink (including a broken one) at the destination's leaf
    // position that resolves outside the managed root even though the
    // lexical check above passed.
    if (escapesRootViaRealpath(resolvedDestination, realRoot)) {
        return null;
    }

    return destination;
}

/** Removes `destination` if it exists, swallowing any filesystem error — used to clean up a partially created clone before an error propagates. */
function removeIfExists(destination: string): void {
    try {
        if (fs.existsSync(destination)) {
            fs.rmSync(destination, { recursive: true, force: true });
        }
    } catch {
        // Best-effort cleanup only — the caller is already about to throw a
        // more specific error, and a cleanup failure here must not mask it.
    }
}

/**
 * Creates the managed main folder: a partial clone (`--filter=blob:none`)
 * with cone-mode sparse-checkout restricted to the `.workspace/` info
 * folder, checked out on the repository's default branch.
 *
 * Sequence: guard the destination against path traversal (same two-layer
 * check {@link removeManagedClone} applies — see
 * {@link guardedManagedFolderDestination}), then reject if something already
 * exists there → `git clone --filter=blob:none --no-checkout` →
 * `sparse-checkout set --cone .workspace` → resolve the default branch →
 * verify `refs/remotes/origin/<default>` exists, throwing
 * {@link MainFolderPreconditionError} when it does not (empty remote, or a
 * default branch that resolves to nothing fetchable) → `checkout <default>`.
 *
 * A server that does not support partial-clone filtering does not fail the
 * clone: git itself silently falls back to a full clone and emits
 * {@link FILTER_UNSUPPORTED_WARNING} as a warning on stderr with `exitCode: 0`
 * — this function detects that warning and reports it via `filterFallback`
 * rather than retrying the clone without `--filter` itself (a retry would
 * duplicate work git already did).
 *
 * Any failure from the clone step onward removes the partially created
 * destination before the error propagates, so a failed call never leaves a
 * half-built clone on disk. The destination-already-exists guard runs before
 * anything is created, so it never deletes a pre-existing folder it did not
 * itself create.
 *
 * @param config  Supplies `storageFolder` (via {@link resolveMainFolderPath}).
 * @param repo    The repository whose managed main folder is being created.
 * @param authUrl The git-ready remote URL (with credential injected when
 *                required — see `resolveRemoteAuth()` in `remote-auth.ts`),
 *                set as `origin`'s URL so later lazy blob fetches succeed
 *                without re-authenticating. Consumed immediately; never
 *                itself returned or logged by this function.
 * @throws {MainFolderGitError} On any git failure other than an unresolvable
 *   default branch (e.g. an unreachable or rejected remote).
 * @throws {MainFolderPreconditionError} When the remote has no commits, its
 *   resolved default branch does not exist as a remote-tracking ref, or the
 *   destination fails the path-traversal guard (not a strict descendant of
 *   the managed root, or escapes it through a symlink).
 */
export async function createManagedClone(
    config: Pick<AppConfig, 'storageFolder'>,
    repo: Repository,
    authUrl: string,
): Promise<CreateManagedCloneResult> {
    const destination = guardedManagedFolderDestination(config, repo.Id, true);
    if (destination === null) {
        throw new MainFolderPreconditionError(
            `Cannot create managed main folder for repository "${repo.Id}": the resolved destination failed the path-traversal guard.`,
        );
    }

    if (fs.existsSync(destination)) {
        throw new MainFolderGitError(
            `Cannot create managed main folder for repository "${repo.Id}": a file or folder already exists at "${destination}".`,
        );
    }

    const cloneResult = await cloneRepository(authUrl, destination, {
        filter: 'blob:none',
        noCheckout: true,
        timeoutMs: CLONE_TIMEOUT_MS,
    });

    if (cloneResult.exitCode !== 0) {
        removeIfExists(destination);
        throw new MainFolderGitError(
            `Failed to clone managed main folder for repository "${repo.Id}": ${stripEmbeddedCredentials(cloneResult.stderr.trim())}`,
        );
    }

    const filterFallback = cloneResult.stderr.includes(FILTER_UNSUPPORTED_WARNING);

    const sparseResult = await setSparseCheckout(destination, [REPOSITORY_INFO_FOLDER_NAME]);
    if (sparseResult.exitCode !== 0) {
        removeIfExists(destination);
        throw new MainFolderGitError(
            `Failed to configure sparse-checkout for repository "${repo.Id}": ${stripEmbeddedCredentials(sparseResult.stderr.trim())}`,
        );
    }

    const defaultBranch = await getDefaultBranch(destination);
    const defaultBranchExistsOnOrigin = await branchExists(destination, defaultBranch, 'origin');
    if (!defaultBranchExistsOnOrigin) {
        removeIfExists(destination);
        throw new MainFolderPreconditionError(
            `Repository "${repo.Id}" has no commits on a resolvable default branch ` +
            `("${defaultBranch}" does not exist on "origin"). Push an initial commit first.`,
        );
    }

    const checkoutResult = await switchBranch(destination, defaultBranch);
    if (checkoutResult.exitCode !== 0) {
        removeIfExists(destination);
        throw new MainFolderGitError(
            `Failed to check out default branch "${defaultBranch}" for repository "${repo.Id}": ${stripEmbeddedCredentials(checkoutResult.stderr.trim())}`,
        );
    }

    return { path: destination, defaultBranch, filterFallback };
}

// ---------------------------------------------------------------------------
// Remove
// ---------------------------------------------------------------------------

/**
 * Removes the managed main folder for a repository, guarded by the same
 * shared two-layer check ({@link guardedManagedFolderDestination}) as
 * {@link createManagedClone} — so a planted symlink at the destination's leaf
 * position cannot redirect the deletion outside the managed root.
 *
 * Refuses (returns `false` without touching the filesystem) rather than
 * throwing, since the only two failure modes here — a guard rejection or a
 * folder that was never created — are both ordinary "nothing to do" outcomes
 * for this boolean-returning API.
 *
 * @param config Supplies `storageFolder` (via {@link getManagedMainFolderRoot}).
 * @param repoId The repository whose managed main folder should be removed.
 * @returns `true` when the folder existed and was removed; `false` when the
 *   guard rejected the path or the folder did not exist.
 */
export function removeManagedClone(config: Pick<AppConfig, 'storageFolder'>, repoId: string): boolean {
    const destination = guardedManagedFolderDestination(config, repoId);
    if (destination === null) {
        return false;
    }

    if (!fs.existsSync(destination)) {
        return false;
    }

    fs.rmSync(destination, { recursive: true, force: true });
    return true;
}

```
###  Path: `/src/orchestration/repository-orchestrator.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../config/config.types.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { RepositoryManager } from '../models/repository/repository.manager.js';
import { cloneRepository } from '../git/git-clone.js';
import { stripEmbeddedCredentials } from '../git/git-credentials.js';
import { resolveRemoteAuth } from './remote-auth.js';
import type { WorkspaceArtifactsOrchestrator } from './workspace-artifacts.js';
import { CLONE_TIMEOUT_MS } from './orchestration.types.js';
import type { AddRepositoryResult, WorkspaceCloneResult } from './orchestration.types.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import { resolveRootRealPath, escapesRootViaRealpath } from '../utils/path-guard.js';
import type { RepositoryInfoSyncOrchestrator } from './repository-info-sync.js';
import type { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import { StoreReadOnlyError, StoreUnavailableError } from '../errors.js';

/**
 * High-level orchestrator for repository lifecycle operations within projects.
 * Composes the stateless git and filesystem layers with data-model reads/writes.
 *
 * Responsibility split:
 * - ProjectManager: business-rule validation and data persistence.
 * - RepositoryManager: global repository store persistence.
 * - RepositoryOrchestrator: repository clone management across all workspaces
 *   and VS Code workspace file consistency.
 *
 * ## Partial-failure handling
 *
 * `addRepositoryToProject()` captures per-workspace clone failures in the
 * returned result and does not abort: already-cloned workspaces are kept and
 * the data update is not rolled back.
 *
 * ## Path-traversal guard
 *
 * All delete operations validate that computed clone paths remain under
 * `config.projectsFolder` before performing any filesystem removal.
 * `removeRepositoryFromProject()` uses a two-layer guard (strict-descendant
 * lexical containment, then a realpath symlink-escape check via
 * `../utils/path-guard.js`) so a planted symlink cannot escape the lexical
 * check alone; `addRepositoryToProject()` retains the lexical-only guard, as
 * it only ever computes a fresh destination for `git clone` rather than
 * resolving a path that could already contain an attacker-controlled symlink.
 */
export class RepositoryOrchestrator {
    constructor(
        private readonly config: AppConfig,
        private readonly projectManager: ProjectManager,
        private readonly repositoryManager: RepositoryManager,
        private readonly workspaceArtifacts: WorkspaceArtifactsOrchestrator,
        private readonly errorLogManager?: ErrorLogManager,
        private readonly repositoryInfoSync?: RepositoryInfoSyncOrchestrator,
        /**
         * Milestone 2 — optional, trailing: when provided, the global
         * deletion cascade also removes the repository's file store
         * (`repository-files/{repoId}.json`), best-effort. Omitting it only
         * skips that one cascade step; unlike `RepositoryInfoSyncOrchestrator`
         * (a required constructor parameter elsewhere, since omitting it
         * there risks deleting live committed files), there is no
         * destructive risk in skipping this cleanup, so it follows the
         * existing optional-trailing-dependency convention instead.
         */
        private readonly repositoryFileManager?: RepositoryFileManager,
    ) {}

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private repoPath(projectId: string, workspaceId: string, repoId: string): string {
        return path.join(this.config.projectsFolder, projectId, workspaceId, repoId);
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Adds a repository to a project: updates the project data, then clones
     * the repository into each existing workspace folder, and regenerates all
     * VS Code workspace files.
     *
     * Clone failures for individual workspaces are captured in the returned
     * result and do not abort the operation. The project data update is not
     * rolled back on clone failure.
     *
     * @returns Per-workspace clone outcomes.
     * @throws {Error} If the repository does not exist in the global store.
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the repository is already listed in the project.
     * @remarks If `errorLogManager` is injected and `errorLogManager.append()`
     *   itself throws (e.g. disk full when writing `error-log.json`), that
     *   exception propagates out of the `Promise.all` callback and converts a
     *   per-workspace clone failure into a full rejection of this method.
     *   Logging exceptions are **not** swallowed.
     * @remarks **Credential coherence:** When a repository has an explicit
     *   `CredentialId`, `resolveCredential()` performs only an ID lookup and does
     *   **not** cross-validate the credential's configured host against the
     *   repository URL's hostname. The `credential-options` endpoint already
     *   filters available credentials by host, so mismatches are unlikely in
     *   practice — but callers that set `CredentialId` programmatically must
     *   ensure coherence themselves.
     *   See {@link resolveCredential} for the full security note.
     * @remarks **Credential success logging:** After a successful credential-based
     *   clone (`credential !== null`), a `Source: 'credentials'`, `Severity: 'info'`
     *   log entry is written. This allows `checkWorkspaceHealth()` to suppress
     *   stale `credential-missing` badges by inspecting the most recent entry per
     *   repository.
     */
    async addRepositoryToProject(
        projectId: string,
        repositoryId: string,
    ): Promise<AddRepositoryResult> {
        const repo = this.repositoryManager.getById(repositoryId);
        if (!repo) {
            throw new Error(
                `Cannot add repository: repository with ID "${repositoryId}" does not exist.`
            );
        }

        // Update project data (also validates project existence and no duplicate repo).
        this.projectManager.addRepository(projectId, repositoryId);

        // Re-read project to get the confirmed, updated workspace list.
        const project = this.projectManager.getById(projectId)!;

        const resolvedProjectsFolder = path.resolve(this.config.projectsFolder);

        const workspaceResults: WorkspaceCloneResult[] = await Promise.all(
            Object.keys(project.Workspaces).map(async (workspaceId): Promise<WorkspaceCloneResult> => {
                const destination = this.repoPath(projectId, workspaceId, repositoryId);

                // Path-traversal guard: ensure the clone destination stays under projectsFolder.
                const resolvedDest = path.resolve(destination);
                if (!resolvedDest.startsWith(resolvedProjectsFolder + path.sep)) {
                    throw new Error(
                        `Security check failed: clone path "${resolvedDest}" is not under ` +
                        `projectsFolder "${resolvedProjectsFolder}"`
                    );
                }

                const credentials = this.config.gitCredentials ?? [];
                const authResolution = resolveRemoteAuth(repo, credentials);

                // When no credential resolves for an HTTPS URL, report a descriptive
                // error rather than attempting an unauthenticated clone that would
                // likely fail with an unhelpful git error message.
                if (!authResolution.ok) {
                    this.errorLogManager?.append({
                        Severity: 'error',
                        Source: 'credentials',
                        Operation: 'add-repository',
                        Context: { ProjectId: projectId, WorkspaceId: workspaceId, RepositoryId: repositoryId },
                        Message: authResolution.message,
                    });
                    return {
                        workspaceId,
                        success: false,
                        error: authResolution.message,
                    };
                }

                const { url: cloneUrl, credential } = authResolution;

                const gitResult = await cloneRepository(cloneUrl, destination, {
                    depth: this.config.cloneDepth > 0 ? this.config.cloneDepth : undefined,
                    timeoutMs: CLONE_TIMEOUT_MS,
                });

                if (gitResult.exitCode !== 0) {
                    const errorMessage = stripEmbeddedCredentials(gitResult.stderr) || `git clone exited with code ${gitResult.exitCode}`;
                    this.errorLogManager?.append({
                        Severity: 'error',
                        Source: 'clone',
                        Operation: 'add-repository',
                        Context: { ProjectId: projectId, WorkspaceId: workspaceId, RepositoryId: repositoryId },
                        Message: errorMessage,
                    });
                    return {
                        workspaceId,
                        success: false,
                        error: errorMessage,
                    };
                }

                // Write a credential success entry so that checkWorkspaceHealth()
                // can suppress stale credential-missing badges for this repository.
                if (credential !== null) {
                    this.errorLogManager?.append({
                        Severity: 'info',
                        Source: 'credentials',
                        Operation: 'add-repository',
                        Context: { ProjectId: projectId, WorkspaceId: workspaceId, RepositoryId: repositoryId },
                        Message: `Repository '${repo.Name}' cloned successfully using credential '${credential.label}'.`,
                    });
                }

                return { workspaceId, success: true };
            }),
        );

        // Regenerate the full artefact set for every workspace so it reflects
        // the newly added repository.
        this.workspaceArtifacts.regenerateProject(projectId);

        return { workspaceResults };
    }

    /**
     * Removes a repository from a project: deletes clone folders from all
     * workspace folders, updates the project data, and regenerates all VS Code
     * workspace files.
     *
     * Clone folder deletions are skipped silently when the folder does not exist.
     * Each clone path is validated to be under `projectsFolder` before deletion,
     * via a two-layer guard: a strict-descendant lexical check (which also
     * rejects equality with `projectsFolder` itself — a malformed/persisted
     * repository or workspace ID must never resolve to the projects root),
     * followed by a realpath symlink-escape check that catches a planted
     * symlink a lexical check alone cannot see through.
     *
     * When an `errorLogManager` is injected, a `Severity: 'audit'`,
     * `Operation: 'unlink-repository'` entry is emitted unconditionally once
     * the data and filesystem mutations succeed — regardless of whether the
     * subsequent artefact regeneration succeeds. Regeneration is downstream
     * reconciliation, not part of the audited event: a transient
     * `regenerateProject()` failure is caught and logged as a
     * `Severity: 'warning'`, `Source: 'workspace-index'` entry instead of
     * suppressing the audit record of a deletion that genuinely happened. A
     * guard failure (thrown before any mutation) still leaves no entry behind.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the repository is not listed in the project. Checked
     *   up front, before any clone folder is deleted, so an unlisted
     *   repository can never cause a partial, unassociated deletion.
     * @throws {Error} If any clone path fails the path-traversal guard (lexical
     *   containment or realpath symlink-escape).
     * @throws {StoreUnavailableError|StoreReadOnlyError} If the project's store
     *   cannot take a write. Checked before any clone folder is deleted.
     */
    removeRepositoryFromProject(projectId: string, repositoryId: string): void {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `Cannot remove repository: project with ID "${projectId}" does not exist.`
            );
        }

        if (!project.Repositories.includes(repositoryId)) {
            throw new Error(
                `Repository "${repositoryId}" is not listed in project "${projectId}".`
            );
        }

        // Guards-before-write: the project file is rewritten only after the
        // clones are gone, so a store that cannot take that write must be
        // rejected before anything irreversible happens.
        this.projectManager.assertWritable(projectId);

        const resolvedProjectsFolder = path.resolve(this.config.projectsFolder);
        const realProjectsFolder = resolveRootRealPath(this.config.projectsFolder);

        // Delete clone folders from all workspaces.
        for (const workspaceId of Object.keys(project.Workspaces)) {
            const clonePath = this.repoPath(projectId, workspaceId, repositoryId);
            const resolvedClonePath = path.resolve(clonePath);

            // Path-traversal guard, layer 1: strict-descendant lexical check.
            // Deliberately does NOT permit equality with resolvedProjectsFolder
            // (unlike the shared isLexicallyContained() helper, whose
            // equality-permitting contract suits the writer path but not this
            // delete path).
            if (!resolvedClonePath.startsWith(resolvedProjectsFolder + path.sep)) {
                throw new Error(
                    `Security check failed: clone path "${resolvedClonePath}" is not under ` +
                    `projectsFolder "${resolvedProjectsFolder}".`
                );
            }

            // Path-traversal guard, layer 2: realpath symlink-escape check.
            // Catches a planted symlink (including a broken one) at the clone
            // path's leaf that resolves outside projectsFolder even though the
            // lexical check above passed.
            if (escapesRootViaRealpath(resolvedClonePath, realProjectsFolder)) {
                throw new Error(
                    `Security check failed: clone path "${resolvedClonePath}" is not under ` +
                    `projectsFolder "${resolvedProjectsFolder}".`
                );
            }

            if (fs.existsSync(clonePath)) {
                fs.rmSync(clonePath, { recursive: true, force: true });
            }
        }

        // Update project data. The pre-loop check above already validated the
        // association; this call re-validates it as defense in depth.
        this.projectManager.removeRepository(projectId, repositoryId);

        // Audit trail — the audited event ("repository unlinked and clone
        // folders removed") is already complete at this point, so the entry
        // is emitted unconditionally from here on, regardless of whether the
        // downstream artefact regeneration below succeeds. A guard failure or
        // an unlisted repository, both handled above, still throw before this
        // point and so still produce no entry.
        this.errorLogManager?.append({
            Severity: 'audit',
            Source: 'repository-audit',
            Operation: 'unlink-repository',
            Context: { ProjectId: projectId, RepositoryId: repositoryId },
            Message: `Repository "${repositoryId}" was unlinked from project "${projectId}" and its clone folders removed.`,
        });

        // Regenerate the full artefact set for every workspace so it reflects
        // the current (post-removal) repository list. This is best-effort
        // downstream reconciliation, not part of the audited event above: a
        // transient failure here must not erase the audit record of a
        // deletion that genuinely happened, so it is caught and logged as a
        // warning instead of propagating.
        try {
            this.workspaceArtifacts.regenerateProject(projectId);
        } catch (error) {
            this.errorLogManager?.append({
                Severity: 'warning',
                Source: 'workspace-index',
                Operation: 'unlink-repository',
                Context: { ProjectId: projectId, RepositoryId: repositoryId },
                Message: `Failed to regenerate workspace artefacts for project "${projectId}" after ` +
                    `unlinking repository "${repositoryId}": ${error instanceof Error ? error.message : String(error)}`,
            });
        }
    }

    /**
     * Globally removes a repository: removes it from all projects that reference
     * it (both filesystem clones and data entries), then removes it from the
     * global repository store.
     *
     * Projects that do not have the repository clone on disk are handled
     * gracefully — the clone folder removal is a no-op when the path does not exist.
     *
     * When an `errorLogManager` is injected, each per-project cascade step
     * emits its own `unlink-repository` audit entry via
     * {@link removeRepositoryFromProject}, and — only after the global-store
     * removal below also succeeds — a single summary `delete-repository-global`
     * entry is emitted, with `Details` naming every affected project ID. If
     * `repositoryManager.remove()` throws, this method throws too, no summary
     * entry is written, and the per-project entries already emitted during the
     * cascade are left in place (they describe cascade steps that did
     * genuinely complete).
     *
     * When a `repositoryInfoSync` is injected, the repository's managed main
     * folder (if any) is removed once the global-store removal has succeeded
     * — there is no `InfoSync` setting left to clear at that point, so this
     * is a plain filesystem removal. A removal failure is logged as a
     * warning, never thrown, since the repository record is already gone by
     * the time this step runs.
     *
     * Pre-flight: before anything is changed, every visible affected project
     * is checked with `assertWritable`; a read-only store aborts the whole
     * deletion with a `StoreReadOnlyError` naming each blocking project and
     * store. Unavailable stores cannot be checked: the deletion proceeds, a
     * `warning` entry names them, and the summary entry's `Details` lists them
     * (aliases targeting the repository are reported dangling once the store
     * returns).
     *
     * @remarks The pre-flight is check-then-act: a store that turns read-only
     *   or unavailable between the check and a project's write can still fail
     *   part-way through the cascade. The cascade steps are idempotent, so a
     *   rerun completes the removal.
     * @throws {Error} If the repository does not exist in the global store.
     * @throws {StoreReadOnlyError} If an affected project lives in a read-only store.
     */
    deleteRepositoryGlobally(repositoryId: string): void {
        if (!this.repositoryManager.getById(repositoryId)) {
            throw new Error(
                `Cannot delete repository globally: repository with ID "${repositoryId}" does not exist.`
            );
        }

        // Pre-flight over every visible project that references the repository,
        // before anything is deleted: a project in a read-only store would
        // otherwise fail its write after the irreversible clone removal.
        const affectedProjectIds: string[] = [];
        const blockers: string[] = [];
        for (const entry of this.projectManager.list()) {
            let project;
            try {
                project = this.projectManager.getById(entry.Id);
            } catch (error) {
                if (error instanceof StoreUnavailableError) continue; // store went away mid-run
                throw error;
            }
            if (!project) continue;
            if (!project.Repositories.includes(repositoryId)) continue;

            try {
                this.projectManager.assertWritable(entry.Id);
            } catch (error) {
                if (error instanceof StoreUnavailableError) continue;
                if (error instanceof StoreReadOnlyError) {
                    blockers.push(`"${entry.Id}" (store "${this.projectManager.getStoreIdOf(entry.Id)}")`);
                    continue;
                }
                throw error;
            }
            affectedProjectIds.push(entry.Id);
        }

        if (blockers.length > 0) {
            throw new StoreReadOnlyError(
                `Cannot delete repository "${repositoryId}" globally: it is used by project(s) in read-only ` +
                `store(s): ${blockers.join(', ')}. Nothing was changed.`
            );
        }

        // Stores that are unplugged cannot be checked or changed: the deletion
        // proceeds and their references stay behind as dangling aliases.
        const uncheckedStoreIds = this.projectManager.listUnavailableStores().map((store) => store.storeId);
        if (uncheckedStoreIds.length > 0) {
            this.errorLogManager?.append({
                Severity: 'warning',
                Source: 'repository-audit',
                Operation: 'delete-repository-global',
                Context: { RepositoryId: repositoryId },
                Message: `Repository "${repositoryId}" is being deleted globally while store(s) ` +
                    `${uncheckedStoreIds.map((id) => `"${id}"`).join(', ')} are unavailable and were not checked; ` +
                    `references there are reported dangling when the store returns.`,
                Details: JSON.stringify(uncheckedStoreIds),
            });
        }

        for (const projectId of affectedProjectIds) {
            this.removeRepositoryFromProject(projectId, repositoryId);
        }

        // Remove the repository from the global store.
        this.repositoryManager.remove(repositoryId);

        // Remove the managed main folder (if any) now that the repository
        // record is gone. A failure here is logged, not thrown — the
        // repository is already deleted and this is best-effort cleanup.
        let managedFolderRemoved = false;
        if (this.repositoryInfoSync) {
            try {
                this.repositoryInfoSync.removeManagedFolder(repositoryId);
                managedFolderRemoved = true;
            } catch (error) {
                this.errorLogManager?.append({
                    Severity: 'warning',
                    Source: 'workspace-info',
                    Operation: 'delete-repository-global',
                    Context: { RepositoryId: repositoryId },
                    Message: `Failed to remove managed main folder for repository "${repositoryId}": ` +
                        `${error instanceof Error ? error.message : String(error)}`,
                });
            }
        }

        // Remove the repository's file store (if any) now that the
        // repository record is gone. A failure here is logged, not thrown —
        // the repository is already deleted and this is best-effort cleanup
        // (Milestone 2, mirroring the managed-main-folder cleanup above).
        let fileStoreRemoved = false;
        if (this.repositoryFileManager) {
            try {
                this.repositoryFileManager.removeStore(repositoryId);
                fileStoreRemoved = true;
            } catch (error) {
                this.errorLogManager?.append({
                    Severity: 'warning',
                    Source: 'workspace-info',
                    Operation: 'delete-repository-global',
                    Context: { RepositoryId: repositoryId },
                    Message: `Failed to remove repository file store for repository "${repositoryId}": ` +
                        `${error instanceof Error ? error.message : String(error)}`,
                });
            }
        }

        // Audit trail — the summary entry is emitted only after the global
        // removal above has succeeded, so a throw here (after the per-project
        // cascade already completed) leaves no summary entry behind while the
        // per-project entries already written remain intact.
        this.errorLogManager?.append({
            Severity: 'audit',
            Source: 'repository-audit',
            Operation: 'delete-repository-global',
            Context: { RepositoryId: repositoryId },
            Message: `Repository "${repositoryId}" was deleted globally, affecting ${affectedProjectIds.length} project(s).` +
                (managedFolderRemoved ? ' Managed main folder removed.' : '') +
                (fileStoreRemoved ? ' Repository file store removed.' : ''),
            // A plain project-ID array, or `{ projects, uncheckedStores }` when
            // unavailable stores were skipped.
            Details: uncheckedStoreIds.length === 0
                ? JSON.stringify(affectedProjectIds)
                : JSON.stringify({ projects: affectedProjectIds, uncheckedStores: uncheckedStoreIds }),
        });
    }
}

```
###  Path: `/src/orchestration/store-materialize-orchestrator.ts`

```ts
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
            const result: StoreRegenerateProjectResult = { projectId: entry.Id, refreshed: [], failed: [] };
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
                    this.workspaceArtifacts.regenerateWorkspace(entry.Id, workspaceId);
                    result.refreshed.push(workspaceId);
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

```
###  Path: `/src/orchestration/store-orchestrator.ts`

```ts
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
import { isExecutableFile } from '../models/file-definition.js';
import { customFileRelativePath } from '../models/project/custom-file.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { ProjectData } from '../models/project/project.types.js';
import { FolderProjectStore } from '../models/store/folder-project-store.js';
import type { RepositoryAlias } from '../models/store/repository-alias.js';
import { StoreLocalState } from '../models/store/store-local-state.js';
import { MAX_STORE_NAME_LENGTH, serialiseStoreMarker } from '../models/store/store-marker.js';
import { readStoreMarkerAt } from '../models/store/store-marker-reader.js';
import type { StoreRegistry } from '../models/store/store-registry.js';
import { STORE_DISCONNECT_NOTICE, STORE_TRUST_WARNING, isAutoExecutingConfigPath } from '../models/store/store-trust.js';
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
    path: string;
    label: string;

    /** True for a script (shebang or executable extension), see `isExecutableFile`. */
    executable: boolean;

    /**
     * True when the path is tool configuration that may run code automatically
     * (see `isAutoExecutingConfigPath`). A heuristic flag, never a rejection.
     */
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
        try {
            this.errorLogManager.append({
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

        const preview: StorePreview = {
            path: root,
            marker: { id: marker.Id, name: marker.Name },
            status: status.status,
            problems: status.problems,
            projects,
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
            customFiles: (project.CustomFiles ?? []).map((file) => {
                const filePath = customFileRelativePath(file);
                return {
                    path: filePath,
                    label: file.Label,
                    executable: isExecutableFile(file.FileName, file.Content),
                    autoExecuting: isAutoExecutingConfigPath(filePath),
                };
            }),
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

```
###  Path: `/src/orchestration/vscode-workspace.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * A single folder entry in a VS Code .code-workspace file.
 */
interface WorkspaceFolder {
    path: string;
    name: string;
}

/**
 * Minimal shape of the VS Code .code-workspace JSON file.
 * We only enforce the `folders` property; all other properties are preserved as-is.
 */
interface VsCodeWorkspaceFile {
    folders: WorkspaceFolder[];
    [key: string]: unknown;
}

/**
 * Returns the absolute path for a VS Code .code-workspace file.
 *
 * Format: `{projectsFolder}/{projectSlug}/{projectSlug}-{workspaceId}.code-workspace`
 *
 * The file is nested inside the per-project subdirectory so that each
 * project's on-disk footprint (repositories + workspace file) is
 * self-contained under a single directory.
 */
export function getWorkspaceFilePath(
    projectsFolder: string,
    projectSlug: string,
    workspaceId: string,
): string {
    return path.join(projectsFolder, projectSlug, `${projectSlug}-${workspaceId}.code-workspace`);
}

/**
 * Creates or updates a VS Code .code-workspace file.
 *
 * - If the file does **not** exist, a new file is created with the `folders`
 *   array and an empty `settings` object.
 * - If the file **does** exist, only the `folders` property is replaced;
 *   all other properties (`settings`, `extensions`, custom keys, etc.) are
 *   preserved verbatim.
 *
 * Each folder entry has the form:
 * ```json
 * { "path": "<absolute-path>", "name": "<slug> (<workspaceId>)" }
 * ```
 *
 * @param workspaceId  Workspace identifier used in folder display names.
 * @param repoPaths    Ordered list of repository entries to include as folders.
 * @param filePath     Absolute path where the .code-workspace file is written.
 */
export function generateWorkspaceFile(
    workspaceId: string,
    repoPaths: { slug: string; path: string }[],
    filePath: string,
): void {
    const folders: WorkspaceFolder[] = repoPaths.map((repo) => ({
        path: repo.path,
        name: `${repo.slug} (${workspaceId})`,
    }));

    let existing: VsCodeWorkspaceFile | null = null;
    if (fs.existsSync(filePath)) {
        try {
            const raw = fs.readFileSync(filePath, 'utf8');
            existing = JSON.parse(raw) as VsCodeWorkspaceFile;
        } catch {
            // Unreadable or invalid JSON — treat as non-existent and recreate.
            existing = null;
        }
    }

    const output: VsCodeWorkspaceFile =
        existing !== null
            ? { ...existing, folders }
            : { folders, settings: {} };

    const parentDir = path.dirname(filePath);
    fs.mkdirSync(parentDir, { recursive: true });

    fs.writeFileSync(filePath, JSON.stringify(output, null, 4) + '\n', 'utf8');
}

/**
 * Deletes the VS Code workspace file at the given path.
 * Silent no-op if the file does not exist.
 */
export function removeWorkspaceFile(filePath: string): void {
    try {
        fs.rmSync(filePath);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return;
        }
        throw err;
    }
}

/**
 * One-time migration utility: moves `.code-workspace` files from the legacy
 * flat layout (`{projectsFolder}/{slug}-*.code-workspace`) into the nested
 * per-project layout (`{projectsFolder}/{slug}/{slug}-*.code-workspace`).
 *
 * Behaviour:
 * - Only files whose base name starts with a known project slug followed by `-`
 *   are considered.  Unrecognized files are left untouched.
 * - Files that are already at the correct target location are skipped (the
 *   function is idempotent).
 * - The target parent directory is created if it does not already exist.
 *
 * @param projectsFolder  Absolute path to the root folder that contains all
 *                        project subdirectories and (legacy) flat workspace files.
 * @param projectSlugs    Array of known project slug strings.  Only files
 *                        matching one of these slugs are migrated.
 * @returns               The number of files that were actually moved.
 */
export function migrateWorkspaceFiles(
    projectsFolder: string,
    projectSlugs: string[],
): number {
    let moved = 0;

    // Build a Set for O(1) slug lookups.
    const slugSet = new Set(projectSlugs);

    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(projectsFolder, { withFileTypes: true });
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            // projectsFolder does not yet exist — nothing to migrate.
            return 0;
        }
        throw err;
    }

    for (const entry of entries) {
        if (!entry.isFile()) continue;

        const fileName = entry.name;
        if (!fileName.endsWith('.code-workspace')) continue;

        // Determine which known slug this file belongs to, if any.
        // File names are of the form `{slug}-{workspaceId}.code-workspace`.
        // We find the matching slug by checking whether the file name starts
        // with `{slug}-`.  If multiple slugs could match (e.g. `foo` and
        // `foo-bar`), we pick the longest matching slug (most specific).
        let matchedSlug: string | null = null;
        for (const slug of slugSet) {
            if (fileName.startsWith(`${slug}-`)) {
                if (matchedSlug === null || slug.length > matchedSlug.length) {
                    matchedSlug = slug;
                }
            }
        }

        if (matchedSlug === null) continue; // unrecognized file — leave it alone

        const sourcePath = path.join(projectsFolder, fileName);
        const targetDir  = path.join(projectsFolder, matchedSlug);
        const targetPath = path.join(targetDir, fileName);

        // Already at the correct location — idempotency guard.
        if (sourcePath === targetPath) continue;

        // If the file somehow already exists at the target, skip to avoid
        // overwriting (treat as already migrated).
        if (fs.existsSync(targetPath)) continue;

        fs.mkdirSync(targetDir, { recursive: true });
        fs.renameSync(sourcePath, targetPath);
        moved++;
    }

    return moved;
}

```
###  Path: `/src/orchestration/workspace-artifacts.ts`

```ts
import * as path from 'node:path';
import type { AppConfig } from '../config/config.types.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { RepositoryManager } from '../models/repository/repository.manager.js';
import type { ProjectData, ProjectWorkspace } from '../models/project/project.types.js';
import type { Repository } from '../models/repository/repository.types.js';
import { generateWorkspaceFile, removeWorkspaceFile, getWorkspaceFilePath } from './vscode-workspace.js';
import {
    writeWorkspaceIndexFiles,
    removeWorkspaceIndexFiles,
    type WorkspaceIndexContext,
    type WorkspaceIndexSiblingRow,
} from './workspace-index.js';
import { STABLE_WORKSPACE_ID } from '../models/workspace/workspace.types.js';
import { writeCustomFiles, removeCustomFileCopy } from './custom-files.js';
import { customFileRelativePath, type CustomFile } from '../models/project/custom-file.js';
import { repositoryFileRelativePath } from '../models/repository/repository-file.js';
import { getToolVersion } from '../utils/version.js';
import { getToolRoot } from '../utils/paths.js';
import type { RepositoryInfoSyncOrchestrator } from './repository-info-sync.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import type { RepositoryFileManager } from '../models/repository/repository-file.manager.js';
import { StoreUnavailableError } from '../errors.js';

/**
 * Overrides accepted by {@link WorkspaceArtifactsOrchestrator.regenerateWorkspace}.
 */
export interface RegenerateWorkspaceOverrides {
    /**
     * Supplies the workspace's `Description`/`Notes` metadata directly,
     * bypassing the `project.Workspaces[workspaceId]` lookup.
     *
     * `WorkspaceOrchestrator.renameWorkspace()` moves the workspace folder on
     * disk and regenerates the artefact set for the *new* workspace ID before
     * `WorkspaceManager.rename()` updates `project.Workspaces` — at that point
     * `project.Workspaces[newId]` does not exist yet (only `project.Workspaces[oldId]`
     * does). Passing the pre-rename `ProjectWorkspace` entry here lets
     * `regenerateWorkspace()` render the new artefacts without requiring the
     * caller to reorder its own filesystem-before-metadata-validation flow —
     * that reordering was explicitly rejected in the plan's Structural
     * Improvements as out of proportion to this plan's goal.
     */
    workspaceMeta?: ProjectWorkspace;
}

/**
 * Outcome of {@link WorkspaceArtifactsOrchestrator.refreshProjectIndexes}.
 */
export interface ProjectIndexRefreshResult {
    /** IDs of workspaces whose index files were processed without error. */
    refreshed: string[];
    /** Workspaces whose refresh threw, with the error message. */
    failed: { workspaceId: string; error: string }[];
}

/**
 * Single choke-point for the "per-workspace artefact set": the VS Code
 * `.code-workspace` file plus the three generated index files
 * (`README.md`, `AGENTS.md`, `CLAUDE.md`).
 *
 * Every caller that needs to create, refresh, or remove a workspace's
 * on-disk artefacts goes through this orchestrator instead of calling
 * `generateWorkspaceFile()` / `writeWorkspaceIndexFiles()` directly, so a
 * future third artefact only needs to be wired in here rather than at every
 * call site individually.
 *
 * **`.code-workspace` vs. index-file initialisation semantics differ:**
 * `generateWorkspaceFile()` writes (and `mkdir -p`s its parent directory)
 * unconditionally, regardless of whether the workspace folder itself has
 * been created yet — this orchestrator preserves that behaviour unchanged.
 * `writeWorkspaceIndexFiles()`, by contrast, is a deliberate no-op (no
 * `mkdir`, no write) when the workspace folder does not exist on disk, since
 * an index file's presence is not a load-bearing "is this workspace
 * initialised" signal the way the workspace folder itself is. Calling
 * `regenerateWorkspace()` for a workspace whose folder has not yet been
 * created therefore still produces a `.code-workspace` file while silently
 * skipping the index files.
 *
 * **`.workspace/info.json` is a repository-level artefact, not a
 * per-workspace one:** unlike the `.code-workspace` file and the three index
 * files, the repository info file lives inside the repository's own managed
 * main folder, independent of any particular project/workspace pairing. This
 * orchestrator nonetheless triggers its sync from the same choke-point
 * (`regenerateWorkspace()`, and directly from `regenerateForRepository()`),
 * since every path that can mutate repository metadata already funnels
 * through here. A thrown sync failure is caught and logged rather than
 * propagated, so it never breaks the unrelated per-workspace artefacts.
 */
export class WorkspaceArtifactsOrchestrator {
    constructor(
        private readonly config: AppConfig,
        private readonly projectManager: ProjectManager,
        private readonly repositoryManager: RepositoryManager,
        private readonly repositoryInfoSync?: RepositoryInfoSyncOrchestrator,
        private readonly errorLogManager?: ErrorLogManager,
        /**
         * Source of the `AGENTS.md` "Repository Files" table's `ListInAgents`
         * rows (Milestone 2). Optional — kept at the end and defaulted so
         * every existing construction site (most of this project's tests)
         * keeps compiling unchanged; `repositoryFiles` in the rendered
         * context is simply omitted (no section rendered) when not injected.
         */
        private readonly repositoryFileManager?: RepositoryFileManager,
    ) {}

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    /**
     * Runs {@link RepositoryInfoSyncOrchestrator.syncRepository} for a single
     * repository, catching and logging any failure so a sync problem never
     * breaks the artefact regeneration call that triggered it. A no-op when
     * `repositoryInfoSync` was not injected.
     */
    private safeSync(repositoryId: string): void {
        if (!this.repositoryInfoSync) {
            return;
        }
        try {
            this.repositoryInfoSync.syncRepository(repositoryId);
        } catch (error) {
            this.errorLogManager?.append({
                Severity: 'warning',
                Source: 'workspace-info',
                Operation: 'sync',
                Context: { RepositoryId: repositoryId },
                Message: `Failed to sync repository info for "${repositoryId}": ` +
                    `${error instanceof Error ? error.message : String(error)}`,
            });
        }
    }

    private repoPath(projectId: string, workspaceId: string, repoId: string): string {
        return path.join(this.config.projectsFolder, projectId, workspaceId, repoId);
    }

    private wsFilePath(projectId: string, workspaceId: string): string {
        return getWorkspaceFilePath(this.config.projectsFolder, projectId, workspaceId);
    }

    private guiUrl(projectId: string, workspaceId: string): string {
        return `http://localhost:${this.config.serverPort}/#/projects/${projectId}/workspaces/${workspaceId}`;
    }

    /**
     * Builds the `AGENTS.md` "Repository Files" rows: `ListInAgents` files of
     * sync-enabled repositories only, in `repositories`' own order (which is
     * already `project.Repositories` order — see {@link regenerateWorkspace}).
     * No filesystem check — sourced entirely from
     * `RepositoryFileManager.list()`, Paralizer's own data. Returns `[]` when
     * no `RepositoryFileManager` was injected (see the constructor doc).
     */
    private buildRepositoryFileRows(repositories: readonly Repository[]) {
        if (!this.repositoryFileManager) {
            return [];
        }
        const manager = this.repositoryFileManager;
        return repositories
            .filter((repo) => repo.InfoSync?.Enabled === true)
            .flatMap((repo) =>
                manager.list(repo.Id)
                    .filter((file) => file.ListInAgents)
                    .map((file) => ({
                        repositoryId: repo.Id,
                        path: repositoryFileRelativePath(file),
                        label: file.Label,
                        description: file.Description,
                    })),
            );
    }

    /**
     * Builds the `AGENTS.md` "Workspaces" rows from `project.Workspaces` and
     * the fixed on-disk layout (no filesystem access). `STABLE` first, then
     * alphabetical. The current `workspaceId` is always included — even when
     * absent from `project.Workspaces` (rename ordering, see
     * {@link RegenerateWorkspaceOverrides}). In that rename case the old ID is
     * still listed in `project.Workspaces`; it is recognised by its metadata
     * being identical to the `workspaceMeta` override (which is the pre-rename
     * entry) and excluded, since its folder no longer exists.
     */
    private buildSiblingWorkspaceRows(
        project: ProjectData,
        workspaceId: string,
        workspaceMeta: ProjectWorkspace,
    ): WorkspaceIndexSiblingRow[] {
        const renameInFlight = !(workspaceId in project.Workspaces);
        const overrideJson = JSON.stringify(workspaceMeta);
        const ids = new Set<string>(
            Object.keys(project.Workspaces).filter(
                (id) => !renameInFlight || JSON.stringify(project.Workspaces[id]) !== overrideJson,
            ),
        );
        ids.add(workspaceId);
        return [...ids]
            .sort((a, b) => {
                if (a === STABLE_WORKSPACE_ID) return b === STABLE_WORKSPACE_ID ? 0 : -1;
                if (b === STABLE_WORKSPACE_ID) return 1;
                return a < b ? -1 : a > b ? 1 : 0;
            })
            .map((id) => ({
                id,
                relativePath: `../${id}`,
                absolutePath: path.join(this.config.projectsFolder, project.Id, id),
                guiUrl: this.guiUrl(project.Id, id),
                isCurrent: id === workspaceId,
            }));
    }

    /**
     * Builds the {@link WorkspaceIndexContext} rendered into the three index
     * files. Single place where the context is assembled, so every trigger
     * (CLI or GUI) produces identical output.
     */
    private buildIndexContext(
        project: ProjectData,
        workspaceId: string,
        workspaceMeta: ProjectWorkspace,
        repositories: readonly Repository[],
    ): WorkspaceIndexContext {
        return {
            projectsFolder: this.config.projectsFolder,
            projectId: project.Id,
            projectName: project.Name,
            projectDescription: project.Description,
            workspaceId,
            workspaceDescription: workspaceMeta.Description,
            workspaceNotes: workspaceMeta.Notes ?? '',
            repositories: repositories.map((repo) => ({
                id: repo.Id,
                name: repo.Name,
                description: repo.Description ?? '',
                url: repo.Url,
                role: Object.prototype.hasOwnProperty.call(project.RepositoryRoles ?? {}, repo.Id)
                    ? project.RepositoryRoles?.[repo.Id]
                    : undefined,
            })),
            projectDirectives: (project.Directives ?? []).map((directive) => directive.Text),
            workspaceDirectives: (workspaceMeta.Directives ?? []).map((directive) => directive.Text),
            customFiles: (project.CustomFiles ?? [])
                .filter((file) => file.ListInAgents)
                .map((file) => ({
                    path: customFileRelativePath(file),
                    label: file.Label,
                    description: file.Description,
                })),
            repositoryFiles: this.buildRepositoryFileRows(repositories),
            siblingWorkspaces: this.buildSiblingWorkspaceRows(project, workspaceId, workspaceMeta),
            guiUrl: this.guiUrl(project.Id, workspaceId),
            toolVersion: getToolVersion(),
            toolRoot: getToolRoot(),
            generatedAt: new Date().toISOString(),
        };
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Regenerates the full artefact set (`.code-workspace` + the three index
     * files) for a single workspace.
     *
     * Repository IDs listed in `project.Repositories` that no longer exist in
     * the repository store are silently skipped — they are omitted from both
     * the `.code-workspace` folder list and the index-file repository table,
     * rather than throwing.
     *
     * @param overrides.workspaceMeta - See {@link RegenerateWorkspaceOverrides}.
     * @throws {Error} If the project does not exist.
     * @throws {Error} If `overrides.workspaceMeta` is omitted and
     *   `workspaceId` is not present in `project.Workspaces`.
     */
    regenerateWorkspace(
        projectId: string,
        workspaceId: string,
        overrides?: RegenerateWorkspaceOverrides,
    ): void {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `Cannot regenerate workspace artefacts: project with ID "${projectId}" does not exist.`
            );
        }

        const workspaceMeta = overrides?.workspaceMeta ?? project.Workspaces[workspaceId];
        if (!workspaceMeta) {
            throw new Error(
                `Cannot regenerate workspace artefacts: workspace "${workspaceId}" does not exist ` +
                `in project "${projectId}".`
            );
        }

        // Resolve repositories, skipping IDs absent from the repository store
        // rather than throwing — a repository can be deleted globally while
        // still (transiently) listed on a project.
        const repositories = project.Repositories
            .map((repoId) => this.repositoryManager.getById(repoId))
            .filter((repo): repo is NonNullable<typeof repo> => repo !== undefined);

        const repoPaths = repositories.map((repo) => ({
            slug: repo.Id,
            path: this.repoPath(projectId, workspaceId, repo.Id),
        }));

        // `.code-workspace` generation is unchanged: it writes unconditionally,
        // creating the parent directory if needed, even for a workspace whose
        // own folder has not been created yet.
        generateWorkspaceFile(workspaceId, repoPaths, this.wsFilePath(projectId, workspaceId));

        const indexContext = this.buildIndexContext(project, workspaceId, workspaceMeta, repositories);

        // No-op (no mkdir, no write) when the workspace folder does not yet
        // exist on disk — see the class-level doc comment.
        writeWorkspaceIndexFiles(indexContext);

        // Custom files share the same trigger and the same no-op-when-the-
        // workspace-folder-is-missing semantics as the index files.
        writeCustomFiles(
            this.config.projectsFolder,
            projectId,
            workspaceId,
            project.CustomFiles ?? [],
            repositories.map((repo) => repo.Id),
        );

        // Repository info sync is a repository-level artefact — see the
        // class-level doc comment. A failure here is logged and never
        // propagates out of this call.
        for (const repo of repositories) {
            this.safeSync(repo.Id);
        }
    }

    /**
     * Deletes the on-disk copies of `file` from every workspace of the
     * project, pruning directories left empty. Used when a custom file is
     * deleted, or when an edit moves/renames it (pass the *previous*
     * definition). Callers should follow up with {@link regenerateProject}.
     *
     * @throws {Error} If the project does not exist.
     */
    removeCustomFileCopies(projectId: string, file: CustomFile): void {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `Cannot remove custom file copies: project with ID "${projectId}" does not exist.`
            );
        }
        for (const workspaceId of Object.keys(project.Workspaces)) {
            removeCustomFileCopy(this.config.projectsFolder, projectId, workspaceId, file);
        }
    }

    /**
     * Regenerates the artefact set for every workspace of `projectId`.
     *
     * @throws {Error} If the project does not exist.
     */
    regenerateProject(projectId: string): void {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `Cannot regenerate project artefacts: project with ID "${projectId}" does not exist.`
            );
        }

        for (const workspaceId of Object.keys(project.Workspaces)) {
            this.regenerateWorkspace(projectId, workspaceId);
        }
    }

    /**
     * Index-only refresh of every workspace of `projectId`: rewrites
     * `README.md` / `AGENTS.md` / `CLAUDE.md` and nothing else — no
     * `.code-workspace`, no custom files, no repository-info sync.
     *
     * Each workspace is isolated in its own try/catch, so one failing
     * workspace is reported in `failed` while the others are still
     * refreshed. A workspace whose folder does not exist is a no-op
     * (`writeWorkspaceIndexFiles()` skips it) and counts as refreshed.
     *
     * @throws {Error} Only if the project does not exist.
     */
    refreshProjectIndexes(projectId: string): ProjectIndexRefreshResult {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `Cannot refresh project indexes: project with ID "${projectId}" does not exist.`
            );
        }

        const result: ProjectIndexRefreshResult = { refreshed: [], failed: [] };
        for (const [workspaceId, workspaceMeta] of Object.entries(project.Workspaces)) {
            try {
                const repositories = project.Repositories
                    .map((repoId) => this.repositoryManager.getById(repoId))
                    .filter((repo): repo is NonNullable<typeof repo> => repo !== undefined);
                writeWorkspaceIndexFiles(
                    this.buildIndexContext(project, workspaceId, workspaceMeta, repositories),
                );
                result.refreshed.push(workspaceId);
            } catch (error) {
                result.failed.push({
                    workspaceId,
                    error: error instanceof Error ? error.message : String(error),
                });
            }
        }
        return result;
    }

    /**
     * Regenerates the artefact set for every workspace of every project that
     * currently lists `repositoryId` among its repositories.
     *
     * Uses `ProjectManager.list()` + `getById()` to enumerate all projects;
     * projects that do not reference the repository are skipped without error,
     * as are projects whose store is unavailable.
     *
     * Also triggers a repository info sync for `repositoryId` once up front,
     * independent of project membership — a repository with no project at
     * all is still a valid repository-level sync target, since the info file
     * is a repository-level artefact (see the class-level doc comment), not
     * a per-project one.
     */
    regenerateForRepository(repositoryId: string): void {
        this.safeSync(repositoryId);

        for (const entry of this.projectManager.list()) {
            let project;
            try {
                project = this.projectManager.getById(entry.Id);
            } catch (error) {
                // A store that became unavailable since list(): its projects
                // cannot be regenerated now; skip rather than fail.
                if (error instanceof StoreUnavailableError) continue;
                throw error;
            }
            if (!project) continue;
            if (!project.Repositories.includes(repositoryId)) continue;

            this.regenerateProject(entry.Id);
        }
    }

    /**
     * Removes the full artefact set (`.code-workspace` + the three generated
     * index files) for a single workspace.
     *
     * Tolerates the absence of any or all of the artefacts — each underlying
     * remover (`removeWorkspaceFile()`, `removeWorkspaceIndexFiles()`) is
     * already a silent no-op for a missing file.
     */
    removeWorkspace(projectId: string, workspaceId: string): void {
        removeWorkspaceFile(this.wsFilePath(projectId, workspaceId));
        removeWorkspaceIndexFiles(this.config.projectsFolder, projectId, workspaceId);
    }
}

```
###  Path: `/src/orchestration/workspace-health.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getWorkspaceFilePath } from './vscode-workspace.js';
import { checkIndexFileStatus } from './workspace-index.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import type { HealthIssue, HealthReport } from './health.types.js';

export type WorkspaceHealthIssue = HealthIssue;

export type WorkspaceHealthReport = HealthReport;

/**
 * Performs a side-effect-free health check on a workspace.
 *
 * Checks:
 * 1. Whether the VS Code .code-workspace file exists on disk.
 * 2. Whether each repository directory contains a `.git` entry
 *    (i.e. has been successfully cloned).
 * 3. Whether the three generated index files (`README.md`, `AGENTS.md`,
 *    `CLAUDE.md`) are present and marker-managed, via the read-only
 *    {@link checkIndexFileStatus} probe. This function never inspects an
 *    index file's content itself, and never imports the generated-marker
 *    constants — {@link checkIndexFileStatus} is the single source of truth
 *    for marker detection (shared with the writer and remover in
 *    `workspace-index.ts`), so this check cannot drift out of sync with what
 *    the writer considers managed vs. hand-authored.
 * 4. (Optional) Whether the error log contains recent credential-missing entries
 *    for repositories in this workspace. Only performed when `errorLogManager`
 *    is provided.
 *
 * Note on `.git` detection: the clone check uses `fs.existsSync` on the `.git`
 * path entry, which returns `true` for both a `.git` directory (standard clone)
 * and a `.git` file (git worktree pointer). Both forms are treated as a
 * successfully cloned repository. If you need to distinguish between a full
 * clone and a worktree, use `fs.statSync().isDirectory()` instead.
 *
 * @param projectId       Project identifier (used as the project slug in paths).
 * @param workspaceId     Workspace identifier.
 * @param projectsFolder  Root folder where projects are stored on disk.
 * @param repositoryIds   Ordered list of repository IDs belonging to the workspace.
 * @param errorLogManager Optional error log manager. When provided, the health
 *                        report includes `credential-missing` issues for repositories
 *                        whose most recent `Source: 'credentials'` log entry has
 *                        `Severity: 'error'`. Both `'error'` and `'info'` entries
 *                        are evaluated — a newer `'info'` entry (written after a
 *                        successful credential-based clone) suppresses the issue.
 * @returns               A health report with a `healthy` flag and an array of issues.
 *
 * @remarks
 * **Stale credential-missing badge resolution:**
 * The credential check (Check 3) surfaces `credential-missing` issues only when
 * the *most recent* `Source: 'credentials'` entry for a repository has
 * `Severity: 'error'`. After a user assigns a credential and the next setup run
 * completes successfully, the orchestrators write a `Severity: 'info'` entry for
 * that repository. Because entries are returned newest-first and the Set
 * de-duplication keeps only the first (most recent) entry per repository, a
 * subsequent `'info'` entry suppresses the stale `'error'` — clearing the amber
 * badge without deleting history. If the credential is later removed and an error
 * entry is written again, that error entry re-surfaces the issue.
 */
export function checkWorkspaceHealth(
    projectId: string,
    workspaceId: string,
    projectsFolder: string,
    repositoryIds: string[],
    errorLogManager?: ErrorLogManager,
): WorkspaceHealthReport {
    const issues: WorkspaceHealthIssue[] = [];

    // Check 1: VS Code workspace file exists.
    const workspaceFilePath = getWorkspaceFilePath(projectsFolder, projectId, workspaceId);
    if (!fs.existsSync(workspaceFilePath)) {
        issues.push({
            type: 'workspace-file-missing',
            severity: 'warning',
            message: 'VS Code workspace file is missing.',
            fixAction: 'regenerate-workspace-file',
        });
    }

    // Check 2: Each repository has been cloned (has a .git subdirectory).
    for (const repoId of repositoryIds) {
        const repoPath = path.join(projectsFolder, projectId, workspaceId, repoId);
        if (!fs.existsSync(path.join(repoPath, '.git'))) {
            issues.push({
                type: 'repository-not-cloned',
                severity: 'warning',
                message: `Repository "${repoId}" is not cloned.`,
                fixAction: 'setup-workspace',
                repositoryId: repoId,
            });
        }
    }

    // Check 3: Generated index-file status (README.md / AGENTS.md / CLAUDE.md).
    // checkIndexFileStatus() already returns empty arrays when the workspace
    // folder does not exist, so no separate folder-existence branch is needed
    // here — an uninitialised workspace naturally reports no index issues.
    const indexStatus = checkIndexFileStatus(projectsFolder, projectId, workspaceId);
    if (indexStatus.missing.length > 0) {
        issues.push({
            type: 'workspace-index-missing',
            severity: 'warning',
            message: `Generated index file(s) missing: ${indexStatus.missing.join(', ')}.`,
            fixAction: 'regenerate-workspace-file',
        });
    }
    if (indexStatus.unmanaged.length > 0) {
        issues.push({
            type: 'workspace-index-unmanaged',
            severity: 'warning',
            message: `Index file(s) are hand-authored and not managed by paralizer: ${indexStatus.unmanaged.join(', ')}.`,
            // No automated fix is offered for a hand-authored file — regenerating
            // would either be a silent no-op (the writer already skips it) or,
            // if forced, would clobber content the user wrote deliberately.
            fixAction: 'none',
        });
    }

    // Check 4: (Optional) Credential-missing errors from the most recent credential operation.
    // Query all credential entries (both 'error' and 'info') for this workspace
    // and inspect the most recent entry per repository. A 'credential-missing'
    // health issue is only surfaced when the most recent entry has Severity: 'error'.
    // A newer Severity: 'info' entry (written after a successful credential-based
    // clone) suppresses the stale error badge without deleting history.
    // Entries are returned newest-first from errorLogManager.list(), so the Set
    // de-duplication naturally keeps only the most recent entry per repository.
    if (errorLogManager) {
        const { entries } = errorLogManager.list({ source: 'credentials' });

        // Filter to entries scoped to this workspace.
        const wsEntries = entries.filter(
            (e) =>
                e.Context.WorkspaceId === workspaceId &&
                e.Context.ProjectId === projectId &&
                e.Context.RepositoryId !== undefined,
        );

        // De-duplicate by repository ID, keeping only the most recent entry per repo.
        // Relies on errorLogManager.list() returning entries newest-first — see ErrorLogManager.list().
        // Only push a credential-missing issue when the most recent entry is an error.
        const seenRepos = new Set<string>();
        for (const entry of wsEntries) {
            const repoId = entry.Context.RepositoryId!;
            if (!seenRepos.has(repoId)) {
                seenRepos.add(repoId);
                if (entry.Severity === 'error') {
                    issues.push({
                        type: 'credential-missing',
                        severity: 'warning',
                        message: entry.Message,
                        fixAction: 'configure-credential',
                        repositoryId: repoId,
                    });
                }
                // Severity: 'info' means the most recent credential operation
                // succeeded — suppress any stale credential-missing badge.
            }
        }
    }

    return {
        healthy: issues.length === 0,
        issues,
    };
}

```
###  Path: `/src/orchestration/workspace-index.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    isLexicallyContained,
    resolveRootRealPath,
    escapesRootViaRealpath,
    isDirectoryShaped,
} from '../utils/path-guard.js';
import { neutraliseGeneratedMarkers, collapseToSingleLine } from '../utils/single-paragraph-text.js';

/**
 * Base names of the three generated per-workspace index files, in the order
 * they are written by {@link writeWorkspaceIndexFiles} and probed by
 * {@link checkIndexFileStatus}.
 *
 * - `README.md` — human-facing index, browsed directly in the workspace folder.
 * - `AGENTS.md` — the same index plus an agent-directives block, loaded into an
 *   agent's context when it starts working in the folder.
 * - `CLAUDE.md` — a one-line `@AGENTS.md` pointer, mirroring the pattern this
 *   repository already uses at its own root, so agents without native
 *   `AGENTS.md` support still find the directives.
 */
export const WORKSPACE_INDEX_FILE_NAMES: readonly string[] = ['README.md', 'AGENTS.md', 'CLAUDE.md'];

/**
 * Marks the start of the block of each index file that is owned and
 * regenerated by this module. Text before this marker is preserved verbatim
 * across regenerations.
 */
export const GENERATED_BEGIN_MARKER = '<!-- paralizer:generated:begin -->';

/**
 * Marks the end of the generated block. Text after this marker is preserved
 * verbatim across regenerations.
 */
export const GENERATED_END_MARKER = '<!-- paralizer:generated:end -->';

/**
 * A single repository row rendered into the workspace index tables.
 */
export interface WorkspaceIndexRepositoryRow {
    /** Repository ID — also the folder name under the workspace folder. */
    id: string;

    /** Repository display name. */
    name: string;

    /** Repository description. Empty string when none is set. */
    description: string;

    /** Remote Git URL. */
    url: string;

    /**
     * Owner-defined "Role / relations" text. Absent or empty when none is
     * set; the Repositories table gains a `Role / relations` column only when
     * at least one row has a non-empty role.
     */
    role?: string;
}

/**
 * A single custom file row rendered into the `AGENTS.md` "Custom Files" table.
 */
export interface WorkspaceIndexCustomFileRow {
    /** Path relative to the workspace root, using `/` separators. */
    path: string;

    /** Human-readable label. */
    label: string;

    /** Description. Empty string when none is set. */
    description: string;
}

/**
 * A single repository file row rendered into the `AGENTS.md` "Repository
 * Files" table (Milestone 2).
 */
export interface WorkspaceIndexRepositoryFileRow {
    /** Repository ID — also the folder name under the workspace folder. */
    repositoryId: string;

    /** Path relative to the repository's `.workspace/files/` folder, using `/` separators. */
    path: string;

    /** Human-readable label. */
    label: string;

    /** Description. Empty string when none is set. */
    description: string;
}

/**
 * A single sibling-workspace row rendered into the `AGENTS.md` "Workspaces"
 * table. Derived from `project.Workspaces` and the fixed on-disk layout
 * (workspaces are siblings under `projectsFolder/<projectId>/`) — never read
 * from the filesystem, so a workspace that is not set up yet is still listed.
 */
export interface WorkspaceIndexSiblingRow {
    /** Workspace ID. */
    id: string;

    /** Folder relative to this workspace's folder, e.g. `../STABLE`. */
    relativePath: string;

    /** Absolute folder path, `path.join(projectsFolder, projectId, id)`. */
    absolutePath: string;

    /** Absolute URL to the workspace's GUI page. */
    guiUrl: string;

    /** True for the row describing the workspace this file is generated for. */
    isCurrent: boolean;
}

/**
 * Everything the renderers need to produce the three index files for one
 * workspace. Callers (the artefact choke-point in `workspace-artifacts.ts`)
 * are responsible for resolving this context from the data layer; this
 * module never reads `ProjectManager`/`RepositoryManager` itself.
 */
export interface WorkspaceIndexContext {
    /** Root folder containing all project subdirectories. */
    projectsFolder: string;

    /** Project ID (also the per-project subdirectory name). */
    projectId: string;

    /** Project display name. */
    projectName: string;

    /** Project description. Empty string when none is set. */
    projectDescription: string;

    /** Workspace ID. */
    workspaceId: string;

    /** Workspace description. Empty string when none is set. */
    workspaceDescription: string;

    /** Workspace free-text notes. Empty string when none are set. */
    workspaceNotes: string;

    /** Repository rows, in the order they should appear in the table (`project.Repositories` order). */
    repositories: WorkspaceIndexRepositoryRow[];

    /**
     * Custom files flagged `ListInAgents`, in project order. Rendered into the
     * `AGENTS.md` "Custom Files" section only; omitted when empty or absent.
     */
    customFiles?: WorkspaceIndexCustomFileRow[];

    /**
     * Repository files flagged `ListInAgents`, from sync-enabled repositories
     * only, in `project.Repositories` order (Milestone 2). Rendered into the
     * `AGENTS.md` "Repository Files" section only; omitted when empty or
     * absent. Built with no filesystem check against the workspace clone —
     * see {@link renderRepositoryFilesSection}.
     */
    repositoryFiles?: WorkspaceIndexRepositoryFileRow[];

    /**
     * All workspaces of the project (this one included), ordered `STABLE`
     * first, then alphabetical. Rendered into the `AGENTS.md` "Workspaces"
     * section only; the section is omitted when absent or when fewer than two
     * rows are given.
     */
    siblingWorkspaces?: WorkspaceIndexSiblingRow[];

    /**
     * Owner-defined project-wide directive texts (stored order). Rendered into
     * the `AGENTS.md` "Agent Directives" list after the fixed bullets; absent
     * or empty renders nothing.
     */
    projectDirectives?: string[];

    /**
     * Owner-defined directive texts of this workspace only (stored order).
     * Rendered after {@link projectDirectives} in the same flat list — the
     * scope distinction is deliberately invisible to the reading agent.
     */
    workspaceDirectives?: string[];

    /** Absolute URL to this workspace's GUI page (built from `config.serverPort`). */
    guiUrl: string;

    /** The tool's own version, from `getToolVersion()`. */
    toolVersion: string;

    /**
     * Absolute path of the Paralizer installation (tool root), from
     * `getToolRoot()`. Rendered into the `AGENTS.md` "Paralizer CLI" section.
     */
    toolRoot: string;

    /** ISO 8601 timestamp recorded as the generation time. */
    generatedAt: string;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/**
 * Neutralises a string for safe embedding as a single Markdown table cell.
 *
 * Escapes `|` (which would otherwise be interpreted as a column separator),
 * neutralises generated-marker text (so a value cannot forge a begin/end
 * marker), collapses CR/LF sequences to a single space (a raw newline inside a
 * cell breaks the row), and trims leading/trailing whitespace.
 *
 * Used for every user-supplied string embedded in the generated index body —
 * not only literal table cells — because a value containing an unescaped `|`
 * or newline placed anywhere near the table can also corrupt Markdown table
 * parsing in surrounding lines (AC-06).
 */
export function escapeMarkdownCell(value: string): string {
    return collapseToSingleLine(neutraliseGeneratedMarkers(value).replace(/\|/g, '\\|'));
}

/**
 * Neutralises a string for embedding as a single Markdown list item: marker
 * text is defused and line breaks collapse to a space. Unlike
 * {@link escapeMarkdownCell} it leaves `|` alone, which is harmless outside a
 * table.
 */
export function sanitiseListText(value: string): string {
    return collapseToSingleLine(neutraliseGeneratedMarkers(value));
}

/**
 * Renders the shared metadata + repository-table body used by both
 * `README.md` and `AGENTS.md`. Deterministic apart from `ctx.generatedAt`.
 */
function renderIndexBody(ctx: WorkspaceIndexContext): string {
    const lines: string[] = [];

    lines.push(`# ${escapeMarkdownCell(ctx.projectName)} — Workspace ${ctx.workspaceId}`);
    lines.push('');

    const projectDescription = escapeMarkdownCell(ctx.projectDescription);
    if (projectDescription !== '') {
        lines.push(projectDescription);
        lines.push('');
    }

    lines.push(`**Workspace:** ${ctx.workspaceId}`);

    const workspaceDescription = escapeMarkdownCell(ctx.workspaceDescription);
    if (workspaceDescription !== '') {
        lines.push('');
        lines.push(workspaceDescription);
    }

    const workspaceNotes = escapeMarkdownCell(ctx.workspaceNotes);
    if (workspaceNotes !== '') {
        lines.push('');
        lines.push(`**Notes:** ${workspaceNotes}`);
    }

    lines.push('');
    lines.push('## Repositories');
    lines.push('');
    const hasRoles = ctx.repositories.some((repo) => escapeMarkdownCell(repo.role ?? '') !== '');
    lines.push(hasRoles ? '| Folder | Name | Description | Remote URL | Role / relations |' : '| Folder | Name | Description | Remote URL |');
    lines.push(hasRoles ? '|---|---|---|---|---|' : '|---|---|---|---|');

    for (const repo of ctx.repositories) {
        const name = escapeMarkdownCell(repo.name);
        const description = escapeMarkdownCell(repo.description);
        const url = escapeMarkdownCell(repo.url);
        const roleCell = hasRoles ? ` ${escapeMarkdownCell(repo.role ?? '')} |` : '';
        lines.push(`| ${repo.id} | ${name} | ${description} | ${url} |${roleCell}`);
    }

    lines.push('');
    lines.push(`**GUI:** ${ctx.guiUrl}`);
    lines.push('');
    lines.push(`_Generated by paralizer ${ctx.toolVersion} at ${ctx.generatedAt}._`);

    return lines.join('\n');
}

/**
 * Renders the directives block appended to `AGENTS.md` only. Deliberately
 * excludes live git state (branch, dirty status, ahead/behind) — a generated
 * file reporting it would be wrong within minutes; agents are pointed at
 * read-only `git -C` commands instead.
 *
 * Pure function of `ctx.repositories`: per-repository reading paths are static
 * text ("if present" wording) and are never checked on disk. The precedence
 * statement is scoped to the generated overview so that owner-defined rules
 * sharing this list are not read as subordinate to it.
 */
export function renderAgentDirectives(ctx: WorkspaceIndexContext): string {
    const repoFolder = ctx.repositories.length > 0 ? ctx.repositories[0].id.replace(/[`\s]/g, '') : '<repo-folder>';
    const readingList = ctx.repositories
        .map((repo) => {
            const id = repo.id.replace(/[`\s]/g, '');
            return `\`${id}/AGENTS.md\`, \`${id}/CLAUDE.md\``;
        })
        .join('; ');

    const lines = [
        '## Agent Directives',
        '',
        '- The workspace and repository overview above is orientation only. Before working in a repository, read its `AGENTS.md` and `CLAUDE.md` (if present); for facts about a repository, the nearest `AGENTS.md` to the file you are changing takes precedence over this overview. The directives in this list apply to every repository of this workspace.',
    ];
    if (readingList !== '') {
        lines.push(`- Reading list, in table order (each file only if present): ${readingList}.`);
    }
    lines.push(
        '- Each subfolder listed above is an independent git repository with its own instruction files (e.g. `AGENTS.md`, `CLAUDE.md`) that must be read before working in it.',
        '- Do not use relative imports across repository/folder boundaries.',
        `- Live branch, working-tree and ahead/behind state is not recorded in this file. Use read-only git, e.g. \`git -C ${repoFolder} status -sb\` and \`git -C ${repoFolder} branch --show-current\` (substitute another repository folder from the table as needed). The GUI link above is for humans.`,
        '- `<repo-folder>/.workspace/` folders are managed by Paralizer and are not repository source — do not treat `.workspace/files/` or `.workspace/info.json` as code to edit.',
        '- `README.md`, `AGENTS.md` and `CLAUDE.md` in this folder are generated: only the content between the `paralizer:generated` markers is overwritten on regeneration, so hand-written notes belong outside the markers; `CLAUDE.md` only points to `AGENTS.md`.',
    );
    for (const text of [...(ctx.projectDirectives ?? []), ...(ctx.workspaceDirectives ?? [])]) {
        const clean = sanitiseListText(text);
        if (clean !== '') {
            lines.push(`- ${clean}`);
        }
    }
    return lines.join('\n');
}

/**
 * Renders the generated body of `README.md`: project/workspace metadata, the
 * repository table, and the GUI link. Omits the agent-directives block.
 */
export function renderWorkspaceReadme(ctx: WorkspaceIndexContext): string {
    return renderIndexBody(ctx);
}

/**
 * Renders the generated body of `AGENTS.md`: the same content as
 * {@link renderWorkspaceReadme} plus the agent-directives block.
 *
 * Section order (empty sections are omitted):
 * 1. index body (metadata + repository table + GUI link)
 * 2. sibling workspaces (two or more workspaces only)
 * 3. custom files
 * 4. repository files
 * 5. Paralizer CLI
 * 6. agent directives
 */
export function renderWorkspaceAgents(ctx: WorkspaceIndexContext): string {
    const sections = [
        renderIndexBody(ctx),
        renderSiblingWorkspacesSection(ctx.siblingWorkspaces ?? []),
        renderCustomFilesSection(ctx.customFiles ?? []),
        renderRepositoryFilesSection(ctx.repositoryFiles ?? []),
        renderCliSection(ctx),
        renderAgentDirectives(ctx),
    ].filter((section) => section !== '');
    return sections.join('\n\n');
}

/**
 * Renders the "Paralizer CLI" section for `AGENTS.md`: where the installation
 * lives and how to reach the built-in help. Deliberately does not document
 * the commands — `paralizer help` is the single source of truth — beyond one
 * read-only `list` example per command family. Always includes
 * `paralizer custom-files list {projectId}`; gains the `paralizer repo-files`
 * pointer and a `repo-files list --repo {firstRepoId}` example only when
 * `ctx.repositoryFiles` has at least one row (the latter also needs at least
 * one repository).
 */
function renderCliSection(ctx: WorkspaceIndexContext): string {
    const root = ctx.toolRoot.replace(/`/g, '');
    const projectId = ctx.projectId.replace(/`/g, '');
    const lines = [
        '## Paralizer CLI',
        '',
        `This workspace is managed by Paralizer, installed at \`${root}\`. Project \`${projectId}\` is the project ID to pass to its commands.`,
        '',
        '- Run `paralizer help` for the available commands (if `paralizer` is not on the PATH: `node "' + root + '/dist/index.js" help`).',
        '- To change a custom file for all workspaces of this project, use `paralizer custom-files` — never edit the copy in this workspace, it is overwritten on every sync.',
    ];
    lines.push(`- List the custom files of this project: \`paralizer custom-files list ${projectId}\`.`);
    if ((ctx.repositoryFiles ?? []).length > 0) {
        lines.push(
            '- To change a repository file, use `paralizer repo-files` — never edit the copy in this workspace, it is overwritten on the next sync.',
        );
        if (ctx.repositories.length > 0) {
            const firstRepoId = ctx.repositories[0].id.replace(/`/g, '');
            lines.push(
                `- List the files of a repository: \`paralizer repo-files list --repo ${firstRepoId}\` (takes a repository ID, not a project ID; substitute another folder name from the table).`,
            );
        }
    }
    const workspaceId = ctx.workspaceId.replace(/`/g, '');
    if (hasUserRules(ctx)) {
        lines.push(
            `- The user-defined rules in "Agent Directives" are stored in Paralizer: list them with \`paralizer directives list ${projectId}\` (project-wide) and \`paralizer directives list ${projectId} --workspace ${workspaceId}\` (this workspace only); edit the definition with these commands, never this file.`,
        );
    }
    if (ctx.repositories.some((repo) => escapeMarkdownCell(repo.role ?? '') !== '')) {
        lines.push(
            `- The "Role / relations" column of the repository table is stored in Paralizer: list it with \`paralizer repo-roles list ${projectId}\`; edit it with that command, never this file.`,
        );
    }
    return lines.join('\n');
}

/** Whether the context carries at least one non-empty owner-defined directive. */
function hasUserRules(ctx: WorkspaceIndexContext): boolean {
    return [...(ctx.projectDirectives ?? []), ...(ctx.workspaceDirectives ?? [])].some((t) => sanitiseListText(t) !== '');
}

/**
 * Renders the "Workspaces" table for `AGENTS.md`, or an empty string when
 * fewer than two rows are given (a lone workspace has no siblings to point
 * at). The current workspace's row is marked `{id} (this workspace)`. Paths
 * are wrapped in code spans with backticks stripped; every cell goes through
 * {@link escapeMarkdownCell}.
 */
function renderSiblingWorkspacesSection(rows: WorkspaceIndexSiblingRow[]): string {
    if (rows.length < 2) return '';

    const lines: string[] = [
        '## Workspaces',
        '',
        'All workspaces of this project are sibling folders. Each is a separate set of clones of the same repositories, so changes in one are not visible in another until pushed and pulled.',
        '',
        '| Workspace | Folder | Absolute path | GUI |',
        '|---|---|---|---|',
    ];
    for (const row of rows) {
        const id = escapeMarkdownCell(row.id);
        const label = row.isCurrent ? `${id} (this workspace)` : id;
        const relativePath = escapeMarkdownCell(row.relativePath).replace(/`/g, '');
        const absolutePath = escapeMarkdownCell(row.absolutePath).replace(/`/g, '');
        lines.push(`| ${label} | \`${relativePath}\` | \`${absolutePath}\` | ${escapeMarkdownCell(row.guiUrl)} |`);
    }
    return lines.join('\n');
}

/**
 * Renders the "Custom Files" table for `AGENTS.md`, or an empty string when
 * no custom file is flagged for listing. Every user-supplied cell goes
 * through {@link escapeMarkdownCell}; the path is additionally wrapped in a
 * code span.
 */
function renderCustomFilesSection(rows: WorkspaceIndexCustomFileRow[]): string {
    if (rows.length === 0) return '';

    const lines: string[] = [
        '## Custom Files',
        '',
        'Project-specific files managed by paralizer, located relative to this workspace folder. They are not repository source and live only in this workspace folder. They are overwritten on every sync — edit them in the Paralizer GUI, not here.',
        '',
        '| Path | Label | Description |',
        '|---|---|---|',
    ];
    for (const row of rows) {
        const filePath = escapeMarkdownCell(row.path).replace(/`/g, '');
        lines.push(`| \`${filePath}\` | ${escapeMarkdownCell(row.label)} | ${escapeMarkdownCell(row.description)} |`);
    }
    return lines.join('\n');
}

/**
 * Name of a repository's sync folder relative to the workspace root, mirrored
 * from `repository-info.ts`'s `REPOSITORY_INFO_FOLDER_NAME` /
 * `repository-files.ts`'s `REPOSITORY_FILES_FOLDER_NAME`. Not imported from
 * either module — this renderer stays a pure, dependency-free function of its
 * `WorkspaceIndexRepositoryFileRow[]` input, like the rest of this file.
 */
const WORKSPACE_RELATIVE_REPOSITORY_FILES_PATH = '.workspace/files';

/**
 * Renders the "Repository Files" table for `AGENTS.md` (Milestone 2), or an
 * empty string when no repository file is flagged for listing.
 *
 * Built from Paralizer's own data (see `WorkspaceIndexContext.repositoryFiles`)
 * with no filesystem check against the workspace clone, so the intro
 * explicitly notes that a listed file may not be present locally yet if the
 * repository has not been pulled since it was added. Every user-supplied cell
 * goes through {@link escapeMarkdownCell}; the path is additionally wrapped in
 * a code span and rendered workspace-relative (`{repoId}/.workspace/files/{path}`),
 * so it can be followed directly from the workspace root.
 */
function renderRepositoryFilesSection(rows: WorkspaceIndexRepositoryFileRow[]): string {
    if (rows.length === 0) return '';

    const lines: string[] = [
        '## Repository Files',
        '',
        'Per-repository files managed by Paralizer under `<repo>/.workspace/files/` (tool-managed, not repository source), delivered through git alongside each repository ' +
        '(commit & push, then pull in this workspace) — a file listed here may not be present locally yet ' +
        'if the repository has not been pulled since it was added or changed. A file marked executable can ' +
        'be run directly, e.g. `sh <path>`, from the workspace root. Edit them only via `paralizer repo-files` ' +
        'or the Paralizer GUI — never in this folder, they are overwritten on the next sync.',
        '',
        '| Repository | Path | Label | Description |',
        '|---|---|---|---|',
    ];
    for (const row of rows) {
        const repositoryId = escapeMarkdownCell(row.repositoryId);
        const filePath = `${row.repositoryId}/${WORKSPACE_RELATIVE_REPOSITORY_FILES_PATH}/${row.path}`;
        const escapedPath = escapeMarkdownCell(filePath).replace(/`/g, '');
        lines.push(`| ${repositoryId} | \`${escapedPath}\` | ${escapeMarkdownCell(row.label)} | ${escapeMarkdownCell(row.description)} |`);
    }
    return lines.join('\n');
}

/**
 * Renders the generated body of `CLAUDE.md`: a single `@AGENTS.md` pointer
 * line, mirroring this repository's own root `CLAUDE.md`. Keeps the design
 * independent of any particular agent's native `AGENTS.md` support.
 */
export function renderClaudePointer(): string {
    return '@AGENTS.md';
}

// ---------------------------------------------------------------------------
// Marker detection (single implementation — shared by merge, remove, and
// the status probe, per AC-08 / AC-19)
// ---------------------------------------------------------------------------

/**
 * The single implementation of "does this file's content contain the
 * generated-block begin marker" — the predicate every other marker-aware
 * function in this module is built on.
 */
function hasBeginMarker(content: string): boolean {
    return content.includes(GENERATED_BEGIN_MARKER);
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

/**
 * Merges a freshly rendered generated body into an existing file's content,
 * preserving everything outside the generated fence.
 *
 * - When `existing` is `null` (file does not yet exist), returns a new file
 *   consisting of exactly the fenced block.
 * - When `existing` contains no begin marker, it is treated as hand-authored:
 *   the content is returned unchanged and `skipped` is `true`.
 * - Otherwise, the region between the begin and end markers is replaced with
 *   `generatedBody`; text before the begin marker and after the end marker
 *   (if present) is preserved verbatim. When no end marker follows the begin
 *   marker, the fenced replacement extends to the end of the file.
 *
 * @param existing      - Current file content, or `null` if the file does not exist.
 * @param generatedBody - The freshly rendered content to place inside the fence.
 */
export function mergeGeneratedContent(
    existing: string | null,
    generatedBody: string,
): { content: string; skipped: boolean } {
    const fenced = `${GENERATED_BEGIN_MARKER}\n${generatedBody}\n${GENERATED_END_MARKER}`;

    if (existing === null) {
        return { content: `${fenced}\n`, skipped: false };
    }

    if (!hasBeginMarker(existing)) {
        return { content: existing, skipped: true };
    }

    const beginIdx = existing.indexOf(GENERATED_BEGIN_MARKER);
    const endIdx = existing.indexOf(GENERATED_END_MARKER, beginIdx);

    const before = existing.slice(0, beginIdx);
    const after = endIdx === -1 ? '' : existing.slice(endIdx + GENERATED_END_MARKER.length);

    return { content: `${before}${fenced}${after}`, skipped: false };
}

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

/**
 * Resolves the workspace folder for `ctx.projectId` / `ctx.workspaceId` and
 * writes (or merges into) the three generated index files.
 *
 * - **No-op, no `mkdir`, when the workspace folder does not exist.** The
 *   folder's existence is a load-bearing signal elsewhere in the system (an
 *   uninitialised workspace is reported healthy, and the regenerate-file
 *   endpoint rejects it); writing an index file into a folder that does not
 *   exist would fabricate an initialised-looking workspace.
 * - For each of the three target files, runs — in order — the lexical
 *   containment check, the realpath symlink-escape check, and the
 *   directory-shape check, before any read or write. A target that fails any
 *   guard is reported in `skipped` rather than written, and never throws.
 * - A target that exists without the generated begin marker is treated as
 *   hand-authored: left untouched and reported in `skipped` (AC-08).
 *
 * @returns The base names written, and the base names skipped (guard
 *          rejection or hand-authored file), each drawn from
 *          {@link WORKSPACE_INDEX_FILE_NAMES}.
 */
export function writeWorkspaceIndexFiles(ctx: WorkspaceIndexContext): { written: string[]; skipped: string[] } {
    const workspaceFolder = path.join(ctx.projectsFolder, ctx.projectId, ctx.workspaceId);

    if (!fs.existsSync(workspaceFolder)) {
        return { written: [], skipped: [] };
    }

    // Two distinct roots are used by the two guards below, deliberately kept
    // separate rather than unified into one:
    // - `resolvedProjectsFolder` (lexical `path.resolve`, no symlink
    //   resolution) is compared against a target path built the same
    //   (lexical) way, so it catches a `..`-escaping `projectId`/`workspaceId`.
    // - `realProjectsFolder` (realpath) is compared against a realpath'd
    //   target ancestor, so it catches a symlink escape.
    // Comparing a realpath'd target against a lexical-only root (or vice
    // versa) would misfire on any system where the configured root itself
    // sits behind a symlink (e.g. macOS's `/tmp` -> `/private/tmp`), rejecting
    // every legitimate write.
    const resolvedProjectsFolder = path.resolve(ctx.projectsFolder);
    const realProjectsFolder = resolveRootRealPath(ctx.projectsFolder);

    const bodiesByName: Record<string, string> = {
        'README.md': renderWorkspaceReadme(ctx),
        'AGENTS.md': renderWorkspaceAgents(ctx),
        'CLAUDE.md': renderClaudePointer(),
    };

    const written: string[] = [];
    const skipped: string[] = [];

    for (const name of WORKSPACE_INDEX_FILE_NAMES) {
        const targetPath = path.join(workspaceFolder, name);
        const resolvedTarget = path.resolve(targetPath);

        if (!isLexicallyContained(resolvedTarget, resolvedProjectsFolder)) {
            skipped.push(name);
            continue;
        }

        if (escapesRootViaRealpath(resolvedTarget, realProjectsFolder)) {
            skipped.push(name);
            continue;
        }

        if (isDirectoryShaped(resolvedTarget)) {
            skipped.push(name);
            continue;
        }

        let existing: string | null = null;
        if (fs.existsSync(targetPath)) {
            try {
                existing = fs.readFileSync(targetPath, 'utf8');
            } catch {
                // Unreadable existing file — treat conservatively as
                // hand-authored/unmanaged rather than risking clobbering it.
                skipped.push(name);
                continue;
            }
        }

        const { content, skipped: mergeSkipped } = mergeGeneratedContent(existing, bodiesByName[name]);
        if (mergeSkipped) {
            skipped.push(name);
            continue;
        }

        fs.writeFileSync(targetPath, content, 'utf8');
        written.push(name);
    }

    return { written, skipped };
}

// ---------------------------------------------------------------------------
// Remover
// ---------------------------------------------------------------------------

/**
 * Removes the generated index files for a workspace.
 *
 * Only removes a file that contains the generated begin marker; a
 * hand-authored file (no marker) is left in place, mirroring the writer's
 * skip guarantee (AC-08). Tolerates a missing workspace folder or a missing
 * individual file (`ENOENT`) as a silent no-op for that file.
 */
export function removeWorkspaceIndexFiles(projectsFolder: string, projectId: string, workspaceId: string): void {
    const workspaceFolder = path.join(projectsFolder, projectId, workspaceId);

    for (const name of WORKSPACE_INDEX_FILE_NAMES) {
        const targetPath = path.join(workspaceFolder, name);

        let content: string;
        try {
            content = fs.readFileSync(targetPath, 'utf8');
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
            throw err;
        }

        if (!hasBeginMarker(content)) continue;

        try {
            fs.rmSync(targetPath);
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
            throw err;
        }
    }
}

// ---------------------------------------------------------------------------
// Status probe
// ---------------------------------------------------------------------------

/**
 * Read-only status probe for the three generated index files, consumed by
 * `checkWorkspaceHealth()`. Shares {@link hasBeginMarker} — the module's one
 * marker-detection primitive — with {@link mergeGeneratedContent} and
 * {@link removeWorkspaceIndexFiles}, so a file reported here as `unmanaged`
 * is guaranteed to be the same file the writer would report as skipped
 * (AC-08, AC-19).
 *
 * Classifies each file in {@link WORKSPACE_INDEX_FILE_NAMES} as:
 * - **missing** — absent from disk;
 * - **present-managed** — exists and contains the begin marker (listed in
 *   neither returned array);
 * - **present-unmanaged** — exists without the begin marker (hand-authored).
 *
 * Returns both arrays empty when the workspace folder does not exist, so
 * callers need no separate folder-existence branch. Performs no writes and
 * no `mkdir`.
 */
export function checkIndexFileStatus(
    projectsFolder: string,
    projectId: string,
    workspaceId: string,
): { missing: string[]; unmanaged: string[] } {
    const workspaceFolder = path.join(projectsFolder, projectId, workspaceId);

    const missing: string[] = [];
    const unmanaged: string[] = [];

    if (!fs.existsSync(workspaceFolder)) {
        return { missing, unmanaged };
    }

    for (const name of WORKSPACE_INDEX_FILE_NAMES) {
        const targetPath = path.join(workspaceFolder, name);

        if (!fs.existsSync(targetPath)) {
            missing.push(name);
            continue;
        }

        let content: string;
        try {
            content = fs.readFileSync(targetPath, 'utf8');
        } catch {
            // Unreadable — treat conservatively as unmanaged rather than
            // throwing out of a documented side-effect-free status probe.
            unmanaged.push(name);
            continue;
        }

        if (!hasBeginMarker(content)) {
            unmanaged.push(name);
        }
    }

    return { missing, unmanaged };
}

```
###  Path: `/src/orchestration/workspace-orchestrator.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../config/config.types.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { WorkspaceManager } from '../models/workspace/workspace.manager.js';
import type { RepositoryManager } from '../models/repository/repository.manager.js';
import { cloneRepository } from '../git/git-clone.js';
import { stripEmbeddedCredentials } from '../git/git-credentials.js';
import { resolveRemoteAuth } from './remote-auth.js';
import type { WorkspaceArtifactsOrchestrator } from './workspace-artifacts.js';
import { STABLE_WORKSPACE_ID } from '../models/workspace/workspace.types.js';
import { isValidWorkspaceId } from '../utils/slug.js';
import { CLONE_TIMEOUT_MS } from './orchestration.types.js';
import type { OrchestrationResult, OrchestrationRepoResult } from './orchestration.types.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';

/**
 * High-level orchestrator for workspace lifecycle operations.
 * Composes the stateless git and file-system layers with data-model reads/writes.
 *
 * Responsibility split:
 * - WorkspaceManager: business-rule validation and data persistence.
 * - WorkspaceOrchestrator: git cloning, folder management, and VS Code file generation.
 *
 * ## Workspace creation flow
 *
 * The caller is expected to create the workspace data entry (via
 * `WorkspaceManager.create()`) before calling `createWorkspace()`.
 * `createWorkspace()` handles only the filesystem side: creating the folder,
 * cloning repositories, and generating the VS Code .code-workspace file.
 *
 * ## STABLE workspace invariant
 *
 * `deleteWorkspace()` and `renameWorkspace()` both reject the STABLE
 * workspace ID. This mirrors the protection enforced at the data layer by
 * `WorkspaceManager`.
 */
export class WorkspaceOrchestrator {
    constructor(
        private readonly config: AppConfig,
        private readonly projectManager: ProjectManager,
        private readonly workspaceManager: WorkspaceManager,
        private readonly repositoryManager: RepositoryManager,
        private readonly workspaceArtifacts: WorkspaceArtifactsOrchestrator,
        private readonly errorLogManager?: ErrorLogManager,
    ) {}

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private workspaceFolder(projectId: string, workspaceId: string): string {
        return path.join(this.config.projectsFolder, projectId, workspaceId);
    }

    private repoPath(projectId: string, workspaceId: string, repoId: string): string {
        return path.join(this.config.projectsFolder, projectId, workspaceId, repoId);
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Creates the workspace folder on disk, clones all project repositories into
     * it, and generates a VS Code .code-workspace file.
     *
     * Clone failures are captured per-repository in the returned result and do
     * not abort the operation: the workspace folder and .code-workspace file are
     * always created even when some clones fail.
     *
     * The workspace data entry is expected to already exist (created by the
     * caller via `WorkspaceManager.create()` before invoking this method).
     *
     * @throws {Error} If the project does not exist.
     * @remarks If `errorLogManager` is injected and `errorLogManager.append()`
     *   itself throws (e.g. disk full when writing `error-log.json`), that
     *   exception propagates out of the `Promise.all` callback and converts a
     *   per-repository clone failure into a full rejection of this method.
     *   Logging exceptions are **not** swallowed.
     * @remarks **Credential coherence:** When a repository has an explicit
     *   `CredentialId`, `resolveCredential()` performs only an ID lookup and does
     *   **not** cross-validate the credential's configured host against the
     *   repository URL's hostname. The `credential-options` endpoint already
     *   filters available credentials by host, so mismatches are unlikely in
     *   practice — but callers that set `CredentialId` programmatically must
     *   ensure coherence themselves.
     *   See {@link resolveCredential} for the full security note.
     * @remarks **Credential success logging:** After a successful credential-based
     *   clone (`credential !== null`), a `Source: 'credentials'`, `Severity: 'info'`
     *   log entry is written. This allows `checkWorkspaceHealth()` to suppress
     *   stale `credential-missing` badges by inspecting the most recent entry per
     *   repository.
     */
    async createWorkspace(projectId: string, workspaceId: string): Promise<OrchestrationResult> {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `Cannot create workspace: project with ID "${projectId}" does not exist.`
            );
        }

        const wsFolder = this.workspaceFolder(projectId, workspaceId);
        fs.mkdirSync(wsFolder, { recursive: true });

        const resolvedProjectsFolder = path.resolve(this.config.projectsFolder);

        const repoResults: OrchestrationRepoResult[] = await Promise.all(
            project.Repositories.map(async (repoId): Promise<OrchestrationRepoResult> => {
                const repo = this.repositoryManager.getById(repoId);
                if (!repo) {
                    return {
                        repositoryId: repoId,
                        success: false,
                        error: `Repository with ID "${repoId}" does not exist in the repository store.`,
                    };
                }

                const destination = this.repoPath(projectId, workspaceId, repoId);

                // Skip repos that are already cloned on disk (idempotent retry).
                // Check for `.git` rather than just the directory: a failed clone
                // may leave behind an empty or partial directory that is not a
                // usable repository.
                if (fs.existsSync(path.join(destination, '.git'))) {
                    return { repositoryId: repoId, success: true };
                }

                // Remove leftover directory from a previously failed clone so
                // that `git clone` can create it cleanly.
                if (fs.existsSync(destination)) {
                    // Path-traversal guard: ensure the clone destination stays under projectsFolder.
                    const resolvedDest = path.resolve(destination);
                    if (!resolvedDest.startsWith(resolvedProjectsFolder + path.sep)) {
                        throw new Error(
                            `Security check failed: clone path "${resolvedDest}" is not under ` +
                            `projectsFolder "${resolvedProjectsFolder}"`
                        );
                    }
                    fs.rmSync(destination, { recursive: true, force: true });
                }

                const credentials = this.config.gitCredentials ?? [];
                const authResolution = resolveRemoteAuth(repo, credentials);

                // When no credential resolves for an HTTPS URL, report a descriptive
                // error rather than attempting an unauthenticated clone that would
                // likely fail with an unhelpful git error message.
                if (!authResolution.ok) {
                    this.errorLogManager?.append({
                        Severity: 'error',
                        Source: 'credentials',
                        Operation: 'workspace-setup',
                        Context: { ProjectId: projectId, WorkspaceId: workspaceId, RepositoryId: repoId },
                        Message: authResolution.message,
                    });
                    return {
                        repositoryId: repoId,
                        success: false,
                        error: authResolution.message,
                    };
                }

                const { url: cloneUrl, credential } = authResolution;

                const gitResult = await cloneRepository(cloneUrl, destination, {
                    depth: this.config.cloneDepth > 0 ? this.config.cloneDepth : undefined,
                    timeoutMs: CLONE_TIMEOUT_MS,
                });

                if (gitResult.exitCode !== 0) {
                    const errorMessage = stripEmbeddedCredentials(gitResult.stderr) || `git clone exited with code ${gitResult.exitCode}`;
                    this.errorLogManager?.append({
                        Severity: 'error',
                        Source: 'clone',
                        Operation: 'workspace-setup',
                        Context: { ProjectId: projectId, WorkspaceId: workspaceId, RepositoryId: repoId },
                        Message: errorMessage,
                    });
                    return {
                        repositoryId: repoId,
                        success: false,
                        error: errorMessage,
                    };
                }

                // Write a credential success entry so that checkWorkspaceHealth()
                // can suppress stale credential-missing badges for this repository.
                if (credential !== null) {
                    this.errorLogManager?.append({
                        Severity: 'info',
                        Source: 'credentials',
                        Operation: 'workspace-setup',
                        Context: { ProjectId: projectId, WorkspaceId: workspaceId, RepositoryId: repoId },
                        Message: `Repository '${repo.Name}' cloned successfully using credential '${credential.label}'.`,
                    });
                }

                return { repositoryId: repoId, success: true };
            }),
        );

        this.workspaceArtifacts.regenerateWorkspace(projectId, workspaceId);

        return { results: repoResults };
    }

    /**
     * Deletes a workspace: removes the workspace folder on disk, the VS Code
     * .code-workspace file, and the workspace data entry.
     *
     * The workspace folder is silently skipped if it does not exist on disk.
     *
     * As its last step, best-effort refreshes the index files of the remaining
     * workspaces. The REST routes do not use this method; they carry their own
     * refresh.
     *
     * @throws {Error} If attempting to delete the STABLE workspace.
     * @throws {Error} If the computed workspace path is not under `projectsFolder`
     *   (path-traversal guard).
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the workspace data entry does not exist.
     */
    deleteWorkspace(projectId: string, workspaceId: string): void {
        if (workspaceId === STABLE_WORKSPACE_ID) {
            throw new Error(
                `Cannot delete the STABLE workspace: it is the default workspace for ` +
                `project "${projectId}" and cannot be deleted.`
            );
        }

        const wsFolder = this.workspaceFolder(projectId, workspaceId);
        const resolvedWsFolder = path.resolve(wsFolder);
        const resolvedProjectsFolder = path.resolve(this.config.projectsFolder);

        if (!resolvedWsFolder.startsWith(resolvedProjectsFolder + path.sep)) {
            throw new Error(
                `Security check failed: workspace path "${resolvedWsFolder}" is not under ` +
                `projectsFolder "${resolvedProjectsFolder}".`
            );
        }

        if (fs.existsSync(wsFolder)) {
            fs.rmSync(wsFolder, { recursive: true, force: true });
        }

        this.workspaceArtifacts.removeWorkspace(projectId, workspaceId);
        this.workspaceManager.remove(projectId, workspaceId);

        this.refreshSiblingsBestEffort(projectId, workspaceId, 'delete-workspace');
    }

    /**
     * Renames a workspace: renames the folder on disk, replaces the VS Code
     * .code-workspace file (updating both the filename and the folder paths
     * inside it), and updates the workspace data entry.
     *
     * The workspace folder rename is skipped if the folder does not exist on
     * disk (e.g. workspace was created but `createWorkspace()` was never called).
     *
     * As its last step, best-effort refreshes the index files of every
     * workspace. The REST routes do not use this method; they carry their own
     * refresh.
     *
     * @throws {Error} If attempting to rename the STABLE workspace.
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the workspace `oldId` does not exist in the project data.
     * @throws {Error} If `newId` is not a valid workspace ID (2–10 uppercase ASCII letters).
     * @throws {Error} If a workspace with `newId` already exists in the project.
     */
    renameWorkspace(projectId: string, oldId: string, newId: string): void {
        if (oldId === STABLE_WORKSPACE_ID) {
            throw new Error(
                `Cannot rename the STABLE workspace: it is the default workspace for ` +
                `project "${projectId}" and cannot be renamed.`
            );
        }

        // Read project data to obtain repository list and project name.
        // This also acts as a fast-fail check for project existence.
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new Error(
                `Cannot rename workspace: project with ID "${projectId}" does not exist.`
            );
        }

        // Pre-validate workspace existence before any filesystem changes to
        // avoid leaving the filesystem in a partially updated state.
        if (!(oldId in project.Workspaces)) {
            throw new Error(
                `Cannot rename: workspace "${oldId}" does not exist in project "${projectId}".`
            );
        }

        // Pre-validate newId before any I/O to avoid partial-update states.
        // Note: workspaceManager.rename() performs the same checks internally;
        // the duplication here is intentional to fail fast before any filesystem
        // mutation rather than after.
        if (!isValidWorkspaceId(newId)) {
            throw new Error(
                `Invalid workspace ID "${newId}": must be 2–10 uppercase ASCII letters (A–Z) ` +
                `with no digits or special characters.`
            );
        }

        if (newId === oldId) {
            throw new Error(
                `Cannot rename workspace "${oldId}": the new ID must be different from the current ID.`
            );
        }

        if (newId in project.Workspaces) {
            throw new Error(
                `Cannot rename: a workspace with ID "${newId}" already exists in project "${projectId}".`
            );
        }

        // Path-traversal guard.
        const oldWsFolderGuard = this.workspaceFolder(projectId, oldId);
        const resolvedOldWsFolder = path.resolve(oldWsFolderGuard);
        const resolvedProjectsFolder = path.resolve(this.config.projectsFolder);

        if (!resolvedOldWsFolder.startsWith(resolvedProjectsFolder + path.sep)) {
            throw new Error(
                `Security check failed: workspace path "${resolvedOldWsFolder}" is not under ` +
                `projectsFolder "${resolvedProjectsFolder}".`
            );
        }

        // Rename the workspace folder on disk.
        const oldWsFolder = this.workspaceFolder(projectId, oldId);
        const newWsFolder = this.workspaceFolder(projectId, newId);
        if (fs.existsSync(oldWsFolder)) {
            fs.renameSync(oldWsFolder, newWsFolder);
        }

        // Regenerate the full artefact set (`.code-workspace` + index files)
        // under the new workspace ID, then remove the old artefact set. The
        // pre-rename `ProjectWorkspace` entry is passed explicitly because
        // `project.Workspaces[newId]` does not exist until
        // `workspaceManager.rename()` runs below — see
        // `RegenerateWorkspaceOverrides.workspaceMeta`.
        this.workspaceArtifacts.regenerateWorkspace(projectId, newId, {
            workspaceMeta: project.Workspaces[oldId],
        });
        this.workspaceArtifacts.removeWorkspace(projectId, oldId);

        // Update the workspace data entry (also validates newId format/uniqueness).
        this.workspaceManager.rename(projectId, oldId, newId);

        this.refreshSiblingsBestEffort(projectId, newId, 'rename-workspace');
    }

    /**
     * Best-effort index refresh of every workspace of `projectId`, so sibling
     * tables reflect a just-completed rename/delete. Never throws: a thrown
     * error and each `failed` entry are logged as warnings (when an
     * `errorLogManager` is injected).
     */
    private refreshSiblingsBestEffort(projectId: string, workspaceId: string, operation: string): void {
        const warn = (message: string): void => {
            this.errorLogManager?.append({
                Severity: 'warning',
                Source: 'workspace-index',
                Operation: 'refresh-siblings',
                Context: { ProjectId: projectId, WorkspaceId: workspaceId },
                Message: message,
            });
        };
        try {
            const result = this.workspaceArtifacts.refreshProjectIndexes(projectId);
            for (const failure of result.failed) {
                warn(`Failed to refresh sibling workspace "${failure.workspaceId}" after "${operation}": ${failure.error}`);
            }
        } catch (error) {
            warn(`Failed to refresh sibling workspaces of project "${projectId}" after "${operation}": ` +
                `${error instanceof Error ? error.message : String(error)}`);
        }
    }
}

```
---
**File Statistics**
- **Size**: 357.96 KB
- **Lines**: 8308
File: `modules/orchestration/architecture-core.md`
