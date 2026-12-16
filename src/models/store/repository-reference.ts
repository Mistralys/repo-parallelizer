/**
 * Pure helpers for the repository references embedded in a store project file:
 * building them from local repositories, judging a reference URL as safe to
 * register, and planning how each reference resolves on this machine.
 * No filesystem access.
 */
import { isAllowedCloneUrl } from '../../git/git-clone.js';
import { hasEmbeddedCredentials, stripEmbeddedCredentials } from '../../git/git-credentials.js';
import { remoteUrlsMatch } from '../../git/git-remote.js';
import { parseRemoteUrl } from '../../git/remote-url.js';
import type { RepositoryAliasMap } from './repository-alias.js';
import type { LocalRepositoryLookup } from './store.types.js';

/** A repository reference as stored in a store project file. */
export interface RepositoryReference {
    Id: string;
    Name: string;
    Description?: string;
    Url: string;
}

/** Minimal view of a registered local repository used for planning. */
export interface ResolutionLocalRepository {
    Id: string;
    Url: string;
}

export type ResolutionStatus =
    | 'match'
    | 'aliased'
    | 'create'
    | 'blocked-id-conflict'
    | 'blocked-url-conflict'
    | 'unresolvable';

export type ResolutionAction = 'alias' | 'create-as';

/** A suggested way to resolve a blocked or unresolvable row. */
export interface ResolutionSuggestion {
    action: ResolutionAction;
    localId: string;
}

/** The plan for one reference. */
export interface RepositoryResolutionRow {
    /** Store-side repository ID. */
    storeRepositoryId: string;
    reference: RepositoryReference;
    status: ResolutionStatus;

    /** Local repository the reference resolves to, for `match` and `aliased`. */
    localId?: string;

    /** `aliased` only: the alias target's URL differs from the reference URL. */
    urlDiffers?: boolean;

    /** Actions the user may choose for this row (empty for `match` and `aliased`; a `create` row may be overridden). */
    allowedActions: ResolutionAction[];

    /** Suggested resolutions for blocked rows. */
    suggestions: ResolutionSuggestion[];
}

/**
 * Builds reference records for the given local repository IDs, in order.
 * Credentials are stripped from URLs; `CredentialId`, `InfoSync` and
 * `LastRefreshedAt` are never included. IDs that are not registered are skipped.
 */
export function buildReferences(
    repositoryIds: ReadonlyArray<string>,
    lookup: LocalRepositoryLookup,
): RepositoryReference[] {
    const references: RepositoryReference[] = [];
    for (const id of repositoryIds) {
        const repo = lookup.getById(id);
        if (!repo) continue;
        const reference: RepositoryReference = {
            Id: repo.Id,
            Name: repo.Name,
            Url: stripEmbeddedCredentials(repo.Url),
        };
        if (repo.Description !== undefined) {
            reference.Description = repo.Description;
        }
        references.push(reference);
    }
    return references;
}

/** True when a URL component, raw or percent-decoded, starts with `-` (option injection). */
function startsWithDash(component: string): boolean {
    if (component.startsWith('-')) return true;
    try {
        return decodeURIComponent(component).startsWith('-');
    } catch {
        return true; // Malformed escape: refuse conservatively.
    }
}

const HOST_RE = /^[A-Za-z0-9._\-[\]:]+$/;

/**
 * True when a reference URL taken from a store is safe to register and clone:
 * https, ssh:// or scp-style (`git@host:path`) only. Rejects `file://`,
 * absolute paths, `ext::`-style transports, plain `http`/`git`, hosts and ssh
 * users starting with `-` (option injection), whitespace/control characters and embedded
 * credentials. Built on {@link isAllowedCloneUrl} so the prefix list is not duplicated.
 */
export function isSafeStoreRepositoryUrl(url: string): boolean {
    if (typeof url !== 'string' || url !== url.trim() || url.length === 0) return false;
    // eslint-disable-next-line no-control-regex
    if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
    if (!isAllowedCloneUrl(url)) return false;

    if (url.startsWith('https://') || url.startsWith('ssh://')) {
        if (hasEmbeddedCredentials(url)) return false;
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return false;
        }
        if (parsed.password !== '') return false;
        if (parsed.protocol === 'https:' && parsed.username !== '') return false;
        if (parsed.protocol === 'ssh:' && startsWithDash(parsed.username)) return false;
        return parsed.hostname !== '' && !parsed.hostname.startsWith('-');
    }

    // SCP-style: git@host:path (isAllowedCloneUrl admits the `git@` prefix only).
    const scp = parseRemoteUrl(url);
    if (scp === null || scp.style !== 'scp' || scp.user === undefined) return false;
    return !startsWithDash(scp.user) && !startsWithDash(scp.host) && HOST_RE.test(scp.host);
}

/** Maximum suffix tried when deriving a free local ID. */
const MAX_FREE_ID_SUFFIX = 1000;

function findFreeLocalId(
    storeId: string,
    localIds: ReadonlySet<string>,
    aliases: RepositoryAliasMap,
): string | undefined {
    for (let n = 2; n <= MAX_FREE_ID_SUFFIX; n++) {
        const candidate = `${storeId}-${n}`;
        if (!localIds.has(candidate) && !aliases.hasSource(candidate)) return candidate;
    }
    return undefined;
}

/**
 * Plans how each store reference resolves against this machine's repositories
 * and the store's alias map. One row per reference, in input order.
 *
 * 1. alias exists and its target is registered -> `aliased` (URL difference noted);
 * 2. no URL -> `unresolvable` (alias only);
 * 3. same ID: URL matches -> `match`; differs -> `blocked-id-conflict`
 *    (suggest `create-as` a free `{id}-N`, plus `alias` to a repository that
 *    already has the URL, if any);
 * 4. same URL under another ID -> `blocked-url-conflict` (suggest `alias` to it);
 * 5. unsafe URL -> `unresolvable`; otherwise `create`.
 */
export function planRepositoryResolution(
    references: ReadonlyArray<RepositoryReference>,
    localRepositories: ReadonlyArray<ResolutionLocalRepository>,
    aliases: RepositoryAliasMap,
): RepositoryResolutionRow[] {
    const localById = new Map(localRepositories.map((repo) => [repo.Id, repo]));
    const localIds = new Set(localById.keys());

    return references.map((reference): RepositoryResolutionRow => {
        const row = (
            status: ResolutionStatus,
            extra: Partial<RepositoryResolutionRow> = {},
        ): RepositoryResolutionRow => ({
            storeRepositoryId: reference.Id,
            reference,
            status,
            allowedActions: [],
            suggestions: [],
            ...extra,
        });

        const hasUrl = typeof reference.Url === 'string' && reference.Url.trim() !== '';

        const aliasTarget = aliases.toLocal(reference.Id);
        if (aliasTarget !== undefined) {
            const target = localById.get(aliasTarget);
            if (target) {
                return row('aliased', {
                    localId: target.Id,
                    urlDiffers: hasUrl && !remoteUrlsMatch(reference.Url, target.Url),
                });
            }
            // Dangling alias: the target is gone, so the reference is unresolved again.
        }

        if (!hasUrl) {
            return row('unresolvable', { allowedActions: ['alias'] });
        }

        const urlMatch = localRepositories.find((repo) => remoteUrlsMatch(repo.Url, reference.Url));
        const sameId = localById.get(reference.Id);
        const safe = isSafeStoreRepositoryUrl(reference.Url);

        if (sameId) {
            if (remoteUrlsMatch(sameId.Url, reference.Url)) {
                return row('match', { localId: sameId.Id });
            }
            const suggestions: ResolutionSuggestion[] = [];
            const allowedActions: ResolutionAction[] = ['alias'];
            if (safe) {
                const freeId = findFreeLocalId(reference.Id, localIds, aliases);
                if (freeId !== undefined) {
                    suggestions.push({ action: 'create-as', localId: freeId });
                }
                allowedActions.unshift('create-as');
            }
            if (urlMatch) {
                suggestions.push({ action: 'alias', localId: urlMatch.Id });
            }
            return row('blocked-id-conflict', { allowedActions, suggestions });
        }

        if (urlMatch) {
            return row('blocked-url-conflict', {
                allowedActions: ['alias'],
                suggestions: [{ action: 'alias', localId: urlMatch.Id }],
            });
        }

        if (!safe) {
            return row('unresolvable', { allowedActions: ['alias'] });
        }
        return row('create', { allowedActions: ['create-as', 'alias'] });
    });
}
