# Git - Architecture
_SOURCE: Git types and CLI wrapper functions_
# Git types and CLI wrapper functions
```
// Structure of documents
└── src/
    └── git/
        └── git-branch.ts
        └── git-cli.ts
        └── git-clone.ts
        └── git-commit.ts
        └── git-credentials.ts
        └── git-remote.ts
        └── git-status.ts
        └── git.types.ts

```
###  Path: `/src/git/git-branch.ts`

```ts
import { runGit, runGitOrThrow } from './git-cli.js';
import type { BranchInfo, GitResult } from './git.types.js';

/**
 * Lists all branches in a repository, including remote-tracking branches.
 *
 * Remote-tracking branches (e.g. origin/main) have `isRemote: true`.
 * The branch that is currently checked out has `isCurrent: true`.
 * Symbolic remote HEAD pointers (e.g. origin/HEAD) are excluded.
 *
 * @param repoPath - Absolute path to the local repository.
 */
export async function listBranches(repoPath: string): Promise<BranchInfo[]> {
    // Output columns: full refname, HEAD marker, short name, upstream short name
    const format = '%(refname)\t%(HEAD)\t%(refname:short)\t%(upstream:short)';
    const output = await runGitOrThrow(['branch', '-a', `--format=${format}`], repoPath);

    if (!output) return [];

    return output
        .split('\n')
        .filter(Boolean)
        .map((line) => {
            const [refname, head, shortName, upstream] = line.split('\t');
            return { refname, head, shortName, upstream };
        })
        .filter(({ shortName }) => {
            // Exclude origin/HEAD → origin/main symbolic pointers
            return !shortName.endsWith('/HEAD');
        })
        .map(({ refname, head, shortName, upstream }) => {
            const isRemote = refname.startsWith('refs/remotes/');
            const info: BranchInfo = {
                name: shortName,
                isCurrent: head === '*',
                isRemote,
            };
            if (upstream) info.upstream = upstream;
            return info;
        });
}

/**
 * Returns the name of the currently checked-out branch, or `null` when the
 * repository is in detached HEAD state.
 *
 * @param repoPath - Absolute path to the local repository.
 */
export async function getCurrentBranch(repoPath: string): Promise<string | null> {
    const result = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoPath);
    if (result.exitCode !== 0) return null;
    const branch = result.stdout.trim();
    // git outputs "HEAD" when in detached HEAD state
    return branch === 'HEAD' ? null : branch;
}

/**
 * Returns the name of the repository's default branch (typically "main" or
 * "master").
 *
 * Resolution order:
 * 1. Read the remote HEAD symbolic ref (`refs/remotes/origin/HEAD`).
 * 2. Check whether a local or remote branch named "main" exists.
 * 3. Check whether a local or remote branch named "master" exists.
 * 4. Fall back to "main".
 *
 * @param repoPath - Absolute path to the local repository.
 */
export async function getDefaultBranch(repoPath: string): Promise<string> {
    // Attempt 1: remote HEAD symref (most reliable when remote is configured)
    const symrefResult = await runGit(
        ['symbolic-ref', 'refs/remotes/origin/HEAD', '--short'],
        repoPath,
    );
    if (symrefResult.exitCode === 0) {
        const ref = symrefResult.stdout.trim(); // e.g. "origin/main"
        const slash = ref.indexOf('/');
        if (slash !== -1) return ref.slice(slash + 1);
    }

    // Attempt 2: does "main" exist locally or as a remote-tracking branch?
    const mainLocal = await runGit(['rev-parse', '--verify', 'refs/heads/main'], repoPath);
    if (mainLocal.exitCode === 0) return 'main';

    const mainRemote = await runGit(
        ['rev-parse', '--verify', 'refs/remotes/origin/main'],
        repoPath,
    );
    if (mainRemote.exitCode === 0) return 'main';

    // Attempt 3: does "master" exist?
    const masterLocal = await runGit(['rev-parse', '--verify', 'refs/heads/master'], repoPath);
    if (masterLocal.exitCode === 0) return 'master';

    const masterRemote = await runGit(
        ['rev-parse', '--verify', 'refs/remotes/origin/master'],
        repoPath,
    );
    if (masterRemote.exitCode === 0) return 'master';

    // Last resort
    return 'main';
}

/**
 * Creates a new branch and immediately checks it out.
 *
 * The promise resolves with a `GitResult`; the caller may inspect `exitCode`
 * and `stderr` for conflict or validation errors.
 *
 * @param repoPath   - Absolute path to the local repository.
 * @param branchName - Name of the new branch to create.
 */
export function createBranch(repoPath: string, branchName: string): Promise<GitResult> {
    if (branchName.startsWith('-')) {
        return Promise.resolve({
            exitCode: 128,
            stdout: '',
            stderr: `fatal: '${branchName}' is not a valid branch name`,
        });
    }
    return runGit(['switch', '-c', branchName], repoPath);
}

/**
 * Switches to an existing branch.
 *
 * The promise resolves rather than throws for non-zero exit codes, allowing
 * the caller to inspect `exitCode` and `stderr` (e.g. for conflict detection).
 *
 * @param repoPath   - Absolute path to the local repository.
 * @param branchName - Name of the branch to switch to.
 */
export function switchBranch(repoPath: string, branchName: string): Promise<GitResult> {
    if (branchName.startsWith('-')) {
        return Promise.resolve({
            exitCode: 128,
            stdout: '',
            stderr: `fatal: '${branchName}' is not a valid branch name`,
        });
    }
    return runGit(['switch', branchName], repoPath);
}

/**
 * Checks whether a branch exists in the repository.
 *
 * When `remote` is provided, checks the remote-tracking ref
 * (`refs/remotes/<remote>/<branchName>`). When omitted, checks the local ref
 * (`refs/heads/<branchName>`).
 *
 * @param repoPath   - Absolute path to the local repository.
 * @param branchName - Branch name to look up (without the remote prefix).
 * @param remote     - Optional remote name (e.g. "origin"). Omit for local-only check.
 *
 * @remarks
 * Neither `branchName` nor `remote` is validated against a safe refname pattern.
 * A path-traversal value (e.g. `branchName = '../config'`) causes the constructed
 * ref (`refs/remotes/origin/../config`) to resolve to an unintended ref, which may
 * produce a false-positive `true` result. Validate both parameters before passing
 * untrusted input. A future cleanup WP will add the same `'-'` prefix guard that
 * is already present on `createBranch()` and `switchBranch()`.
 */
export async function branchExists(
    repoPath: string,
    branchName: string,
    remote?: string,
): Promise<boolean> {
    // Guard against flag-injection: a branch name starting with '-' can never
    // be a valid ref and would be misinterpreted as a flag by git.
    if (branchName.startsWith('-')) return false;
    const ref = remote
        ? `refs/remotes/${remote}/${branchName}`
        : `refs/heads/${branchName}`;
    const result = await runGit(['rev-parse', '--verify', ref], repoPath);
    return result.exitCode === 0;
}

/**
 * Fetches updates from a remote.
 *
 * When `remote` is omitted, git fetches all configured remotes. The promise
 * resolves for all normal outcomes including non-zero exit codes; the caller
 * inspects `GitResult.exitCode`.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param remote   - Optional remote name (e.g. "origin").
 */
export function fetchRemote(repoPath: string, remote?: string, timeoutMs?: number): Promise<GitResult> {
    // The remote argument is either a trusted name (e.g. "origin") supplied by
    // internal callers or omitted entirely — it is intentionally not validated
    // against a denylist because all currently known callers pass a literal
    // constant.  Wild-card or user-supplied remotes should be validated before
    // reaching this function.
    const args = remote ? ['fetch', remote] : ['fetch'];
    return runGit(args, repoPath, timeoutMs !== undefined ? { timeoutMs } : undefined);
}

```
###  Path: `/src/git/git-cli.ts`

```ts
import { spawn } from 'node:child_process';
import type { GitResult, RunGitOptions } from './git.types.js';
import { stripEmbeddedCredentials } from './git-credentials.js';

/**
 * Spawns a git sub-process and collects its output.
 *
 * The process is always spawned with `shell: false` to prevent shell
 * injection — arguments must be provided as a pre-split array, never
 * as a single concatenated string.
 *
 * The promise **resolves** for all normal outcomes including non-zero exit
 * codes; the caller inspects `GitResult.exitCode` and decides whether to
 * treat the result as an error.
 *
 * The promise **rejects** only for spawn-level failures such as ENOENT
 * (git binary not found on PATH).
 *
 * When `options.timeoutMs` is set, an `AbortController` is used to kill the
 * process after the specified duration; in that case the promise resolves
 * with `exitCode: -1` and a descriptive stderr message rather than hanging.
 *
 * When `options.maxBufferBytes` is set (default 10 MB), the process is killed
 * and the promise resolves with `exitCode: -1` if the combined stdout + stderr
 * size exceeds the limit.  The partial output captured before the limit is
 * returned in `stdout`.
 *
 * @param args    - Git arguments, e.g. `['clone', '--depth', '1', url, dest]`.
 * @param cwd     - Working directory for the spawned process. Defaults to the
 *                  calling process's current working directory when omitted.
 * @param options - Optional timeout and buffer-limit controls.
 */
export function runGit(args: string[], cwd?: string, options?: RunGitOptions): Promise<GitResult> {
    return new Promise((resolve, reject) => {
        const maxBufferBytes = options?.maxBufferBytes ?? 10 * 1024 * 1024; // 10 MB default

        // Set up AbortController for optional timeout.
        const controller = options?.timeoutMs !== undefined ? new AbortController() : undefined;

        // Disable all credential helpers and interactive auth prompts so that git
        // fails fast (exit 128) on unauthenticated remotes instead of hanging.
        //   GIT_TERMINAL_PROMPT=0  — suppresses TTY-based git prompts.
        //   GIT_ASKPASS=echo       — replaces any credential helper (e.g. osxkeychain
        //                            on macOS, libsecret on Linux, DPAPI on Windows)
        //                            with a no-op binary that immediately returns empty
        //                            credentials.  Together these two vars provide
        //                            defence-in-depth.  Do NOT remove GIT_ASKPASS or
        //                            replace 'echo' — it is the primary guard against
        //                            osxkeychain hanging on 401 HTTP responses.
        const proc = spawn('git', args, {
            shell: false,
            cwd,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' },
            ...(controller ? { signal: controller.signal } : {}),
        });

        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let totalBytes = 0;
        let bufferLimitExceeded = false;
        let aborted = false;
        let settled = false;

        // Arm the timeout.
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        if (controller !== undefined && options?.timeoutMs !== undefined) {
            const timeoutMs = options.timeoutMs;
            timeoutHandle = setTimeout(() => {
                aborted = true;
                controller.abort();
            }, timeoutMs);
        }

        /** Resolves the promise exactly once and clears any pending timeout. */
        function settle(result: GitResult): void {
            if (settled) return;
            settled = true;
            if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
            resolve(result);
        }

        proc.stdout.on('data', (chunk: Buffer) => {
            if (bufferLimitExceeded) return;
            totalBytes += chunk.length;
            if (totalBytes > maxBufferBytes) {
                bufferLimitExceeded = true;
                proc.kill();
                return;
            }
            stdoutChunks.push(chunk);
        });

        proc.stderr.on('data', (chunk: Buffer) => {
            if (bufferLimitExceeded) return;
            totalBytes += chunk.length;
            if (totalBytes > maxBufferBytes) {
                bufferLimitExceeded = true;
                proc.kill();
                return;
            }
            stderrChunks.push(chunk);
        });

        proc.on('error', (err: NodeJS.ErrnoException) => {
            // AbortError is emitted when the AbortController fires — the 'close'
            // event will follow and settle the promise with exitCode -1.
            if (err.name === 'AbortError') return;
            if (settled) return;
            settled = true;
            if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
            reject(err);
        });

        proc.on('close', (code: number | null) => {
            if (aborted) {
                settle({
                    exitCode: -1,
                    stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                    stderr: `git process was aborted after ${options!.timeoutMs}ms timeout`,
                });
                return;
            }
            if (bufferLimitExceeded) {
                settle({
                    exitCode: -1,
                    stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                    stderr: `git output exceeded buffer limit of ${maxBufferBytes} bytes; process terminated`,
                });
                return;
            }
            settle({
                exitCode: code ?? 1,
                stdout: Buffer.concat(stdoutChunks).toString('utf8'),
                stderr: Buffer.concat(stderrChunks).toString('utf8'),
            });
        });
    });
}

/**
 * Runs a git command and returns trimmed stdout on success.
 *
 * Throws an `Error` when the process exits with a non-zero code. The error
 * message includes the exit code and the trimmed stderr output to aid
 * diagnosis. `stderr` is passed through {@link stripEmbeddedCredentials}
 * before being embedded in the error message so that an authenticated URL
 * echoed back by git (e.g. in a "repository not found" message) never leaks
 * a credential token into a thrown error, a log, or a UI surface that
 * displays caught errors.
 *
 * @param args - Git arguments.
 * @param cwd  - Working directory for the spawned process.
 */
export async function runGitOrThrow(args: string[], cwd?: string): Promise<string> {
    const result = await runGit(args, cwd);
    if (result.exitCode !== 0) {
        throw new Error(
            `git ${args[0] ?? '(unknown)'} failed (exit ${result.exitCode}):\n${stripEmbeddedCredentials(result.stderr.trim())}`,
        );
    }
    return result.stdout.trim();
}

```
###  Path: `/src/git/git-clone.ts`

```ts
import { runGit } from './git-cli.js';
import type { CloneOptions, GitResult } from './git.types.js';

/**
 * Substring that appears in a server's error response when it does not
 * support partial-clone filtering (`uploadpack.allowFilter` is unset or the
 * server is too old). Callers that request `CloneOptions.filter` should check
 * for this substring in a failed clone's `stderr` and retry without the
 * filter rather than surfacing a confusing low-level git error.
 */
export const FILTER_UNSUPPORTED_WARNING = 'filtering not recognized by server';

/**
 * Allowlist of URL prefixes/schemes that are safe to pass to `git clone`.
 *
 * This list explicitly excludes dangerous transport protocols such as `ext::`
 * and `rsh::` which can execute arbitrary shell commands on the client side.
 * Local absolute paths (starting with `/`) and the `file://` scheme are
 * included because they are safe and needed for local-only operations.
 */
const ALLOWED_URL_PREFIXES: readonly string[] = [
    'https://',
    'http://',
    'git://',
    'ssh://',
    'git@',     // SCP-style SSH, e.g. git@github.com:org/repo.git
    'file://',  // explicit local-file transport
    '/',        // absolute local path (Unix)
];

/**
 * Returns true when the given URL/path is safe to pass to `git clone`.
 */
export function isAllowedCloneUrl(url: string): boolean {
    if (!url || url.trim().length === 0) return false;
    return ALLOWED_URL_PREFIXES.some((prefix) => url.startsWith(prefix));
}

/**
 * Clones a Git repository to the specified destination path.
 *
 * Before invoking git, the URL is validated against an allowlist of safe
 * transport schemes.  Dangerous protocols such as `ext::` and `rsh::` are
 * rejected immediately with `exitCode: 128` and a descriptive stderr message.
 *
 * Builds the git argument array from CloneOptions and delegates execution to
 * runGit(). The promise resolves for all normal outcomes including non-zero
 * exit codes; the caller inspects `GitResult.exitCode` to determine success or
 * failure. The promise rejects only for spawn-level failures (e.g. ENOENT when
 * git is not found on PATH).
 *
 * @param url         - Remote URL or local path of the repository to clone.
 * @param destination - Local path where the clone should be created.
 * @param options     - Optional clone settings (depth, branch, bare, timeoutMs).
 */
export function cloneRepository(
    url: string,
    destination: string,
    options: CloneOptions = {},
): Promise<GitResult> {
    if (!isAllowedCloneUrl(url)) {
        return Promise.resolve({
            exitCode: 128,
            stdout: '',
            stderr: `fatal: repository URL uses a disallowed transport protocol: '${url}'`,
        });
    }

    if (url.startsWith('http://') || url.startsWith('git://')) {
        const protocol = url.startsWith('http://') ? 'http://' : 'git://';
        console.warn(
            `Warning: cloning over cleartext protocol (${protocol}). Consider using https:// or ssh:// for security.`,
        );
    }

    const args: string[] = ['clone'];

    if (options.depth !== undefined) {
        args.push('--depth', String(options.depth));
    }

    if (options.branch !== undefined) {
        args.push('--branch', options.branch);
    }

    if (options.bare === true) {
        args.push('--bare');
    }

    if (options.filter !== undefined) {
        args.push(`--filter=${options.filter}`);
    }

    if (options.noCheckout === true) {
        args.push('--no-checkout');
    }

    args.push(url, destination);

    return runGit(args, undefined, options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined);
}

/**
 * Configures cone-mode sparse-checkout for a repository, restricting the
 * working tree to the given top-level paths.
 *
 * Typically used after a `cloneRepository()` call made with
 * `noCheckout: true`, so that only the desired paths are ever written to
 * disk. Each path is validated against a `-`-prefix guard before being
 * passed to git, since a `-`-prefixed value would otherwise be
 * misinterpreted as a flag by `git sparse-checkout set`.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param paths    - Top-level paths (relative to the repository root) to
 *                   include in the sparse working tree.
 * @returns A `GitResult`; the promise resolves rather than throws for a
 *   rejected (`-`-prefixed) path, mirroring the validation-failure pattern
 *   used by `createBranch()`/`switchBranch()` in `git-branch.ts`.
 */
export function setSparseCheckout(repoPath: string, paths: string[]): Promise<GitResult> {
    const invalidPath = paths.find((p) => p.startsWith('-'));
    if (invalidPath !== undefined) {
        return Promise.resolve({
            exitCode: 128,
            stdout: '',
            stderr: `fatal: sparse-checkout path must not start with '-': '${invalidPath}'`,
        });
    }

    return runGit(['sparse-checkout', 'set', '--cone', '--', ...paths], repoPath);
}

```
###  Path: `/src/git/git-commit.ts`

```ts
import { runGit } from './git-cli.js';
import type { GitResult, PathStatusEntry } from './git.types.js';

/**
 * Commit author identity passed to `commitPaths()`.
 *
 * Both fields are written as `-c user.name=<name>`/`-c user.email=<email>`
 * config overrides for the single `commit` invocation only — the
 * repository's persisted `user.name`/`user.email` config is never modified.
 */
export interface CommitIdentity {
    /** Author/committer display name. */
    name: string;
    /** Author/committer email address. */
    email: string;
}

/**
 * Returns a `GitResult` describing a rejected argument, in the same shape
 * used by `createBranch()`/`switchBranch()` in `git-branch.ts`.
 */
function invalidArgResult(message: string): GitResult {
    return { exitCode: 128, stdout: '', stderr: `fatal: ${message}` };
}

/**
 * Validates a commit-identity field (`name` or `email`): must be non-empty,
 * must not contain a newline (which would otherwise terminate the `-c`
 * config assignment early and let the remainder be interpreted as a
 * separate git argument), and must not start with `-` (flag-injection
 * guard).
 */
function isValidIdentityValue(value: string): boolean {
    if (!value) return false;
    if (value.includes('\n')) return false;
    if (value.startsWith('-')) return false;
    return true;
}

/**
 * Queries the working-tree status scoped to a single pathspec via
 * `git status --porcelain -- <pathspec>`.
 *
 * Unlike `getGitStatus()` in `git-status.ts` (which reports the whole
 * working tree), this only ever inspects files matched by `pathspec` —
 * intended for callers that manage a narrow, well-known set of files (e.g.
 * the `.workspace/info.json` sync artifact) and must not be influenced by
 * unrelated changes elsewhere in the repository.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param pathspec - A git pathspec (e.g. a single file or directory path),
 *                   passed to git after a literal `--` separator so it is
 *                   never interpreted as a flag.
 * @returns The parsed status entries, or an empty array when the underlying
 *   git command fails (e.g. `repoPath` is not a git repository).
 */
export async function getPathStatus(repoPath: string, pathspec: string): Promise<PathStatusEntry[]> {
    const result = await runGit(['status', '--porcelain', '--', pathspec], repoPath);
    if (result.exitCode !== 0) {
        return [];
    }

    return result.stdout
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => ({
            code: line.slice(0, 2),
            path: line.slice(3),
        }));
}

/**
 * Stages all changes (additions, modifications, deletions) scoped to a
 * single pathspec via `git add -A -- <pathspec>`.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param pathspec - A git pathspec, passed after a literal `--` separator.
 */
export function stagePaths(repoPath: string, pathspec: string): Promise<GitResult> {
    return runGit(['add', '-A', '--', pathspec], repoPath);
}

/**
 * Commits already-staged changes scoped to a single pathspec, using a
 * one-off author/committer identity.
 *
 * Runs `git -c user.name=<name> -c user.email=<email> commit -m <message> --
 * <pathspec>`. The identity is supplied purely as config overrides for this
 * single invocation and never written to the repository's persisted
 * `user.name`/`user.email` config.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param pathspec - A git pathspec restricting the commit to matching paths,
 *                   passed after a literal `--` separator.
 * @param message  - The commit message. Rejected (without invoking git) when
 *                   empty or whitespace-only.
 * @param identity - The one-off author/committer identity. Rejected
 *                   (without invoking git) when either field is empty,
 *                   contains a newline, or starts with `-`.
 */
export function commitPaths(
    repoPath: string,
    pathspec: string,
    message: string,
    identity: CommitIdentity,
): Promise<GitResult> {
    if (!message || message.trim().length === 0) {
        return Promise.resolve(invalidArgResult('commit message must not be empty'));
    }

    if (!isValidIdentityValue(identity.name)) {
        return Promise.resolve(invalidArgResult(`invalid commit identity name: '${identity.name}'`));
    }

    if (!isValidIdentityValue(identity.email)) {
        return Promise.resolve(invalidArgResult(`invalid commit identity email: '${identity.email}'`));
    }

    return runGit(
        [
            '-c', `user.name=${identity.name}`,
            '-c', `user.email=${identity.email}`,
            'commit', '-m', message, '--', pathspec,
        ],
        repoPath,
    );
}

/**
 * Reads the staged (index) file mode for every path matching `pathspec`, via
 * `git ls-files -s -z -- <pathspec>` (Milestone 2 — the executable bit
 * fix-up `commitAndPush()` runs before committing).
 *
 * Each `ls-files -s` record is `<mode> <sha1> <stage>\t<path>`, NUL-separated
 * by `-z` so a path containing any character (including a newline) is parsed
 * unambiguously. `mode` is the raw octal string git reports (e.g. `100644`
 * or `100755`).
 *
 * @param repoPath - Absolute path to the local repository.
 * @param pathspec - A git pathspec, passed after a literal `--` separator.
 *                   A `pathspec` starting with `-` is rejected without
 *                   spawning git, resolving to an empty map (mirroring
 *                   `getPathStatus()`'s "empty on failure" contract, since
 *                   this function has no `GitResult` to report through).
 */
export async function getIndexModes(repoPath: string, pathspec: string): Promise<Map<string, string>> {
    const modes = new Map<string, string>();
    if (pathspec.startsWith('-')) {
        return modes;
    }

    const result = await runGit(['ls-files', '-s', '-z', '--', pathspec], repoPath);
    if (result.exitCode !== 0) {
        return modes;
    }

    for (const record of result.stdout.split('\0')) {
        if (record.length === 0) continue;
        const tabIndex = record.indexOf('\t');
        if (tabIndex === -1) continue;
        const mode = record.slice(0, tabIndex).split(' ')[0];
        const recordPath = record.slice(tabIndex + 1);
        if (mode) {
            modes.set(recordPath, mode);
        }
    }

    return modes;
}

/**
 * Sets or clears the POSIX executable bit on already-staged paths via
 * `git update-index --chmod=(+|-)x -- <paths...>`, an index-only change that
 * survives into the next commit of that index regardless of the working
 * tree's actual file mode or `core.filemode` — the only cross-platform way
 * to commit the executable bit (Milestone 2, decision 8).
 *
 * @param repoPath   - Absolute path to the local repository.
 * @param paths      - Paths to update, passed after a literal `--` separator.
 *                     Resolves with no-op success (`exitCode: 0`) when empty,
 *                     without spawning git.
 * @param executable - `true` to set the executable bit, `false` to clear it.
 * @returns A rejected (`exitCode: 128`, `fatal: ...`) result without
 *   spawning git when any path starts with `-` (flag-injection guard,
 *   mirroring `setSparseCheckout()` in `git-clone.ts`).
 */
export function setIndexExecutable(repoPath: string, paths: readonly string[], executable: boolean): Promise<GitResult> {
    if (paths.length === 0) {
        return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
    }

    const invalidPath = paths.find((p) => p.startsWith('-'));
    if (invalidPath !== undefined) {
        return Promise.resolve(invalidArgResult(`path must not start with '-': '${invalidPath}'`));
    }

    const chmodFlag = executable ? '--chmod=+x' : '--chmod=-x';
    return runGit(['update-index', chmodFlag, '--', ...paths], repoPath);
}

/**
 * Lists every path currently staged in the index, via
 * `git diff --cached --name-only -z`. Used by `commitAndPush()` (Milestone 2)
 * to confirm nothing outside `.workspace/` is staged before committing the
 * index directly (see {@link commitStaged}).
 *
 * @param repoPath - Absolute path to the local repository.
 * @returns The staged paths, or an empty array when the underlying git
 *   command fails.
 */
export async function getStagedPaths(repoPath: string): Promise<string[]> {
    const result = await runGit(['diff', '--cached', '--name-only', '-z'], repoPath);
    if (result.exitCode !== 0) {
        return [];
    }

    return result.stdout.split('\0').filter((p) => p.length > 0);
}

/**
 * Commits whatever is currently staged, using a one-off author/committer
 * identity, with no pathspec — unlike {@link commitPaths}, which scopes the
 * commit to a pathspec but, by rebuilding the listed entries from the
 * working tree, discards an index-only `--chmod` change under
 * `core.filemode=false` (Milestone 2, decision 8). Committing the staged
 * index directly preserves it.
 *
 * Runs `git -c user.name=<name> -c user.email=<email> commit -m <message>`.
 * The identity is supplied purely as config overrides for this single
 * invocation and never written to the repository's persisted
 * `user.name`/`user.email` config.
 *
 * @param repoPath - Absolute path to the local repository.
 * @param message  - The commit message. Rejected (without invoking git) when
 *                   empty or whitespace-only.
 * @param identity - The one-off author/committer identity. Rejected
 *                   (without invoking git) when either field is empty,
 *                   contains a newline, or starts with `-`.
 */
export function commitStaged(
    repoPath: string,
    message: string,
    identity: CommitIdentity,
): Promise<GitResult> {
    if (!message || message.trim().length === 0) {
        return Promise.resolve(invalidArgResult('commit message must not be empty'));
    }

    if (!isValidIdentityValue(identity.name)) {
        return Promise.resolve(invalidArgResult(`invalid commit identity name: '${identity.name}'`));
    }

    if (!isValidIdentityValue(identity.email)) {
        return Promise.resolve(invalidArgResult(`invalid commit identity email: '${identity.email}'`));
    }

    return runGit(
        [
            '-c', `user.name=${identity.name}`,
            '-c', `user.email=${identity.email}`,
            'commit', '-m', message,
        ],
        repoPath,
    );
}

```
###  Path: `/src/git/git-credentials.ts`

```ts
/**
 * Utility functions for resolving and injecting credentials into git remote URLs.
 *
 * Only HTTPS URLs are supported. SSH URLs (`git@...`) are left unchanged because
 * SSH authentication is handled by the SSH agent or key — not by inline tokens.
 *
 * ## Credential resolution pipeline
 *
 * The intended call sequence for authenticated git operations is:
 *
 * 1. **{@link resolveCredential}** — given a repository URL and the configured
 *    credential array, returns the matching {@link GitCredentialEntry} (or `null`
 *    when resolution fails or is ambiguous).
 * 2. **`entry.token`** — extract the token string from the resolved entry.
 * 3. **{@link injectCredentialToken}** — embed the token into the URL as the
 *    WHATWG URL username, producing an authenticated HTTPS URL ready for git.
 *
 * ```ts
 * const entry = resolveCredential(repoUrl, config.gitCredentials, repo.CredentialId);
 * const authenticatedUrl = entry ? injectCredentialToken(repoUrl, entry.token) : repoUrl;
 * ```
 *
 */

import type { GitCredentialEntry } from '../config/config.types.js';

/**
 * Extracts the hostname from an HTTPS git URL.
 *
 * @param url - The remote URL to inspect (e.g. "https://github.com/org/repo.git").
 * @returns The hostname string (e.g. "github.com"), or `null` when the URL is
 *   not a valid HTTPS URL (SSH, malformed, or empty).
 */
export function extractHost(url: string): string | null {
    if (!url) return null;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:') return null;
        return parsed.hostname || null;
    } catch {
        return null;
    }
}

/**
 * Case-insensitive hostname equality. Hostnames are not case-sensitive (RFC 4343),
 * and `extractHost()` always returns a lowercased hostname (WHATWG URL parser
 * behaviour) while a stored `GitCredentialEntry.host` is only ever trimmed — so a
 * plain `===` comparison would silently never match a credential host typed with
 * different casing (e.g. "GitHub.com").
 *
 * @param a - A hostname to compare.
 * @param b - The other hostname to compare.
 * @returns Whether `a` and `b` are the same hostname, ignoring case.
 */
export function hostsEqual(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
}

/**
 * Resolves the credential to use for a given repository URL.
 *
 * Resolution strategy:
 *
 * 1. **Explicit ID (`credentialId` provided):** Returns the entry whose `id`
 *    matches `credentialId`, or `null` if no such entry exists (stale reference).
 * 2. **Auto-selection (`credentialId` omitted):** Filters `credentials` by host
 *    match against the URL's hostname.
 *    - Exactly one match → returns that entry.
 *    - Zero matches → returns `null` (no credentials configured for this host).
 *    - Multiple matches → returns `null` (ambiguous; user must assign a
 *      `CredentialId` to the repository explicitly).
 *
 * @param url          - The repository's remote URL.
 * @param credentials  - The full array of configured credential entries.
 * @param credentialId - Optional explicit credential ID to look up.
 * @returns The matching `GitCredentialEntry`, or `null` when resolution fails.
 *
 * @remarks
 * **SECURITY — host/credential coherence (explicit `credentialId` path):**
 * When `credentialId` is supplied, resolution performs only an exact `id` match;
 * no cross-validation against the URL's hostname is performed. A caller could
 * inadvertently (or maliciously) pass a `credentialId` belonging to a different
 * host and receive a credential for that host. The caller is responsible for
 * ensuring the URL's host is consistent with the credential's configured `host`
 * before using the resolved token. This validation should occur at the call site
 * (e.g. in the orchestrators) before passing the authenticated URL to git.
 */
export function resolveCredential(
    url: string,
    credentials: GitCredentialEntry[],
    credentialId?: string,
): GitCredentialEntry | null {
    if (credentialId !== undefined) {
        return credentials.find((c) => c.id === credentialId) ?? null;
    }

    const host = extractHost(url);
    if (host === null) return null;

    const matches = credentials.filter((c) => hostsEqual(c.host, host));
    return matches.length === 1 ? matches[0] : null;
}

/**
 * Injects a single token into an HTTPS URL as the userinfo component.
 *
 * Accepts a pre-resolved token string directly (obtained from a
 * {@link GitCredentialEntry} via {@link resolveCredential}) and embeds it as
 * the WHATWG URL username. No string concatenation is used — special characters
 * in the token are automatically percent-encoded by the URL serialiser.
 *
 * The token is written as the WHATWG URL username only (no password component)
 * since Personal Access Tokens are typically passed in the username field.
 *
 * @param url   - The remote URL to modify.
 * @param token - The credential token to inject.
 * @returns The URL with the token injected, or the original URL unchanged for
 *   non-HTTPS or malformed URLs.
 */
export function injectCredentialToken(url: string, token: string): string {
    const host = extractHost(url);
    if (host === null) return url;

    try {
        const parsed = new URL(url);
        parsed.username = token;
        parsed.password = '';
        return parsed.toString();
    } catch {
        return url;
    }
}

/**
 * Returns `true` when the URL contains an embedded username (and optional password)
 * in the userinfo section (e.g. `https://token@github.com/...`).
 *
 * Always returns `false` for non-HTTPS or malformed URLs.
 *
 * @param url - The URL to inspect.
 */
export function hasEmbeddedCredentials(url: string): boolean {
    if (!url) return false;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:') return false;
        return parsed.username !== '';
    } catch {
        return false;
    }
}

/**
 * Redacts embedded HTTPS credentials from a URL or arbitrary string (e.g. a
 * git error message such as `"fatal: repository 'https://token@host/...' not found"`).
 *
 * Pure HTTPS URLs are sanitised via the WHATWG URL object (clean user/password
 * removal). All other inputs — non-HTTPS URLs, prose strings, and unparseable
 * values — fall through to a regex scrub that replaces any `https?://…@` pattern
 * with `https://***@`, preserving the host and path while redacting the token.
 *
 * @param input - The URL or string to sanitise.
 * @returns The sanitised string, or the original if no embedded credentials are
 *   found.
 */
export function stripEmbeddedCredentials(input: string): string {
    if (!input) return input;
    try {
        const parsed = new URL(input);
        if (parsed.protocol === 'https:') {
            parsed.username = '';
            parsed.password = '';
            return parsed.toString();
        }
        // Non-HTTPS valid URL (e.g. git:// or a prose string the WHATWG parser
        // accepted with a non-standard scheme like "fatal:") — fall through to
        // the regex scrub below to redact any embedded https credentials.
    } catch {
        // Not parseable as a URL — fall through to regex scrub.
    }
    // Scrub any embedded https credential patterns present in prose strings
    // (e.g. git error: "fatal: repository 'https://token@host/...' not found").
    return input.replace(/(https?:\/\/)[^@\s]*@/g, '$1***@');
}

```
###  Path: `/src/git/git-remote.ts`

```ts
import { runGit } from './git-cli.js';
import { stripEmbeddedCredentials } from './git-credentials.js';
import type { GitResult } from './git.types.js';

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
 * @param options  - Optional partial-clone `filter` and `timeoutMs`.
 */
export function fetchBranch(
    repoPath: string,
    branch: string,
    options: { filter?: 'blob:none'; timeoutMs?: number } = {},
): Promise<GitResult> {
    if (!isValidRefName(branch)) {
        return Promise.resolve(invalidRefResult('branch name', branch));
    }

    const args = ['fetch'];
    if (options.filter !== undefined) {
        args.push(`--filter=${options.filter}`);
    }
    args.push('origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`);

    return runGit(args, repoPath, options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined);
}

/**
 * Pushes the currently checked-out `HEAD` to the given branch on `origin`.
 *
 * @param repoPath  - Absolute path to the local repository.
 * @param branch    - Destination branch name on `origin` (validated against
 *                    the safe refname pattern).
 * @param timeoutMs - Optional timeout in milliseconds for the push.
 */
export function pushHead(repoPath: string, branch: string, timeoutMs?: number): Promise<GitResult> {
    if (!isValidRefName(branch)) {
        return Promise.resolve(invalidRefResult('branch name', branch));
    }

    return runGit(
        ['push', 'origin', `HEAD:refs/heads/${branch}`],
        repoPath,
        timeoutMs !== undefined ? { timeoutMs } : undefined,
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

    try {
        const parsed = new URL(stripped);
        const host = parsed.hostname.toLowerCase();
        const port = parsed.port ? `:${parsed.port}` : '';
        let pathname = parsed.pathname;
        if (pathname.endsWith('.git')) pathname = pathname.slice(0, -4);
        if (pathname.endsWith('/')) pathname = pathname.slice(0, -1);
        return `${parsed.protocol}//${host}${port}${pathname}`;
    } catch {
        // Not parseable as a WHATWG URL — likely an SCP-style SSH URL
        // (e.g. "git@github.com:org/repo.git"). Lowercase only the host
        // portion (hostnames are case-insensitive); the path portion after
        // the colon is left as-is since repository paths can be
        // case-sensitive on some hosts.
        let path = stripped;
        if (path.endsWith('.git')) path = path.slice(0, -4);
        if (path.endsWith('/')) path = path.slice(0, -1);

        const scpMatch = /^([^@/:]+@)?([^:/]+):(.*)$/.exec(path);
        if (scpMatch) {
            const [, userinfo = '', host, rest] = scpMatch;
            return `${userinfo}${host.toLowerCase()}:${rest}`;
        }
        return path.toLowerCase();
    }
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

```
###  Path: `/src/git/git-status.ts`

```ts
import { runGit } from './git-cli.js';
import { fetchRemote, getCurrentBranch } from './git-branch.js';
import type { GitStatusInfo } from './git.types.js';

/**
 * Two-character XY codes from `git status --porcelain` that indicate an
 * unresolved merge conflict:
 *   UU  — both modified
 *   AA  — both added
 *   DD  — both deleted
 *   AU  — added by us, unmerged
 *   UA  — added by them, unmerged
 *   DU  — deleted by us, unmerged
 *   UD  — deleted by them, unmerged
 */
const CONFLICT_CODES = new Set(['UU', 'AA', 'DD', 'AU', 'UA', 'DU', 'UD']);

/**
 * Queries the working-tree status and returns a structured snapshot.
 *
 * All Git sub-commands are run in parallel (they are all read-only).
 *
 * - `currentBranch`: the checked-out branch name, or null for detached HEAD.
 * - `localCommits`: commits ahead of the upstream tracking branch; 0 when no
 *   upstream is configured.
 * - `unfetchedCommits`: commits behind the upstream tracking branch; 0 when no
 *   upstream is configured. Reflects the last-fetched remote state — call
 *   {@link fetchAndGetStatus} to get an up-to-date count.
 * - `modifiedFiles`: total entries reported by `git status --porcelain` (staged, unstaged, and untracked).
 * - `lastActivity`: ISO 8601 timestamp of the most recent commit; null for an
 *   empty repository (no commits yet).
 * - `hasConflicts`: true when the porcelain output contains unresolved markers.
 *
 * @param repoPath - Absolute path to the local repository.
 */
export async function getGitStatus(repoPath: string): Promise<GitStatusInfo> {
    const [currentBranch, aheadResult, behindResult, porcelainResult, logResult] =
        await Promise.all([
            getCurrentBranch(repoPath),
            runGit(['rev-list', '--count', '@{upstream}..HEAD'], repoPath),
            runGit(['rev-list', '--count', 'HEAD..@{upstream}'], repoPath),
            runGit(['status', '--porcelain'], repoPath),
            runGit(['log', '-1', '--format=%cI'], repoPath),
        ]);

    const localCommits =
        aheadResult.exitCode === 0 ? parseInt(aheadResult.stdout.trim(), 10) || 0 : 0;

    const unfetchedCommits =
        behindResult.exitCode === 0 ? parseInt(behindResult.stdout.trim(), 10) || 0 : 0;

    const porcelainLines = porcelainResult.stdout.split('\n').filter((line) => line.length > 0);
    const modifiedFiles = porcelainLines.length;
    const hasConflicts = porcelainLines.some((line) => CONFLICT_CODES.has(line.slice(0, 2)));

    const lastActivity = logResult.exitCode === 0 ? logResult.stdout.trim() || null : null;

    return {
        currentBranch,
        localCommits,
        unfetchedCommits,
        modifiedFiles,
        lastActivity,
        hasConflicts,
    };
}

/**
 * Fetches updates from the `origin` remote, then returns the working-tree
 * status via {@link getGitStatus}.
 *
 * The fetch is best-effort: failures (no network, no remote configured, etc.)
 * are silently ignored so that the status query always runs. In that case
 * `unfetchedCommits` reflects the last known remote state rather than the live
 * remote state.
 *
 * @param repoPath  - Absolute path to the local repository.
 * @param timeoutMs - Optional timeout in milliseconds for the fetch operation.
 */
export async function fetchAndGetStatus(repoPath: string, timeoutMs?: number): Promise<GitStatusInfo> {
    await fetchRemote(repoPath, 'origin', timeoutMs).catch(() => undefined);
    return getGitStatus(repoPath);
}

```
###  Path: `/src/git/git.types.ts`

```ts
/**
 * Result of running a Git command via runGit().
 */
export interface GitResult {
    /** Process exit code. 0 indicates success. */
    exitCode: number;
    /** Standard output captured from the process. */
    stdout: string;
    /** Standard error captured from the process. */
    stderr: string;
}

/**
 * A snapshot of the repository's working-tree status.
 */
export interface GitStatusInfo {
    /** Currently checked-out branch name, or null when HEAD is detached. */
    currentBranch: string | null;
    /** Number of commits the local branch is ahead of its upstream tracking branch. */
    localCommits: number;
    /** Number of commits the upstream tracking branch is ahead of the local branch. */
    unfetchedCommits: number;
    /** Number of entries reported by `git status --porcelain` (staged, unstaged, and untracked). */
    modifiedFiles: number;
    /** ISO 8601 timestamp of the most recent commit, or null for an empty repository. */
    lastActivity: string | null;
    /** True when the working tree contains unresolved merge conflicts. */
    hasConflicts: boolean;
}

/**
 * Metadata about a single Git branch.
 */
export interface BranchInfo {
    /** Full branch name (e.g. "main", "origin/main"). */
    name: string;
    /** True when this branch is currently checked out. */
    isCurrent: boolean;
    /** True when this is a remote-tracking branch. */
    isRemote: boolean;
    /** Name of the configured upstream branch, if any. */
    upstream?: string;
}

/**
 * Options controlling a git clone operation.
 */
export interface CloneOptions {
    /** Truncate history to this many commits. Omit for a full clone. */
    depth?: number;
    /** Check out a specific branch instead of the remote default. */
    branch?: string;
    /** Perform a bare clone (no working tree). */
    bare?: boolean;
    /** Abort the clone if it has not completed within this many milliseconds. */
    timeoutMs?: number;
    /**
     * Partial-clone filter, passed through as `--filter=<filter>`.
     * `'blob:none'` omits all file contents (blobs) from the initial clone,
     * fetching them lazily on demand. Servers that do not support partial
     * clone (`uploadpack.allowFilter` unset) reject the request with a
     * message containing {@link FILTER_UNSUPPORTED_WARNING} from `git-clone.ts`.
     */
    filter?: 'blob:none';
    /**
     * Skip populating the working tree after clone, passed through as
     * `--no-checkout`. Used together with sparse-checkout (see
     * `setSparseCheckout()` in `git-clone.ts`) so only the desired paths are
     * ever written to disk.
     */
    noCheckout?: boolean;
}

/**
 * A single entry from `git status --porcelain` output, scoped to a pathspec
 * via {@link getPathStatus} in `git-commit.ts`.
 */
export interface PathStatusEntry {
    /**
     * Two-character XY status code (e.g. `"M "`, `"??"`, `"A "`) as emitted
     * by `git status --porcelain`. See `git-status.ts`'s `CONFLICT_CODES` for
     * the subset of codes that indicate an unresolved merge conflict.
     */
    code: string;
    /** Path reported for this entry, relative to the repository root. */
    path: string;
}

/**
 * Options controlling a runGit() invocation.
 */
export interface RunGitOptions {
    /** Abort the git process if it has not exited within this many milliseconds. */
    timeoutMs?: number;
    /**
     * Kill the git process and return a partial result when the accumulated
     * stdout + stderr size exceeds this many bytes. Defaults to 10 MB.
     */
    maxBufferBytes?: number;
}

```
---
**File Statistics**
- **Size**: 54.4 KB
- **Lines**: 1449
File: `modules/git/architecture-core.md`
