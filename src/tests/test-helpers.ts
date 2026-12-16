/**
 * Shared test utilities for all unit test suites in `src/tests/`.
 *
 * Exports:
 *  - `makeTestConfig`        — builds a minimal `AppConfig` rooted at a temp directory.
 *  - `createTempDirTracker`  — creates self-cleaning temp directories for test isolation.
 *  - `setupFakeGit`          — installs a fake `git` binary that records invocations.
 *  - `setupConfigurableFakeGit` — installs a fake `git` with per-subcommand answers
 *                              that also records `GIT_SSH_COMMAND` per invocation.
 */

import * as fs from 'node:fs';
import * as os from 'os';
import * as path from 'node:path';

import { type AppConfig } from '../config/config.types.js';

/**
 * Creates a minimal `AppConfig` suitable for use in unit tests.
 *
 * `storageFolder` and `projectsFolder` are derived from the supplied `base`
 * directory so that each test can work inside its own isolated temp tree.
 * All other fields are set to sensible defaults that match production
 * defaults.  Pass `overrides` to adjust individual fields without having to
 * repeat the full object literal.
 *
 * @param base      - Root temp-directory for this test (e.g. the value
 *                    returned by your `makeTempDir()` call).
 * @param overrides - Optional partial config to merge on top of the defaults.
 * @returns A complete `AppConfig` object.
 */
export function makeTestConfig(base: string, overrides?: Partial<AppConfig>): AppConfig {
    return {
        storageFolder: path.join(base, 'storage'),
        projectsFolder: path.join(base, 'projects'),
        cloneDepth: 50,
        serverPort: 4200,
        gitPollingIntervalSeconds: 30,
        notesCardHeight: 220,
        notesColumns: 2,
        ...overrides,
    };
}

/**
 * Creates a temp-directory tracker that auto-cleans all created directories
 * on process exit. Call the returned function to create a new temp directory.
 *
 * @param prefix - The temp directory name prefix (e.g. `'paralizer-config-test-'`).
 * @returns A `makeTempDir()` function that creates and tracks temp directories.
 */
export function createTempDirTracker(prefix: string): () => string {
    const cleanupPaths: string[] = [];
    process.on('exit', () => {
        for (const p of cleanupPaths) {
            fs.rmSync(p, { recursive: true, force: true });
        }
    });
    return (): string => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
        cleanupPaths.push(dir);
        return dir;
    };
}

/**
 * Creates a fake `git` executable in `dir` that records all invocation
 * arguments to `dir/captured-args.txt` and exits with code 128 (simulating a
 * failed clone).  The real git binary is never called.
 *
 * **Important — successful-clone tests:** This helper is intentionally minimal.
 * The fake `git` script exits with code 128 and does NOT create a `.git`
 * directory in the destination.  Tests that require the clone to be treated as
 * successful (i.e. those that need a `.git` directory so the orchestrator's
 * post-clone success gate passes) must use an inline shell script instead of
 * this helper — one that exits with code 0 and runs `mkdir -p "$2/.git"`.
 * See the credential success log tests in `workspace-orchestrator.test.ts` and
 * `repository-orchestrator.test.ts` for working examples.
 *
 * @returns Path of the file where captured arguments are written.
 */
export function setupFakeGit(dir: string): string {
    const capturedArgsFile = path.join(dir, 'captured-args.txt');
    const fakeGitPath = path.join(dir, 'git');
    fs.writeFileSync(
        fakeGitPath,
        `#!/bin/sh\necho "$@" >> ${capturedArgsFile}\nexit 128\n`,
        { mode: 0o755 },
    );
    return capturedArgsFile;
}

/** Behaviour of one git subcommand in {@link setupConfigurableFakeGit}. */
export interface FakeGitCommand {
    /** Written verbatim to stdout (no newline is appended). */
    stdout?: string;
    /** Written verbatim to stderr (no newline is appended). */
    stderr?: string;
    /** Exit code. Defaults to 0. */
    exitCode?: number;
    /** Sleep this many seconds before answering (simulates a hang). */
    sleepSeconds?: number;
    /**
     * For `clone`: create `.git` under the last argument (the destination)
     * so the orchestrator's post-clone success gate passes.
     */
    createGitDir?: boolean;
}

/** Paths of the files a configurable fake git writes to. */
export interface ConfigurableFakeGit {
    /** Every invocation's arguments, one line each. */
    argsFile: string;
    /** One `<subcommand> GIT_SSH_COMMAND=<value or empty>` line per invocation. */
    envFile: string;
}

/** Quotes a value for safe inclusion in a POSIX shell script. */
function shellQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Creates a fake `git` executable in `dir` whose behaviour is configured per
 * subcommand (the first argument). Unlisted subcommands behave like
 * {@link setupFakeGit}: exit 128 with no output. Listed subcommands exit 0
 * unless `exitCode` says otherwise.
 *
 * Every invocation appends its arguments to `argsFile` and the line
 * `<subcommand> GIT_SSH_COMMAND=<value or empty>` to `envFile`. All fixture
 * text is single-quote escaped into the script, so it never reaches a shell
 * unquoted. The real git binary is never called.
 */
export function setupConfigurableFakeGit(
    dir: string,
    options: { commands?: Record<string, FakeGitCommand> } = {},
): ConfigurableFakeGit {
    const argsFile = path.join(dir, 'captured-args.txt');
    const envFile = path.join(dir, 'captured-env.txt');

    const lines: string[] = [
        '#!/bin/sh',
        `echo "$@" >> ${shellQuote(argsFile)}`,
        `echo "$1 GIT_SSH_COMMAND=\${GIT_SSH_COMMAND-}" >> ${shellQuote(envFile)}`,
        'case "$1" in',
    ];

    for (const [subcommand, cmd] of Object.entries(options.commands ?? {})) {
        lines.push(`  ${shellQuote(subcommand)})`);
        if (cmd.sleepSeconds !== undefined) lines.push(`    sleep ${Number(cmd.sleepSeconds)}`);
        if (cmd.stdout !== undefined) lines.push(`    printf '%s' ${shellQuote(cmd.stdout)}`);
        if (cmd.stderr !== undefined) lines.push(`    printf '%s' ${shellQuote(cmd.stderr)} >&2`);
        if (cmd.createGitDir === true) {
            lines.push('    for last_arg in "$@"; do :; done', '    mkdir -p "$last_arg/.git"');
        }
        lines.push(`    exit ${Math.trunc(cmd.exitCode ?? 0)}`, '    ;;');
    }

    lines.push('  *)', '    exit 128', '    ;;', 'esac', '');

    fs.writeFileSync(path.join(dir, 'git'), lines.join('\n'), { mode: 0o755 });
    return { argsFile, envFile };
}
