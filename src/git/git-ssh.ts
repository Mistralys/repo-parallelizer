/**
 * Non-interactive SSH rule for remote-reaching git calls.
 *
 * Without `BatchMode=yes`, ssh may prompt on `/dev/tty` (passphrase, host-key
 * confirmation) and block a git call until its timeout. This module owns the
 * single rule that prevents it: for an SSH remote, set
 * `GIT_SSH_COMMAND=ssh -o BatchMode=yes` — but never over an ssh command the
 * user already configured, since `GIT_SSH_COMMAND` takes precedence over
 * `core.sshCommand` and would silently replace the user's choice.
 *
 * Every lookup failure yields `{}`: Paralizer never sets an ssh command it
 * could not verify against the user's configuration.
 */

import { runGit } from './git-cli.js';
import { parseRemoteUrl } from './remote-url.js';

/** The ssh command that disables interactive prompts. */
export const SSH_BATCH_MODE_COMMAND = 'ssh -o BatchMode=yes';

const BATCH_ENV: Readonly<Record<string, string>> = { GIT_SSH_COMMAND: SSH_BATCH_MODE_COMMAND };

function batchEnv(): Record<string, string> {
    return { ...BATCH_ENV };
}

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSshUrl(url: string): boolean {
    return parseRemoteUrl(url)?.transport === 'ssh';
}

/**
 * Returns the `BatchMode` env for an SSH `url`, or `{}`.
 *
 * `{}` is returned for non-SSH URLs, when `process.env.GIT_SSH_COMMAND` is
 * set, when an effective `core.sshCommand` exists, and when the config lookup
 * fails with anything other than git's "not set" exit code (1).
 *
 * @param url  - The remote URL the git call will reach.
 * @param opts - `repoPath`: read `core.sshCommand` across all scopes inside
 *               this repository; without it only the `--global` scope is read
 *               (e.g. before a clone, when no repository exists yet).
 */
export async function resolveSshBatchEnv(
    url: string,
    opts: { repoPath?: string } = {},
): Promise<Record<string, string>> {
    if (!isSshUrl(url)) return {};
    if (process.env.GIT_SSH_COMMAND !== undefined) return {};

    const args = opts.repoPath !== undefined
        ? ['config', '--get', 'core.sshCommand']
        : ['config', '--global', '--get', 'core.sshCommand'];

    try {
        const result = await runGit(args, opts.repoPath);
        // Exit 1 with no output is git's "not set"; an empty value counts as unset too.
        const unset = (result.exitCode === 1 || result.exitCode === 0) && result.stdout.trim() === '';
        return unset ? batchEnv() : {};
    } catch {
        return {};
    }
}

/**
 * Same rule as {@link resolveSshBatchEnv} for an existing clone, using a
 * single `git config --get-regexp` call that reads both `remote.<remote>.url`
 * and `core.sshcommand`.
 *
 * Returns `{}` for a non-repository, a missing remote, a non-SSH URL, a set
 * ssh command, or any lookup failure.
 */
export async function resolveRepoSshBatchEnv(
    repoPath: string,
    remote: string,
): Promise<Record<string, string>> {
    if (process.env.GIT_SSH_COMMAND !== undefined) return {};

    const pattern = `^(remote\\.${escapeRegex(remote)}\\.url|core\\.sshcommand)$`;
    try {
        const result = await runGit(['config', '--get-regexp', pattern], repoPath);
        if (result.exitCode !== 0) return {};

        const urlKey = `remote.${remote}.url`;
        let url: string | undefined;
        for (const line of result.stdout.split('\n')) {
            const sep = line.indexOf(' ');
            const key = sep === -1 ? line.trim() : line.slice(0, sep);
            const value = sep === -1 ? '' : line.slice(sep + 1).trim();
            if (key === 'core.sshcommand' && value !== '') return {};
            if (key === urlKey) url = value;
        }

        return url !== undefined && isSshUrl(url) ? batchEnv() : {};
    } catch {
        return {};
    }
}
