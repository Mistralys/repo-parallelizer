import { runGit } from './git-cli.js';
import { isAllowedCloneUrl } from './git-clone.js';
import { stripEmbeddedCredentials } from './git-credentials.js';
import type { GitResult, RunGitOptions } from './git.types.js';
import { parseRemoteUrl } from './remote-url.js';

/**
 * Pattern a branch or ref name must match before being interpolated into a
 * git refspec or passed as a positional ref argument.
 *
 * Deliberately conservative: letters, digits, `.`, `_`, `/`, and `-` only.
 * A leading `-` and any `..` segment are rejected separately (see
 * {@link isValidRefName}) since both are meaningful to git (flag injection
 * and parent-traversal in a ref path, respectively) and are technically
 * matched by the character class above.
 */
const SAFE_REFNAME_PATTERN = /^[A-Za-z0-9._/-]+$/;

/**
 * Validates a branch or ref name against {@link SAFE_REFNAME_PATTERN}, and
 * additionally rejects a leading `-` (flag-injection guard, consistent with
 * `createBranch()`/`switchBranch()` in `git-branch.ts`) and any `..` segment
 * (ref path traversal guard).
 *
 * @param name - The branch or ref name to validate.
 */
function isValidRefName(name: string): boolean {
    if (!name) return false;
    if (name.startsWith('-')) return false;
    if (name.includes('..')) return false;
    return SAFE_REFNAME_PATTERN.test(name);
}

/**
 * Returns a `GitResult` describing a rejected branch/ref argument, in the
 * same shape used by `createBranch()`/`switchBranch()` in `git-branch.ts`.
 *
 * @param label - The argument name being rejected (for the error message).
 * @param value - The rejected value.
 */
function invalidRefResult(label: string, value: string): GitResult {
    return {
        exitCode: 128,
        stdout: '',
        stderr: `fatal: '${value}' is not a valid ${label}`,
    };
}

/**
 * Reads the configured URL for a remote.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param remote   - Remote name. Defaults to `"origin"`.
 * @returns The trimmed remote URL, or `null` when the remote does not exist
 *   or the command otherwise fails.
 */
export async function getRemoteUrl(repoPath: string, remote: string = 'origin'): Promise<string | null> {
    const result = await runGit(['remote', 'get-url', remote], repoPath);
    if (result.exitCode !== 0) return null;
    return result.stdout.trim();
}

/**
 * Sets (or replaces) the URL configured for a remote.
 *
 * **SECURITY:** When `url` embeds a credential token (see
 * `injectCredentialToken()` in `git-credentials.ts`), the token is written to
 * the repository's local git config (`.git/config`) on disk for as long as
 * the URL remains set. Callers that use this to temporarily inject a
 * credential for a single fetch/push must restore the plain URL afterwards
 * (e.g. via a second `setRemoteUrl()` call) rather than leaving the
 * authenticated URL configured indefinitely.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param url      - The URL to configure for the remote.
 * @param remote   - Remote name. Defaults to `"origin"`.
 */
export function setRemoteUrl(repoPath: string, url: string, remote: string = 'origin'): Promise<GitResult> {
    return runGit(['remote', 'set-url', remote, url], repoPath);
}

/**
 * Fetches a single branch from `origin` via an explicit refspec, rather than
 * the default "fetch everything configured" behavior of `fetchRemote()` in
 * `git-branch.ts`.
 *
 * Used together with `setRemoteUrl()`: the caller temporarily points `origin`
 * at an authenticated URL, calls `fetchBranch()`, then restores the plain URL.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param branch   - Branch name to fetch (validated against the safe refname
 *                   pattern; an invalid name resolves with `exitCode: 128`
 *                   rather than being passed to git).
 * @param options  - Optional partial-clone `filter`, `timeoutMs` and extra
 *                   git process `env`.
 */
export function fetchBranch(
    repoPath: string,
    branch: string,
    options: { filter?: 'blob:none'; timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<GitResult> {
    if (!isValidRefName(branch)) {
        return Promise.resolve(invalidRefResult('branch name', branch));
    }

    const args = ['fetch'];
    if (options.filter !== undefined) {
        args.push(`--filter=${options.filter}`);
    }
    args.push('origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`);

    const runOptions: RunGitOptions = {};
    if (options.timeoutMs !== undefined) runOptions.timeoutMs = options.timeoutMs;
    if (options.env !== undefined) runOptions.env = options.env;

    return runGit(args, repoPath, Object.keys(runOptions).length > 0 ? runOptions : undefined);
}

/**
 * Pushes the currently checked-out `HEAD` to the given branch on `origin`.
 *
 * @param repoPath  - Absolute path to the local repository.
 * @param branch    - Destination branch name on `origin` (validated against
 *                    the safe refname pattern).
 * @param options   - Optional `timeoutMs` for the push and extra git process
 *                    `env` (e.g. `GIT_SSH_COMMAND`).
 */
export function pushHead(
    repoPath: string,
    branch: string,
    options: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<GitResult> {
    if (!isValidRefName(branch)) {
        return Promise.resolve(invalidRefResult('branch name', branch));
    }

    const runOptions: RunGitOptions = {};
    if (options.timeoutMs !== undefined) runOptions.timeoutMs = options.timeoutMs;
    if (options.env !== undefined) runOptions.env = options.env;

    return runGit(
        ['push', 'origin', `HEAD:refs/heads/${branch}`],
        repoPath,
        Object.keys(runOptions).length > 0 ? runOptions : undefined,
    );
}

/**
 * Fast-forwards the current branch to the remote-tracking ref for `branch`.
 *
 * Uses `--ff-only` so the merge fails loudly (non-zero exit code) rather than
 * creating a merge commit or silently diverging when the histories have
 * diverged — the caller is expected to treat a non-zero exit code as "a
 * fast-forward merge is not possible" rather than attempting error recovery
 * here.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param branch   - Branch name whose remote-tracking ref
 *                   (`refs/remotes/origin/<branch>`) should be merged in
 *                   (validated against the safe refname pattern).
 */
export function mergeFastForward(repoPath: string, branch: string): Promise<GitResult> {
    if (!isValidRefName(branch)) {
        return Promise.resolve(invalidRefResult('branch name', branch));
    }

    return runGit(['merge', '--ff-only', `refs/remotes/origin/${branch}`], repoPath);
}

/**
 * Counts commits by which `HEAD` is ahead of and behind the remote-tracking
 * ref for `branch`.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param branch   - Branch name whose remote-tracking ref
 *                   (`refs/remotes/origin/<branch>`) `HEAD` is compared
 *                   against (validated against the safe refname pattern).
 * @returns `{ ahead: 0, behind: 0 }` when `branch` fails validation or the
 *   underlying git command fails (e.g. the remote-tracking ref does not
 *   exist yet because nothing has been fetched).
 */
export async function countAheadBehind(
    repoPath: string,
    branch: string,
): Promise<{ ahead: number; behind: number }> {
    if (!isValidRefName(branch)) {
        return { ahead: 0, behind: 0 };
    }

    const result = await runGit(
        ['rev-list', '--left-right', '--count', `HEAD...refs/remotes/origin/${branch}`],
        repoPath,
    );
    if (result.exitCode !== 0) {
        return { ahead: 0, behind: 0 };
    }

    const [aheadStr, behindStr] = result.stdout.trim().split(/\s+/);
    return {
        ahead: parseInt(aheadStr ?? '', 10) || 0,
        behind: parseInt(behindStr ?? '', 10) || 0,
    };
}

/**
 * Lists paths that differ between two refs (commits, branches, or tags).
 *
 * @param repoPath - Absolute path to the local repository.
 * @param fromRef  - The starting ref (validated against the safe refname
 *                   pattern — this also accepts a full commit SHA, which
 *                   matches the same character class).
 * @param toRef    - The ending ref (same validation as `fromRef`).
 * @returns The list of changed paths, or an empty array when either ref
 *   fails validation or the underlying git command fails.
 */
export async function changedPathsBetween(
    repoPath: string,
    fromRef: string,
    toRef: string,
): Promise<string[]> {
    if (!isValidRefName(fromRef) || !isValidRefName(toRef)) {
        return [];
    }

    const result = await runGit(['diff', '--name-only', fromRef, toRef], repoPath);
    if (result.exitCode !== 0) {
        return [];
    }

    return result.stdout.split('\n').filter((line) => line.length > 0);
}

/**
 * Normalises a remote URL for comparison: strips embedded credentials,
 * lowercases the hostname, and drops a trailing `/` and/or `.git` suffix.
 *
 * @param url - The URL to normalise.
 */
function normalizeRemoteUrl(url: string): string {
    const stripped = stripEmbeddedCredentials(url).trim();
    const parsed = parseRemoteUrl(stripped);

    if (parsed === null) {
        // Unrecognised form (e.g. plain http/git or a relative path): compare
        // case-insensitively after dropping a trailing slash and `.git`.
        return trimRepositorySuffix(stripped).toLowerCase();
    }

    // Repository paths can be case-sensitive on some hosts, so only the host
    // (already lowercased by the parser) is case-folded.
    const path = trimRepositorySuffix(parsed.path);
    switch (parsed.style) {
        case 'scp':
            return `${parsed.user !== undefined ? `${parsed.user}@` : ''}${parsed.host}:${path}`;
        case 'path':
            return path.toLowerCase();
        default: {
            if (parsed.transport === 'file') return `file://${path}`;
            const port = parsed.port !== undefined ? `:${parsed.port}` : '';
            return `${parsed.transport}://${parsed.host}${port}${path}`;
        }
    }
}

/** Drops a trailing `.git` and then a trailing `/` (in the order the original comparison did). */
function trimRepositorySuffix(path: string): string {
    let result = path;
    if (result.endsWith('.git')) result = result.slice(0, -4);
    if (result.endsWith('/')) result = result.slice(0, -1);
    return result;
}

/**
 * Compares two remote URLs for equivalence, ignoring embedded credentials,
 * hostname case, and a trailing `/` or `.git` suffix.
 *
 * @param a - First URL to compare.
 * @param b - Second URL to compare.
 */
export function remoteUrlsMatch(a: string, b: string): boolean {
    return normalizeRemoteUrl(a) === normalizeRemoteUrl(b);
}

/** Failure categories reported by {@link classifyRemoteProbeFailure}. */
export type RemoteProbeFailureCategory =
    | 'host-key-unknown'
    | 'host-key-changed'
    | 'permission-denied'
    | 'not-found'
    | 'unreachable'
    | 'timeout'
    | 'other';

/** A classified remote probe failure with a human-readable hint. */
export interface RemoteProbeFailure {
    category: RemoteProbeFailureCategory;
    /** Non-empty, user-facing guidance. */
    hint: string;
}

/** Outcome of {@link probeRemote}. */
export interface RemoteProbeResult {
    /** True when `git ls-remote` exited 0. */
    ok: boolean;
    exitCode: number;
    /** Credential-stripped stderr of the probe (empty on success). */
    stderr: string;
    /** Present only when `ok` is false. */
    failure?: RemoteProbeFailure;
}

/**
 * Maps git/ssh stderr text to a failure category and a hint.
 *
 * Pure function: no I/O. Checks run from most to least specific, because
 * several messages overlap (a changed host key also ends in "Host key
 * verification failed").
 *
 * @param stderr - Standard error output of a failed git/ssh call.
 * @param host   - Optional remote host, used to make the hints concrete
 *                 (`ssh -T git@{host}`). A placeholder is used when omitted.
 */
export function classifyRemoteProbeFailure(stderr: string, host?: string): RemoteProbeFailure {
    const sshHost = host !== undefined && host !== '' ? host : '<host>';
    const text = stderr;

    if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Offending .* key in/i.test(text)) {
        return {
            category: 'host-key-changed',
            hint: `The host key of ${sshHost} has changed. If this is unexpected it may be a security problem; `
                + 'otherwise remove the stale entry from ~/.ssh/known_hosts (ssh-keygen -R <host>) and reconnect.',
        };
    }
    if (/Host key verification failed/i.test(text)) {
        return {
            category: 'host-key-unknown',
            hint: `The host key of ${sshHost} is not trusted yet. Run "ssh -T git@${sshHost}" once in a terminal, `
                + 'verify the fingerprint and accept it, then retry.',
        };
    }
    if (/aborted after \d+ms timeout|timed out/i.test(text)) {
        return {
            category: 'timeout',
            hint: `The connection to ${sshHost} did not answer in time. Check the network or VPN and retry.`,
        };
    }
    if (/Permission denied|Authentication failed|could not read (Username|Password)|Access denied|HTTP Basic: Access denied|The requested URL returned error: 40[13]/i.test(text)) {
        return {
            category: 'permission-denied',
            hint: `Access to ${sshHost} was refused. For SSH, check that your key is loaded and registered with the host `
                + `(test with "ssh -T git@${sshHost}"); for HTTPS, check that the token is valid and has repository access.`,
        };
    }
    if (/Repository not found|does not appear to be a git repository|not found|returned error: 404/i.test(text)) {
        return {
            category: 'not-found',
            hint: 'The repository was not found. Check the URL, and that your account is allowed to see the repository.',
        };
    }
    if (/Could not resolve host|Connection refused|Network is unreachable|No route to host|Could not connect|Failed to connect|Name or service not known/i.test(text)) {
        return {
            category: 'unreachable',
            hint: `${sshHost} could not be reached. Check the hostname, your network or VPN connection, and the port.`,
        };
    }
    return {
        category: 'other',
        hint: 'The remote could not be reached for an unrecognised reason. See the git output for details.',
    };
}

/**
 * Probes a remote by running `git ls-remote --heads -- <url>`.
 *
 * The URL is validated with `isAllowedCloneUrl()` first; a rejected URL
 * resolves as a failure without spawning git. Spawn-level failures (e.g.
 * git missing from PATH) reject, as with `runGit()`.
 *
 * @param url     - Remote URL or local path to probe.
 * @param options - Optional `timeoutMs` and extra git process `env`
 *                  (e.g. `GIT_SSH_COMMAND`).
 */
export async function probeRemote(
    url: string,
    options: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<RemoteProbeResult> {
    if (!isAllowedCloneUrl(url)) {
        return {
            ok: false,
            exitCode: 128,
            stderr: 'fatal: remote URL uses a disallowed transport',
            failure: {
                category: 'other',
                hint: 'The URL scheme is not allowed. Use https://, ssh://, git@host:path or a local path.',
            },
        };
    }

    const runOptions: RunGitOptions = {};
    if (options.timeoutMs !== undefined) runOptions.timeoutMs = options.timeoutMs;
    if (options.env !== undefined) runOptions.env = options.env;

    const result = await runGit(
        ['ls-remote', '--heads', '--', url],
        undefined,
        Object.keys(runOptions).length > 0 ? runOptions : undefined,
    );
    if (result.exitCode === 0) {
        return { ok: true, exitCode: 0, stderr: '' };
    }

    const stderr = stripEmbeddedCredentials(result.stderr.trim());
    const host = parseRemoteUrl(stripEmbeddedCredentials(url).trim())?.host;
    const failure = classifyRemoteProbeFailure(stderr, host);
    return { ok: false, exitCode: result.exitCode, stderr, failure };
}
