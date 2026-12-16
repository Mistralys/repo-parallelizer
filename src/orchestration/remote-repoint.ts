import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../config/config.types.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { RepositoryManager } from '../models/repository/repository.manager.js';
import type { Repository } from '../models/repository/repository.types.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import { getRemoteUrl, probeRemote, remoteUrlsMatch } from '../git/git-remote.js';
import { stripEmbeddedCredentials } from '../git/git-credentials.js';
import { NotFoundError, StoreUnavailableError } from '../errors.js';
import { resolveRemoteAccess } from './remote-auth.js';
import type { GitRemoteAccess } from './remote-auth.js';
import { applyRemoteAccess } from './remote-access.js';
import { resolveMainFolderPath } from './repository-main-folder.js';
import { RemoteOperationError } from './repository-info-sync.js';
import type { RepositoryInfoSyncOrchestrator } from './repository-info-sync.js';
import { REPOINT_PROBE_TIMEOUT_MS } from './orchestration.types.js';
import type {
    CloneRemoteState,
    CloneRepointResult,
    CloneTarget,
    RepointResult,
} from './orchestration.types.js';

/** `Source` of every audit/error entry written by {@link RemoteRepointOrchestrator}. */
const AUDIT_SOURCE = 'remote-migration';

/** The location label of the managed main folder. */
const MAIN_FOLDER_LOCATION = 'main folder';

interface CloneEntry {
    target: CloneTarget;
    location: string;
    /** Absolute path; only used internally, never exposed. */
    path: string;
}

/**
 * Rewrites the `origin` of every local clone of a repository so it matches
 * the repository's resolved remote access (token URL for HTTPS, plain URL for
 * SSH). Used after a credential switch or a URL change.
 *
 * Only `remote.origin.url` changes: working trees, branches and stashes are
 * never touched, and no network access is needed (unless `verify` is set).
 *
 * Clones are addressed by ID ({@link CloneTarget}), never by path. Each
 * updated clone gets one `audit` entry and each failed clone one `error`
 * entry (source `remote-migration`), both credential-stripped; unchanged
 * clones are not logged.
 */
export class RemoteRepointOrchestrator {
    constructor(
        private readonly config: AppConfig,
        private readonly projectManager: ProjectManager,
        private readonly repositoryManager: RepositoryManager,
        private readonly repositoryInfoSync: RepositoryInfoSyncOrchestrator,
        private readonly errorLogManager?: ErrorLogManager,
    ) {}

    private getRepoOrThrow(repositoryId: string): Repository {
        const repo = this.repositoryManager.getById(repositoryId);
        if (!repo) {
            throw new NotFoundError(`Repository with ID "${repositoryId}" does not exist.`);
        }
        return repo;
    }

    /** Enumerates the clones of a repository (existing `.git` only) plus unavailable store IDs. */
    private enumerate(repo: Repository): { entries: CloneEntry[]; skippedStores: string[] } {
        const entries: CloneEntry[] = [];
        const skipped = new Set(this.projectManager.listUnavailableStores().map((s) => s.storeId));

        for (const indexEntry of this.projectManager.list()) {
            let project;
            try {
                project = this.projectManager.getById(indexEntry.Id);
            } catch (error) {
                if (error instanceof StoreUnavailableError) continue; // store went away mid-run
                throw error;
            }
            if (!project || !project.Repositories.includes(repo.Id)) continue;

            for (const workspaceId of Object.keys(project.Workspaces)) {
                const clonePath = path.join(this.config.projectsFolder, project.Id, workspaceId, repo.Id);
                if (!fs.existsSync(path.join(clonePath, '.git'))) continue;
                entries.push({
                    target: { kind: 'workspace', projectId: project.Id, workspaceId },
                    location: `${project.Id}/${workspaceId}`,
                    path: clonePath,
                });
            }
        }

        if (repo.InfoSync?.Enabled) {
            const mainPath = resolveMainFolderPath(this.config, repo.Id);
            if (fs.existsSync(path.join(mainPath, '.git'))) {
                entries.push({ target: { kind: 'main' }, location: MAIN_FOLDER_LOCATION, path: mainPath });
            }
        }

        return { entries, skippedStores: [...skipped] };
    }

    private findEntry(entries: CloneEntry[], target: CloneTarget): CloneEntry | undefined {
        return entries.find((e) =>
            e.target.kind === target.kind &&
            (target.kind === 'main' ||
                (e.target.kind === 'workspace' &&
                    e.target.projectId === target.projectId &&
                    e.target.workspaceId === target.workspaceId)));
    }

    private async applyToEntry(repo: Repository, entry: CloneEntry, access: GitRemoteAccess): Promise<CloneRepointResult> {
        const newUrl = stripEmbeddedCredentials(access.url);
        const context = {
            RepositoryId: repo.Id,
            ...(entry.target.kind === 'workspace'
                ? { ProjectId: entry.target.projectId, WorkspaceId: entry.target.workspaceId }
                : {}),
        };
        let oldUrl: string | null = null;
        try {
            const rawCurrent = await getRemoteUrl(entry.path);
            oldUrl = rawCurrent === null ? null : stripEmbeddedCredentials(rawCurrent);

            // Compare the raw URLs: a changed token alone must still rewrite.
            if (rawCurrent === access.url) {
                return { target: entry.target, location: entry.location, outcome: 'unchanged', oldUrl, newUrl: oldUrl };
            }

            if (entry.target.kind === 'main') {
                await this.repositoryInfoSync.repointMainFolder(repo.Id, access);
            } else {
                const result = await applyRemoteAccess(entry.path, access);
                if (result.exitCode !== 0) {
                    throw new RemoteOperationError(result.stderr.trim() || 'git remote set-url failed.');
                }
            }
        } catch (error) {
            const message = stripEmbeddedCredentials(error instanceof Error ? error.message : String(error));
            this.errorLogManager?.append({
                Severity: 'error',
                Source: AUDIT_SOURCE,
                Operation: 'repoint-clone',
                Context: context,
                Message: `Failed to re-point "${entry.location}" of repository "${repo.Id}": ${message}`,
            });
            return { target: entry.target, location: entry.location, outcome: 'failed', oldUrl, newUrl, error: message };
        }

        this.errorLogManager?.append({
            Severity: 'audit',
            Source: AUDIT_SOURCE,
            Operation: 'repoint-clone',
            Context: context,
            Message: `Re-pointed "${entry.location}" of repository "${repo.Id}" from ` +
                `${oldUrl ?? '(no origin)'} to ${newUrl}.`,
        });
        return { target: entry.target, location: entry.location, outcome: 'updated', oldUrl, newUrl };
    }

    private async resolveAccess(repo: Repository): Promise<GitRemoteAccess> {
        const resolution = await resolveRemoteAccess(repo, this.config.gitCredentials ?? []);
        if (!resolution.ok) {
            throw new RemoteOperationError(resolution.message);
        }
        return resolution;
    }

    /**
     * Lists every clone of the repository (workspace clones of all projects
     * referencing it, plus the managed main folder when info sync is enabled)
     * with its credential-stripped `origin` and whether that matches the
     * registered URL.
     *
     * @throws {NotFoundError} If no repository with this ID exists.
     */
    async listClones(repositoryId: string): Promise<{ clones: CloneRemoteState[]; skippedStores: string[] }> {
        const repo = this.getRepoOrThrow(repositoryId);
        const { entries, skippedStores } = this.enumerate(repo);
        const clones: CloneRemoteState[] = [];
        for (const entry of entries) {
            const raw = await getRemoteUrl(entry.path);
            clones.push({
                target: entry.target,
                location: entry.location,
                currentUrl: raw === null ? null : stripEmbeddedCredentials(raw),
                matches: raw !== null && remoteUrlsMatch(raw, repo.Url),
            });
        }
        return { clones, skippedStores };
    }

    /**
     * Re-points a single clone.
     *
     * @throws {NotFoundError} Unknown repository, or `target` is not one of the clones {@link listClones} reports.
     * @throws {RemoteOperationError} Access cannot be resolved (no usable credential).
     */
    async repointClone(repositoryId: string, target: CloneTarget): Promise<CloneRepointResult> {
        const repo = this.getRepoOrThrow(repositoryId);
        const entry = this.findEntry(this.enumerate(repo).entries, target);
        if (!entry) {
            throw new NotFoundError(`Repository "${repositoryId}" has no such clone to re-point.`);
        }
        const access = await this.resolveAccess(repo);
        return this.applyToEntry(repo, entry, access);
    }

    /**
     * Re-points every clone of the repository, continuing past failures.
     * With `verify`, probes the remote afterwards (`git ls-remote`).
     *
     * @throws {NotFoundError} If no repository with this ID exists.
     * @throws {RemoteOperationError} Access cannot be resolved (no usable credential).
     */
    async repointRepository(repositoryId: string, options: { verify?: boolean } = {}): Promise<RepointResult> {
        const repo = this.getRepoOrThrow(repositoryId);
        const access = await this.resolveAccess(repo);
        const { entries, skippedStores } = this.enumerate(repo);

        const clones: CloneRepointResult[] = [];
        for (const entry of entries) {
            clones.push(await this.applyToEntry(repo, entry, access));
        }

        const result: RepointResult = { clones, skippedStores };
        if (options.verify) {
            result.probe = await probeRemote(access.url, { env: access.env, timeoutMs: REPOINT_PROBE_TIMEOUT_MS });
        }
        return result;
    }
}
