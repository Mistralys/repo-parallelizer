import type { AppConfig } from '../config/config.types.js';
import type { GitCredentialEntry } from '../config/config.types.js';
import type { RepositoryManager } from '../models/repository/repository.manager.js';
import type { Repository } from '../models/repository/repository.types.js';
import type { WorkspaceArtifactsOrchestrator } from './workspace-artifacts.js';
import type { RemoteRepointOrchestrator } from './remote-repoint.js';
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import { isSafeStoreRepositoryUrl } from '../models/store/repository-reference.js';
import { parseRemoteUrl } from '../git/remote-url.js';
import type { ParsedRemoteUrl } from '../git/remote-url.js';
import { remoteUrlsMatch } from '../git/git-remote.js';
import { hasEmbeddedCredentials, resolveCredential, stripEmbeddedCredentials } from '../git/git-credentials.js';
import { NotFoundError } from '../errors.js';
import type {
    CredentialSwitchPathRewrite,
    CredentialSwitchPreview,
    CredentialSwitchResult,
    CredentialSwitchRow,
    CredentialSwitchUrlPart,
} from './orchestration.types.js';

/** `Source` of the audit entry written by {@link CredentialSwitchOrchestrator}. */
const AUDIT_SOURCE = 'credential-audit';

/** The SSH user assumed when neither the credential nor the current URL names one. */
const DEFAULT_SSH_USER = 'git';

const trimSlashes = (value: string): string => value.replace(/^\/+/, '').replace(/\/+$/, '');

/** The repository path of a parsed URL without its leading `/` (`org/repo.git`). */
function repoPath(parsed: ParsedRemoteUrl): string {
    return parsed.path.replace(/^\/+/, '');
}

/** Applies a leading-prefix rewrite to a repository path; the path is returned as-is when the prefix does not match. */
function rewritePath(path: string, rewrite?: CredentialSwitchPathRewrite): string {
    if (rewrite === undefined) return path;
    const from = trimSlashes(rewrite.from);
    const to = trimSlashes(rewrite.to);
    if (from === '') return path;
    if (path !== from && !path.startsWith(`${from}/`)) return path;
    const rest = path.slice(from.length).replace(/^\/+/, '');
    return [to, rest].filter((part) => part !== '').join('/');
}

/**
 * Derives the URL a repository must have to be reached through a credential:
 * `https://{host}/{path}` for a token credential, `{user}@{host}:{path}` for an
 * SSH credential without a port (`ssh://{user}@{host}/{path}` for a user other
 * than `git`) and `ssh://{user}@{host}:{port}/{path}` with one.
 * The SSH user is the credential's `sshUser`, else the current URL's user, else `git`.
 * The path is kept (with an optional leading-prefix rewrite).
 *
 * @returns The proposed URL, or `null` when `currentUrl` is not a parseable
 *   https/ssh remote (local paths and `file` remotes have no host to switch).
 */
export function proposeUrlForCredential(
    currentUrl: string,
    credential: GitCredentialEntry,
    pathRewrite?: CredentialSwitchPathRewrite,
): string | null {
    const parsed = parseRemoteUrl(stripEmbeddedCredentials(currentUrl));
    if (parsed === null || parsed.transport === 'file') return null;

    const path = rewritePath(repoPath(parsed), pathRewrite);
    if (credential.kind === 'token') {
        return `https://${credential.host}/${path}`;
    }
    const user = credential.sshUser ?? parsed.user ?? DEFAULT_SSH_USER;
    if (credential.sshPort !== undefined) {
        return `ssh://${user}@${credential.host}:${credential.sshPort}/${path}`;
    }
    if (user !== DEFAULT_SSH_USER) {
        // The store URL allowlist admits only the `git@` SCP form, so a custom user needs the ssh:// form.
        return `ssh://${user}@${credential.host}/${path}`;
    }
    return `${user}@${credential.host}:${path}`;
}

/** The comparable shape of a URL for {@link diffUrlParts}. */
function effectiveParts(parsed: ParsedRemoteUrl): Record<CredentialSwitchUrlPart, string> {
    return {
        transport: parsed.transport,
        user: parsed.transport === 'ssh' ? (parsed.user ?? DEFAULT_SSH_USER) : '',
        host: parsed.host,
        port: parsed.port ?? '',
        path: repoPath(parsed),
    };
}

/** Names exactly the URL parts that differ between two URLs; unparseable input counts as no differences. */
function diffUrlParts(currentUrl: string, proposedUrl: string): CredentialSwitchUrlPart[] {
    const a = parseRemoteUrl(currentUrl);
    const b = parseRemoteUrl(proposedUrl);
    if (a === null || b === null) return [];
    const left = effectiveParts(a);
    const right = effectiveParts(b);
    return (['transport', 'user', 'host', 'port', 'path'] as const).filter((part) => left[part] !== right[part]);
}

/**
 * Plans switching a set of repositories to one credential, without changing
 * anything. Each row is `invalid` (no proposal, or the proposal fails
 * `isSafeStoreRepositoryUrl()`), `unchanged` (URL and pinned credential already
 * match), `conflict` (the proposal duplicates another repository's URL) or `ready`.
 */
export function planCredentialSwitch(
    repositories: ReadonlyArray<Repository>,
    credential: GitCredentialEntry,
    pathRewrite?: CredentialSwitchPathRewrite,
    allRepositories: ReadonlyArray<Repository> = repositories,
): CredentialSwitchPreview {
    const rows: CredentialSwitchRow[] = repositories.map((repo) => {
        const currentUrl = stripEmbeddedCredentials(repo.Url);
        const base = { repositoryId: repo.Id, name: repo.Name, currentUrl };
        const proposedUrl = proposeUrlForCredential(repo.Url, credential, pathRewrite);

        if (proposedUrl === null || !isSafeStoreRepositoryUrl(proposedUrl)) {
            return { ...base, proposedUrl, status: 'invalid', urlChanges: [] };
        }

        const urlChanges = diffUrlParts(currentUrl, proposedUrl);
        if (urlChanges.length === 0 && currentUrl === proposedUrl && repo.CredentialId === credential.id) {
            return { ...base, proposedUrl, status: 'unchanged', urlChanges };
        }

        const duplicate = allRepositories.find((other) => other.Id !== repo.Id && remoteUrlsMatch(other.Url, proposedUrl));
        if (duplicate !== undefined) {
            return { ...base, proposedUrl, status: 'conflict', urlChanges, conflictWith: duplicate.Id };
        }
        return { ...base, proposedUrl, status: 'ready', urlChanges };
    });
    return { credentialId: credential.id, rows };
}

/**
 * Switches a repository to a credential: updates the registered `Url` and
 * `CredentialId` together, then re-points every local clone's `origin`.
 *
 * Validation and the registry update happen first; when either throws, no
 * clone has been touched. A clone failure is reported per clone in the result
 * and never rolls back the registry change.
 */
export class CredentialSwitchOrchestrator {
    constructor(
        private readonly config: AppConfig,
        private readonly repositoryManager: RepositoryManager,
        private readonly workspaceArtifacts: WorkspaceArtifactsOrchestrator,
        private readonly remoteRepoint: RemoteRepointOrchestrator,
        private readonly errorLogManager?: ErrorLogManager,
    ) {}

    /**
     * @param repositoryId The repository to switch.
     * @param target       `credentialId`: an existing credential; `url`: the new
     *                     registered URL (typically from {@link proposeUrlForCredential}).
     *
     * @throws {NotFoundError} Unknown repository or credential.
     * @throws {Error} Unsafe URL, URL that does not fit the credential's host/transport, or a duplicate URL.
     */
    async switchCredential(
        repositoryId: string,
        target: { url: string; credentialId: string },
    ): Promise<CredentialSwitchResult> {
        const existing = this.repositoryManager.getById(repositoryId);
        if (!existing) {
            throw new NotFoundError(`Repository with ID "${repositoryId}" does not exist.`);
        }

        const credentials = this.config.gitCredentials ?? [];
        const credential = credentials.find((c) => c.id === target.credentialId);
        if (!credential) {
            throw new NotFoundError(`Credential "${target.credentialId}" does not exist.`);
        }

        const url = target.url.trim();
        if (hasEmbeddedCredentials(url) || !isSafeStoreRepositoryUrl(url)) {
            throw new Error('The URL must be a plain https://, ssh:// or git@host:path remote without embedded credentials.');
        }

        const resolution = resolveCredential(url, credentials, credential.id);
        if (resolution === null || 'mismatch' in resolution) {
            const reason = resolution !== null && resolution.mismatch.reason === 'transport'
                ? 'a token credential serves HTTPS URLs and an SSH credential serves SSH URLs'
                : `the credential belongs to host "${credential.host}"`;
            throw new Error(`Credential "${credential.id}" does not fit the URL: ${reason}.`);
        }

        // Single mutation: duplicate check, Url and CredentialId change together.
        const repository = this.repositoryManager.updateRemote(repositoryId, { url, credentialId: credential.id });

        this.errorLogManager?.append({
            Severity: 'audit',
            Source: AUDIT_SOURCE,
            Operation: 'switch-credential',
            Context: { RepositoryId: repositoryId },
            Message: `Repository "${repositoryId}" switched to credential "${credential.id}"; ` +
                `URL changed from ${stripEmbeddedCredentials(existing.Url)} to ${stripEmbeddedCredentials(repository.Url)}.`,
        });

        try {
            this.workspaceArtifacts.regenerateForRepository(repositoryId);
        } catch (err) {
            this.errorLogManager?.append({
                Severity: 'warning',
                Source: AUDIT_SOURCE,
                Operation: 'switch-credential-regenerate',
                Context: { RepositoryId: repositoryId },
                Message: `Workspace artefacts for repository "${repositoryId}" could not be regenerated after a credential switch: ` +
                    stripEmbeddedCredentials(err instanceof Error ? err.message : String(err)),
            });
        }

        const { clones, skippedStores } = await this.remoteRepoint.repointRepository(repositoryId);
        return { repository, clones, skippedStores };
    }
}
