/**
 * `paralizer remotes` — non-interactive inspection and migration of repository
 * remotes: list the clones of a repository and their `origin`, re-point them,
 * test a connection, and switch repositories to another credential (which
 * rewrites the registered URL and every local clone).
 *
 * The command calls the same orchestrators as the REST routes in-process
 * ({@link RemoteRepointOrchestrator}, {@link CredentialSwitchOrchestrator}),
 * so it never needs the server. All output leaves through
 * `terminalSafeWriters()`; every URL shown is credential-stripped.
 *
 * The command logic is dependency-injected ({@link RemotesCliDeps}) so it can
 * be tested without a config file, a TTY, git, or the real process streams.
 */
import { createCoreServices } from './store-services.js';
import type { GitCredentialEntry } from '../config/config.types.js';
import type { RepositoryManager } from '../models/repository/repository.manager.js';
import type { Repository } from '../models/repository/repository.types.js';
import type { RemoteRepointOrchestrator } from '../orchestration/remote-repoint.js';
import { planCredentialSwitch, type CredentialSwitchOrchestrator } from '../orchestration/credential-switch.js';
import type {
    CloneRepointResult,
    CredentialSwitchPathRewrite,
    CredentialSwitchRow,
} from '../orchestration/orchestration.types.js';
import { resolveRemoteAccess, type RemoteAccessResolution } from '../orchestration/remote-auth.js';
import { probeRemote, type RemoteProbeResult } from '../git/git-remote.js';
import { isAllowedCloneUrl } from '../git/git-clone.js';
import { hasEmbeddedCredentials, hostsEqual, stripEmbeddedCredentials } from '../git/git-credentials.js';
import { parseRemoteUrl } from '../git/remote-url.js';
import {
    EXIT_OK,
    EXIT_ERROR,
    UsageError,
    parseCommandArgs,
} from './file-command-helpers.js';
import { terminalSafeWriters, type SafeCliWriters } from './terminal-safe-io.js';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Exit codes returned by {@link runRemotesCommand}. */
export { EXIT_OK, EXIT_ERROR };

/** Timeout of the `remotes test` probe (`git ls-remote`); the same as the GUI connection test. */
export const REMOTES_TEST_TIMEOUT_MS = 20_000;

/** Collaborators of the command; replaced by fakes in tests. */
export interface RemotesCliDeps {
    repositoryManager: Pick<RepositoryManager, 'getById' | 'list'>;
    remoteRepoint: Pick<RemoteRepointOrchestrator, 'listClones' | 'repointRepository'>;
    credentialSwitch: Pick<CredentialSwitchOrchestrator, 'switchCredential'>;
    /** The configured git credentials (read when the command runs). */
    getCredentials: () => GitCredentialEntry[];
    /** Resolves how to reach a remote; defaults to the real resolver. */
    resolveAccess: (repo: Repository, credentials: GitCredentialEntry[]) => Promise<RemoteAccessResolution>;
    /** Probes a remote with `git ls-remote`; defaults to the real probe. */
    probe: (url: string, options: { env: Record<string, string>; timeoutMs: number }) => Promise<RemoteProbeResult>;
    /** Writes to standard output (no newline is appended). */
    out: (text: string) => void;
    /** Writes to standard error (no newline is appended). */
    err: (text: string) => void;
    /** Whether standard output is a terminal. */
    stdoutIsTerminal: boolean;
}

/** The deps as handlers see them: `out`/`err` are terminal-safe, plus the JSON channel. */
type SafeDeps = RemotesCliDeps & SafeCliWriters;

/** Help text for the `remotes` command group. */
export const REMOTES_HELP = `Remotes — inspect and migrate repository remotes (for example from GitHub to an \
internal GitLab, or between HTTPS and SSH).

Usage:
  paralizer remotes <subcommand> [arguments] [options]

Subcommands:
  list <repo-id>                  List every local clone of a repository and its origin URL
  repoint <repo-id>               Rewrite the origin of every clone to match the registered URL and credential
  test <repo-id|url>              Probe a repository or URL with 'git ls-remote'
  switch-credential <repo-id>...  Switch repositories to another credential (preview unless --apply)
  help                            Show this help

Options:
  --verify                  (repoint) Also probe the remote afterwards
  --credential <id>         (test, switch-credential) The credential to use
  --all-on-host <host>      (switch-credential) Select every repository whose URL host is <host>
  --path-from <prefix>      (switch-credential) Leading repository-path prefix to replace ...
  --path-to <prefix>        (switch-credential) ... with this prefix (use both or neither)
  --url <repo-id>=<url>     (switch-credential) Use this exact URL for one repository (repeatable)
  --apply                   (switch-credential) Perform the switch; without it only the plan is printed
  --json                    (list) Machine-readable output

Notes:
  - Only the 'origin' URL of a clone changes; working trees and branches are never touched.
  - switch-credential updates the registered URL and credential together, then re-points
    every clone. A clone that fails does not undo the registry change; run 'repoint' again.
  - URLs are always printed without embedded credentials.
  - Exit codes: 0 success, 1 error or any failure (a failed or non-applicable repository, a failed clone, a failed probe).

Examples:
  paralizer remotes list my-repo
  paralizer remotes repoint my-repo --verify
  paralizer remotes test git@gitlab.example.com:team/my-repo.git
  paralizer remotes switch-credential --all-on-host github.com --credential gitlab-ssh --path-from acme --path-to platform
  paralizer remotes switch-credential my-repo --credential gitlab-ssh --apply`;

/**
 * Runs one `remotes` invocation.
 *
 * @param args - Arguments after `remotes` (subcommand first).
 * @returns The process exit code; this function never throws for user errors.
 */
export async function runRemotesCommand(args: string[], rawDeps: RemotesCliDeps): Promise<number> {
    // Every line leaves through these wrapped writers, so store-sourced text
    // can never reach the terminal with a raw control character.
    const deps: SafeDeps = { ...rawDeps, ...terminalSafeWriters(rawDeps, { stdoutIsTerminal: rawDeps.stdoutIsTerminal }) };
    const [subcommand, ...rest] = args;

    if (subcommand === undefined || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
        deps.out(`${REMOTES_HELP}\n`);
        return subcommand === undefined ? EXIT_ERROR : EXIT_OK;
    }

    try {
        switch (subcommand) {
            case 'list':
                return await handleList(rest, deps);
            case 'repoint':
                return await handleRepoint(rest, deps);
            case 'test':
                return await handleTest(rest, deps);
            case 'switch-credential':
                return await handleSwitchCredential(rest, deps);
            default:
                deps.err(`Unknown remotes subcommand "${subcommand}". Run 'paralizer help' for usage.\n`);
                return EXIT_ERROR;
        }
    } catch (err) {
        deps.err(`Error: ${errorMessage(err)}\n`);
        return EXIT_ERROR;
    }
}

/**
 * Builds the real dependencies from the shared core service graph
 * (`createCoreServices()`) and wires the process streams.
 *
 * @throws {Error} If the config cannot be loaded.
 */
export function createDefaultRemotesDeps(): RemotesCliDeps {
    const { config, repositoryManager, remoteRepoint, credentialSwitch } = createCoreServices();
    return {
        repositoryManager,
        remoteRepoint,
        credentialSwitch,
        getCredentials: () => config.gitCredentials ?? [],
        resolveAccess: resolveRemoteAccess,
        probe: probeRemote,
        out: (text) => { process.stdout.write(text); },
        err: (text) => { process.stderr.write(text); },
        stdoutIsTerminal: process.stdout.isTTY === true,
    };
}

// ---------------------------------------------------------------------------
// Subcommand handlers
// ---------------------------------------------------------------------------

const OPTIONS = {
    verify: { type: 'boolean' },
    credential: { type: 'string' },
    'all-on-host': { type: 'string' },
    'path-from': { type: 'string' },
    'path-to': { type: 'string' },
    url: { type: 'string', multiple: true },
    apply: { type: 'boolean' },
    json: { type: 'boolean' },
} as const;

async function handleList(args: string[], deps: SafeDeps): Promise<number> {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    if (positionals.length !== 1) {
        throw new UsageError('Usage: paralizer remotes list <repo-id> [--json]');
    }
    const repoId = positionals[0];
    requireRepository(deps, repoId);

    const result = await deps.remoteRepoint.listClones(repoId);
    if (values.json === true) {
        deps.writeJson(result);
        return EXIT_OK;
    }
    if (result.clones.length === 0) {
        deps.out(`Repository "${repoId}" has no local clones.\n`);
    }
    for (const clone of result.clones) {
        const state = clone.matches ? 'matches' : 'differs';
        deps.out(`${clone.location}: ${clone.currentUrl ?? '(no origin)'} [${state}]\n`);
    }
    reportSkippedStores(deps, result.skippedStores);
    return EXIT_OK;
}

async function handleRepoint(args: string[], deps: SafeDeps): Promise<number> {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    if (positionals.length !== 1) {
        throw new UsageError('Usage: paralizer remotes repoint <repo-id> [--verify]');
    }
    const repoId = positionals[0];
    requireRepository(deps, repoId);

    const result = await deps.remoteRepoint.repointRepository(repoId, { verify: values.verify === true });
    if (result.clones.length === 0) {
        deps.out(`Repository "${repoId}" has no local clones.\n`);
    }
    for (const clone of result.clones) {
        printCloneResult(deps, clone);
    }
    reportSkippedStores(deps, result.skippedStores);

    let failed = result.clones.some((c) => c.outcome === 'failed');
    if (result.probe !== undefined) {
        if (result.probe.ok) {
            deps.out('Probe: the remote is reachable.\n');
        } else {
            failed = true;
            deps.out(`Probe failed: ${probeFailureText(result.probe)}\n`);
        }
    }
    return failed ? EXIT_ERROR : EXIT_OK;
}

async function handleTest(args: string[], deps: SafeDeps): Promise<number> {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    if (positionals.length !== 1) {
        throw new UsageError('Usage: paralizer remotes test <repo-id|url> [--credential <id>]');
    }
    const [subject] = positionals;
    const credentials = deps.getCredentials();
    if (values.credential !== undefined && !credentials.some((c) => c.id === values.credential)) {
        throw new Error(`Credential "${values.credential}" does not exist.`);
    }

    let target: Repository;
    const registered = deps.repositoryManager.getById(subject);
    if (registered) {
        target = { ...registered };
    } else {
        if (!isAllowedCloneUrl(subject) || hasEmbeddedCredentials(subject)) {
            throw new Error(
                `"${subject}" is neither a registered repository nor a plain https://, ssh:// or git@host:path URL without embedded credentials.`,
            );
        }
        target = { Id: 'connection-test', Name: subject, Url: subject };
    }
    if (values.credential !== undefined) target.CredentialId = values.credential;

    const access = await deps.resolveAccess(target, credentials);
    if (!access.ok) {
        deps.out(`Connection failed: ${stripEmbeddedCredentials(access.message)}\n`);
        return EXIT_ERROR;
    }
    const probe = await deps.probe(access.url, { env: access.env, timeoutMs: REMOTES_TEST_TIMEOUT_MS });
    if (probe.ok) {
        deps.out(`Connection successful: ${stripEmbeddedCredentials(target.Url)}\n`);
        return EXIT_OK;
    }
    deps.out(`Connection failed: ${probeFailureText(probe)}\n`);
    return EXIT_ERROR;
}

async function handleSwitchCredential(args: string[], deps: SafeDeps): Promise<number> {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    const usage = 'Usage: paralizer remotes switch-credential <repo-id>...|--all-on-host <host> --credential <id> '
        + '[--path-from <prefix> --path-to <prefix>] [--url <repo-id>=<url>]... [--apply]';

    if (values.credential === undefined) {
        throw new UsageError(`switch-credential requires --credential <id>. ${usage}`);
    }
    const credential = deps.getCredentials().find((c) => c.id === values.credential);
    if (credential === undefined) {
        throw new Error(`Credential "${values.credential}" does not exist.`);
    }
    if ((values['path-from'] === undefined) !== (values['path-to'] === undefined)) {
        throw new UsageError('--path-from and --path-to must be given together.');
    }
    const pathRewrite: CredentialSwitchPathRewrite | undefined = values['path-from'] === undefined
        ? undefined
        : { from: values['path-from'], to: values['path-to'] as string };

    const all = deps.repositoryManager.list();
    let selected: Repository[];
    if (values['all-on-host'] !== undefined) {
        if (positionals.length > 0) {
            throw new UsageError(`Give repository IDs or --all-on-host, not both. ${usage}`);
        }
        const host = values['all-on-host'];
        selected = all.filter((repo) => {
            const parsed = parseRemoteUrl(stripEmbeddedCredentials(repo.Url));
            return parsed !== null && parsed.host !== '' && hostsEqual(parsed.host, host);
        });
        if (selected.length === 0) {
            throw new Error(`No repository has a URL on host "${host}".`);
        }
    } else {
        if (positionals.length === 0) {
            throw new UsageError(usage);
        }
        selected = [...new Set(positionals)].map((id) => requireRepository(deps, id));
    }

    const overrides = parseUrlOverrides(values.url ?? [], selected);
    const rows = buildRows(selected, all, credential, pathRewrite, overrides);
    printPlan(deps, credential.id, rows);

    if (values.apply !== true) {
        deps.out('Preview only; nothing was changed. Re-run with --apply to perform the switch.\n');
        return EXIT_OK;
    }
    return applyPlan(deps, credential.id, rows);
}

// ---------------------------------------------------------------------------
// switch-credential helpers
// ---------------------------------------------------------------------------

/**
 * Parses repeated `--url <repo-id>=<url>` overrides.
 *
 * @throws {UsageError} Malformed entry, or a repository that is not part of the selection.
 */
function parseUrlOverrides(entries: readonly string[], selected: readonly Repository[]): Map<string, string> {
    const overrides = new Map<string, string>();
    for (const entry of entries) {
        const separator = entry.indexOf('=');
        const repoId = separator < 0 ? '' : entry.slice(0, separator);
        const url = separator < 0 ? '' : entry.slice(separator + 1).trim();
        if (repoId === '' || url === '') {
            throw new UsageError(`Invalid --url value "${stripEmbeddedCredentials(entry)}"; expected <repo-id>=<url>.`);
        }
        if (!selected.some((repo) => repo.Id === repoId)) {
            throw new UsageError(`--url names repository "${repoId}", which is not part of the selection.`);
        }
        overrides.set(repoId, url);
    }
    return overrides;
}

/**
 * Plans the switch. A repository with a `--url` override is planned from that
 * URL (so the same safety, duplicate and credential-fit rules apply) while the
 * row keeps reporting the registered URL as `currentUrl`.
 */
function buildRows(
    selected: readonly Repository[],
    all: readonly Repository[],
    credential: GitCredentialEntry,
    pathRewrite: CredentialSwitchPathRewrite | undefined,
    overrides: ReadonlyMap<string, string>,
): CredentialSwitchRow[] {
    const plain = selected.filter((repo) => !overrides.has(repo.Id));
    const planned = new Map<string, CredentialSwitchRow>();
    for (const row of planCredentialSwitch(plain, credential, pathRewrite, all).rows) {
        planned.set(row.repositoryId, row);
    }
    for (const repo of selected) {
        const override = overrides.get(repo.Id);
        if (override === undefined) continue;
        // Overrides are taken verbatim: no path rewrite is applied on top of them.
        const row = planCredentialSwitch([{ ...repo, Url: override }], credential, undefined, all).rows[0];
        const currentUrl = stripEmbeddedCredentials(repo.Url);
        const unchanged = row.status === 'unchanged' && currentUrl === row.proposedUrl;
        planned.set(repo.Id, {
            ...row,
            currentUrl,
            status: row.status === 'unchanged' && !unchanged ? 'ready' : row.status,
        });
    }
    return selected.map((repo) => planned.get(repo.Id) as CredentialSwitchRow);
}

function printPlan(deps: SafeDeps, credentialId: string, rows: readonly CredentialSwitchRow[]): void {
    deps.out(`Credential switch to "${credentialId}":\n`);
    for (const row of rows) {
        const note = row.status === 'conflict' && row.conflictWith !== undefined ? ` (duplicates "${row.conflictWith}")` : '';
        deps.out(`  ${row.repositoryId} [${row.status}${note}]\n`);
        deps.out(`      from: ${row.currentUrl}\n`);
        deps.out(`      to:   ${row.proposedUrl ?? '(no URL can be derived)'}\n`);
    }
}

/**
 * Switches every `ready` row, continuing past failures.
 *
 * @returns {@link EXIT_ERROR} when any repository could not be switched
 *   (`invalid`, `conflict` or an error) or any clone failed.
 */
async function applyPlan(deps: SafeDeps, credentialId: string, rows: readonly CredentialSwitchRow[]): Promise<number> {
    let failed = false;
    for (const row of rows) {
        if (row.status === 'unchanged') {
            deps.out(`${row.repositoryId}: already on credential "${credentialId}"; skipped.\n`);
            continue;
        }
        if (row.status !== 'ready' || row.proposedUrl === null) {
            failed = true;
            deps.out(`${row.repositoryId}: skipped, the switch is ${row.status}.\n`);
            continue;
        }
        try {
            const result = await deps.credentialSwitch.switchCredential(row.repositoryId, {
                url: row.proposedUrl,
                credentialId,
            });
            deps.out(`${row.repositoryId}: switched to ${stripEmbeddedCredentials(result.repository.Url)} (credential "${credentialId}").\n`);
            for (const clone of result.clones) {
                deps.out('  ');
                printCloneResult(deps, clone);
                if (clone.outcome === 'failed') failed = true;
            }
            reportSkippedStores(deps, result.skippedStores);
        } catch (err) {
            failed = true;
            deps.out(`${row.repositoryId}: FAILED, ${stripEmbeddedCredentials(errorMessage(err))}\n`);
        }
    }
    return failed ? EXIT_ERROR : EXIT_OK;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** @throws {Error} The repository does not exist. */
function requireRepository(deps: SafeDeps, repoId: string): Repository {
    const repo = deps.repositoryManager.getById(repoId);
    if (!repo) {
        throw new Error(`Repository "${repoId}" does not exist.`);
    }
    return repo;
}

function printCloneResult(deps: SafeDeps, clone: CloneRepointResult): void {
    switch (clone.outcome) {
        case 'updated':
            deps.out(`${clone.location}: updated ${clone.oldUrl ?? '(no origin)'} -> ${clone.newUrl ?? ''}\n`);
            break;
        case 'unchanged':
            deps.out(`${clone.location}: unchanged ${clone.newUrl ?? ''}\n`);
            break;
        default:
            deps.out(`${clone.location}: FAILED ${clone.error ?? 'unknown error'}\n`);
    }
}

function reportSkippedStores(deps: SafeDeps, skippedStores: readonly string[]): void {
    if (skippedStores.length > 0) {
        deps.out(`Skipped unavailable stores: ${skippedStores.join(', ')}\n`);
    }
}

function probeFailureText(probe: RemoteProbeResult): string {
    const message = stripEmbeddedCredentials(probe.stderr).trim() || 'The remote could not be reached.';
    const hint = probe.failure?.hint ? ` (${probe.failure.hint})` : '';
    return `${message}${hint}`;
}

function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
