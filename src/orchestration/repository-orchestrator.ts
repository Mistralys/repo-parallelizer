import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../config/config.types.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { RepositoryManager } from '../models/repository/repository.manager.js';
import { cloneRepository } from '../git/git-clone.js';
import { stripEmbeddedCredentials } from '../git/git-credentials.js';
import { resolveRemoteAccess } from './remote-auth.js';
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
                const authResolution = await resolveRemoteAccess(repo, credentials);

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

                const { url: cloneUrl, env: cloneEnv, credential } = authResolution;

                const gitResult = await cloneRepository(cloneUrl, destination, {
                    depth: this.config.cloneDepth > 0 ? this.config.cloneDepth : undefined,
                    timeoutMs: CLONE_TIMEOUT_MS,
                    env: cloneEnv,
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
