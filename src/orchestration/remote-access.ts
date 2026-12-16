import { setRemoteUrl } from '../git/git-remote.js';
import { stripEmbeddedCredentials } from '../git/git-credentials.js';
import type { GitResult } from '../git/git.types.js';
import type { GitRemoteAccess } from './remote-auth.js';

/**
 * Points a clone's `origin` at the URL of a resolved {@link GitRemoteAccess}.
 *
 * The single primitive for "re-authenticate this clone" (info-sync refresh,
 * commit & push, re-pointing after a credential switch). The caller keeps
 * `access.env` and passes it to the git call that follows (`fetchBranch()`,
 * `pushHead()`); `origin` itself needs no env.
 *
 * **SECURITY:** For HTTPS + token access the URL embeds the token and is
 * written to the clone's `.git/config` (see `setRemoteUrl()`). The returned
 * result is credential-stripped: its `stderr` never contains the token, so it
 * is safe to surface.
 *
 * **Extension point:** a future per-credential SSH key path (Deferred Items #1
 * of the git-host-migration plan) is carried by `access.env`, produced by
 * `resolveRemoteAccess()`; this function needs no change for it.
 *
 * @param repoPath Absolute path of the local clone.
 * @param access   The resolved access; only `url` is used here.
 */
export async function applyRemoteAccess(repoPath: string, access: GitRemoteAccess): Promise<GitResult> {
    const result = await setRemoteUrl(repoPath, access.url);
    return { ...result, stderr: stripEmbeddedCredentials(result.stderr) };
}
