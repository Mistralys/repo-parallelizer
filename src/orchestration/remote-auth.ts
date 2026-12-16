import { resolveCredential, injectCredentialToken } from '../git/git-credentials.js';
import { resolveSshBatchEnv } from '../git/git-ssh.js';
import { parseRemoteUrl } from '../git/remote-url.js';
import type { GitCredentialEntry } from '../config/config.types.js';
import type { Repository } from '../models/repository/repository.types.js';

/**
 * How a git call reaches a remote: the git-ready `url` plus the extra process
 * environment (`env`) the call must run with (e.g. `GIT_SSH_COMMAND`).
 *
 * **SECURITY — do not persist or propagate `url`:** For HTTPS + token
 * credentials `url` embeds the token (see `injectCredentialToken()`). It must
 * be consumed immediately by the git call that needs it (`git clone`,
 * `git remote set-url`) and must never be stored on disk (other than as a
 * clone's `origin`), logged, or returned across an API/HTTP boundary.
 */
export interface GitRemoteAccess {
    url: string;
    env: Record<string, string>;
}

/**
 * Result of {@link resolveRemoteAccess}.
 *
 * - `ok: true`  — the `url` and `env` to use (a {@link GitRemoteAccess}, so the
 *   resolution can be passed to access consumers as-is), plus the resolved
 *   `credential` (`null` when none applies, e.g. an SSH URL without an `ssh`
 *   credential or a public HTTPS host handled elsewhere).
 * - `ok: false` — access cannot be established; `host` and `message` describe
 *   the failure for logging/display. The message never contains a token.
 */
export type RemoteAccessResolution =
    | ({ ok: true; credential: GitCredentialEntry | null } & GitRemoteAccess)
    | { ok: false; host: string; message: string };

/**
 * Resolves how to reach a repository's remote: the git-ready URL (token
 * injected for HTTPS) and the environment for the git call.
 *
 * Behavior:
 * 1. Resolve the credential via {@link resolveCredential} (transport-aware).
 * 2. A `host` or `transport` mismatch for an explicit credential fails with a
 *    message naming both the repository URL side and the credential side.
 * 3. SSH URLs (SCP-style and `ssh://`) never require a credential: the plain
 *    URL is returned with the non-interactive `BatchMode` env from
 *    `resolveSshBatchEnv()` (with `opts.repoPath` the config of that clone is
 *    consulted, otherwise only the global config).
 * 4. An HTTPS URL without a resolvable credential fails with a descriptive
 *    message identifying the required host.
 * 5. An HTTPS URL with a `token` credential gets the token injected; env is empty.
 * 6. Other URLs (`file`, local paths) pass through unchanged with empty env.
 *
 * **Extension point:** a future per-credential SSH key path (Deferred Items #1
 * of the git-host-migration plan) belongs here: this function would add
 * `GIT_SSH_COMMAND -i <key>` to `env` for an `ssh` credential. Callers consume
 * only the returned {@link GitRemoteAccess}, so they need no change.
 *
 * @param repo        The repository whose remote access should be resolved.
 * @param credentials The full array of configured credential entries.
 * @param opts        `repoPath`: an existing clone to read ssh config from.
 */
export async function resolveRemoteAccess(
    repo: Repository,
    credentials: GitCredentialEntry[],
    opts: { repoPath?: string } = {},
): Promise<RemoteAccessResolution> {
    const parsed = parseRemoteUrl(repo.Url);
    const host = parsed?.host ?? '';
    const resolution = resolveCredential(repo.Url, credentials, repo.CredentialId);

    if (resolution !== null && 'mismatch' in resolution) {
        const { credential, reason } = resolution.mismatch;
        const urlSide = `${parsed?.transport === 'ssh' ? 'SSH' : 'HTTPS'} host '${host}'`;
        const credSide = `${credential.kind === 'ssh' ? 'SSH' : 'token (HTTPS)'} credential '${credential.label}' for host '${credential.host}'`;
        const hint = reason === 'transport'
            ? 'A token credential serves HTTPS URLs and an SSH credential serves SSH URLs.'
            : 'The credential must belong to the repository\'s host.';
        return {
            ok: false,
            host,
            message:
                `Repository '${repo.Name}' uses ${urlSide}, which does not match its ${credSide}. ` +
                `${hint} Please select a matching credential in the repository settings.`,
        };
    }

    const credential = resolution === null ? null : resolution.credential;

    if (parsed !== null && parsed.transport === 'ssh') {
        const env = await resolveSshBatchEnv(repo.Url, opts);
        return { ok: true, url: repo.Url, env, credential };
    }

    if (parsed !== null && parsed.transport === 'https') {
        if (credential === null || credential.kind !== 'token') {
            return {
                ok: false,
                host,
                message:
                    `Repository '${repo.Name}' requires a credential for host '${host}'. ` +
                    `Please select a credential in the repository settings.`,
            };
        }
        return {
            ok: true,
            url: injectCredentialToken(repo.Url, credential.token),
            env: {},
            credential,
        };
    }

    return { ok: true, url: repo.Url, env: {}, credential };
}
