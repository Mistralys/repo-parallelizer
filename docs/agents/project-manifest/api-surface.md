# Public API Surface

Signatures only — no implementation logic. Organised by module.

---

## Errors (`src/errors.ts`)

```typescript
class NotFoundError extends Error {
    constructor(message: string)
}

/** Base class for errors that map to HTTP 409. Recognised by errorStatus() via instanceof, so new subclasses need no helper edit. */
class ConflictError extends Error {
    constructor(message: string)
}
```

`SyncPreconditionError`, `PendingChangesError` (`repository-info-sync.ts`) and `MainFolderPreconditionError` (`repository-main-folder.ts`) extend `ConflictError`; their inline catch sites still match the specific class. `RemoteOperationError` / `MainFolderGitError` (502) are deliberately not re-parented.

Store errors (`src/errors.ts`, all extend `ConflictError`, so `errorStatus()` maps them to 409):

```typescript
class StoreUnavailableError extends ConflictError {}  // store folder missing / drive unmounted
class StoreReadOnlyError extends ConflictError {}     // write to a non-writable store (unsupported version, path conflict, read-only)
class StoreConflictError extends ConflictError {}     // duplicate project ID across stores, alias collision
```

Coded errors (`src/errors.ts`) carry a stable, machine-readable string `code` so clients never match on message text (the codes are strings, unrelated to numeric error-code bases):

```typescript
class CodedError extends Error {
    readonly code: string
    constructor(code: string, message: string)
}
class VariableIssueError extends CodedError {                 // code 'variable-usage'
    readonly issues: VariableIssue[]
    constructor(message: string, issues: VariableIssue[])
}
class RiskAcknowledgementRequiredError extends CodedError {   // code 'risk-acknowledgement-required'
    constructor(message: string)
}
```

`VariableIssue` (`src/models/variables/variable-issue.ts`, types only; `errors.ts` uses `import type`):

```typescript
interface VariableIssue {
    kind: 'syntax' | 'undefined-variable' | 'too-large'
    message: string
    line?: number       // 1-based, in the stored content
    column?: number     // 1-based
    variable?: string   // the variable concerned (undefined-variable)
}
```

### Variable Engine (`src/models/variables/`)

Pure and I/O-free. Imports only from `src/models/variables/`, `src/models/file-definition.ts` (the 256 KB limit) and `VariableIssueError` from `src/errors.ts`. Applied to custom files at write time by `renderCustomFileForWorkspace()` inside `writeCustomFiles()` (see `custom-files.ts` below).

```typescript
// variable-names.ts
const CUSTOM_VARIABLE_PREFIX = 'CUSTOM_'
function isValidVariableName(name: string): boolean   // uppercase dot-separated segments of A-Z, 0-9, _; each starts with a letter
function isCustomVariableName(name: string): boolean  // starts with CUSTOM_

// variable-commands.ts
type VariableLookup = (name: string) => string | undefined           // name without '$'
type VariableCommandArg = { kind: 'variable'; name: string } | { kind: 'quoted'; value: string }
interface VariableCommandSpec { name; checkArgs(args); variables(args): string[]; render(args, lookup) }
const VARIABLE_COMMANDS: ReadonlyMap<string, VariableCommandSpec>    // the only list of "known commands"; currently 'showvar' (exactly one variable, no quoted parameters)

// variable-syntax.ts
type ContentSegment = { kind: 'literal'; text } | { kind: 'command'; name; args; offset; line; column } | { kind: 'issue'; message; offset; line; column }
function parseVariableContent(content: string): ParsedContent        // { segments: ContentSegment[] }
function containsCommandBoundary(content: string): boolean           // true when any known "{name:" occurs

// variable-renderer.ts
type VariableRenderResult = { ok: true; content: string } | { ok: false; issues: VariableIssue[] }
function renderVariableContent(content: string, lookup: VariableLookup): VariableRenderResult

// variable-usage.ts
function validateVariableUsage(content: string, isKnown: (name: string) => boolean): VariableIssue[]
function assertVariableUsage(content: string, isKnown: (name: string) => boolean): void   // throws VariableIssueError

// builtin-variables.ts
type BuiltinVariableSafety = 'identifier' | 'path'                   // no free-text class exists
interface BuiltinVariableContext { projectsFolder: string; projectId: string; workspaceId: string }
interface BuiltinVariable { name; description; safety: BuiltinVariableSafety; resolve(ctx: BuiltinVariableContext): string }   // name without '$'
const BUILTIN_VARIABLES: readonly BuiltinVariable[]                  // self-describing registry, stable order: WORKSPACE.ID, WORKSPACE.PATH, PROJECT.ID, PROJECT.PATH, PROJECTS_FOLDER
function isBuiltinVariableName(name: string): boolean                // name without '$'
function builtinLookup(ctx: BuiltinVariableContext): VariableLookup  // undefined for any other name (Map-backed, so 'toString'/'__proto__' never resolve)
```

`renderVariableContent` returns the input string unchanged when `containsCommandBoundary()` is false, collects all issues (syntax, `undefined-variable`, and `too-large` when the output exceeds `FILE_DEFINITION_MAX_CONTENT_BYTES`). `assertVariableUsage` names each offending variable and its line; a `CUSTOM_` name adds the note "user-defined variables are not available yet". Escape and parsing rules: `constraints.md` "Variable Syntax".

---

## Configuration (`src/config/`)

### Types (`config.types.ts`)

```typescript
/** Credential kind: how a repository is reached. */
type GitCredentialKind = 'token' | 'ssh';

interface GitCredentialBase {
    id: string;     // unique identifier across all kinds; referenced by Repository.CredentialId
    label: string;  // human-readable display name shown in the UI
    host: string;   // hostname this credential applies to (e.g. "github.com"); lowercased and trimmed
}

/** HTTPS transport with a Personal Access Token. */
interface TokenCredentialEntry extends GitCredentialBase {
    kind: 'token';
    token: string;  // Personal Access Token, password, or other credential string
}

/** SSH transport; authentication is left to the user's ssh-agent / ssh config (no secret stored). */
interface SshCredentialEntry extends GitCredentialBase {
    kind: 'ssh';
    sshUser?: string;  // matches /^[A-Za-z_][A-Za-z0-9_.-]*$/, max MAX_CREDENTIAL_SSH_USER_LENGTH (64)
    sshPort?: number;  // integer 1-65535
}

/** Discriminated union on `kind`. */
type GitCredentialEntry = TokenCredentialEntry | SshCredentialEntry;

/** Machine-local registration of a folder project store (config.json `stores`). */
interface StoreRegistrationConfig {
    id: string;                         // unique kebab-case; 'default' is reserved for the built-in store
    path: string;                       // store folder; unique after path.resolve()
    description?: string;               // trimmed, <= MAX_STORE_DESCRIPTION_LENGTH (500); empty = absent
}

interface AppConfig {
    projectsFolder: string;
    storageFolder: string;
    cloneDepth: number;       // default: 50
    serverPort: number;       // default: 4200
    gitPollingIntervalSeconds: number; // default: 30
    gitCredentials?: GitCredentialEntry[]; // named credential entries; absent or empty = public repos only
    stores?: StoreRegistrationConfig[];    // registered folder stores (machine-local); absent = none; validated by parseStores()
    maxErrorLogEntries?: number;  // default: 500 — FIFO eviction cap for error log
    webserverUrl?: string;  // base URL of local webserver (e.g. http://localhost:8080); absent = Browse button hidden
    notesCardHeight: number;  // height (px) of each note card; range [MIN_NOTES_CARD_HEIGHT, MAX_NOTES_CARD_HEIGHT]; default: DEFAULT_NOTES_CARD_HEIGHT (220)
    notesColumns: number;     // column count in the notes view grid; range [MIN_NOTES_COLUMNS, MAX_NOTES_COLUMNS]; default: DEFAULT_NOTES_COLUMNS (2)
}
```

> **Credential selection:** Repositories reference a specific credential via `Repository.CredentialId`. When a repository has no `CredentialId`, the tool auto-selects the sole credential whose `host` matches the repository's remote URL (if exactly one such credential exists).

### Constants (`config.ts`)

```typescript
const DEFAULTS: Readonly<Pick<AppConfig, 'cloneDepth' | 'serverPort' | 'gitPollingIntervalSeconds' | 'notesCardHeight' | 'notesColumns'>>
// Values: { cloneDepth: 50, serverPort: 4200, gitPollingIntervalSeconds: 30,
//           notesCardHeight: 220, notesColumns: 2 }
```

> **Maintenance note:** The `Pick` union must be extended whenever a new non-optional, non-required `AppConfig` field with a sensible default is added. See the inline comment in `config.ts` and the constraints guide.

### Functions (`config.ts`)

```typescript
function loadConfig(configPath?: string): AppConfig
function parseStores(value: unknown): StoreRegistrationConfig[] | undefined  // modelled on parseGitCredentials(); throws 'Configuration error: ...' on bad id (non-kebab, 'default'), duplicate id/resolved path, empty path, bad types, over-limit description; null/undefined -> undefined
function saveConfigField(field: string, value: unknown, configPath?: string): void
```

### Credential kinds (`credential-kinds.ts`)

Shared kind registry used by config parsing (and, in a later work package, the REST route). The config layer sits below git: this module must not import from `src/git`.

```typescript
const CREDENTIAL_KINDS: {
    token: CredentialKindDefinition<TokenCredentialEntry>;
    ssh:   CredentialKindDefinition<SshCredentialEntry>;
};

interface CredentialKindDefinition<E extends GitCredentialEntry> {
    kind: E['kind'];
    transport: 'https' | 'ssh';
    parseFields(raw: Record<string, unknown>, prefix: string): Omit<E, 'id' | 'label' | 'host'>; // throws 'Configuration error: {prefix}.{field} ...'
    toPublic(entry: E): PublicCredentialEntry;  // token kind: masks token via maskToken(); ssh kind: no secret to expose
}

function credentialToPublic(entry: GitCredentialEntry): PublicCredentialEntry  // dispatches on entry.kind
function maskToken(token: string): string   // '****' + last 4 chars; < 4 chars -> '****' (moved here from routes/config.ts)
function isGitCredentialKind(value: unknown): value is GitCredentialKind
const GIT_CREDENTIAL_KINDS: ReadonlyArray<GitCredentialKind>  // ['token', 'ssh']
const SSH_USER_PATTERN: RegExp
```

`parseGitCredentials()` dispatches on `kind`: a missing `kind` (and every entry of the legacy host-to-token map) is treated as `token`; unknown kinds are rejected; a `token` field on an `ssh` entry, or `sshUser`/`sshPort` on a `token` entry, is rejected with a field-specific error; IDs must be unique across kinds. `saveConfigField('gitCredentials', ...)` writes `kind` explicitly for every entry. Adding optional fields needs no config schema-version bump.

> **Security note — `saveConfigField` caller guard:** The `field` parameter is **not validated** inside `saveConfigField`. Any caller that passes user-supplied input for `field` (e.g. from an HTTP request body) **must** validate it against an explicit allowlist before calling this function. Example: `if (!['gitCredentials'].includes(field)) throw new Error('Invalid field')`. This guard belongs in the route handler, not in `saveConfigField` itself.

---

## Git Layer (`src/git/`)

### Types (`git.types.ts`)

```typescript
interface GitResult {
    exitCode: number;
    stdout: string;
    stderr: string;
}

interface GitStatusInfo {
    currentBranch: string | null;
    localCommits: number;
    unfetchedCommits: number;
    modifiedFiles: number;
    lastActivity: string | null;
    hasConflicts: boolean;
}

interface BranchInfo {
    name: string;
    isCurrent: boolean;
    isRemote: boolean;
    upstream?: string;
}

interface CloneOptions {
    depth?: number;
    branch?: string;
    bare?: boolean;
    timeoutMs?: number;
    filter?: 'blob:none';     // partial clone; omits blobs, fetched lazily on demand
    noCheckout?: boolean;     // skip working-tree population; pair with setSparseCheckout()
    env?: Record<string, string>;  // extra env for the git child (e.g. GIT_SSH_COMMAND from resolveSshBatchEnv())
}

interface PathStatusEntry {
    code: string;  // two-char XY status code from `git status --porcelain` (e.g. "M ", "??")
    path: string;  // path relative to the repository root
}

interface RunGitOptions {
    timeoutMs?: number;
    maxBufferBytes?: number;
    env?: Record<string, string>;  // merged as { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' }
}
```

> **`RunGitOptions.env`:** caller env reaches the git child, but `GIT_TERMINAL_PROMPT=0` and `GIT_ASKPASS=echo` are applied last and cannot be overridden, so git never prompts interactively.

> **`CloneOptions.filter`/`noCheckout`:** a server that does not support partial clone (`uploadpack.allowFilter` unset) rejects a `filter`-bearing clone with a message containing `FILTER_UNSUPPORTED_WARNING` (exported from `git-clone.ts`). `noCheckout` is intended to be paired with `setSparseCheckout()` (below) so only the desired paths are ever written to disk.

### CLI (`git-cli.ts`)

```typescript
function runGit(args: string[], cwd?: string, options?: RunGitOptions): Promise<GitResult>
function runGitOrThrow(args: string[], cwd?: string): Promise<string>
```

> **`runGitOrThrow()` credential stripping:** applies `stripEmbeddedCredentials()` (from `git-credentials.ts`) to `stderr` before interpolating it into the thrown `Error` message, so a credential-embedded URL that git echoes back in a failure message (e.g. `fatal: repository https://ghp_token@host/... not found`) is never exposed to a caller that surfaces the thrown message in logs or an API response.

### Remote URL parser (`remote-url.ts`)

```typescript
type RemoteTransport = 'https' | 'ssh' | 'file'
type RemoteStyle = 'url' | 'scp' | 'path'
interface ParsedRemoteUrl { transport: RemoteTransport; style: RemoteStyle; user?: string; host: string; port?: string; path: string }

function parseRemoteUrl(url: string): ParsedRemoteUrl | null
function formatRemoteUrl(parsed: ParsedRemoteUrl): string
function extractRemoteHost(url: string): string | null
```

Shared parser/formatter for remote URLs. Pure string handling (no filesystem or process access). Recognised forms: `https://[user@]host[:port]/path`, `ssh://[user@]host[:port]/path`, SCP `[user@]host:path`, `file://` URLs and absolute local paths. `parseRemoteUrl()` returns `null` for everything else: empty input, input containing whitespace or control characters, `ext::` style transports, plain `http`/`git`, IPv6-bracket SCP hosts, relative paths, and a malformed percent-escape in URL userinfo (it never throws).

- `host` is lowercased (empty string for `file`); `path` is kept as written, including any `.git` suffix. Passwords are never retained, only a user name.
- SCP parsing rejects a leading `-` in the user or host. `ssh://` userinfo with a leading `-` is **still accepted**, so any code spawning `ssh`/`git` with a parsed value must still pass `--` and re-validate (e.g. before `setRemoteUrl()`).
- `formatRemoteUrl(parseRemoteUrl(u))` round-trips well-formed `https`, `ssh://` (with port and user) and SCP URLs. Lossy cases: default ports are dropped, passwords are dropped, and a bare `https://host` gains a trailing `/`. Windows-style `C:\x` parses as SCP host `c`.
- `extractRemoteHost()` returns the host of `https`/`ssh` remotes (URL or SCP style), `null` for `file`, paths and unparseable input. Contrast with `extractHost()` in `git-credentials.ts`, which is HTTPS-only.
- Consumers: `normalizeRemoteUrl()` (behind `remoteUrlsMatch()`), the SCP branch of `isSafeStoreRepositoryUrl()` (`models/store/repository-reference.ts`, which still requires a user) and `extractHost()`. `inferSlugFromUrl()` in `utils/slug.ts` deliberately does not use it.

### Credentials (`git-credentials.ts`)

```typescript
function extractHost(url: string): string | null
function hostsEqual(a: string, b: string): boolean
function resolveCredential(url: string, credentials: GitCredentialEntry[], credentialId?: string): CredentialResolution
function injectCredentialToken(url: string, token: string): string
function hasEmbeddedCredentials(url: string): boolean
function stripEmbeddedCredentials(input: string): string

type CredentialMismatchReason = 'host' | 'transport'
type CredentialResolution =
    | { credential: GitCredentialEntry }
    | { mismatch: { credential: GitCredentialEntry; reason: CredentialMismatchReason } }
    | null
```

> **Note:** The legacy `injectCredentials()` function was removed. All call sites use the `resolveCredential()` + `injectCredentialToken()` pipeline.

**Credential resolution pipeline** — orchestrators do not call these directly; they go through `resolveRemoteAccess()` (see "Remote Access" below), which wraps the sequence:

```ts
const resolution = resolveCredential(repoUrl, config.gitCredentials, repo.credentialId);
// { credential } | { mismatch: { credential, reason } } | null
```

`resolveCredential` is transport-aware: `token` credentials serve HTTPS URLs and `ssh` credentials serve SCP-style and `ssh://` URLs. It applies two strategies in order:
1. **Explicit ID** (`credentialId` provided) — returns `{ credential }` for the entry whose `id` matches, `null` for a stale reference, or `{ mismatch }` when the credential does not fit the URL: `reason: 'transport'` (credential kind differs from the URL transport) or `reason: 'host'` (credential host differs from the URL host, compared via `hostsEqual()`).
2. **Auto-selection** (`credentialId` omitted) — filters by credential kind for the URL's transport plus host; returns the single match, or `null` for zero or multiple matches (ambiguous, evaluated per transport).

`extractHost()` still returns `null` for SSH URLs; use `extractRemoteHost()` (`remote-url.ts`) where an SSH host is needed.

> **Mismatches are typed, not silently accepted:** the former contract (no host cross-validation for an explicit `credentialId`) no longer applies. A mismatch is reported to the caller instead of returning the credential, and `resolveRemoteAccess()` turns it into a failure message that names both sides.

> **Host matching is case-insensitive:** `hostsEqual(a, b)` compares hostnames ignoring case (hostnames are case-insensitive per RFC 4343). `resolveCredential`'s auto-selection path and every host-comparison site in `server/routes/repositories.ts` (`buildCredentialOptionsResponse`, the host-incoherence auto-clear, and the `PUT /:id/credential` host-coherence guard) use `hostsEqual` rather than `===`, since `extractHost()` always returns a lowercased hostname while a stored `GitCredentialEntry.host` is only trimmed. `host` is additionally lowercased at storage time (`parseGitCredentials`, `PUT /api/config/credentials`) so newly-configured credentials are canonical; the case-insensitive comparison remains as defense-in-depth for any already-persisted mixed-case data.

> **`injectCredentialToken`:** Injects a pre-resolved token string as the WHATWG URL username. Token injection uses property assignment (`parsed.username = token`), not string concatenation — special characters are automatically percent-encoded.

> **`stripEmbeddedCredentials` contract:** Accepts an arbitrary string — not just a URL. Pure HTTPS URLs are sanitised via the WHATWG URL object (clean userinfo removal). All other inputs (non-HTTPS URLs, git prose error messages such as `"fatal: repository 'https://token@host/...' not found"`, and unparseable values) fall through to a regex scrub that replaces any `https?://…@` pattern with `https://***@`. Use this function on `gitResult.stderr` before surfacing it in API responses or logs.

### Clone (`git-clone.ts`)

```typescript
const FILTER_UNSUPPORTED_WARNING = 'filtering not recognized by server'

function isAllowedCloneUrl(url: string): boolean   // the clone-URL prefix allowlist (exported so the stricter store check reuses it rather than duplicating the list)
function cloneRepository(url: string, destination: string, options?: CloneOptions): Promise<GitResult>
function setSparseCheckout(repoPath: string, paths: string[]): Promise<GitResult>
```

> **`setSparseCheckout()`:** runs `sparse-checkout set --cone -- <paths>`; rejects (without invoking git) any path starting with `-`, resolving a `GitResult` with `exitCode: 128` in that case, consistent with `createBranch()`/`switchBranch()`'s validation-failure convention in `git-branch.ts`.

### Remote (`git-remote.ts`)

```typescript
function getRemoteUrl(repoPath: string, remote?: string): Promise<string | null>                 // remote defaults to "origin"
function setRemoteUrl(repoPath: string, url: string, remote?: string): Promise<GitResult>         // remote defaults to "origin"
function fetchBranch(repoPath: string, branch: string, options?: { filter?: 'blob:none'; timeoutMs?: number; env?: Record<string, string> }): Promise<GitResult>
function pushHead(repoPath: string, branch: string, options?: { timeoutMs?: number; env?: Record<string, string> }): Promise<GitResult>  // options object replaced the old positional timeoutMs
function mergeFastForward(repoPath: string, branch: string): Promise<GitResult>
function countAheadBehind(repoPath: string, branch: string): Promise<{ ahead: number; behind: number }>
function changedPathsBetween(repoPath: string, fromRef: string, toRef: string): Promise<string[]>
function remoteUrlsMatch(a: string, b: string): boolean
function probeRemote(url: string, options?: { timeoutMs?: number; env?: Record<string, string> }): Promise<RemoteProbeResult>
function classifyRemoteProbeFailure(stderr: string, host?: string): RemoteProbeFailure          // pure, no I/O

type RemoteProbeFailureCategory = 'host-key-unknown' | 'host-key-changed' | 'permission-denied' | 'not-found' | 'unreachable' | 'timeout' | 'other'
interface RemoteProbeFailure { category: RemoteProbeFailureCategory; hint: string }             // hint is always non-empty
interface RemoteProbeResult { ok: boolean; exitCode: number; stderr: string; failure?: RemoteProbeFailure }  // failure present only when ok is false
```

> **Safe-refname validation:** every `branch`/`fromRef`/`toRef` argument above is validated against a shared pattern (`^[A-Za-z0-9._/-]+$`, rejecting a leading `-` and any `..` segment) before being interpolated into a refspec or passed as a positional ref argument. An invalid value resolves immediately (`GitResult` with `exitCode: 128`, or `{ ahead: 0, behind: 0 }` / `[]` for the non-`GitResult` functions) without invoking git.
>
> **`fetchBranch()`/`pushHead()`:** operate on one explicit branch via a literal refspec (`+refs/heads/<branch>:refs/remotes/origin/<branch>` for fetch, `HEAD:refs/heads/<branch>` for push) rather than git's default "whatever is configured" behavior used by `fetchRemote()` in `git-branch.ts`.
>
> **`setRemoteUrl()` — SECURITY:** when `url` embeds a credential token, that token is written to `.git/config` on disk for as long as the URL remains configured. A caller that temporarily points `origin` at an authenticated URL (to pair with `fetchBranch()`/`pushHead()`) must restore the plain URL via a second `setRemoteUrl()` call immediately afterward.
>
> **`remoteUrlsMatch()`:** normalises both URLs before comparing — strips embedded credentials, lowercases the hostname, and drops a trailing `/` and/or `.git` suffix. Built on `parseRemoteUrl()` (`remote-url.ts`), so it handles HTTPS, `ssh://` and SCP-style SSH URLs (`git@host:org/repo.git`); forms the parser rejects (plain `http`/`git`, relative paths) fall back to a lowercased, suffix-trimmed string comparison.
>
> **`probeRemote()`:** runs `git ls-remote --heads -- <url>` through `runGit()` (argv spawn, no shell). The URL is validated with `isAllowedCloneUrl()` (`git-clone.ts`) first; a disallowed URL resolves as `{ ok: false, exitCode: 128, failure.category: 'other' }` without spawning git. Spawn-level failures (e.g. git missing from PATH) reject. `options.env` is passed to git (e.g. `GIT_SSH_COMMAND`); `timeoutMs` is optional. On success the result is `{ ok: true, exitCode: 0, stderr: '' }`. On failure `stderr` is passed through `stripEmbeddedCredentials()` and classified with the host parsed from the credential-stripped URL.
>
> **`classifyRemoteProbeFailure()`:** pure stderr-to-category mapper. Checks run most-specific-first because messages overlap (a changed host key also ends in "Host key verification failed"): `host-key-changed`, `host-key-unknown`, `timeout`, `permission-denied` (SSH publickey and HTTPS authentication failures), `not-found`, `unreachable`, then the `other` fallback. The optional `host` makes the `host-key-unknown` and `permission-denied` hints concrete (`ssh -T git@{host}`); when omitted, a `<host>` placeholder is used. **Hints interpolate the remote host, so GUI consumers must escape them when rendering.**

### Branch (`git-branch.ts`)

```typescript
function listBranches(repoPath: string): Promise<BranchInfo[]>
function getCurrentBranch(repoPath: string): Promise<string | null>
function getDefaultBranch(repoPath: string): Promise<string>
function createBranch(repoPath: string, branchName: string): Promise<GitResult>
function switchBranch(repoPath: string, branchName: string): Promise<GitResult>
function branchExists(repoPath: string, branchName: string, remote?: string): Promise<boolean>
function fetchRemote(repoPath: string, remote?: string, timeoutMs?: number): Promise<GitResult>  // resolves the BatchMode env itself via resolveRepoSshBatchEnv()
```

### Non-interactive SSH (`git-ssh.ts`)

Single rule for every remote-reaching git call (clone, `fetchBranch()`, `pushHead()`, `fetchRemote()` incl. status polling): for an SSH remote, set `GIT_SSH_COMMAND=ssh -o BatchMode=yes` so ssh never prompts on `/dev/tty` and blocks until timeout. It is never set over a user-configured ssh command.

```typescript
const SSH_BATCH_MODE_COMMAND = 'ssh -o BatchMode=yes'
function resolveSshBatchEnv(url: string, opts?: { repoPath?: string }): Promise<Record<string, string>>
function resolveRepoSshBatchEnv(repoPath: string, remote: string): Promise<Record<string, string>>
```

> Both return `{ GIT_SSH_COMMAND: SSH_BATCH_MODE_COMMAND }` only for SSH URLs (SCP-style and `ssh://`) when `process.env.GIT_SSH_COMMAND` is unset and no effective `core.sshCommand` exists; otherwise `{}` (HTTPS, `file://`, either already set, or any config-lookup failure other than git's "not set" exit 1; an empty `core.sshCommand` value counts as unset). `resolveSshBatchEnv()` without `repoPath` reads only the `--global` scope (use before a clone); with `repoPath` it reads all scopes in that repository. `resolveRepoSshBatchEnv()` reads `remote.<remote>.url` and `core.sshcommand` in one `git config --get-regexp` call (remote name regex-escaped) and returns `{}` for a non-repository or missing remote.

### Status (`git-status.ts`)

```typescript
function getGitStatus(repoPath: string): Promise<GitStatusInfo>
function fetchAndGetStatus(repoPath: string, timeoutMs?: number): Promise<GitStatusInfo>
```

### Commit (`git-commit.ts`)

```typescript
interface CommitIdentity {
    name: string;
    email: string;
}

function getPathStatus(repoPath: string, pathspec: string): Promise<PathStatusEntry[]>
function stagePaths(repoPath: string, pathspec: string): Promise<GitResult>
function commitPaths(repoPath: string, pathspec: string, message: string, identity: CommitIdentity): Promise<GitResult>

// Milestone 2 — executable-bit fix-up and staged-index commit, used by commitAndPush() (below).
function getIndexModes(repoPath: string, pathspec: string): Promise<Map<string, string>>   // ls-files -s -z; empty map on failure/rejected pathspec
function setIndexExecutable(repoPath: string, paths: readonly string[], executable: boolean): Promise<GitResult>   // update-index --chmod=(+|-)x
function getStagedPaths(repoPath: string): Promise<string[]>   // diff --cached --name-only -z; empty array on failure
function commitStaged(repoPath: string, message: string, identity: CommitIdentity): Promise<GitResult>   // plain `commit -m`, no pathspec
```

> Unlike `getGitStatus()` (whole working tree), `getPathStatus()`/`stagePaths()`/`commitPaths()`/`getIndexModes()` are scoped to a single `pathspec` (passed to git after a literal `--` separator), for callers that manage one narrow, well-known set of files (e.g. the `.workspace/info.json` sync artifact) without being influenced by unrelated changes elsewhere in the repository.
>
> **`commitPaths()`:** runs `-c user.name=<name> -c user.email=<email> commit -m <message> -- <pathspec>` — the `identity` is a one-off config override for this single invocation only and is never written to the repository's persisted `user.name`/`user.email` config. Rejects (without invoking git, resolving `exitCode: 128`) an empty/whitespace-only `message`, or an `identity` field that is empty, contains a newline, or starts with `-`. Still exported for compatibility, but no longer called from `commitAndPush()` (Milestone 2) — see `commitStaged()`, below.
>
> **`getIndexModes()` / `setIndexExecutable()` / `getStagedPaths()` / `commitStaged()` (Milestone 2):** added so `commitAndPush()` can commit the POSIX executable bit reliably across platforms — `update-index --chmod` is an index-only change, and `commitPaths()`'s pathspec commit rebuilds the listed entries from the working tree, which discards that change under `core.filemode=false` (verified empirically against git 2.56.0: the pathspec sequence records `100644`, committing the staged index directly records `100755`). `getIndexModes()` reads the staged mode for every path under a pathspec (`ls-files -s -z`, NUL-separated so any path parses unambiguously); `setIndexExecutable()` flips `+x`/`-x` on already-staged paths, no-op success (`exitCode: 0`) for an empty `paths` array without spawning git; `getStagedPaths()` lists everything currently staged (`diff --cached --name-only -z`), used by `commitAndPush()` to guard against committing anything outside `.workspace/`; `commitStaged()` is `commitPaths()`'s pathspec-free twin — same identity/message validation, same `exitCode: 128`/`fatal: ...` rejection shape, but commits whatever is already staged. Unlike `setIndexExecutable()`/`commitStaged()` (which return a `GitResult` with `exitCode: 128` for a rejected argument), `getIndexModes()`/`getStagedPaths()` have no `GitResult` to report through and fail quiet — an empty `Map`/array — for a rejected `-`-prefixed pathspec or a failing git call, mirroring `getPathStatus()`'s existing "empty on failure" convention; `getStagedPaths()` additionally takes no path/pathspec parameter at all, so it has nothing to reject.

---

## Error Log (`src/error-log/`)

### Types (`error-log.types.ts`)

```typescript
type ErrorSeverity = 'error' | 'warning' | 'audit' | 'info';

interface ErrorLogContext {
    ProjectId?: string;
    WorkspaceId?: string;
    RepositoryId?: string;
}

interface ErrorLogEntry {
    Id: number;             // Auto-incremented unique numeric identifier
    Timestamp: string;      // ISO 8601 UTC timestamp assigned by append()
    Severity: ErrorSeverity;
    Source: string;         // Subsystem or component that produced the entry
    Operation: string;      // Operation being performed when the error occurred
    Context: ErrorLogContext;
    Message: string;
    Details?: string;       // Optional structured detail (stack trace, raw output, etc.)
}

interface ErrorLogStore extends BaseStore {
    Entries: ErrorLogEntry[];
}

const DEFAULT_MAX_ERROR_LOG_ENTRIES = 500;  // Default FIFO eviction cap — overridden by AppConfig.maxErrorLogEntries

interface ErrorLogListOptions {
    severity?: ErrorSeverity;   // Filter by severity; omit to return all
    source?: string;            // Exact-match filter on Source; omit to return all
    limit?: number;             // Max entries to return; omit to return all matching.
                                // limit=0 → empty entries, total unaffected.
                                // Negative limit: passed directly to Array.slice(0, limit) —
                                //   returns all entries *except* the final |limit| entries
                                //   (e.g. limit=-1 on 50 entries returns 49, not 0).
    offset?: number;            // Zero-based offset into filtered results (default: 0).
                                // offset ≥ total → empty entries, total unaffected.
                                // Negative offset treated as 0 (slice semantics).
}

interface ErrorLogListResult {
    entries: ErrorLogEntry[];   // Paged entries (after filtering and pagination)
    total: number;              // Total matching entries before pagination (post-filter)
}
```

### Manager (`error-log.manager.ts`)

```typescript
class ErrorLogManager {
    constructor(config: AppConfig)

    append(entry: Omit<ErrorLogEntry, 'Id' | 'Timestamp'>): ErrorLogEntry
    list(options?: ErrorLogListOptions): ErrorLogListResult
    getById(id: number): ErrorLogEntry | undefined
    sources(): string[]  // sorted distinct Source values
    clear(): void
}
```

> **No barrel index:** Import directly from the source files — `error-log.types.js` and `error-log.manager.js`. No `index.ts` exists for this module.

---

## Models (`src/models/`)

### Repository

#### Types (`repository.types.ts`)

```typescript
interface Repository {
    Id: string;
    Name: string;
    Url: string;
    credentialsStripped?: boolean; // transient — set by add(), not persisted
    LastRefreshedAt?: string;      // ISO 8601 — written by touchRefreshTimestamp(); absent until first manual refresh
    CredentialId?: string;         // references GitCredentialEntry.id; absent = auto-select by host match
    Description?: string;          // optional, user-entered; trimmed and capped at MAX_REPOSITORY_DESCRIPTION_LENGTH; absent when never set or cleared
    InfoSync?: RepositoryInfoSyncSettings; // opt-in `.workspace/info.json` sync settings; absent when never configured
}

interface RepositoryInfoSyncSettings {
    Enabled: boolean;
    LastWrittenHash?: string; // hash of the last `.workspace/info.json` content written by the tool; absent until first sync write
    LastSyncedAt?: string;    // ISO 8601 — absent until first sync write
}

interface RepositoryStore extends BaseStore {
    Repositories: Repository[];
}
```

> **Schema version note:** `CredentialId`, `Description` and `InfoSync` are optional field additions. Per the `BaseStore` versioning policy (see `storage.types.ts`), adding an optional field is backward-compatible — existing `repositories.json` files that lack the field remain valid. No `SCHEMA_VERSION` bump is required.

> **`InfoSync` grouping:** the opt-in sync settings (enabled flag, last-written hash, last-synced timestamp) are grouped under one optional `Repository.InfoSync` field rather than as flat top-level fields, so there is a single field to destructure away when clearing and a single home for any future machine-local sync setting.

#### Manager (`repository.manager.ts`)

```typescript
class RepositoryManager {
    constructor(config: AppConfig)

    list(): Repository[]
    getById(id: string): Repository | undefined
    exists(id: string): boolean
    add(params: { url: string; name?: string; id?: string; description?: string }): Repository
    update(id: string, params: { name: string; url?: string; description?: string }): Repository
    remove(id: string): void
    updateCredential(id: string, credentialId: string | null): Repository
    updateRemote(id: string, remote: { url: string; credentialId: string | null }): Repository
    touchRefreshTimestamp(id: string): Repository
    setInfoSyncSettings(id: string, settings: RepositoryInfoSyncSettings | null): Repository
    recordInfoSyncWrite(id: string, hash: string): Repository
}
```

> **Private `mutate(id, operationLabel, fn)` helper:** consolidates the repeated `load → findIndex → NotFoundError → fn → save` sequence shared by `update()`, `updateCredential()`, `touchRefreshTimestamp()`, `setInfoSyncSettings()` and `recordInfoSyncWrite()`. `fn` receives `(existing, store)` — the full store is passed alongside the existing record so a mutator can run a cross-repository check (e.g. `update()`'s duplicate-URL scan) inside the same load/save transaction instead of a separate `load()` call. `operationLabel` is interpolated into the `NotFoundError` message as `` Cannot ${operationLabel}: repository with ID "${id}" does not exist. `` — each of the five mutators' error message text is unchanged from before this consolidation.

> **`setInfoSyncSettings()`:** sets the `InfoSync` group to the given `RepositoryInfoSyncSettings`, or pass `null` to remove the `InfoSync` key entirely (destructured out, not set to `undefined`), reverting the repository to the "info sync never configured" state. Throws `NotFoundError` if the repository ID does not exist.

> **`recordInfoSyncWrite()`:** records a successful `.workspace/info.json` sync write by setting `InfoSync.LastWrittenHash` to the given hash and `InfoSync.LastSyncedAt` to the current UTC timestamp, preserving `InfoSync.Enabled`. Throws `NotFoundError` if the repository ID does not exist, and a plain `Error` if the repository has no `InfoSync` settings configured — info sync must be enabled via `setInfoSyncSettings()` first.

> **`update()` preserves `InfoSync`:** since `update()`'s `mutate()` callback spreads `{ ...existing, Name: params.name, ... }`, an unrelated `Name`/`Url`/`Description` edit leaves any existing `InfoSync` group untouched.

> **`Description` handling in `add()`/`.update()`:** `params.description` is trimmed via the shared `normalizeDescription()` helper (`src/utils/description.ts`) and validated against `MAX_REPOSITORY_DESCRIPTION_LENGTH` (500, `config.constants.ts`), throwing a plain `Error` naming the limit when exceeded. In `add()`, the field is set on the new record only when the trimmed value is non-empty; omitting `description` leaves it unset. In `update()`, supplying `description` trims and stores it when non-empty, but supplying an empty or whitespace-only string **removes** the `Description` key from the record entirely (not persisted as `""`); omitting `description` leaves the existing stored value untouched. Wired through the REST layer (`POST`/`PUT /api/repositories(/:id)`, see `rest-api.md`) with a route-level `validateDescription()` pre-check, and surfaced in the GUI's repository modal, list, and detail views (`normaliseRepo()`, `showRepositoryModal`, `repositories.js`, `repository-detail.js` — see `gui-frontend.md`).

> **`updateCredential()`:** Associates or removes a named credential on a repository. Pass a `credentialId` string to pin the repository to a specific `GitCredentialEntry`; pass `null` to clear the association and revert to host-based auto-selection at runtime. When `null` is passed, the `CredentialId` key is removed entirely from `repositories.json` (not set to `undefined`) so the JSON remains clean. Throws `NotFoundError` if the repository ID does not exist. See `Repository.CredentialId` for the auto-selection fallback behaviour.

> **`updateRemote()`:** sets `Url` and `CredentialId` together in one `mutate()` transaction (label `update remote`, so the not-found message follows the usual pattern). The URL is trimmed and embedded credentials are stripped (`credentialsStripped: true` on the returned record when that happened); a duplicate of another repository's `Url` is rejected in the same transaction by strict `===` comparison. `credentialId: null` removes the `CredentialId` key. Used by `CredentialSwitchOrchestrator`; `update()` and `updateCredential()` stay registry-only.

> **`update()`'s optional `url`:** When `url` is provided, it is trimmed and any embedded credentials are stripped (mirroring `add()`'s URL-handling pattern), then checked for duplicates against every other repository's `Url`, self-excluded by `Id`. Returns the repository spread with `credentialsStripped: true` when stripping occurred (transient, not persisted). Throws `NotFoundError` if the ID does not exist, or a plain `Error` if the cleaned URL duplicates another repository's URL. When `url` is omitted, behavior is unchanged (name-only update). **Known gap:** an empty or whitespace-only `url` is silently persisted with no rejection, unlike `add()`'s empty-slug guard — callers passing raw form input should validate non-empty before calling.

### Repository Files (Milestone 2)

#### Model (`repository-file.ts`) — pure module (no fs)

```typescript
// Builds on the scope-neutral rules in src/models/file-definition.ts, the same way
// project/custom-file.ts does. No re-exports of the shared helpers — a later
// orchestration WP (folder read/write) imports file-definition.ts directly.
const REPOSITORY_FILE_MAX_CONTENT_BYTES = 256 * 1024   // alias of FILE_DEFINITION_MAX_CONTENT_BYTES
const REPOSITORY_FILE_MAX_LABEL_LENGTH = 120            // alias of FILE_DEFINITION_MAX_LABEL_LENGTH
const REPOSITORY_FILE_MAX_DESCRIPTION_LENGTH = 1000     // alias of FILE_DEFINITION_MAX_DESCRIPTION_LENGTH
const REPOSITORY_FILE_MAX_COUNT = 64                    // max files per repository
const RESERVED_REPOSITORY_FILE_SEGMENTS: readonly string[]   // ['.git'] — reserved at any path depth, case-insensitive

interface RepositoryFile {
    Id: string;            // UUID, machine-local; never written to info.json
    Directory: string;     // relative to the repo's `.workspace/files/` folder, '/' separators, '' = root
    FileName: string;      // with extension; never contains a separator
    Label: string;
    Description: string;
    Content: string;       // UTF-8 text, max 256 KB
    Executable: boolean;   // explicit (unlike CustomFile); defaults from isExecutableFile() when input omits it
    ListInAgents: boolean; // default false
    DateModified: string;  // machine-local; not hashed
}
interface RepositoryFileInput { Directory: string; FileName: string; Label: string; Description: string; Content: string; Executable?: boolean; ListInAgents: boolean }

repositoryFileRelativePath(file: Pick<RepositoryFile, 'Directory' | 'FileName'>): string
validateRepositoryFileInput(input: RepositoryFileInput, others: readonly RepositoryFile[]): Omit<RepositoryFileInput, 'Executable'> & { Executable: boolean }
    // throws Error with a user-presentable message; checks (in order): others.length >= REPOSITORY_FILE_MAX_COUNT,
    // label, description, file name, directory segment rules, RESERVED_REPOSITORY_FILE_SEGMENTS (any depth,
    // case-insensitive), case-insensitive path-uniqueness against `others`, content size/binary.
    // Resolves Executable from isExecutableFile(FileName, Content) when input.Executable is undefined.
validateRepositoryFileSet(files: readonly RepositoryFile[]): RepositoryFile[]
    // Folds validateRepositoryFileInput() over `files` in order (each file validated against the
    // already-normalised files preceding it), so the count cap, case-insensitive uniqueness, and every
    // per-file rule all run exactly as for a single add()/update(). The one choke point every set-level
    // mutator (RepositoryFileManager.replaceAll()) validates through.
    // Returns the normalised files, Id/DateModified preserved from the input.
    // throws Error on the first violation: validateRepositoryFileInput()'s message, prefixed `File "<path>": `
    // with the offending file's own (pre-normalisation) relative path.
repositoryFileMetadataProblem(meta: { Label: string; Description: string }): string | undefined
    // Checks Label (required, length-capped) then Description (length-capped) via validateLabel()/
    // validateDescription() directly — undefined when both are valid, else the first violation's message.
```

> **`others.length >= REPOSITORY_FILE_MAX_COUNT` invariant:** `others` always excludes the file being edited (both for `add()`, where it is every existing file, and `update()`, where it is every file except the one being renamed/edited), so the same check is correct for both operations — adding a 65th file is rejected, but editing an existing file while the repository already holds exactly 64 is not.

#### Manager (`repository-file.manager.ts`)

```typescript
interface RepositoryFileStore extends BaseStore { Files: RepositoryFile[] }   // { storageFolder}/repository-files/{repoId}.json

class RepositoryFileManager {
    constructor(config: AppConfig, repositoryManager: RepositoryManager)

    list(repoId: string): RepositoryFile[]
    get(repoId: string, fileId: string): RepositoryFile
    add(repoId: string, input: RepositoryFileInput): RepositoryFile
    update(repoId: string, fileId: string, input: RepositoryFileInput): { previous: RepositoryFile; updated: RepositoryFile }
    remove(repoId: string, fileId: string): RepositoryFile       // returns the removed definition
    replaceAll(repoId: string, files: RepositoryFile[]): void    // used by import; validates `files` via validateRepositoryFileSet() before storing — throws Error on the first violation, nothing is written
    removeStore(repoId: string): void                            // deletes repository-files/{repoId}.json; no-op if absent; used by the deletion cascade
}
```

> **Storage:** one JSON document per repository at `{storageFolder}/repository-files/{repoId}.json`, mirroring the `projects/{id}.json` per-aggregate pattern. `repositories.json` is never read or written by this manager — `repositoryManager` is injected solely to validate that a given `repoId` exists (via `exists()`) before every operation except `removeStore()`. Stateless like every other manager: re-reads the relevant store from disk on each call. The `repository-files/` directory is created lazily by `writeJsonFile()`.

> **Private `mutate(repoId, fileId, operationLabel, fn)` helper:** backs `update()` and `remove()`, following the `RepositoryManager.mutate()` convention (`constraints.md`). `fn` receives `(existing, store)` and returns either the replacement `RepositoryFile` or `null` to delete it; `store` is passed so `update()`'s case-insensitive path-uniqueness check (via `validateRepositoryFileInput()`) runs against the file's siblings inside the same load/save cycle. Throws `NotFoundError` (repository, then file ID) with `operationLabel` interpolated as `` Cannot ${operationLabel}: ... ``.

> **`removeStore()` skips the repository-existence check** that every other method performs — it must stay usable from the deletion cascade whether called before or after the repository record itself is removed from `repositories.json`. Because it therefore cannot rely on `assertRepositoryExists()` to guarantee `repoId` is a kebab-case value already persisted in `repositories.json` (the guarantee every other method gets for free), it validates `repoId` itself via `isValidKebabCase()` and additionally confirms the resolved store path stays lexically contained under `repository-files/` (`isLexicallyContained()`, `path-guard.ts`) before touching the filesystem — closing a path-traversal gap (CWE-22/CWE-73) flagged by security audit. Either check failing is a silent no-op, not a thrown error, matching the existing "no-op when absent" contract.

### Project

#### Types (`project.types.ts`)

```typescript
interface ProjectWorkspace {
    Description: string;
    DateCreated: string;
    DateModified: string;
    Notes?: string;         // Optional free-text notes. Absent on pre-existing records — reads as '' via WorkspaceManager.
    Directives?: AgentDirective[];  // Workspace-scope agent directives; absent on older records (reads as []). Travels with renameWorkspace(), dropped by removeWorkspace(). No SCHEMA_VERSION bump.
}

interface ProjectData {
    Id: string;
    Name: string;
    Description: string;
    DateCreated: string;
    DateModified: string;
    Repositories: string[];
    Workspaces: Record<string, ProjectWorkspace>;
    CustomFiles?: CustomFile[];  // Files copied into every workspace; absent on older records (reads as []). No SCHEMA_VERSION bump.
    Directives?: AgentDirective[];  // Project-scope agent directives (apply to every workspace); absent on older records (reads as []). No SCHEMA_VERSION bump.
    RepositoryRoles?: Record<string, string>;  // Optional per-project "Role / relations" text keyed by repository ID; absent on older records (reads as {}). Removed with the repository. No SCHEMA_VERSION bump.
    LastActivity?: string;  // ISO 8601 — most recent activity timestamp; updated by updateLastActivity(), does NOT affect DateModified
    SchemaVersion: number;
}

// src/models/project/custom-file.ts — pure module (no fs): type, validation, executable/line-ending policy
// Generic rules (path-segment safety, directory normalisation, label/description/content
// validation, the executable heuristic, the line-ending policy) live in the scope-neutral
// src/models/file-definition.ts (see "File Definition", below) and are re-exported here
// under their established public names — custom-file.ts no longer defines them itself.
interface CustomFile {
    Id: string;            // UUID, stable across path/name edits
    Directory: string;     // relative to workspace root, '/' separators, '' = root
    FileName: string;      // with extension; never contains a separator
    Label: string;
    Description: string;
    Content: string;       // UTF-8 text, max 256 KB
    ListInAgents: boolean; // default false — lists the file in the workspace AGENTS.md
    LineEnding?: 'lf' | 'crlf'; // optional; absent = default policy (applyLineEndingPolicy); persisted only when present
    DateModified: string;
}
type CustomFileInput = Omit<CustomFile, 'Id' | 'DateModified'>;

validateCustomFileInput(input: CustomFileInput, others: readonly CustomFile[]): CustomFileInput  // throws Error with a user-presentable message; calls validateFileLocation()
validateFileLocation(fileName: string, directory: string): { fileName: string; directory: string }  // trimmed/normalised file name + directory; throws Error on separators, '..', absolute/drive-letter paths, reserved names. No label, reserved-root-name or collision checks
normaliseDirectory(raw: string): string          // re-exported from file-definition.ts
customFileRelativePath(file: Pick<CustomFile, 'Directory' | 'FileName'>): string
isExecutableFile(fileName: string, content: string): boolean   // re-exported from file-definition.ts; .sh/.bash/.zsh/.ksh/.command or '#!' shebang
applyLineEndingPolicy(fileName: string, content: string): string // re-exported from file-definition.ts; .bat/.cmd → CRLF; executable shell files → LF; others as typed
const RESERVED_ROOT_FILE_NAMES: readonly string[]               // README.md, AGENTS.md, CLAUDE.md
// file-definition.ts also exports the per-file line-ending setting (not yet used by the writer, which still calls applyLineEndingPolicy):
type LineEndingSetting = 'lf' | 'crlf'
const LINE_ENDING_SETTINGS: readonly LineEndingSetting[]
isLineEndingSetting(value: unknown): value is LineEndingSetting
defaultLineEndingFor(fileName: string): LineEndingSetting        // .bat/.cmd/.ps1 → 'crlf', else 'lf' (case-insensitive)
applyLineEnding(content: string, setting: LineEndingSetting | undefined, fileName: string): string  // 'lf'/'crlf' normalise every ending (incl. mixed, lone CR); undefined → applyLineEndingPolicy

// src/models/file-definition.ts — scope-neutral file-definition rules shared by every file-storing
// feature (today: project custom files; Milestone 2 adds repository-level custom files on top of
// the same module). No notion of "project" or "repository" — describes what makes a user-supplied
// file name, directory, label, description, and content safe and well-formed, independent of where
// the file is stored. Pure module (no fs).
const FILE_DEFINITION_MAX_CONTENT_BYTES = 256 * 1024
const FILE_DEFINITION_MAX_LABEL_LENGTH = 120
const FILE_DEFINITION_MAX_DESCRIPTION_LENGTH = 1000

checkPathSegment(segment: string, what: string): string | undefined   // returns an error message, or undefined when `segment` is a safe single path component on every supported OS; `what` is the human-readable label used at the start of the message (e.g. "File name", "Directory")
normaliseDirectory(raw: string): string          // trims, converts '\' to '/', strips leading './' and surrounding slashes; does not validate
joinRelativePath(directory: string, fileName: string): string   // joins a normalised directory (may be '' for the root) and fileName
validateLabel(rawLabel: string, maxLength: number): string      // throws Error when empty or over maxLength; returns the trimmed label
validateDescription(rawDescription: string, maxLength: number): string   // throws Error when over maxLength; returns the trimmed description (empty allowed)
validateFileContent(content: string, maxBytes: number): void    // throws Error on content exceeding maxBytes (UTF-8 byte size) or containing a NUL byte
isExecutableFile(fileName: string, content: string): boolean    // true for .sh/.bash/.zsh/.ksh/.command extensions, or any content starting with a '#!' shebang
applyLineEndingPolicy(fileName: string, content: string): string // .bat/.cmd → CRLF; executable shell files → LF (a CRLF shebang breaks execution); others kept as typed

> **Why limits are passed as parameters, not imported constants:** `validateLabel()`/`validateDescription()`/`validateFileContent()` take `maxLength`/`maxBytes` as call arguments rather than reading the `FILE_DEFINITION_MAX_*` constants directly, keeping the module scope-neutral so a future caller (e.g. a repository-level custom file with different limits) can pass its own. `custom-file.ts` re-exports `CUSTOM_FILE_MAX_CONTENT_BYTES`/`CUSTOM_FILE_MAX_LABEL_LENGTH`/`CUSTOM_FILE_MAX_DESCRIPTION_LENGTH` as aliases of the shared constants and passes them in at each call site; `validateCustomFileInput()`'s check order (label, description, file name, directory, path-collision, content) is unchanged from before the extraction, so every error message and its precedence stay byte-identical.

interface ProjectIndexEntry {
    Id: string;
    Name: string;
    StoreId?: string;   // set by ProjectManager.list(): the owning store ('default' for the built-in store)
}

interface ProjectIndex extends BaseStore {
    Projects: ProjectIndexEntry[];
}
```

#### Manager (`project.manager.ts`)

```typescript
class ProjectManager {
    constructor(config: AppConfig, repositoryManager: RepositoryManager, registry?: StoreRegistry)   // registry defaults to new StoreRegistry(config, { repositories: repositoryManager })

    list(): ProjectIndexEntry[]                                   // merged entries across all stores, each with StoreId
    listUnavailableStores(): Array<{ storeId: string; rootPath: string; status: string }>   // registered stores whose status is `unavailable` or `invalid-marker`; lets cascades name the stores they could not check
    getStoreIdOf(projectId: string): string                       // owning store ID, even when that store is unavailable; unknown project throws NotFoundError
    assertWritable(projectId: string): void                       // NotFoundError for an unknown ID; StoreUnavailableError / StoreReadOnlyError when the owning store cannot take a write
    assertIdFree(id: string): void                                // plain Error when the ID is invalid, owned by a store (message names it) or an orphaned {projectsFolder}/{id} folder exists; writes nothing
    getById(id: string): ProjectData | undefined
    create(name: string, repositoryIds: string[], description?: string, id?: string, storeId?: string): ProjectData   // default store when storeId omitted; unknown store throws NotFoundError, unavailable/read-only store throws; calls assertIdFree()
    update(id: string, changes: { Name?: string; Description?: string }): ProjectData
    rename(oldId: string, newId: string): ProjectData
    remove(id: string): void
    addRepository(projectId: string, repositoryId: string): ProjectData
    removeRepository(projectId: string, repositoryId: string): ProjectData
    updateLastActivity(id: string, value: string): void  // Sets LastActivity (ISO 8601 string from git commit timestamp) without touching DateModified; delegates to backend.writeLocalState(id, { LastActivity }); returns silently on StoreUnavailableError, unknown id or unchanged value
    addWorkspace(projectId: string, workspaceId: string, workspace: ProjectWorkspace): ProjectData
    updateWorkspace(projectId: string, workspaceId: string, changes: Partial<Pick<ProjectWorkspace, 'Description' | 'DateModified' | 'Notes'>>): ProjectData   // bumps project DateModified; for a folder-store project, Notes go only to the machine-local overlay after the shared write
    setWorkspaceNotes(projectId: string, workspaceId: string, notes: string): ProjectData   // Notes-only write; folder store: writeLocalState only, no DateModified bump, project.json untouched; default store: load-modify-save with workspace and project DateModified bumped. Unknown project or workspace throws NotFoundError
    removeWorkspace(projectId: string, workspaceId: string): ProjectData   // folder store: also clears the workspace's overlay note
    renameWorkspace(projectId: string, oldId: string, newId: string, dateModified: string): ProjectData   // folder store: shared write first, then overlay re-key { [oldId]: null, [newId]: note }; a failing overlay write propagates and leaves the note under the old key; throws a plain `Error` before loading anything when `newId` fails `isValidWorkspaceId()` (same rule `WorkspaceManager` enforces)
    moveToStore(projectId: string, targetStoreId: string): ProjectData   // copy (target.write + writeLocalState), verify shared and local data, then source.remove; see note below
    listCustomFiles(projectId: string): CustomFile[]
    addCustomFile(projectId: string, input: CustomFileInput): CustomFile              // validates via validateCustomFileInput()
    updateCustomFile(projectId: string, fileId: string, input: CustomFileInput): { previous: CustomFile; updated: CustomFile }
    removeCustomFile(projectId: string, fileId: string): CustomFile                   // returns the removed definition
    // Workspace-level custom files (ProjectWorkspace.CustomFiles): written into that one workspace only.
    // Same validation as project files; the path must also differ from every project file and the workspace's other files,
    // and addCustomFile()/updateCustomFile() now also reject a path used by any workspace file. Unknown project/workspace/file -> NotFoundError.
    listWorkspaceCustomFiles(projectId: string, workspaceId: string): CustomFile[]
    addWorkspaceCustomFile(projectId: string, workspaceId: string, input: CustomFileInput): CustomFile
    updateWorkspaceCustomFile(projectId: string, workspaceId: string, fileId: string, input: CustomFileInput): { previous: CustomFile; updated: CustomFile }
    removeWorkspaceCustomFile(projectId: string, workspaceId: string, fileId: string): CustomFile
    transferCustomFile(source: CustomFileOwner, fileId: string, target: CustomFileOwner, mode: CustomFileTransferMode, overrides?: { Directory?: string; FileName?: string }): { created: CustomFile; removed?: CustomFile }  // copy|move to another owner of the SAME level (project→project, workspace→workspace of one project); target validated like an add; a move = add to target, then remove source (failure leaves the source intact); throws on level mismatch / same-owner move / bad mode
    createCustomFileFromTemplate(template: FileTemplate, target: CustomFileOwner, path: { directory: string; fileName: string }): CustomFile  // add-half of template use: label/description/content/ListInAgents from the template at the passed path, fresh Id, no provenance; collisions, reserved names and limits as for add; caller resolves, gates and classifies
    listDirectives(projectId: string, scope: DirectiveScope): AgentDirective[]        // [] when the scope has none
    addDirective(projectId: string, scope: DirectiveScope, input: AgentDirectiveInput): AgentDirective   // validates via validateDirectiveInput(); UUID Id
    updateDirective(projectId: string, scope: DirectiveScope, directiveId: string, input: AgentDirectiveInput): AgentDirective
    removeDirective(projectId: string, scope: DirectiveScope, directiveId: string): AgentDirective      // returns the removed directive
    getRepositoryRoles(projectId: string): Record<string, string>                     // copy; {} when none. Unknown project throws NotFoundError
    setRepositoryRole(projectId: string, repositoryId: string, text: string): string  // validateRepositoryRole(); '' clears the entry; returns stored text. Repository must be listed on the project (else NotFoundError); refreshes DateModified
}
```

> **`moveToStore()`:** throws `NotFoundError` for an unknown project or store, a plain `Error` when the project already lives in the target (unless `holdersOf()` shows an interrupted earlier move, which is then resumed with the other holder as source), `StoreUnavailableError`/`StoreReadOnlyError` when the target or the source's store is not `ready` or the source is read-only (the source is resolved through `requireLocatedBackend`, so an unknown project keeps the message `Cannot move: project with ID "…" does not exist.`), and `StoreConflictError` when the target's alias map collides (thrown by `write()` before anything is deleted). After the copy it reads the target back and compares shared data (without `LastActivity`/`Notes`) plus local state; a mismatch removes the partial target copy and throws. Only then is the source removed. A failure after the copy leaves the project in both stores and the next call with the same target resumes. Workspace folders and generated files are untouched; Notes and `LastActivity` follow the project (inline for the default store, overlay for a folder store). No REST route calls it yet. **Known limitation:** resume under a cross-store ID conflict may pick the wrong source.


#### Agent Directives (`directive.ts`)

Pure module (no fs): owner-defined, single-paragraph rules for agents, stored at two scopes — project-wide (`ProjectData.Directives`) and per workspace (`ProjectWorkspace.Directives`). Modelled on `custom-file.ts`.

```typescript
const DIRECTIVE_MAX_LENGTH = 1000;     // characters, after normalisation
const DIRECTIVES_MAX_COUNT = 50;       // per scope

interface AgentDirective { Id: string /* UUID */; Text: string; DateModified: string }
interface AgentDirectiveInput { Text: string }
type DirectiveScope = { kind: 'project' } | { kind: 'workspace'; workspaceId: string }

validateDirectiveInput(input: AgentDirectiveInput, others: readonly AgentDirective[]): AgentDirectiveInput  // throws Error with a user-presentable message
```

> **`validateDirectiveInput()`:** normalises `Text` via `normaliseSingleParagraph(text, DIRECTIVE_MAX_LENGTH, 'Directive')` (newlines collapse to spaces, trim, non-empty, max length, no generated-marker text), then rejects a case-insensitive duplicate among `others` and a scope already at `DIRECTIVES_MAX_COUNT`. Pass the other directives of the same scope, excluding the one being edited.

> **No default scope:** every `ProjectManager` directive method requires `scope`. A missing/unknown `kind`, or a workspace scope with an empty/blank `workspaceId`, throws a validation error rather than falling back to project scope. Unknown project, workspace or directive throws `NotFoundError`. Both scopes go through one private `resolveDirectiveScope()`, which resolves the workspace with `getOwn()` (`src/utils/own-property.ts`), so inherited keys such as `__proto__`, `constructor` or `toString` throw `NotFoundError` instead of reaching `Object.prototype`. Add/update/remove refresh the directive's and the project's `DateModified`; workspace-scope mutations also refresh the workspace's `DateModified`.

> **Workspace lookups:** `updateWorkspace`, `renameWorkspace` and `removeWorkspace` resolve workspaces via `getOwn()`/`hasOwnKey()` and throw `NotFoundError` for unknown or inherited IDs (`removeWorkspace` previously deleted silently). `addWorkspace` rejects IDs failing `isValidWorkspaceId()` with a plain `Error` before assignment. `removeRepository` and `setRepositoryRole` share one private `pruneRoles()` helper that drops an empty `RepositoryRoles` map.

### Workspace

#### Types (`workspace.types.ts`)

```typescript
const STABLE_WORKSPACE_ID = 'STABLE';

interface WorkspaceInfo {
    ProjectID: string;
    WorkspaceID: string;
    Description: string;
    DateCreated: string;
    DateModified: string;
    Notes: string;          // Free-text notes. Always present as a string; defaults to '' when Notes is absent on the stored record.
}

// Re-exported from project.types.ts:
export type { ProjectWorkspace }  // from '../project/project.types.js'
```

#### Manager (`workspace.manager.ts`)

```typescript
class WorkspaceManager {
    constructor(projectManager: ProjectManager)

    list(projectId: string): WorkspaceInfo[]
    getById(projectId: string, workspaceId: string): WorkspaceInfo | undefined
    create(projectId: string, workspaceId: string, description?: string): WorkspaceInfo
    update(projectId: string, workspaceId: string, changes: { Description?: string; Notes?: string }): WorkspaceInfo
    rename(projectId: string, oldId: string, newId: string): WorkspaceInfo
    remove(projectId: string, workspaceId: string): void
    isStable(workspaceId: string): boolean
}
```


#### Repository Roles (`repository-role.ts`)

Pure module (no fs): an optional, owner-defined "Role / relations" text per repository, stored on the project (`ProjectData.RepositoryRoles`, keyed by repository ID) rather than on the global `Repository`, so it never leaks across projects and does not touch the `.workspace/info.json` sync payload or hash.

```typescript
const REPOSITORY_ROLE_MAX_LENGTH = 500;   // characters, after normalisation

validateRepositoryRole(raw: string): string  // '' when empty after trim (= clear); else normaliseSingleParagraph(raw, 500, 'Repository role'); throws Error with a user-presentable message
```

> `removeRepository()` drops the repository's role entry. An emptied `RepositoryRoles` map is deleted from the stored JSON to keep the legacy shape. As of WP-011 this is the data layer only; no route or generated-file rendering consumes the roles yet.

---

### File Templates (`src/models/template/`)

#### File template model (`file-template.ts`)

```typescript
interface FileTemplate { Id: string /* UUID */; Directory: string; FileName: string; Label: string; Description: string; Content: string; ListInAgents: boolean; LineEnding?: 'lf' | 'crlf'; DateModified: string }  // same field set as CustomFile
type FileTemplateInput = CustomFileInput
interface TemplateRef { storeId: string; templateId: string }
interface TemplateFileClassification { executable: boolean; autoExecuting: boolean }
interface TemplateUseResolution {
  template: FileTemplate; directory: string; fileName: string;   // final path (template defaults or overrides)
  crossStore: boolean; executable: boolean; autoExecuting: boolean;
  riskAcknowledgementRequired: boolean;                           // D3: flagged template from a folder store
}

validateFileTemplateInput(input: FileTemplateInput): FileTemplateInput   // validateCustomFileInput(input, []); throws Error with a user-presentable message; templates may share a path
classifyTemplateFile(relativePath: string, content: string): TemplateFileClassification  // the single classifier: isExecutableFile + isAutoExecutingConfigPath; used by the preview, resolveForUse and the risk gate
```

#### Use policy (`template-policy.ts`)

```typescript
type TemplateUseMode = 'copy'                          // widens when links arrive
type TemplateCopyRule = 'any-store' | 'same-store'
const TEMPLATE_COPY_RULE: TemplateCopyRule = 'any-store'   // decision D1
assertTemplateUsable(request: { templateStoreId; targetStoreId; mode: TemplateUseMode }, copyRule = TEMPLATE_COPY_RULE): { crossStore: boolean }  // throws Error when the rule forbids it
```

> `copyRule` is a test seam only; production callers pass nothing.

#### TemplateManager (`template.manager.ts`)

Stateless; built from the `StoreRegistry` (`createCoreServices().templateManager`, and in `startServer`). Templates live in the store chosen at creation and never move (D2): there is no move method.

```typescript
type TemplateManagerRegistry = Pick<StoreRegistry, 'listStores' | 'getBackend' | 'runOwnWrite'>   // test fakes must supply runOwnWrite; create/update/remove/createFromCustomFile write through it
interface TemplateListEntry extends FileTemplate { StoreId: string; StoreName: string; Executable: boolean; AutoExecuting: boolean }  // flags classify the default path
interface UnavailableTemplateStore { storeId: string; storeName: string; status: string }
interface TemplateListResult { templates: TemplateListEntry[]; unavailableStores: UnavailableTemplateStore[] }
interface TemplatePathOverrides { directory?: string; fileName?: string }
interface TemplateMutationEvent { operation: 'create-template' | 'update-template' | 'delete-template'; storeId: string; template: FileTemplate }
type TemplateMutationListener = (event: TemplateMutationEvent) => void   // must not throw; a throwing listener is ignored
// src/orchestration/template-audit.ts: createTemplateAuditListener(errorLogManager) -> listener writing one `store-audit` entry per event via appendStoreAudit()

class TemplateManager {
    constructor(registry: TemplateManagerRegistry, copyRule?: TemplateCopyRule, onMutation?: TemplateMutationListener)  // copyRule: test seam only; onMutation is called after each create/update/delete in a FOLDER store (never the default store)
    list(): TemplateListResult                                  // merged over available stores; unavailable stores skipped and named
    get(ref: TemplateRef): FileTemplate                         // NotFoundError / StoreUnavailableError
    create(storeId: string, input: FileTemplateInput): FileTemplate   // fresh UUID; StoreReadOnlyError when not writable
    update(ref: TemplateRef, input: FileTemplateInput): FileTemplate  // keeps Id and store
    remove(ref: TemplateRef): FileTemplate                      // returns the removed definition
    createFromCustomFile(storeId: string, file: CustomFile): FileTemplate  // fresh Id, no provenance
    resolveForUse(ref: TemplateRef, targetStoreId: string, pathOverrides?: TemplatePathOverrides): TemplateUseResolution
}
```

> `resolveForUse` runs `assertTemplateUsable(..., 'copy')` first (a rejection propagates unchanged), reads the template backend exactly once, validates the final path with the custom-file rules, classifies it once via `classifyTemplateFile`, and sets `riskAcknowledgementRequired` (the sole definition of D3) only for a flagged template from a folder store. `targetStoreId` is the target project's store (`StoreRegistry.locate(projectId).storeId`).

## Orchestration (`src/orchestration/`)

### Types (`orchestration.types.ts`)

```typescript
const CLONE_TIMEOUT_MS = 120_000;
const FETCH_TIMEOUT_MS = 30_000;
const PUSH_TIMEOUT_MS = 60_000;  // shorter than CLONE_TIMEOUT_MS (a push moves fewer files), longer than FETCH_TIMEOUT_MS (headroom for a slow/congested remote)

interface OrchestrationRepoResult {
    repositoryId: string;
    success: boolean;
    error?: string;
}

interface OrchestrationResult {
    results: OrchestrationRepoResult[];
}

interface WorkspaceCloneResult {
    workspaceId: string;
    success: boolean;
    error?: string;
}

interface AddRepositoryResult {
    workspaceResults: WorkspaceCloneResult[];
}

interface BranchSwitchRepoResult {
    success: boolean;
    conflict: boolean;
    error?: string;
}

interface BranchSwitchResult {
    results: Record<string, BranchSwitchRepoResult>;
}
```

### ProjectOrchestrator (`project-orchestrator.ts`)

```typescript
class ProjectOrchestrator {
    constructor(config: AppConfig, projectManager: ProjectManager, workspaceOrchestrator: WorkspaceOrchestrator, workspaceArtifacts: WorkspaceArtifactsOrchestrator)

    createProject(name: string, repositoryIds: string[], description?: string, id?: string): Promise<OrchestrationResult>
    deleteProject(projectId: string): void   // calls projectManager.assertWritable() before removing the project folder, so a read-only or unavailable store throws before anything is deleted; signature stays void
    renameProject(oldId: string, newId: string): void
}
```

### Remote Access (`remote-auth.ts`, `remote-access.ts`)

Shared, transport-aware helper that decides how a repository's remote is reached. It replaced the URL-only `resolveRemoteAuth()`: a bare URL cannot carry process environment, so the resolver now returns an access object (`url` plus `env`). Every clone, info-sync and managed-clone call site consumes it, so new auth behaviour lives in one resolver.

```typescript
// remote-auth.ts
interface GitRemoteAccess { url: string; env: Record<string, string> }

type RemoteAccessResolution =
    | ({ ok: true; credential: GitCredentialEntry | null } & GitRemoteAccess)
    | { ok: false; host: string; message: string };

async function resolveRemoteAccess(
    repo: Repository,
    credentials: GitCredentialEntry[],
    opts?: { repoPath?: string },
): Promise<RemoteAccessResolution>

// remote-access.ts
async function applyRemoteAccess(repoPath: string, access: GitRemoteAccess): Promise<GitResult>
```

Resolution rules:
- **HTTPS + `token` credential:** token-injected URL, empty `env`.
- **HTTPS without a resolvable token credential:** `ok: false` with a message naming the required host.
- **SSH (SCP-style or `ssh://`):** the plain URL plus the non-interactive `BatchMode` env from `resolveSshBatchEnv()` (`git-ssh.ts`), with or without an `ssh` credential. `opts.repoPath` lets the resolver consult an existing clone's git config for `core.sshCommand`; otherwise only the global config is read. A user-configured ssh command is never overridden (the env value is empty then).
- **Credential/URL mismatch** (`host` or `transport`): `ok: false` with a message naming both the repository side and the credential side.
- **`file`/local paths:** unchanged URL, empty `env`.

`RemoteAccessResolution`'s success variant is flat, so it satisfies `GitRemoteAccess` structurally and can be passed to consumers as-is while still carrying `credential` for success logging. `resolveRemoteAccess()` is async because SSH resolution reads git config.

`applyRemoteAccess()` is the single primitive for re-authenticating a clone: it sets `origin` to `access.url` and returns a `GitResult` whose `stderr` is credential-stripped. The caller keeps `access.env` and passes it to the following `fetchBranch()` / `pushHead()` call.

> **Extension point:** a future per-credential SSH key path (Deferred Items #1 of the git-host-migration plan) would add `GIT_SSH_COMMAND -i <key>` to `env` inside `resolveRemoteAccess()`; callers consume only `GitRemoteAccess` and need no change.

> **SECURITY — `url` must not be persisted:** for HTTPS + token access `url` embeds the token. It must be consumed immediately by the git call it was resolved for (`git clone`, `git remote set-url`) and never stored on disk (other than as a clone's `origin`), logged, or returned across an API/HTTP boundary. See the `GitRemoteAccess` JSDoc in `remote-auth.ts`.

> **Consumers:** `WorkspaceOrchestrator.createWorkspace()`, `RepositoryOrchestrator.addRepositoryToProject()`, `createManagedClone(config, repo, access)` in `repository-main-folder.ts`, and the info-sync health, enable, rebuild, refresh and commit & push paths in `repository-info-sync.ts`. Clone sites pass `access.url` and `access.env`; the info-sync refresh and commit & push paths call `applyRemoteAccess()` instead of inlining `setRemoteUrl`. `buildHealthReport()` is async as a consequence.

> **Known gap:** the REST routes in `server/routes/repositories.ts` still use `extractHost()`-based host checks that ignore SSH credentials.

### Repository Info Sync File (`repository-info.ts`)

Pure, filesystem-only module for the per-repository `.workspace/info.json` sync file and its companion `README.md`: rendering, parsing, hashing, diffing, and sync-state evaluation. Mirrors `workspace-index.ts`'s pure-module pattern (below) — no manager or git access; `RepositoryInfoSyncOrchestrator` (`repository-info-sync.ts`, below) resolves paths and drives git.

```typescript
const REPOSITORY_INFO_FOLDER_NAME = '.workspace'
const REPOSITORY_INFO_FILE_NAME = 'info.json'
const REPOSITORY_INFO_README_FILE_NAME = 'README.md'
const REPOSITORY_INFO_SCHEMA_VERSION = 1

interface RepositoryInfoFileEntry { Path: string; Label: string; Description: string; Executable: boolean; ListInAgents: boolean; ContentHash: string }  // ContentHash is in-memory only, from canonicalFilesForHash() — never written to info.json
type RepositoryInfoFileMetadata = Pick<RepositoryInfoFileEntry, 'Path' | 'Label' | 'Description' | 'Executable' | 'ListInAgents'>;  // the info.json Files entry shape (no ContentHash)

interface RepositoryInfoFile {
    SchemaVersion: number;
    Id: string;
    Name: string;
    Url?: string;              // informational only — never hashed, diffed, or imported
    Description: string;
    Settings: Record<string, unknown>;
    Files?: RepositoryInfoFileMetadata[];  // per-file metadata, sorted by Path; absent on an un-upgraded M1 file, treated as []
    [key: string]: unknown;    // unknown top-level keys preserved verbatim on rewrite
}

interface RepositoryInfoPayload { Id: string; Name: string; Description: string; Files?: RepositoryInfoFileEntry[] }  // the synced field set (Milestone 2); Files optional so every pre-M2 payload literal stays valid

interface RepositoryInfoReadResult {
    status: 'absent' | 'ok' | 'invalid' | 'unsupported-schema';
    payload?: RepositoryInfoPayload;  // present when status === 'ok'; Files entries' ContentHash is always '' here — info.json never stores one
    raw?: RepositoryInfoFile;         // present when status === 'ok'
    error?: string;                   // present when status === 'invalid'
}

type RepositoryInfoSyncState =
    | 'disabled' | 'main-folder-unavailable'   // caller-applied short-circuit states; never returned by evaluateRepositoryInfoSync()
    | 'in-sync' | 'write-required' | 'incoming' | 'conflict'
    | 'invalid-file' | 'id-mismatch' | 'unsupported-schema';

type RepositoryInfoImportField = 'Name' | 'Description';

interface RepositoryInfoFieldDiff { field: RepositoryInfoImportField; current: string; incoming: string }

interface RepositoryFileFieldChange { field: 'Label' | 'Description' | 'Executable' | 'ListInAgents' | 'Content'; local: string | boolean; incoming: string | boolean }

interface RepositoryFileDiff {
    path: string;
    kind: 'incoming-only' | 'local-only' | 'changed';   // incoming-only: folder-only (teammate added); local-only: data-only (removed, or not pulled yet); changed: both sides, ≥1 differing field
    changes?: RepositoryFileFieldChange[];               // present only for kind === 'changed'
}

interface EvaluateRepositoryInfoSyncParams {
    dataHash: string;
    folder: RepositoryInfoReadResult;
    lastWrittenHash?: string;
    repositoryId: string;
}

function buildRepositoryInfoPayload(repo: Repository, files: readonly RepositoryFileHashEntry[] = []): RepositoryInfoPayload   // converts canonicalFilesForHash() tuples into Files, sorted by Path
function buildInformationalUrl(repo: Repository): string                              // repo.Url with embedded credentials stripped
function hashRepositoryInfoPayload(payload: RepositoryInfoPayload): string             // SHA-256 of [Id, Name, Description]; Url excluded; see compatibility-rule note below
function readRepositoryInfoFile(mainFolder: string): RepositoryInfoReadResult
function renderRepositoryInfoFile(payload: RepositoryInfoPayload, informationalUrl: string, existingRaw?: RepositoryInfoFile): string
function renderRepositoryInfoReadme(): string                                          // fixed, machine-independent text; never affects the hash; includes the Milestone 2 files/ section
function evaluateRepositoryInfoSync(params: EvaluateRepositoryInfoSyncParams): RepositoryInfoSyncState
function diffRepositoryInfo(current: RepositoryInfoPayload, incoming: RepositoryInfoPayload): RepositoryInfoFieldDiff[]
function diffRepositoryFiles(local: readonly RepositoryInfoFileEntry[], folder: readonly RepositoryInfoFileEntry[]): RepositoryFileDiff[]   // for the import dialog; case-insensitive path matching
function writeRepositoryInfoFile(mainFolder: string, content: string): { written: boolean }
function writeRepositoryInfoReadme(mainFolder: string): { written: boolean }
function infoFolderPathspec(): string                                                  // '.workspace/' — scopes a git status/stage/commit to this module's files
```

> **`Url` is informational only:** excluded from `hashRepositoryInfoPayload()`, `diffRepositoryInfo()`, and the sync-state decision table — a file differing from Paralizer's data only in `Url` evaluates as `in-sync`. This prevents per-colleague remote-form differences (HTTPS-with-token vs. SSH vs. host alias) from manufacturing false `incoming`/`conflict` states. `buildInformationalUrl()` always strips embedded credentials via `stripEmbeddedCredentials()` before the value is written.

> **`Files` hash-compatibility rule (Milestone 2):** `hashRepositoryInfoPayload()` hashes `[Id, Name, Description]` exactly as in Milestone 1 when `payload.Files` is empty — byte-identical, with no fourth array element at all — so a repository with no files keeps its existing M1 baseline valid across the upgrade and `SchemaVersion` stays `1`. Only when `Files` is non-empty does a fourth element get appended: the sorted (`by Path`, case-insensitive) `[Path, Label, Description, Executable, ListInAgents, ContentHash]` tuples, so the hash never depends on build order. `info.json` itself never stores `ContentHash` — `readRepositoryInfoFile()` always sets it to `''` on read; a caller rebuilding the folder-side payload for hashing/diffing must re-derive it by joining with `readRepositoryFilesFolder()`/`canonicalFilesForHash()` (`repository-files.ts`).

> **`diffRepositoryFiles()`:** matches `local`/`folder` entries by case-insensitive `Path` (mirroring `readRepositoryFilesFolder()`). A path on both sides with every field equal produces no diff entry at all — because `ContentHash` already comes from `canonicalFilesForHash()`'s LF-normalised content, a CRLF-only difference never surfaces, and because `Executable` here is the metadata flag rather than a raw filesystem mode bit, a file-mode-only difference never surfaces either. A path present on both sides with a `ContentHash` difference is reported as a single `'Content'` field change (carrying the two hash strings, not file bodies).

> **`evaluateRepositoryInfoSync()` decision table** (hash-driven only):

| Folder file status | Condition | State |
|---|---|---|
| absent | — | `write-required` |
| invalid | — | `invalid-file` |
| unsupported-schema | — | `unsupported-schema` |
| ok | `Id` ≠ `repositoryId` | `id-mismatch` |
| ok | folderHash = dataHash | `in-sync` |
| ok | no baseline (`lastWrittenHash` unset) | `conflict` |
| ok | folder = baseline, data ≠ baseline | `write-required` (local edit) |
| ok | folder ≠ baseline, data = baseline | `incoming` |
| ok | folder ≠ baseline, data ≠ baseline | `conflict` |

> Recording a new baseline hash when an `in-sync` folder's hash differs from a stale `lastWrittenHash` is the caller's responsibility — this function only returns the state.

> **Write guard chain:** `writeRepositoryInfoFile()` and `writeRepositoryInfoReadme()` share a guard (lexical containment → realpath symlink-escape → directory-shape check on the `.workspace` folder, reusing `path-guard.ts`, below) and a write-only-if-changed rule (an unchanged second write leaves the file's mtime untouched). A guard failure is reported as `{ written: false }`, never throws.
>
> **`writeRepositoryInfoReadme()` is unconditional** — it has no sync-state awareness. `RepositoryInfoSyncOrchestrator.syncRepository()` (below) is responsible for calling it only when the evaluated state is not `disabled`, `main-folder-unavailable`, `id-mismatch`, `incoming`, or `conflict`.

### Repository Files Folder (`repository-files.ts`, Milestone 2)

Pure, filesystem-only module that reads and writes the managed clone's `.workspace/files/` folder — the committed-to-git counterpart of `RepositoryFileManager`'s data layer. Mirrors `custom-files.ts`'s writer pattern (same `guardedFileTarget()`/`pruneEmptyParents()` guard chain from `path-guard.ts`), but diverges where the two features differ: these files are committed, so the writer is write-only-if-changed and deletes by set difference against the data set, rather than unconditionally overwriting and tracking a single previous definition.

```typescript
const REPOSITORY_FILES_FOLDER_NAME = 'files'   // relative to REPOSITORY_INFO_FOLDER_NAME ('.workspace/files/')

interface RepositoryFileMetadataEntry { Path: string; Label: string; Description: string; Executable: boolean; ListInAgents: boolean }  // info.json Files entry shape
interface RepositoryFolderFileMetadata { Label: string; Description: string; Executable: boolean; ListInAgents: boolean }

interface RepositoryFolderFile {
    path: string;       // relative to .workspace/files/, '/'-separated
    content: string;    // UTF-8 text when contentKind is 'text'; latin1 (raw-byte-preserving) when contentKind is 'raw'; '' when contentKind is 'unreadable'
    contentKind: 'text' | 'raw' | 'unreadable';  // how `content` was decoded, independent of `problem`; canonicalFilesForHash() branches on this, not on `problem`
    metadata: RepositoryFolderFileMetadata;
    problem?: string;   // human-readable reason the file cannot be treated as a normal repository file
}

interface ReadRepositoryFilesFolderResult { files: RepositoryFolderFile[]; unsafeEntries: string[] }

type RepositoryFileHashEntry = [path: string, label: string, description: string, executable: boolean, listInAgents: boolean, contentHash: string];

interface WriteRepositoryFilesResult { written: string[]; removed: string[]; skipped: string[] }  // skipped is de-duplicated — each path appears at most once, in first-encountered order

readRepositoryFilesFolder(mainFolder: string, metadata: readonly RepositoryFileMetadataEntry[]): ReadRepositoryFilesFolderResult
writeRepositoryFiles(mainFolder: string, files: readonly RepositoryFile[]): WriteRepositoryFilesResult
canonicalFilesForHash(files: readonly RepositoryFolderFile[]): RepositoryFileHashEntry[]
```

> **Reader (`readRepositoryFilesFolder()`):** walks `.workspace/files/` recursively without ever following a symlink — a symlink entry (file or directory) is reported only in `unsafeEntries` and never descended into or read; any other non-regular entry (FIFO, socket, device file) is reported the same way. Every regular file is returned in `files`, joined with its `info.json` metadata entry by case-insensitive `Path`; a file without a matching entry gets defaults (`Label` = file name, empty `Description`, `Executable` from `isExecutableFile()`, `ListInAgents: false`). A metadata entry without a matching file on disk is silently ignored. A file that is unreadable, has an invalid or reserved (`.git`, any depth, case-insensitive) path segment, exceeds the size limit, or contains embedded binary data is still returned — never dropped — with `problem` set and `contentKind` set to `'unreadable'`/`'raw'` accordingly; this is what lets `canonicalFilesForHash()` detect the change rather than silently treating the file as absent. A `'text'` file (no path/size/binary/unreadable problem) whose joined or defaulted metadata fails `repositoryFileMetadataProblem()` (`models/repository/repository-file.ts`) also gets `problem` set, and so does a `'text'` file whose lowercased path collides with another folder file's — both leave `content`/`contentKind` as `'text'` unchanged, in that order, after the earlier problem checks.

> **Writer (`writeRepositoryFiles()`):** every target goes through the same guard chain as `custom-files.ts`'s writer, with one difference forced by the files/ root not existing yet on a repository's first write — `.workspace/files/`'s own existence can't be assumed the way `custom-files.ts`'s workspace-folder root can, so the target is resolved lexically first (to know which directory to `mkdir`), then `guardedFileTarget()` runs once the directory — and therefore the root — exists. Content and the POSIX executable mode (`chmod`, skipped on Windows) are each written only when they differ from what's already on disk, so an unchanged re-sync leaves the file's mtime untouched. The delete pass removes every regular file under `files/` not in the current data set, re-confirming each candidate with `lstat` immediately before removal; a symlink or any other non-regular entry is never removed, regardless of whether it is "expected" — it is always left in place and reported in `skipped`. Directories left empty by a deletion are pruned upward via `pruneEmptyParents()`, stopping at (never removing) `files/` itself. `skipped` is de-duplicated (e.g. a symlink planted at a write-target leaf is both refused by the write loop's guard and classified as `unsafeEntries` by the delete pass's folder walk, but is reported only once).

> **`canonicalFilesForHash()`:** builds the order-independent representation of a repository's file set used (by a later work package) to extend `hashRepositoryInfoPayload()`. Sorted by lowercased `path`. Every entry in `files` counts, including a `problem` file, so a teammate's committed binary/oversized/invalid-path/unreadable file always changes the hash and surfaces as `incoming`/`conflict` rather than being silently ignored (and, since the delete pass only ever runs in a `write-required` state, never reaches deletion without an explicit import decision). The hash branches on `contentKind`, not on whether `problem` is set, so a `'text'` file that also carries a metadata or case-collision `problem` hashes identically to the same file without that problem: `contentKind: 'text'` hashes `sha256` of its LF-normalised content (so a Windows `core.autocrlf` checkout never looks like an incoming change); `contentKind: 'raw'` hashes `sha256` of its raw bytes via `Buffer.from(content, 'latin1')` (no line-ending normalisation); `contentKind: 'unreadable'` contributes the fixed string `'unreadable'`. `files` must already exclude symlinks/non-regular entries (`unsafeEntries`) — they are never part of this hash.

### Main Folder (`repository-main-folder.ts`)

Resolves and git-inspects the managed main folder — the Paralizer-managed partial/sparse clone that is the *only* location Paralizer ever reads or writes `.workspace/` from, kept separate from any clone the user already has under `projectsFolder`. Creation, removal, and read-only inspection of that clone all live here; `RepositoryInfoSyncOrchestrator` (`repository-info-sync.ts`, below) drives these functions together with the pure `repository-info.ts` module above.

```typescript
const MANAGED_MAIN_FOLDER_DIR = 'repositories'

function getManagedMainFolderRoot(config: Pick<AppConfig, 'storageFolder'>): string      // {storageFolder}/repositories/
function resolveMainFolderPath(config: Pick<AppConfig, 'storageFolder'>, repoId: string): string  // {storageFolder}/repositories/{repoId}/

class MainFolderGitError extends Error {}          // any git failure other than an unresolvable default branch
class MainFolderPreconditionError extends ConflictError {} // empty remote, or default branch with no remote-tracking ref

interface MainFolderInspection {
    exists: boolean;
    isGitRepository: boolean;
    remoteUrl: string | null;        // credential-stripped; null when not a git repository
    remoteMatches: boolean;          // via remoteUrlsMatch()
    currentBranch: string | null;
    defaultBranch: string | null;
    ahead: number;
    behind: number;
    pendingChanges: string[];        // git status --porcelain, scoped to the .workspace/ info folder
}

function inspectMainFolder(folder: string, repoUrl: string): Promise<MainFolderInspection>

function deriveMainFolderIssues(inspection: MainFolderInspection): HealthIssue[]
function isMainFolderUsable(inspection: MainFolderInspection): boolean

interface CreateManagedCloneResult { path: string; defaultBranch: string; filterFallback: boolean }

function createManagedClone(config: Pick<AppConfig, 'storageFolder'>, repo: Repository, authUrl: string): Promise<CreateManagedCloneResult>
function removeManagedClone(config: Pick<AppConfig, 'storageFolder'>, repoId: string): boolean
```

> **No user-supplied path:** `resolveMainFolderPath()` deliberately accepts only `config` and `repoId` — there is no path or "mode" field anywhere in this sync feature (`RepositoryInfoSyncSettings` carries neither), so there is nothing else this function could accept without silently growing a second, unsanctioned way to point at a main folder. A user-chosen main-folder path was considered and dropped (see Deferred Items in the plan); it would have needed path validation, SSH/HTTPS remote equivalence, a wrong-branch guard, and never-reconfigure rules for little added value once import and commit-&-push both work on the managed clone.

> **`createManagedClone()` / `removeManagedClone()` share one destination guard (`guardedManagedFolderDestination()`, private):** both now guard the resolved destination through the same two-layer path-traversal check (strict-descendant lexical containment, then a realpath symlink-escape check — see `path-guard.ts`, below) as `removeRepositoryFromProject()` in `repository-orchestrator.ts`, closing M1 deferred item 2. `createManagedClone()` throws `MainFolderPreconditionError` on refusal (before its existing "destination already exists" `existsSync()` check, so neither ever reaches git); `removeManagedClone()` keeps its existing `false`-on-refusal, no-filesystem-touch behaviour. The helper takes an `ensureRootExists` flag — `createManagedClone()` passes `true` (it is about to create a folder under the managed root anyway), `removeManagedClone()` leaves it `false` — because `resolveRootRealPath()` falls back to a non-realpath'd form when the managed root does not exist yet (the normal case for a repository's very first clone), which would otherwise disagree with the destination's own realpath resolution whenever its deepest existing ancestor sits behind a symlink (e.g. macOS's `/tmp` → `/private/tmp`) and falsely reject a legitimate first clone.

> **`createManagedClone()` sequence:** guard the destination (see above), reject if something already exists there → `git clone --filter=blob:none --no-checkout` → `sparse-checkout set --cone .workspace` → resolve the default branch → verify `refs/remotes/origin/<default>` exists, throwing `MainFolderPreconditionError` when it does not → `checkout <default>`. A server that does not support partial-clone filtering does not fail the clone: git itself silently falls back to a full clone and emits `FILTER_UNSUPPORTED_WARNING` (from `git-clone.ts`) as a stderr warning with `exitCode: 0` — this is detected and reported via `filterFallback` rather than retried without `--filter` (a retry would duplicate work git already did). Any failure from the clone step onward removes the partially created destination before the error propagates, so a failed call never leaves a half-built clone on disk.

> **`deriveMainFolderIssues()` / `isMainFolderUsable()` scope:** scoped to the main folder's own git state only (missing, not a git repository, remote mismatch, wrong branch). Sync-state issues (e.g. an incoming change available for import) are derived from `evaluateRepositoryInfoSync()` above by `RepositoryInfoSyncOrchestrator`, not here. `isMainFolderUsable()` deliberately does **not** require being on the default branch — a wrong branch is reported as a warning-level issue but still permits read-only sync evaluation; only `commitAndPush()` (below) refuses outright when off the default branch.

### Repository Info Sync Orchestrator (`repository-info-sync.ts`)

Ties the pure `repository-info.ts` module and the git-backed `repository-main-folder.ts` module together into the public operations the GUI/REST layer drives (see `rest-api.md`'s **Repository Info Sync** section for the routes): a synchronous, filesystem-only sync usable from the existing artefact choke-point, plus async settings/refresh/import/commit-and-push/recreate operations, each serialised per repository.

```typescript
interface RepositoryInfoSyncResult { state: RepositoryInfoSyncState; written: boolean }  // written: info.json was (re)written this call

interface RepositoryInfoSyncStatus {
    enabled: boolean;
    mainFolder: (MainFolderInspection & { path: string }) | null;  // null only when sync is disabled
    state: RepositoryInfoSyncState;
    pendingChanges: string[];
    lastSyncedAt?: string;
    defaultCommitMessage: string;
    health: HealthReport;
}

interface RepositoryInfoSyncSettingsInput { enabled: boolean; discardPendingChanges?: boolean }
interface CommitPushResult { committed: boolean; pushed: boolean; commitSha?: string; filterFallback?: boolean }
type RepositoryInfoSyncRemoteStatus = RepositoryInfoSyncStatus & { filterFallback?: boolean }
    // `filterFallback: true` only when saveSettings()'s (enable), refresh()'s or recreateManagedClone()'s own
    // clone/fetch fell back to a full transfer; omitted (not `false`) otherwise. Mirrors CommitPushResult.
    // Never present on getStatus()'s result, which performs no clone or fetch of its own.

// Per-file import diff/decision types (Milestone 2, `repository-info.ts`) — see `getImportPreview()`/`applyImport()` below.
interface RepositoryFileFieldChange { field: 'Label' | 'Description' | 'Executable' | 'ListInAgents' | 'Content'; local: string | boolean; incoming: string | boolean }
interface RepositoryFileDiff { path: string; kind: 'incoming-only' | 'local-only' | 'changed'; changes?: RepositoryFileFieldChange[]; problem?: string }
type RepositoryFileImportAction = 'add' | 'discard' | 'keep' | 'delete' | 'overwrite';
interface RepositoryFileImportSelection { path: string; action: RepositoryFileImportAction }
function defaultFileImportAction(kind: RepositoryFileDiff['kind']): RepositoryFileImportAction            // 'discard' for incoming-only, 'keep' otherwise
function resolveFileImportAction(diff: RepositoryFileDiff, requested: RepositoryFileImportAction | undefined): RepositoryFileImportAction

class SyncPreconditionError extends ConflictError {}  // wrong state, wrong branch, nothing pending, etc.
class PendingChangesError extends ConflictError {}    // disable/recreate would discard pending changes; opt in via discardPendingChanges
class RemoteOperationError extends Error {}   // clone/fetch/push/commit/merge failure; always credential-stripped

function buildDefaultInfoCommitMessage(repositoryId: string, pendingChanges?: readonly string[]): string  // offered by the Commit & Push dialog
function describeInfoChangeAreas(pendingChanges: readonly string[]): string[]                              // pure helper: info.json/README/files, fixed order, no duplicates

class RepositoryInfoSyncOrchestrator {
    constructor(config: AppConfig, repositoryManager: RepositoryManager, repositoryFileManager: RepositoryFileManager, errorLogManager?: ErrorLogManager)

    assertSyncEnabled(repositoryId: string): void                                  // throws SyncPreconditionError while sync is disabled
    runLocked<T>(repositoryId: string, fn: () => Promise<T>): Promise<T>           // public per-repository mutex, for mutation surfaces built on this orchestrator
    syncRepository(repositoryId: string): RepositoryInfoSyncResult                 // synchronous, filesystem-only; safe for the artefact choke-point
    getStatus(repositoryId: string): Promise<RepositoryInfoSyncStatus>             // no network calls
    saveSettings(repositoryId: string, input: RepositoryInfoSyncSettingsInput): Promise<RepositoryInfoSyncRemoteStatus>
    refresh(repositoryId: string): Promise<RepositoryInfoSyncRemoteStatus>
    getImportPreview(repositoryId: string): Promise<{ state: RepositoryInfoSyncState; fields: RepositoryInfoFieldDiff[]; files: RepositoryFileDiff[] }>
    applyImport(repositoryId: string, input: { fields: RepositoryInfoImportField[]; files?: RepositoryFileImportSelection[] }): Promise<RepositoryInfoSyncStatus>
    commitAndPush(repositoryId: string, options?: { message?: string }): Promise<CommitPushResult>
    recreateManagedClone(repositoryId: string, options?: { discardPendingChanges?: boolean }): Promise<RepositoryInfoSyncRemoteStatus>
    removeManagedFolder(repositoryId: string): void                                // synchronous; used by the deletion cascade
    repointMainFolder(repositoryId: string, access: GitRemoteAccess): Promise<void>  // runs applyRemoteAccess() on the managed clone inside runLocked()
}
```

> **`repositoryFileManager` is a required constructor dependency (Milestone 2).** An orchestrator built without it would compute an empty file set for a repository that has files, evaluate `write-required`, and `writeRepositoryFiles()`'s delete pass would remove every committed file from the managed clone — so a missing file manager is a compile error at every construction site rather than a silent data-loss bug at runtime. All construction sites (`src/server/index.ts`, `src/cli/custom-files.ts`'s `createDefaultCustomFilesDeps()`, `src/cli/repo-files.ts`'s `createDefaultRepoFilesDeps()` (Milestone 2 — WP-011), and both orchestrator test harnesses) pass one on the same storage folder.
>
> **`syncRepository()` is the only method intended to run on every artefact regeneration;** every other method performs real git I/O and is only ever invoked from an explicit user action (settings toggle, refresh button, import dialog, commit & push, or a health-issue fix action). It never throws for an ordinary "nothing to do" outcome (disabled, no main folder yet) — only `NotFoundError` (unknown repository ID) or a genuine filesystem error escapes. It writes `info.json` only when the evaluated state is `write-required`, records the hash-only baseline (no write) when `in-sync` but `LastWrittenHash` is stale/missing, writes `.workspace/README.md` whenever it differs except in the states `disabled`, `main-folder-unavailable`, `id-mismatch`, `incoming`, `conflict`, and (Milestone 2) writes the repository's files under `.workspace/files/` after `info.json`, write-only-if-changed exactly like the info file itself.
>
> **`assertSyncEnabled(repositoryId)`:** throws `NotFoundError` for an unknown repository ID, `SyncPreconditionError` while info sync is disabled for it, and returns normally otherwise. A thin, reusable guard so the mutation surfaces built on top of this orchestrator (REST routes, CLI commands — WP-008, WP-011) enforce the same precondition every async method here already checks for itself, without duplicating the check.
>
> **Per-repository mutex (`runLocked`, public — formerly the private `withRepositoryLock`):** every git-backed mutator (`saveSettings`, `refresh`, `applyImport`, `commitAndPush`, `recreateManagedClone`) is serialised per repository via a private `Map<string, Promise<unknown>>`, so two concurrent GUI requests never race on `.git/index.lock` for the same repository. A queued operation always runs after the prior one settles regardless of success/failure; the map entry is deleted once nothing is queued behind it, so it does not grow unbounded over a long server lifetime. It is now public so mutation surfaces built on top of this orchestrator (REST routes, CLI commands) can serialise their own multi-step operations (e.g. a file add followed by a folder write) behind the same per-repository lock this orchestrator itself uses.
>
> **`saveSettings()`:** disabling refuses with `PendingChangesError` unless `discardPendingChanges` is `true`, then removes the managed clone and clears `InfoSync` entirely (so `LastWrittenHash` never survives a disable/re-enable cycle). Enabling creates the managed clone first and persists `{ Enabled: true }` (no hash) only after the clone succeeds, so a failed enable leaves no `InfoSync` setting behind. Either way, `syncRepository()` runs before the status is returned.
>
> **`filterFallback` propagation (`RepositoryInfoSyncRemoteStatus`):** `saveSettings()` (on enable), `refresh()` and `recreateManagedClone()` each already detect a partial-clone filter fallback internally (via `createManagedClone()`'s `filterResult.filterFallback` on clone, or `fetchResult.stderr.includes(FILTER_UNSUPPORTED_WARNING)` on fetch) to log the existing warning entry — they now also surface it on their returned status as `filterFallback: true`, merged onto the plain `getStatus()` result just before returning. `getStatus()` itself never sets the key, since it performs no clone or fetch of its own.
>
> **`getImportPreview()` / `applyImport()`:** both require state `incoming` or `conflict`, which (per `evaluateRepositoryInfoSync()`'s decision table) already guarantees the file reads `ok` and its `Id` matches — not re-checked separately. `getImportPreview()`'s `files` is `diffRepositoryFiles()`'s (`repository-info.ts`) pure path/field diff joined with `problem` data from the folder read (any `RepositoryFolderFile` problem — binary, oversized, unreadable, invalid/reserved path segment, metadata violation, or case collision), identical files omitted. `applyImport()` resolves every file diff's action via `resolveFileImportAction()` (`repository-info.ts`) up front — before any mutation — so an unknown path or a disallowed action (wrong action for the diff's `kind`, or any action but the one safe one on a `problem` diff) rejects the whole call with a plain `Error` and leaves no partial import. The per-diff action table is `incoming-only` → `add`/`discard`, `local-only` → `keep`/`delete`, `changed` → `overwrite`/`keep`; a path omitted from `input.files` defaults to the side that keeps Paralizer's own data (`discard`/`keep`/`keep` respectively — see `defaultFileImportAction()`).
>
> **Atomic validation and the `filesMutated` gate (WP-004):** `filesMutated` is `true` when at least one resolved action is `add`, `overwrite` or `delete`; `'discard'`/`'keep'` alone leave it `false`. Only when `filesMutated` does `applyImport()` run `validateRepositoryFileSet()` (`repository-file.ts`) on the resulting file set — **before** any mutation, including the field update — so a rejected set (the 64-file cap, case-insensitive path uniqueness, or any per-file rule, naming the offending file even when it is an untouched, already-stored one) leaves the repository's fields, file store, managed clone and recorded hash all untouched; its normalised output replaces the resulting set on success. `RepositoryManager.update()` (the `Name`/`Description` field import, never touching `Url`/`CredentialId`) runs only after that validation. `RepositoryFileManager.replaceAll()` is called only when `filesMutated` — a field-only import (every file action `keep`/`discard`) never calls it, never validates, and never rewrites the file store, even when the store already holds a legacy row that breaks a rule it was never checked against. The merged write (`writeRepositoryInfoFile()`, `writeRepositoryFiles()`, `writeRepositoryInfoReadme()`, `recordInfoSyncWrite()`) always uses the resulting file set (normalised when validated, stored as-is otherwise). An empty/omitted `fields` or `files` array is valid — it keeps every local value, still rewrites the file from Paralizer's data, and resolves to `in-sync`. Writes an `audit`-severity log entry (`Source: 'workspace-info'`, `Operation: 'import'`) listing both the field list and the per-file `action: path` list (or `(none)` when there were no file diffs).
>
> **`logFilesWriteOutcome()` (private, WP-004):** called with the result of `writeRepositoryFiles()` from both `syncRepository()` (`operation: 'sync-files'`) and `applyImport()` (`operation: 'import'`). Appends a `warning`-severity entry listing `result.skipped` (refused write targets and untouched unsafe entries) when non-empty, and an `info`-severity entry listing `result.removed` (files deleted because they left the data set) when non-empty — both `Source: 'workspace-info'`, `Context.RepositoryId` set. Does nothing when both lists are empty, or when no `errorLogManager` was injected. Logs the write transition itself rather than a health issue's first appearance, so no persisted "last seen" fingerprint is needed.
>
> **`commitAndPush()`:** refuses with `SyncPreconditionError` when the folder is unavailable, off the default branch, the state is `incoming`/`conflict`/`invalid-file`/`id-mismatch`/`unsupported-schema`, or nothing is pending. Otherwise re-points `origin`, fetches, and — when behind — refuses if the upstream change touches the info folder (`changedPathsBetween()` filtered client-side to the `.workspace/` prefix, since that function has no pathspec parameter) or fast-forwards. Changes are staged via `stagePaths()` scoped to `infoFolderPathspec()`, then (Milestone 2) `getStagedPaths()` guards that nothing outside `.workspace/` was staged (throws `SyncPreconditionError` otherwise, before any commit), then `getIndexModes()`/`setIndexExecutable()` fix up the staged index's executable bit for every repository file whose mode disagrees with `RepositoryFile.Executable`, and finally `commitStaged()` commits the staged index directly (no pathspec — see `commitStaged()`'s docs above for why a pathspec commit would drop the chmod) always carrying the fixed `INFO_COMMIT_AUTHOR_NAME`/`INFO_COMMIT_AUTHOR_EMAIL` identity (never a global git identity). Every surfaced git error is credential-stripped via `stripEmbeddedCredentials()`; a push rejected for lack of permission (`403`/`permission denied`/`denied`) gets an explanatory hint appended. Writes an `audit`-severity log entry on success.
>
> **`buildDefaultInfoCommitMessage()` / `describeInfoChangeAreas()` (Milestone 2):** with no `pendingChanges` (or none that map to a known area), the default message stays byte-identical to Milestone 1's `Update .workspace for "{repoId}" via Paralizer`; otherwise `describeInfoChangeAreas()` maps the pending paths to `info.json`/`README`/`files` (fixed order, no duplicates, based on path prefix) and the message appends them in parentheses, e.g. `Update .workspace for "{repoId}" via Paralizer (info.json, files)`. `getStatus()` and `commitAndPush()`'s own default-message fallback both pass the current `pendingChanges` so the dialog's offered message and the status's `defaultCommitMessage` field agree.
>
> **`recreateManagedClone()` / `removeManagedFolder()`:** `recreateManagedClone()` refuses with `PendingChangesError` unless discarded, then removes and re-clones, clearing `LastWrittenHash` (a fresh clone is baseline-less, so a differing file routes through the import dialog rather than being silently treated as `in-sync` against a stale hash) while preserving `LastSyncedAt`. `removeManagedFolder()` is synchronous, does no settings mutation and no git beyond the filesystem removal already performed by `removeManagedClone()` — used by `RepositoryOrchestrator.deleteRepositoryGlobally()`'s deletion cascade after the repository's data entry has already been removed.
>
> **Health report (`buildHealthReport()`, private):** remaps `deriveMainFolderIssues()`'s generic issue types onto this module's own `info-sync-*` vocabulary (`info-sync-main-folder-missing`, `info-sync-remote-mismatch`, `info-sync-wrong-branch`) rather than duplicating the underlying checks, adds sync-state-derived issues (`info-sync-behind-remote`, `info-sync-pending-changes`, `info-sync-import-available`, `info-sync-conflict`, `info-sync-invalid-file`, `info-sync-id-mismatch`, `info-sync-unsupported-schema` — only meaningful when the folder is usable), and `info-sync-credential-missing` (meaningful regardless of folder usability, since it blocks every async operation this orchestrator offers). See `rest-api.md`'s **Repository Info Sync Issue Types** table for the full severity/`fixAction` list.
>
> **Files-folder health sweep (`buildFilesHealthIssues()`, private, Milestone 2):** called only when the main folder is usable, and is purely read-only (no write, not even a dry-run `mkdir`), so calling it from `getStatus()` on every poll never mutates the managed clone. Raises `info-sync-files-unsafe-entry` for a symlink or other non-regular entry under `files/` (from `readRepositoryFilesFolder()`'s `unsafeEntries`), `info-sync-files-invalid-incoming` for a regular file under `files/` that carries any `RepositoryFolderFile` `problem` (binary, oversized, unreadable, an invalid/reserved path segment, a metadata violation, or a case collision with another folder file — `fixAction: 'import'`, since resolving it requires looking at the incoming change), and `info-sync-files-write-skipped` when one of the repository's own files (`RepositoryFileManager.list()`) resolves to a write target the shared guard chain (`guardedFileTarget()`) refuses — the same check `writeRepositoryFiles()` itself applies before writing, run here without writing so a refusal surfaces even outside a sync. Every method that evaluates sync state (not just `syncRepository()`) — `getStatus()`, `getImportPreview()`, `applyImport()`, `commitAndPush()` — reconstructs its `dataHash`/`folderHash` from real file content via module-private helpers (`toFolderFiles()`, `buildLocalPayload()`, `withFolderFileHashes()`), since `info.json` never stores file content and so cannot supply a hash on its own.

> **Commit constants (`src/config/config.constants.ts`):** `INFO_COMMIT_AUTHOR_NAME = 'Paralizer'` and `INFO_COMMIT_AUTHOR_EMAIL = 'paralizer@mistralys.eu'` are the fixed identity `commitAndPush()` always passes to `commitStaged()` (`git-commit.ts`, Milestone 2 — `commitPaths()` before it), independent of any machine's git config. `MAX_INFO_COMMIT_MESSAGE_LENGTH = 500` bounds the trimmed `message` body field on `POST .../commit-push` (`rest-api.md`) and the commit dialog's own client-side validation (`info-commit-dialog.js`, below) — both enforce the identical limit so the dialog never accepts a message the route would reject.

### RemoteRepointOrchestrator (`remote-repoint.ts`)

Rewrites each local clone's `origin` to match the repository's resolved access (see "Remote Access" above). A re-point is a local `git remote set-url` per clone, so it returns almost immediately; the credential switch, REST endpoint, "Update clones" and CLI are meant to share this one flow. Instantiated in `src/server/index.ts` (not yet consumed by routes).

```typescript
// orchestration.types.ts
const REPOINT_PROBE_TIMEOUT_MS = 15_000;   // timeout of the optional post-re-point `git ls-remote` probe
type CloneTarget = { kind: 'workspace'; projectId: string; workspaceId: string } | { kind: 'main' };
interface CloneRemoteState { target: CloneTarget; location: string; currentUrl: string | null; matches: boolean }
interface CloneRepointResult { target: CloneTarget; location: string; outcome: 'updated' | 'unchanged' | 'failed'; oldUrl: string | null; newUrl: string | null; error?: string }
interface RepointResult { clones: CloneRepointResult[]; skippedStores: string[]; probe?: RemoteProbeResult }

class RemoteRepointOrchestrator {
    listClones(repositoryId: string): Promise<{ clones: CloneRemoteState[]; skippedStores: string[] }>
    repointClone(repositoryId: string, target: CloneTarget): Promise<CloneRepointResult>
    repointRepository(repositoryId: string, options?: { verify?: boolean }): Promise<RepointResult>
}
```

> **Enumeration and addressing:** a single private `enumerate()` backs listing, target validation and applying: workspace clones (projects referencing the repository x workspaces with a `.git`) plus the managed main folder when info sync is enabled. Unavailable stores are reported in `skippedStores`, not thrown. Targets are addressed by ID, never by path; `repointClone()` throws `NotFoundError` for any target `listClones()` would not report.
>
> **Apply semantics:** only `remote.origin.url` changes (working trees, branches and stashes are untouched). Unchanged detection compares the raw `origin` with `access.url`, so a rotated token alone triggers a rewrite; HTTPS writes the token, SSH removes it. The main folder is re-pointed via `RepositoryInfoSyncOrchestrator.repointMainFolder()` (under `runLocked()`). `repointRepository()` continues past a failing clone and, with `verify`, adds a credential-stripped `probe`. Unresolvable access throws `RemoteOperationError` up front rather than failing per clone. All returned URLs and errors are credential-stripped. `listClones()` does not catch `getRemoteUrl` failures, so one corrupt clone can fail the whole listing (known; `repointRepository()` isolates per-clone failures).
>
> **Audit log:** one `Severity: 'audit'`, `Source: 'remote-migration'` entry per updated clone (repository, location, credential-stripped old and new URL), one `Severity: 'error'` entry of the same source per failed clone, none for unchanged clones.

### CredentialSwitchOrchestrator (`credential-switch.ts`)

Makes the credential decide how a repository is reached: a switch rewrites the registered `Url` and `CredentialId` together, then re-points every local clone through `RemoteRepointOrchestrator.repointRepository()`, in one server call per repository. Instantiated in `src/server/index.ts` after the re-point orchestrator (not yet consumed by routes).

```typescript
// orchestration.types.ts
type CredentialSwitchUrlPart = 'transport' | 'user' | 'host' | 'port' | 'path';
interface CredentialSwitchPathRewrite { from: string; to: string }   // leading-prefix rewrite of the repository path
interface CredentialSwitchRow { repositoryId: string; name: string; currentUrl: string; proposedUrl: string | null; status: 'ready' | 'unchanged' | 'conflict' | 'invalid'; urlChanges: CredentialSwitchUrlPart[]; conflictWith?: string }
interface CredentialSwitchPreview { credentialId: string; rows: CredentialSwitchRow[] }
interface CredentialSwitchResult { repository: Repository; clones: CloneRepointResult[]; skippedStores: string[] }

// credential-switch.ts
function proposeUrlForCredential(currentUrl: string, credential: GitCredentialEntry, pathRewrite?: CredentialSwitchPathRewrite): string | null
function planCredentialSwitch(repositories: ReadonlyArray<Repository>, credential: GitCredentialEntry, pathRewrite?: CredentialSwitchPathRewrite, allRepositories?: ReadonlyArray<Repository>): CredentialSwitchPreview

class CredentialSwitchOrchestrator {
    constructor(config: AppConfig, repositoryManager: RepositoryManager, workspaceArtifacts: WorkspaceArtifactsOrchestrator, remoteRepoint: RemoteRepointOrchestrator, errorLogManager?: ErrorLogManager)
    switchCredential(repositoryId: string, target: { url: string; credentialId: string }): Promise<CredentialSwitchResult>
}
```

> **`proposeUrlForCredential()` URL forms:** token credential gives `https://{host}/{path}`; SSH credential without a port gives the SCP form `git@{host}:{path}`; SSH credential with a port gives `ssh://{user}@{host}:{port}/{path}`. The SSH user is the credential's `sshUser`, else the current URL's user, else `git`. **Deviation from SCP form:** a user other than `git` without a port yields `ssh://{user}@{host}/{path}`, because `isSafeStoreRepositoryUrl()` admits only the `git@` SCP prefix and the allowlist is deliberately not widened. The path is kept, with an optional leading-prefix `{ from, to }` rewrite (returned unchanged when the prefix does not match). Returns `null` for an unparseable or `file`/local current URL.
>
> **`planCredentialSwitch()` statuses:** `invalid` (no proposal, or the proposal fails `isSafeStoreRepositoryUrl()`), `unchanged` (URL and pinned `CredentialId` both already match), `conflict` (proposal duplicates another repository's URL, checked with `remoteUrlsMatch()` against `allRepositories`, which defaults to `repositories`; the other ID is in `conflictWith`), else `ready`. `urlChanges` names exactly the differing parts (an SCP URL has implicit transport `ssh`; a missing SSH user counts as `git`) and is empty when nothing differs. Pure: nothing is changed.
>
> **`switchCredential()` flow:** the caller supplies the URL (so a user can edit the proposal) and coherence is re-validated server-side. Throws `NotFoundError` for an unknown repository or credential, and a plain `Error` for an unsafe or credential-bearing URL, or a URL that does not fit the credential's host/transport. It then runs `updateRemote()` (duplicate check in the same mutation), writes a `credential-audit` entry (`Operation: 'switch-credential'`, credential-stripped URLs), regenerates workspace artefacts best effort (failure logged as a warning, not thrown) and finally calls `repointRepository()`. Any validation or registry failure throws before a clone is touched; a clone failure is reported in `clones` and never rolls back the registry change.
>
> **Known gap:** plan-time duplicate detection uses `remoteUrlsMatch()` whereas `updateRemote()` compares strictly, so a `ready` row can still be rejected at switch time for an equivalent URL spelling.

### RepositoryOrchestrator (`repository-orchestrator.ts`)

```typescript
class RepositoryOrchestrator {
    constructor(config: AppConfig, projectManager: ProjectManager, repositoryManager: RepositoryManager, workspaceArtifacts: WorkspaceArtifactsOrchestrator, errorLogManager?: ErrorLogManager, repositoryInfoSync?: RepositoryInfoSyncOrchestrator, repositoryFileManager?: RepositoryFileManager)

    addRepositoryToProject(projectId: string, repositoryId: string): Promise<AddRepositoryResult>
    removeRepositoryFromProject(projectId: string, repositoryId: string): void
    deleteRepositoryGlobally(repositoryId: string): void
}
```

> **`deleteRepositoryGlobally()`'s store pre-flight:** before any clone, project record or repository record is touched, it walks `ProjectManager.list()` and checks `assertWritable()` for every visible project referencing the repository. Any project in a read-only store aborts the whole deletion with `StoreReadOnlyError` naming each blocking project and store; nothing is changed. Projects in unavailable stores cannot be checked: the deletion proceeds for the visible projects, appends a `warning` entry (`Source: 'repository-audit'`, `Operation: 'delete-repository-global'`) naming the unchecked stores (`ProjectManager.listUnavailableStores()`), and also names them in the summary audit entry's `Details`, which is a plain project-ID array normally and becomes `{ projects, uncheckedStores }` only when stores were skipped. References left in those stores are reported dangling when the store returns. The check-then-act race (a store turning read-only between pre-flight and write) is documented in the method doc comment; a rerun completes the removal. `removeRepositoryFromProject()` likewise calls `assertWritable(projectId)` before deleting any clone folder.

> **`deleteRepositoryGlobally()`'s managed-folder cleanup:** when `repositoryInfoSync` is injected, `removeManagedFolder(repositoryId)` (see `RepositoryInfoSyncOrchestrator`, above) runs once `repositoryManager.remove()` has succeeded — there is no `InfoSync` setting left to clear at that point, so this is a plain filesystem removal. A removal failure is logged as a `Severity: 'warning'`, `Source: 'workspace-info'`, `Operation: 'delete-repository-global'` entry rather than thrown, since the repository record is already gone by the time this step runs. On success, the `delete-repository-global` audit message (described below) gains a trailing "Managed main folder removed." sentence; it is omitted on failure or when no sync orchestrator was injected.
>
> **`deleteRepositoryGlobally()`'s file-store cleanup (Milestone 2, new optional trailing `repositoryFileManager` parameter):** mirrors the managed-folder cleanup immediately above — runs after `repositoryManager.remove()` succeeds, is best-effort (a thrown error is logged as a `Severity: 'warning'`, `Source: 'workspace-info'`, `Operation: 'delete-repository-global'` entry and does not block deletion or the audit entry), and appends a trailing "Repository file store removed." sentence to the same audit message when it succeeds. Like `managedFolderRemoved`, `fileStoreRemoved` becomes `true` whenever `removeStore()` does not throw — including when no store existed for that repository, since `removeStore()` silently no-ops in that case — so the audit suffix does not strictly mean a store was present, only that the best-effort removal attempt did not fail. Omitting `repositoryFileManager` (the existing 4-, 5-, and 6-argument constructor forms) makes this step a no-op, exactly as omitting `repositoryInfoSync` does for the managed-folder step.

> **`removeRepositoryFromProject()`'s association precondition:** before any clone folder is touched, the method checks `project.Repositories.includes(repositoryId)` and throws `Repository "X" is not listed in project "Y".` if it fails — hoisted above the per-workspace delete loop so an unlisted repository ID can never cause a partial, unassociated deletion. `projectManager.removeRepository()` further down re-validates the same association as defense in depth.

> **`removeRepositoryFromProject()`'s two-layer delete guard:** each clone path is validated before `fs.rmSync()` by a strict-descendant lexical check (rejects equality with `projectsFolder` itself — unlike the equality-permitting `isLexicallyContained()` in `Path Guard`, below, used by the writer path — so a malformed/persisted ID can never resolve to the projects root), followed by `escapesRootViaRealpath()` (from `Path Guard`, below) against a `projectsFolder` real path resolved once via `resolveRootRealPath()`. Either violation throws a plain `Error` with the pre-existing `"Security check failed"` message; a legitimate clone folder is still deleted when `projectsFolder` itself sits behind a symlink, since the realpath root is resolved the same way on both sides of the comparison.

> **Audit trail and the regeneration-failure boundary:** when `errorLogManager` is injected, `removeRepositoryFromProject()` emits a `Severity: 'audit'`, `Source: 'repository-audit'`, `Operation: 'unlink-repository'` entry (`Context: { ProjectId, RepositoryId }`) as soon as `projectManager.removeRepository()` succeeds — the audited event ("repository unlinked and clone folders removed") is complete at that point, so the entry is emitted **unconditionally** from there on, regardless of whether the downstream `workspaceArtifacts.regenerateProject()` call succeeds. That call runs afterward inside a `try/catch`: on failure it appends a separate `Severity: 'warning'`, `Source: 'workspace-index'`, `Operation: 'unlink-repository'` entry describing the failure and execution continues, rather than propagating and erasing the audit record of a deletion that genuinely happened. A guard failure or an unlisted repository, both checked earlier, still throw before any mutation and so still produce no entry at all. `deleteRepositoryGlobally()` collects the affected project IDs during its cascade loop and, only after `repositoryManager.remove()` also succeeds, emits one summary `Operation: 'delete-repository-global'` entry with `Details` carrying the JSON-serialized affected-project-ID list; if `repositoryManager.remove()` throws, this summary entry is never written, but the per-project `unlink-repository` entries already emitted during the cascade are left in place. All entry types are no-ops when `errorLogManager` is not injected. See `data-flows.md`'s **Global Repository Deletion Cascade** for the full ordering.

### WorkspaceOrchestrator (`workspace-orchestrator.ts`)

```typescript
class WorkspaceOrchestrator {
    constructor(config: AppConfig, projectManager: ProjectManager, workspaceManager: WorkspaceManager, repositoryManager: RepositoryManager, workspaceArtifacts: WorkspaceArtifactsOrchestrator, errorLogManager?: ErrorLogManager)

    createWorkspace(projectId: string, workspaceId: string): Promise<OrchestrationResult>
    deleteWorkspace(projectId: string, workspaceId: string): void
    renameWorkspace(projectId: string, oldId: string, newId: string): void
}
```

> **`workspaceArtifacts` (`WorkspaceArtifactsOrchestrator`) injection:** All three orchestrators above now delegate every `.code-workspace`/generated-index-file read-modify-write to the injected `WorkspaceArtifactsOrchestrator` (see `workspace-artifacts.ts`, below) instead of calling `generateWorkspaceFile()`/`removeWorkspaceFile()` directly — `RepositoryOrchestrator`'s former private `regenerateWorkspaceFile()` helper has been deleted in favour of `workspaceArtifacts.regenerateProject(projectId)`. `WorkspaceOrchestrator.renameWorkspace()` regenerates the new-ID artefact set via `regenerateWorkspace(projectId, newId, { workspaceMeta: project.Workspaces[oldId] })` (see `RegenerateWorkspaceOverrides.workspaceMeta`) before removing the old ID's artefacts. **Production reachability is asymmetric:** `WorkspaceOrchestrator` and `RepositoryOrchestrator` are both instantiated in `src/server/index.ts` — `WorkspaceOrchestrator` reachable via `POST .../setup`, `RepositoryOrchestrator` reachable via `DELETE /api/repositories/:id` (which calls `deleteRepositoryGlobally()`, see `rest-api.md`). `ProjectOrchestrator` (the class) remains uninstantiated in `index.ts`; the live project-lifecycle routes call `WorkspaceArtifactsOrchestrator` directly instead (see the Artefact Reconciliation note in `rest-api.md`).

### BranchOrchestrator (`branch-orchestrator.ts`)

```typescript
class BranchOrchestrator {
    constructor(config: AppConfig, projectManager: ProjectManager, workspaceManager: WorkspaceManager)

    getAvailableBranches(projectId: string, workspaceId: string): Promise<Map<string, BranchInfo[]>>
    compileBranchSuggestions(branchMap: Map<string, BranchInfo[]>): string[]
    switchBranches(projectId: string, workspaceId: string, branchAssignments: Record<string, string>): Promise<BranchSwitchResult>
}
```

### VS Code Workspace (`vscode-workspace.ts`)

```typescript
function getWorkspaceFilePath(projectsFolder: string, projectSlug: string, workspaceId: string): string
function generateWorkspaceFile(workspaceId: string, repoPaths: { slug: string; path: string }[], filePath: string): void
function removeWorkspaceFile(filePath: string): void
function migrateWorkspaceFiles(projectsFolder: string, projectSlugs: string[]): void  // Startup migration utility — renames legacy workspace files; called by startServer() on boot
```

### Path Guard (`path-guard.ts`)

Shared filesystem path-containment and symlink-escape guard helpers, extracted from `workspace-index.ts`'s write-guard chain (allowlist → realpath symlink-escape → shape) so the same, carefully hardened logic can be reused by a second consumer without duplicating a security-sensitive fix. Pure functions, no class state — mirrors the module shape of `vscode-workspace.ts`/`workspace-index.ts`.

```typescript
function isLexicallyContained(resolvedTarget: string, resolvedRoot: string): boolean
function bestEffortRealpath(targetPath: string, depth?: number): string
const MAX_SYMLINK_RESOLUTION_DEPTH = 40  // upper bound on symlink chain length bestEffortRealpath() will follow
function resolveRootRealPath(projectsFolder: string): string
function escapesRootViaRealpath(targetPath: string, resolvedRoot: string): boolean
function isDirectoryShaped(targetPath: string): boolean
function pathsOverlap(a: string, b: string): boolean   // equal or nested in either direction, checked lexically and after realpath; EQUALITY COUNTS AS OVERLAP; throws when realpath resolution fails

// Composite helpers, built on the guards above
function guardedFileTarget(root: string, relativePath: string): string | null  // runs the full chain (lexical containment -> realpath symlink-escape -> directory-shape) for one '/'-separated relative path under root; returns the resolved absolute path when safe, or null to skip (target escapes root lexically or via symlink, equals root itself, or already exists as a directory)
function pruneEmptyParents(dir: string, stopAt: string): void   // prunes empty directories upward from dir, stopping at (never removing) stopAt; stops early on a non-empty directory, an escape from stopAt, or any read/remove error
```

> **`isLexicallyContained()`:** purely string-based (`resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep)`) — does not touch the filesystem, and therefore cannot see through a planted symlink. **Its equality-permitting contract suits a writer whose target may legitimately equal the root, but is wrong for a delete guard** — `RepositoryOrchestrator.removeRepositoryFromProject()` (below) deliberately does not call this helper for its lexical layer, instead keeping a bespoke strict-descendant check that rejects equality with `projectsFolder`, so a malformed persisted ID can never resolve to the projects root.

> **`bestEffortRealpath()`:** resolves a target's real path without requiring the final path component to exist, so it also resolves a *broken* symlink. `lstat`s the exact target path first — before ever asking whether it "exists" — so a symlink at the target's own leaf position is always followed explicitly, whether or not it is broken (closes a gap where `fs.existsSync()`-based ancestor walks treat a broken symlink as simply absent and silently skip over it). Follows an arbitrary symlink chain up to `MAX_SYMLINK_RESOLUTION_DEPTH` levels, then throws — callers via `escapesRootViaRealpath()` treat that as an escape.

> **`resolveRootRealPath()`:** resolves a root folder's own real path for use as the comparison root in `escapesRootViaRealpath()`. Falls back to a lexical `path.resolve()` if the root itself cannot be realpath'd (e.g. it does not exist yet) — keeps the helper crash-free even though this case should not arise in practice.

> **`pathsOverlap()`:** the single overlap check shared by `FolderProjectStore` (`path-conflict` status) and `StoreOrchestrator` (create/connect/edit refusals) — replaces their two former private `overlaps()` copies. `pathsOverlap(a, a)` is `true`; a caller needing "strictly nested" must compare for equality itself. Also finds an overlap that only exists through a symlinked parent (second pass over `bestEffortRealpath()` results).

> **`escapesRootViaRealpath()`:** resolves `targetPath` via `bestEffortRealpath()` and reports whether the result escapes `resolvedRoot`; an unresolvable target (symlink cycle, permission error) is treated conservatively as an escape (`true`). Catches the one class of escape a lexical check alone cannot see: a symlink planted under an otherwise lexically-valid path that points outside the intended root.

> **`isDirectoryShaped()`:** rejects a target that already exists on disk as a directory. Applied by the write-guard chain in `writeWorkspaceIndexFiles()` (below); deliberately **not** applied by `removeRepositoryFromProject()`'s delete guard, since the delete target (a clone folder) is expected to be a directory.

> **Two distinct roots, one recurring pattern:** every consumer of this module keeps the lexical-check root (`path.resolve(root)`) and the realpath-check root (`resolveRootRealPath(root)`) as two separate values rather than unifying them — unifying them would falsely reject every legitimate write/delete whenever the configured root itself sits behind a symlink (e.g. macOS's `/tmp` → `/private/tmp`). Consumers: `workspace-index.ts`'s `writeWorkspaceIndexFiles()` guard chain (below), `repository-orchestrator.ts`'s `removeRepositoryFromProject()` clone-folder deletion guard (see `RepositoryOrchestrator`, above), `repository-main-folder.ts`'s shared `guardedManagedFolderDestination()` guard used by both `createManagedClone()` and `removeManagedClone()` (see `Main Folder`, above), and `custom-files.ts`'s `writeCustomFiles()`/`removeCustomFileCopy()` via the composite `guardedFileTarget()`/`pruneEmptyParents()` helpers (see `Custom Files`, below). `resolveRootRealPath()`'s own fallback (a non-realpath'd form when the root does not exist yet) can itself disagree with a target's realpath resolution when the root has genuinely never been created — `guardedManagedFolderDestination()`'s `ensureRootExists` flag is how `createManagedClone()` avoids that specific case (see above) rather than loosening the guard itself.

> **`guardedFileTarget()`:** the write-and-delete-side equivalent of `writeWorkspaceIndexFiles()`'s inline guard chain, packaged as one call for a caller whose target is always a `/`-separated relative path under a single root (rather than a fixed set of named files). Rejects equality with `root` itself — unlike `isLexicallyContained()`'s own equality-permitting contract — since a bare-root target is never a valid file. A caller that creates intermediate directories before writing (`fs.mkdirSync(..., { recursive: true })`) should call this a second time after that `mkdir`, since a directory component may have been replaced by a symlink in between the two calls — `custom-files.ts`'s `writeCustomFiles()` does exactly this.

> **`pruneEmptyParents()`:** removes now-empty directories bottom-up after a file delete, stopping at (never removing) the given root. Treats a non-empty directory, an escape from the stop root, or any `readdir`/`rmdir` failure (e.g. a permission error) as "nothing more to prune" rather than throwing — mirrors this module's existing conservative-on-error posture.

### Workspace Index Files (`workspace-index.ts`)

Stateless module that renders, merges, writes, removes, and status-probes the three generated per-workspace files — `README.md`, `AGENTS.md`, `CLAUDE.md`. Never reads `ProjectManager`/`RepositoryManager` itself; callers (the artefact choke-point in `workspace-artifacts.ts`) resolve a `WorkspaceIndexContext` from the data layer first. Mirrors `vscode-workspace.ts`'s shape: pure functions, explicit path arguments, no class state.

```typescript
const WORKSPACE_INDEX_FILE_NAMES: readonly string[] // ['README.md', 'AGENTS.md', 'CLAUDE.md']
const GENERATED_BEGIN_MARKER = '<!-- paralizer:generated:begin -->'
const GENERATED_END_MARKER = '<!-- paralizer:generated:end -->'

interface WorkspaceIndexRepositoryRow {
    id: string;
    name: string;
    description: string;  // empty string when none is set
    url: string;
    role?: string;        // owner-defined "Role / relations" text (ProjectData.RepositoryRoles); absent/empty/sanitises-to-empty = no role
}

interface WorkspaceIndexSiblingRow { id: string; relativePath: string; absolutePath: string; guiUrl: string; isCurrent: boolean }   // AGENTS.md "Workspaces" table row; relativePath = `../<id>`, absolutePath = path.join(projectsFolder, projectId, id); derived from project.Workspaces, never from the filesystem
interface WorkspaceIndexCustomFileRow { path: string; label: string; description: string }   // AGENTS.md "Custom Files" table row
interface WorkspaceIndexRepositoryFileRow { repositoryId: string; path: string; label: string; description: string }   // AGENTS.md "Repository Files" table row (Milestone 2); path is relative to the repo's .workspace/files/

interface WorkspaceIndexContext {
    projectsFolder: string;
    projectId: string;
    projectName: string;
    projectDescription: string;   // empty string when none is set
    workspaceId: string;
    workspaceDescription: string; // empty string when none is set
    workspaceNotes: string;       // empty string when none are set
    repositories: WorkspaceIndexRepositoryRow[]; // project.Repositories order
    siblingWorkspaces?: WorkspaceIndexSiblingRow[];       // all workspaces of the project incl. this one, STABLE first then alphabetical; AGENTS.md "Workspaces" section only (never README.md), omitted when absent or fewer than two rows
    customFiles?: WorkspaceIndexCustomFileRow[];          // ListInAgents custom files, project order; AGENTS.md "Custom Files" section, omitted when empty/absent
    repositoryFiles?: WorkspaceIndexRepositoryFileRow[];  // ListInAgents repository files from sync-enabled repos only, project.Repositories order (Milestone 2); AGENTS.md "Repository Files" section, omitted when empty/absent; built with no filesystem check
    projectDirectives?: string[];   // owner-defined project-wide directive texts, stored order; appended to the AGENTS.md "Agent Directives" list after the fixed bullets
    workspaceDirectives?: string[]; // owner-defined directive texts of this workspace only, stored order; appended after projectDirectives in the same flat list
    guiUrl: string;                // built from config.serverPort
    toolVersion: string;           // from getToolVersion()
    toolRoot: string;              // from getToolRoot(); rendered into the AGENTS.md "Paralizer CLI" section
    generatedAt: string;           // ISO 8601
}

function escapeMarkdownCell(value: string): string
function sanitiseListText(value: string): string                                               // list-item counterpart of escapeMarkdownCell(): neutraliseGeneratedMarkers() + collapseToSingleLine(), leaves `|` alone; applied to every user directive
function renderWorkspaceReadme(ctx: WorkspaceIndexContext): string
function renderAgentDirectives(ctx: WorkspaceIndexContext): string                             // replaces the former AGENT_DIRECTIVES_BLOCK constant; uses ctx.repositories only (static per-repo AGENTS.md/CLAUDE.md reading list in table order; `git -C <first repo id or <repo-folder>>` read-only guidance); bullet 1 scopes "orientation only"/nearest-AGENTS.md precedence to the generated overview; then appends ctx.projectDirectives followed by ctx.workspaceDirectives as further bullets in the same single `## Agent Directives` list (no extra headings; scope is invisible to the reading agent; entries that sanitise to empty are skipped); no filesystem access
function renderWorkspaceAgents(ctx: WorkspaceIndexContext): string                             // only file that renders customFiles/repositoryFiles — never README.md; sections built from one ordered array (index body, sibling workspaces, custom files, repository files, Paralizer CLI, agent directives), empties filtered
function renderClaudePointer(): string
function mergeGeneratedContent(existing: string | null, generatedBody: string): { content: string; skipped: boolean }
function writeWorkspaceIndexFiles(ctx: WorkspaceIndexContext): { written: string[]; skipped: string[] }
function removeWorkspaceIndexFiles(projectsFolder: string, projectId: string, workspaceId: string): void
function checkIndexFileStatus(projectsFolder: string, projectId: string, workspaceId: string): { missing: string[]; unmanaged: string[] }
```

> **The marker fence:** every generated file has its regenerated region wrapped in `GENERATED_BEGIN_MARKER`/`GENERATED_END_MARKER` HTML comments. `mergeGeneratedContent()` replaces only the text between the markers on regeneration, preserving hand-added prose before/after the fence verbatim. When a file exists but contains no begin marker, it is treated as fully hand-authored: `mergeGeneratedContent()` returns it unchanged with `skipped: true`, and both `writeWorkspaceIndexFiles()` and `removeWorkspaceIndexFiles()` leave it untouched. All three behaviours (merge, write-skip, remove-skip) and the read-only `checkIndexFileStatus()` probe share one private predicate, `hasBeginMarker()`, so "managed" vs. "unmanaged" is defined exactly once in the module.

> **User rules and roles in the index:** `buildIndexContext()` copies directive texts only (`ProjectData.Directives`, `ProjectWorkspace.Directives`; stored order) into `projectDirectives`/`workspaceDirectives`, and looks up `RepositoryRoles` per repository with an own-property check (prototype keys never resolve). A legacy project without these fields yields `undefined` roles and empty directive lists. The Repositories table (README and AGENTS) gains a fifth column `Role / relations` only when at least one repository has a role that is non-empty after `escapeMarkdownCell()`; otherwise the four-column output is byte-identical to the pre-feature golden. README never renders `## Agent Directives`. `renderCliSection()` adds a pointer naming `paralizer directives list {projectId}` and `paralizer directives list {projectId} --workspace {workspaceId}` (edit via those commands, never the file) only when a non-empty user rule exists, and a `paralizer repo-roles list {projectId}` pointer only when a role exists.

> **`escapeMarkdownCell()`:** escapes `|`, neutralises generated-marker text (`neutraliseGeneratedMarkers()`), collapses line breaks (CR, LF, U+2028, U+2029, U+0085) to a single space and trims (`collapseToSingleLine()`) — both helpers from `src/utils/single-paragraph-text.ts` (see `Single-Paragraph Text`, below). Applied to every user-supplied string embedded in the generated body — `projectDescription`, `workspaceDescription`, `workspaceNotes`, and each repository row's `name`/`description`/`url` (`id` is not escaped, since `RepositoryManager` already restricts it to kebab-case). This exists because none of `Repository.Url`, `.Description`, or workspace `notes`/`description` are validated against `|`/newline by their respective managers — only `escapeMarkdownCell()` prevents a value containing either from corrupting the generated Markdown table or, for `url` specifically, being stored as raw unescaped content in a file designed to be committed to shared git repos (closed as a Medium-severity finding during this WP's security audit).

> **`writeWorkspaceIndexFiles()` write guards:** for each target file, runs — in order, before any read or write — a lexical containment check (`isLexicallyContained()`, `path.resolve`-based, no filesystem access), a realpath symlink-escape check (`escapesRootViaRealpath()`, built on `bestEffortRealpath()`, which `lstat`s the exact target path first so it also catches a *broken* symlink planted at the target's leaf position — a case a naive `fs.existsSync()`-based ancestor walk misses), and a directory-shape check (`isDirectoryShaped()`). All five guard functions now live in the shared `src/utils/path-guard.ts` module (see `Path Guard`, below) rather than being defined locally in this file — `repository-orchestrator.ts`'s delete-path guard reuses the same realpath/root-resolution helpers. A target that fails any guard, or that exists without the begin marker, is reported in `skipped` and never throws. **No `mkdir`:** the function is a complete no-op when the workspace folder does not exist — that absence is a meaningful signal elsewhere in the system (an uninitialised workspace is reported healthy; `POST …/regenerate-workspace-file` returns 400 when absent), so fabricating the folder here would misrepresent an uninitialised workspace as set up.

> **Two distinct roots in the guard chain:** the lexical check compares a lexically-resolved target against `path.resolve(projectsFolder)`; the realpath check compares a realpath'd target against a separately realpath'd `projectsFolder` (via `resolveRootRealPath()`). Unifying them into one resolved root causes every legitimate write to be falsely rejected whenever the configured root itself sits behind a symlink (e.g. macOS's `/tmp` → `/private/tmp`) — the same pattern reused by `RepositoryOrchestrator.removeRepositoryFromProject()`'s delete guard (see `Path Guard`, below, and `RepositoryOrchestrator`, above).

> **`checkIndexFileStatus()`:** read-only, no writes, no `mkdir`; returns both arrays empty when the workspace folder is absent. Consumed by `checkWorkspaceHealth()` (`workspace-health.ts`, below). Classifies each of the three files as missing (absent array entry), present-managed (absent from both arrays), or present-unmanaged (in `unmanaged`) — guaranteed consistent with what the writer/remover would do to the same file, since all three share `hasBeginMarker()`.

### Single-Paragraph Text (`single-paragraph-text.ts`)

Shared helpers (`src/utils/`, importable by models and orchestration alike) for embedding user-supplied text into generated Markdown without letting it forge a generated-region marker or break line structure. The marker rule lives here once, rather than being copied into the renderer and each validator. Every helper is the identity function for marker-free input; `collapseToSingleLine()` additionally rewrites line breaks.

```typescript
const GENERATED_MARKER_TOKEN = 'paralizer:generated:'   // substring common to GENERATED_BEGIN_MARKER and GENERATED_END_MARKER
function containsGeneratedMarker(value: string): boolean           // true for a begin/end marker or the bare token
function neutraliseGeneratedMarkers(value: string): string         // rewrites the token to 'paralizer-generated:'; identity when absent
function collapseToSingleLine(value: string): string               // CR / LF / CRLF / U+2028 / U+2029 / U+0085 -> one space each, then trim
function normaliseSingleParagraph(raw: string, maxLength: number, what: string): string  // collapse + trim; throws Error naming `what` when empty, over maxLength, or containing marker text
```

> **`normaliseSingleParagraph()`:** the shared validator for text that must render as one Markdown list item (used by `validateDirectiveInput()`). Unlike the other helpers it rejects marker text rather than neutralising it. Error messages: `<what> is required.`, `<what> must be at most <n> characters.`, `<what> must not contain generated-region marker text ("paralizer:generated:").`

> **Invariant:** `GENERATED_BEGIN_MARKER` and `GENERATED_END_MARKER` (in `workspace-index.ts`) both contain `GENERATED_MARKER_TOKEN`; the marker literals are written out separately rather than derived from the token, so a test guards this. `mergeGeneratedContent()` truncates at the first end marker, which is why unneutralised marker text in a user value would corrupt the region.

### Project Store Types and Marker (`src/models/store/`)

Milestone 2 project-store model layer. Model-layer code: imports only storage, models, `src/utils`, `src/git` (never orchestration).

```typescript
// store.types.ts
const STORE_PATH_REFUSED = 'path-refused'    // problem code for a path the store guard refused (moved here from folder-project-store.ts)
const DEFAULT_STORE_ID = 'default'; const STORE_FOLDER_NAME = '.workspace'; const STORE_MARKER_FILE = 'store.json';
const STORE_PROJECTS_DIR = 'projects'; const STORE_SCHEMA_VERSION = 1;
const STORE_LOCAL_STATE_DIR = 'stores-state'; const STORE_MARKER_KIND = 'paralizer-store';
type StoreKind = 'default' | 'folder'
type StoreStatusCode = 'ready' | 'unavailable' | 'invalid-marker' | 'unsupported-version' | 'path-conflict' | 'read-only'  // only 'ready' is writable
const UNAVAILABLE_STORE_STATUSES: ReadonlySet<StoreStatusCode>  // { 'unavailable', 'invalid-marker' }: statuses where the store's projects cannot be read at all (as opposed to merely read-only); the one place this pair is listed
function isUnavailableStoreStatus(status: StoreStatusCode): boolean  // membership test on the set; ProjectManager uses it instead of hand-listing the pair; later store-aware callers (materialize) must too
interface StoreProblem { code: string; projectId?: string; message: string }
interface BackendStatus { storeId; kind: StoreKind; rootPath: string; status: StoreStatusCode; writable: boolean; problems: StoreProblem[] }
interface StoreSummary extends BackendStatus { name; description?; conflicts: number; danglingAliases: number; contentChangedSinceReview: boolean; localStateQuarantinePath? }
interface StoreMarker { Kind: 'paralizer-store'; Id: string; Name: string; Description?: string; SchemaVersion: number }
type LocalRepositoryLookup = Pick<RepositoryManager, 'list' | 'getById'>
interface ProjectLocalState { LastActivity?: string; Notes: Record<string, string> }       // machine-local, never written to a store tree
interface ProjectLocalStatePatch { LastActivity?: string; Notes?: Record<string, string | null> }

// store-marker.ts  (pure: no node:fs, no store-path import; pinned by a source-check test)
const MAX_STORE_NAME_LENGTH = 120
const STORE_MIGRATIONS: Readonly<Record<number, StoreMarkerMigration>>   // empty for v1
function migrateStoreMarker(...)                                          // migration dispatch seam
function parseStoreMarker(text: string): { ok: true; marker: StoreMarker } | { ok: false; code; message }
function serialiseStoreMarker(marker: StoreMarker): string               // re-parses its output; Description omitted when empty

// store-marker-reader.ts  (the filesystem half; imports node:fs and store-path.ts)
const MAX_MARKER_BYTES = 64 * 1024                                     // single declaration; marker size cap
type StoreMarkerReadResult =
  | { ok: true; marker: StoreMarker }
  | { ok: false; code: 'invalid-marker' | 'unsupported-version' | typeof STORE_PATH_REFUSED; message: string; stage: 'read' | 'parse' }
function readStoreMarkerAt(root: string): StoreMarkerReadResult          // reads {root}/.workspace/store.json via guardedStorePath(); never throws; NOT pure (touches fs)

// store-path.ts
class StorePathError extends Error
function guardedStorePath(root: string, relativePath: string): string    // throws StorePathError; see Path guard note below

// store-trust.ts
const STORE_TRUST_WARNING: string; const STORE_DISCONNECT_NOTICE: string
type AutoExecutingMatchKind = 'exact' | 'prefix' | 'suffix'
interface AutoExecutingConfigPath { pattern: string; kind: AutoExecutingMatchKind; why: string }   // pattern is lower-case: full path (exact), folder with trailing '/' (prefix) or file-name ending (suffix); why = how it can run code
const AUTO_EXECUTING_CONFIG_PATHS: readonly AutoExecutingConfigPath[]   // .vscode/{tasks,settings,launch}.json, *.code-workspace, .claude/settings(.local).json, .claude/hooks/**, .mcp.json, .envrc, .devcontainer/**, .githooks/**, .husky/**, .idea/runConfigurations/**
function isAutoExecutingConfigPath(relativePath: string): boolean   // case-insensitive; normalises '\\' and leading './'; heuristic only
```
```

> **Patch merge semantics:** an absent field/key leaves the stored value unchanged; `Notes[wid] = string` sets (empty string included); `Notes[wid] = null` deletes; other workspace keys are untouched; `LastActivity` equal to the stored value writes nothing; a workspace re-key is one patch `{ Notes: { [oldId]: null, [newId]: text } }`.

> **`readStoreMarkerAt()`:** the one strict marker reader, used by `FolderProjectStore` status computation and `StoreOrchestrator.previewStore` (the orchestrator's former weaker reader and its thin `readMarkerAt` wrapper are gone; `previewStore` maps the result `stage` (`'read'`/`'parse'`) to the two thrown message texts inline). It reads through `guardedStorePath()`, so a symlinked `.workspace` folder or marker is refused (`path-refused`), and requires an `lstat` regular file of at most `MAX_MARKER_BYTES`. `stage` distinguishes a read failure (`'read'`: missing, unreadable, refused, oversized) from a parse failure of readable text (`'parse'`) so callers can keep distinct messages. It lives in `store-marker-reader.ts` (with `StoreMarkerReadResult` and `MAX_MARKER_BYTES`) so that `store-marker.ts` stays a pure format module, like `store-project-file.ts`: `parseStoreMarker()`/`serialiseStoreMarker()` do no I/O.
>
> **`store-path.ts`:** store-specific guard (store-relative `/` paths, refuses `.`/`..`/empty/backslash/NUL segments, lexical and realpath escape, and any existing symlink component below the root; the root itself may be reached through symlinks; not-yet-existing paths are accepted). Kept out of generic `path-guard.ts` because it encodes the store contract. Model layer: imports `src/utils` only.

> **Marker validation:** `Kind` must be `paralizer-store`; `Id` kebab-case and not `default`; `Name` 1-120 characters (not unique; length is checked untrimmed, but a `Name` whose trimmed length is 0 is rejected); `Description` goes through `normalizeDescription()`. A `SchemaVersion` newer than supported yields `unsupported-version`. Marker `Name`/`Description` are untrusted store content — rendering consumers must sanitise them. `STORE_FOLDER_NAME` is duplicated from `REPOSITORY_INFO_FOLDER_NAME` (orchestration) on purpose; `store-folder-name.test.ts` guards drift.

### Repository References (`repository-reference.ts`) — pure (no fs)

```typescript
interface RepositoryReference { Id: string; Name: string; Description?: string; Url: string }
interface ResolutionLocalRepository { Id: string; Url: string }
type ResolutionStatus = 'match' | 'aliased' | 'create' | 'blocked-id-conflict' | 'blocked-url-conflict' | 'unresolvable'
type ResolutionAction = 'alias' | 'create-as'
interface ResolutionSuggestion { action: ResolutionAction; localId: string }
interface RepositoryResolutionRow { storeRepositoryId; reference; status; localId?; urlDiffers?; allowedActions: ResolutionAction[]; suggestions: ResolutionSuggestion[] }

function buildReferences(repositoryIds: ReadonlyArray<string>, lookup: LocalRepositoryLookup): RepositoryReference[]
function isSafeStoreRepositoryUrl(url: string): boolean
function planRepositoryResolution(references, localRepositories: ResolutionLocalRepository[], aliases: RepositoryAliasMap): RepositoryResolutionRow[]
```

> **`buildReferences()`:** returns records in input order, credentials stripped from the URL; never includes `CredentialId`, `InfoSync` or `LastRefreshedAt`; unregistered IDs are skipped.
>
> **`isSafeStoreRepositoryUrl()`:** built on `isAllowedCloneUrl()`, then stricter: https, `ssh://` or scp-style only (scp-style limited to `git@` hosts); rejects `file://`, absolute paths, `ext::`, plain `http`/`git`, `-`-prefixed hosts, `ssh://` usernames starting with `-` (raw or percent-decoded; a malformed escape is refused; blocks git option injection such as `ssh://-oProxyCommand@host/x`, mirroring the scp-form check; the scp branch uses the same `startsWithDash()` helper for both user and host, so a percent-encoded `%2D` prefix is refused there too), whitespace/control characters and embedded credentials. The allowlist is case-sensitive, so an uppercase scheme (`HTTPS://`) is rejected (conservative; such a reference becomes `unresolvable`).
>
> **`planRepositoryResolution()` order of rules (one row per reference, input order):** (1) alias exists and its target is registered -> `aliased` (`urlDiffers` set when the target URL differs); a dangling alias falls through; (2) no URL -> `unresolvable` (`alias` only); (3) same ID locally: URL matches -> `match`, else `blocked-id-conflict` (suggests `create-as` a free `{id}-N` — N from 2 to 1000, none suggested on exhaustion — and `alias` to a repository already holding the URL); (4) same URL under another ID -> `blocked-url-conflict` (suggests `alias` to it); (5) unsafe URL -> `unresolvable` (`alias` only), otherwise `create` (`create-as` or `alias`). URL comparison uses `remoteUrlsMatch()`, so SCP and https forms of one remote count as different (documented limit).

### Store Format Helpers (`store-format-helpers.ts`) — pure (no fs)

Parse helpers shared by `store-project-file.ts` and `store-template-file.ts` (neither keeps a local copy). Own-property reads go through `hasOwnKey()` from `src/utils/own-property.ts`.

```ts
type RawRecord = Record<string, unknown>;
const MAX_COLLECTED_PROBLEMS = 50;                 // cap on problems one collector keeps
isRecord(value): value is RawRecord                // plain JSON object (not null, not array)
errorMessage(error: unknown): string               // Error.message, else String(error)
class ProblemCollector { constructor(projectId); add(message, code = 'invalid-project'); problems; any }
readStringWithProblems(raw, key, where, problems, { required, nonEmpty? }): string | undefined
readStringOrError(raw, key, required): string | undefined | Error
```

> **Two string readers, distinct on purpose:** `readStringWithProblems()` (project format) records a problem on the collector and returns `undefined`; `readStringOrError()` (template format) returns an `Error` value (never thrown) for a required-but-missing or non-string field, and `undefined` for an absent optional one. `ProblemCollector` is project-specific (default code `invalid-project`, carries `projectId`).

### Store Project File (`store-project-file.ts`) — pure (no fs)

The only module that knows the store project layout: `project.json` plus `custom-files/{id}/{FileName}` (raw content). Repository IDs are store-side IDs.

```typescript
interface StoreFileSource {
  readText(relativePath: string, maxBytes: number): string; // must throw when missing or larger than maxBytes
  list(relativePath: string): string[];                      // entry names; [] when absent
  isRegularFile(relativePath: string): boolean;              // false for missing, directories, symlinks
}
type StoreFileSet = { path: string; content: string }[];     // content files first, project.json last
interface ParsedProject { project: ProjectData; references: RepositoryReference[] }
type ParseProjectResult = { ok: true; parsed: ParsedProject } | { ok: false; problems: StoreProblem[] }

function serialiseProject(data: ProjectData, repoRefs: ReadonlyArray<RepositoryReference>): StoreFileSet
function parseProject(source: StoreFileSource, projectId: string): ParseProjectResult
function computeProjectFingerprint(parsed: ParsedProject): string   // sha256 hex
function customFileContentPath(file: Pick<CustomFile, 'Id' | 'FileName'>): string
```

> Problem codes: `invalid-project`, `unsupported-project-version`. Never serialised/read: `LastActivity`, workspace `Notes`, credentials, sync state. Directives/roles/custom files are re-validated through the M1/custom-file validators; free text is checked for generated-marker text. The fingerprint covers instruction-bearing content only (no timestamps, IDs, Notes, Activity).
>
> **Caps (exported constants):** `STORE_PROJECT_FILE_MAX_BYTES` (1 MiB for `project.json`), `STORE_MAX_CUSTOM_FILES` (500), `STORE_MAX_TOTAL_CONTENT_BYTES` (16 MiB across custom file content), `STORE_MAX_REPOSITORIES` and `STORE_MAX_WORKSPACES` (200 each); exceeding any makes the project invalid. Field caps: project `Name` <= `MAX_PROJECT_NAME_LENGTH` (200), project `Description` <= `MAX_PROJECT_DESCRIPTION_LENGTH` (2000), workspace `Description` <= `MAX_WORKSPACE_DESCRIPTION_LENGTH` (2000) (all in `config.constants.ts`, measured untrimmed, inclusive); an over-cap value is a parser problem on read and makes `serialiseProject()` throw an `Error` naming the field, so a move into a store fails cleanly. `STORE_MAX_PROJECTS` (1000, exported from `store-project-file.ts`) bounds the store as a whole: `FolderProjectStore.list()` stops after that many valid entries and reports one `too-many-projects` problem (no `projectId`; any directory following the 1000th valid entry triggers it), and `computeContentFingerprint()` stops at the same limit. Default-store reads are not re-validated against these caps. Problem output is bounded (first 50 problems). `readText` receives the cap as `maxBytes` so oversize files are never read in full; `list()` is used to require an exact-case content file name (guards case-folding filesystems).
>
> **`serialiseProject()` contract:** throws when a `Repositories` ID has no matching reference in `repoRefs`; a folder backend must pass references covering every ID (aliased records preserved). An absent/empty reference `Url` is accepted on parse (alias-only); a non-empty one must pass `isSafeStoreRepositoryUrl()`.

### Store Template File (`store-template-file.ts`) — pure (no fs)

The only module that knows the store template layout (paths relative to the store root): `templates/{id}/template.json` (definition, no content) and `templates/{id}/content/{FileName}` (raw bytes; the `content/` level keeps a file named `template.json` from colliding with the definition). Reads through `StoreFileSource` rooted at the store root.

```typescript
const STORE_TEMPLATES_DIR = 'templates';
const STORE_TEMPLATE_FILE = 'template.json';
const STORE_MAX_TEMPLATES = 200;
const STORE_TEMPLATE_FILE_MAX_BYTES = 64 * 1024;
type ParseTemplateResult = { ok: true; template: FileTemplate } | { ok: false; problems: StoreProblem[] };
interface ParseTemplatesResult { templates: FileTemplate[]; problems: StoreProblem[] }
interface TemplateContentBudget { totalBytes: number }

function serialiseTemplate(template: FileTemplate): StoreFileSet   // content first, definition last; throws when invalid
function parseTemplate(source: StoreFileSource, templateId: string, budget?: TemplateContentBudget): ParseTemplateResult
function parseTemplates(source: StoreFileSource): ParseTemplatesResult // sorted; caps at STORE_MAX_TEMPLATES
function computeTemplateFingerprint(template: FileTemplate): string    // sha256 hex; excludes DateModified
function templateDefinitionPath(id: string): string
function templateContentPath(template: Pick<FileTemplate, 'Id' | 'FileName'>): string
```

> Problem codes: `invalid-template`, `too-many-templates`. Hostile input (bad IDs, symlinked or missing content, oversized content, an exceeded `STORE_MAX_TOTAL_CONTENT_BYTES` budget shared across a store read, marker text) excludes the template with a `StoreProblem`; output is bounded to 50 problems. Field validation reuses `validateFileTemplateInput`.

### Store Local State (`store-local-state.ts`)

Machine-local overlay of ONE folder store: `{storageFolder}/stores-state/{storeId}.json` (`SchemaVersion: 1`). Holds Activity, Notes, repository aliases, the last-known project snapshot and the reviewed fingerprint. Model layer: imports Storage and `src/utils` only.

```typescript
const STORE_LOCAL_STATE_SCHEMA_VERSION = 1
const LOCAL_STATE_UNREADABLE = 'local-state-unreadable'
const LOCAL_STATE_QUARANTINED = 'local-state-quarantined'
interface KnownProject { Id: string; Name: string }

class StoreLocalState {
    constructor(storageFolder: string, storeId: string)
    getFilePath(): string                                   // may not exist
    getQuarantinePath(): string | undefined                 // a {storeId}.json.corrupt-{timestamp} copy, if any
    getProblems(): StoreProblem[]                           // local-state-unreadable / local-state-quarantined
    readProject(projectId: string): ProjectLocalState      // empty state when absent
    applyProjectPatch(projectId: string, patch: ProjectLocalStatePatch): boolean
    removeProject(projectId: string): boolean
    renameProject(oldId: string, newId: string): boolean    // one write
    getKnownProjects(): KnownProject[] | undefined
    setKnownProjects(projects: readonly KnownProject[]): boolean
    getReviewedFingerprint(): string | undefined
    setReviewedFingerprint(fingerprint: string | undefined): boolean
    getRepositoryAliases(): Record<string, string>
    setRepositoryAliases(aliases: Readonly<Record<string, string>>): boolean
}
```

> **Mutators** return whether they wrote; a no-op (including an empty patch or unchanged `LastActivity`) writes nothing and never quarantines. Empty optional maps are omitted from the file; a project entry whose notes become empty is pruned. Patch semantics follow `ProjectLocalStatePatch` (absent unchanged, string sets, `null` deletes only that workspace key).
>
> **Write discipline:** every write is a read-modify-write through `writeJsonFileAtomic`; the `stores-state/` directory and file are created lazily on the first effective write. Maps are read into prototype-free objects and accessed via `hasOwnKey`/`getOwn`, so `__proto__`/`constructor` keys are inert data.
>
> **Corrupt files:** reads never write. An unparseable file, non-object JSON or a wrong/missing `SchemaVersion` reads as empty state with `local-state-unreadable` and stays byte-identical. The next write renames it to `{storeId}.json.corrupt-{timestamp}` (bytes unchanged), then writes a fresh file; while such a copy exists `local-state-quarantined` is reported with its path. Corruption is confined to one store (one file per store).
>
> **No deletion:** nothing in this module deletes a store's file; unregistering a store leaves it in place. Every accessor re-reads the file (no cache), per the stateless-manager convention.

### Repository Alias Map (`repository-alias.ts`) — pure (no fs)

Machine-local, per-store translation between store repository IDs and local repository IDs, persisted as `{ [storeRepositoryId]: localRepositoryId }`. Backed by a `Map` so keys such as `__proto__` stay inert.

```typescript
interface AliasLocalRepository { Id: string }
interface RepositoryAlias { storeRepositoryId: string; localRepositoryId: string }
type AliasValidationErrorCode = 'invalid-source' | 'source-equals-target' | 'unknown-target' | 'target-already-aliased' | 'target-is-alias-source' | 'source-is-alias-target'
type AliasValidationResult = { ok: true } | { ok: false; code: AliasValidationErrorCode; message: string }
interface AliasWriteCollision { localRepositoryId: string; alias: RepositoryAlias }

class RepositoryAliasMap {
    constructor(aliases?: Readonly<Record<string, unknown>>)   // non-string targets ignored
    get size(): number
    entries(): RepositoryAlias[]
    toRecord(): Record<string, string>                          // own enumerable keys only
    hasSource(storeRepositoryId: string): boolean
    toLocal(storeRepositoryId: string): string | undefined
    toStore(localRepositoryId: string): string | undefined
    validateSet(storeRepositoryId, localRepositoryId, localRepositories: AliasLocalRepository[]): AliasValidationResult
    findWriteCollisions(localIds: string[]): AliasWriteCollision[]   // local IDs equal to an alias source and not themselves an alias target
    findDangling(localRepositories: AliasLocalRepository[]): RepositoryAlias[]   // targets no longer registered
}
```

> **`validateSet()` invariants:** source kebab-case and different from the target; target is a registered local repository; the map stays injective (no other source targets it); the target is not another alias's source and the source is not another alias's target. Setting an existing source replaces its alias.

### Project Store Backend (`project-store-backend.ts`, `default-project-store.ts`, `folder-project-store.ts`)

The persistence contract of a project store. `DefaultProjectStore` and `FolderProjectStore` implement it; only `StoreRegistry` consumes them (see below) and `ProjectManager` delegates all project persistence to the owning backend through the registry (its private index/file helpers are gone; `DefaultProjectStore` holds the original index semantics).

```typescript
interface ProjectStoreListResult { entries: ProjectIndexEntry[]; problems: StoreProblem[] }

interface ProjectStoreBackend {
    readonly storeId: string
    readonly kind: StoreKind
    list(): ProjectStoreListResult                       // stable persisted order
    has(id: string): boolean                             // invalid ID is simply absent
    read(id: string): ProjectData | undefined            // shared fields composed with machine-local state
    write(data: ProjectData): void                       // throws Error on invalid data.Id
    readLocalState(id: string): ProjectLocalState        // empty state when absent
    writeLocalState(id: string, patch: ProjectLocalStatePatch): void   // silent for unknown project; throws Error on invalid ID
    remove(id: string): void                             // NotFoundError if absent; Error on invalid ID
    rename(oldId: string, data: ProjectData): void       // NotFoundError if oldId absent; Error if an ID is invalid or data.Id exists; carries local state along
    describe(): BackendStatus
}

class DefaultProjectStore implements ProjectStoreBackend {
    constructor(config: Pick<AppConfig, 'storageFolder'>)   // storeId DEFAULT_STORE_ID, kind 'default'
}
```

> **`DefaultProjectStore` is the current `ProjectManager` persistence extracted, not migrated:** same files (`projects/{id}.json`, `projects-index.json`), same bytes and index semantics (a test compares against bytes written by `ProjectManager`). `write()` appends an index entry only when the project file is new and syncs `Name` only for an existing file (no index rewrite when unchanged). `has()` is true when an index entry or the file exists. Machine-local state (`LastActivity`, `Notes`) lives inline in `projects/{id}.json`; `writeLocalState()` follows the patch merge semantics above, writes nothing when `LastActivity` is unchanged, touches no dates, and is a silent no-op for an unknown project or unknown workspace key. `describe()` returns `kind: 'default'`, `rootPath` = `storageFolder`, `writable: true`.
>
> **ID validation:** every path-building entry point requires a kebab-case project ID. `read`/`has`/`readLocalState` report not found for an invalid ID without touching the filesystem; `write`/`remove`/`rename`/`writeLocalState` throw a plain `Error` before creating or changing any file (closes path traversal such as `../repositories`). `ProjectManager` validates IDs itself before delegating (`create`, `rename`, `assertIdFree`).

```typescript
// template-store-backend.ts — ProjectStoreBackend extends this, so one backend per store serves projects and templates
interface TemplateStoreListResult { templates: FileTemplate[]; problems: StoreProblem[] }
interface TemplateStoreBackend {
    listTemplates(): TemplateStoreListResult          // valid templates; invalid ones excluded with a StoreProblem (code 'invalid-template'); an unreadable store lists none
    readTemplate(id: string): FileTemplate | undefined   // undefined when absent, invalid or the ID is invalid
    writeTemplate(template: FileTemplate): void       // create or replace by Id; Error for an invalid template/ID; StoreReadOnlyError unless writable (folder store)
    removeTemplate(id: string): void                  // NotFoundError when absent; Error for an invalid ID; StoreReadOnlyError unless writable
}
// store-template-file.ts additionally exports isValidTemplateId(id): id is string
```

> **Templates in `DefaultProjectStore`:** one lazily created document `{storageFolder}/file-templates.json` (`{ SchemaVersion: 1, Templates: [...] }`, content inline), written with `writeJsonFileAtomic`. A read never creates it, so a store without templates keeps its files byte-identical; `projects-index.json` is never touched by template operations. Entries failing validation are excluded with an `invalid-template` problem; an unreadable, malformed or newer-schema file yields one problem and no templates.
>
> **Templates in `FolderProjectStore`:** `.workspace/templates/{id}/template.json` plus raw content at `.workspace/templates/{id}/content/{FileName}`, read through `store-template-file.ts` (`parseTemplate`/`parseTemplates`, rooted at `.workspace/`) and written by `writeTemplate()`/`removeTemplate()`, which are part of the write funnel: `assertWritable()`, `guardedStorePath()` on every write, atomic files (content first, definition last), orphan removal under `content/` for a renamed file. A symlinked `templates/` folder is refused (`StoreReadOnlyError` on writes, a `path-refused` problem on reads). `computeContentFingerprint()` appends one `@template:{id}:{fingerprint}` line per template (ID order, via `computeTemplateFingerprint()`) only when at least one template exists, so a store without templates keeps its pre-templates fingerprint.

```typescript
// folder-project-store.ts
export { STORE_PATH_REFUSED }   // re-export; declared in store.types.ts (avoids an import cycle with store-marker.ts)
const ALIAS_COLLISION = 'alias-collision'
const DANGLING_ALIAS = 'dangling-alias'
type FolderStoreLocations = Pick<AppConfig, 'storageFolder' | 'projectsFolder'> & { duplicateOf?: string }  // duplicateOf: ID of an earlier registration resolving to the same real folder

class FolderProjectStore implements ProjectStoreBackend {
    constructor(
        registration: StoreRegistrationConfig,
        localState: StoreLocalState,
        repositories: LocalRepositoryLookup,
        locations: FolderStoreLocations,        // required: see overlap note below
    )                                           // kind 'folder', storeId = registration.id
    writeTemplate(template: FileTemplate): void // funnel writer, see TemplateStoreBackend
    removeTemplate(id: string): void            // funnel writer, see TemplateStoreBackend
    writeMarker(marker: StoreMarker): void      // the only store.json writer; atomic; StoreReadOnlyError on overlap
    getMarker(): StoreMarker | undefined        // parsed store.json; undefined when missing/unreadable/unsupported
    computeContentFingerprint(): string | undefined   // sha256 over per-project fingerprints in ID order, plus template fingerprints only when templates exist; machine-local state never contributes; undefined when unreadable
    readStoreSide(id: string): ParsedProject | undefined  // project as the store holds it (store-side repo IDs, no alias translation, no local state, plus repository references); undefined when absent/invalid/unreadable; used by StoreOrchestrator.previewStore
}
```

> **`FolderProjectStore` layout:** `{root}/.workspace/store.json` (marker) and `{root}/.workspace/projects/{id}/project.json` + `custom-files/{id}/{FileName}`. `write()` order is content files, then `project.json`, then orphan removal under `custom-files/`; every file is written atomically, so an interrupted write leaves the old or the new `project.json`. `read()` validates through `parseProject()` (an invalid project is reported in `list().problems` and excluded, but `has()` stays true for any real project directory so its ID remains reserved; `list()` applies the `STORE_MAX_PROJECTS` cap only to valid projects, so trailing invalid directories never trip it, and a real 1001st valid project yields exactly one `too-many-projects` problem whose `projectId` is that first ignored project and whose message names the cap, after which listing stops) and composes the shared data with the store's `StoreLocalState`; `LastActivity` and `Notes` are never written into the store tree. `readLocalState()`/`writeLocalState()` delegate to `StoreLocalState` and stay writable whatever the status. `remove()` deletes the project directory and its local-state entries; `rename()` writes the new directory, then removes the old one and re-keys local state. Status is recomputed on every call; writes throw `StoreReadOnlyError` unless it is `ready`.
>
> **`duplicateOf`:** set by the registry when an earlier registration resolves to the same real folder; the later store reports `path-conflict` and is write-refused (`StoreReadOnlyError`).
>
> **`locations` is required:** the `path-conflict` status (store root overlapping `storageFolder`/`projectsFolder`, lexically or via realpath) is always evaluated, because a caller that omits `locations` no longer compiles. The overlap check can therefore not fail open.
>
> **Path guard:** every path goes through the shared `guardedStorePath()` from `store-path.ts` (no longer a private function of this file; lexical + realpath containment via `path-guard.ts` helpers, no `.`/`..`/backslash/NUL segments, and refusal of any symlink component below the root). Refusals surface as problem code `path-refused` (`StorePathError`); orphan removal unlinks symlinks rather than following them.
>
> **Alias translation:** repository aliases (`RepositoryAliasMap`) are translated at this boundary only: store IDs become local IDs in `Repositories`, `RepositoryRoles` keys and references on read, and back on write, so store files keep the owner's IDs. A duplicate after translation or a custom-file directory clash yields an `alias-collision` problem (project excluded); an alias whose target is no longer registered yields `dangling-alias` in `describe().problems` while the project stays readable, and becomes active again once a repository with that ID is re-registered. Writing a project that adds a local repository whose ID equals an alias source throws `StoreConflictError` naming the alias. Reference records come from the injected `LocalRepositoryLookup` via `buildReferences()` (credential-stripped); an aliased repository's existing record is preserved unchanged.

### Store Registry (`store-registry.ts`)

Sits under `ProjectManager` (injected via its optional third constructor argument). Stateless: every public call rebuilds the backends (default store first, then `config.stores` in order) and re-reads `stores`, so there is no cache to invalidate.

```typescript
const DEFAULT_STORE_NAME = 'Default store'
interface StoreRegistryOptions { configPath?: string; repositories?: LocalRepositoryLookup; warn?: (message: string) => void }
interface StoreProjectEntry extends ProjectIndexEntry { StoreId: string }
interface StoreIdConflict { projectId: string; ownerStoreId: string; shadowedStoreIds: string[] }
interface MergedProjectList { entries: StoreProjectEntry[]; conflicts: StoreIdConflict[] }
type ProjectLocation =
    | { kind: 'visible'; storeId: string; backend: ProjectStoreBackend }
    | { kind: 'unavailable'; storeId: string; rootPath: string; status: StoreStatusCode }
type StoreRegistrationChanges = Partial<Omit<StoreRegistrationConfig, 'id'>>
interface RefreshSnapshotOptions { fingerprintBefore?: string }

class StoreRegistry {
    constructor(config: AppConfig, options?: StoreRegistryOptions)   // repositories defaults to new RepositoryManager(config); warn defaults to console.warn
    registrations(): StoreRegistrationConfig[]                       // priority order; re-read from config.json when configPath is set
    registerStore(registration: StoreRegistrationConfig): void       // appended (lowest priority); Error on invalid/duplicate id or path
    updateRegistration(storeId: string, changes: StoreRegistrationChanges): void   // path/description/git; undefined removes the field; NotFoundError
    unregisterStore(storeId: string): StoreRegistrationConfig        // registration only; folder and stores-state/ untouched; NotFoundError
    getBackend(storeId: string): ProjectStoreBackend | undefined
    listAllProjects(): MergedProjectList                             // visible stores only; first store in priority wins
    findConflicts(): StoreIdConflict[]
    locate(projectId: string): ProjectLocation | undefined           // 'unavailable' when a registered, unreadable store last knew the ID
    backendOf(projectId: string): ProjectStoreBackend | undefined    // undefined when unknown or unavailable (use locate() to tell apart)
    holdersOf(projectId: string): ProjectStoreBackend[]              // every visible backend holding the ID; more than one only mid-move or on an ID conflict (locate() returns just the first-priority holder)
    findIdOwner(id: string): string | undefined                      // store holding or reserving the ID
    isIdTaken(id: string): boolean
    listStores(): StoreSummary[]                                     // default store first
    describe(storeId: string): StoreSummary                          // NotFoundError
    aliasesOf(storeId: string): RepositoryAliasMap                   // empty for the default store; NotFoundError
    localStateOf(storeId: string): StoreLocalState                   // NotFoundError for unknown or default store
    fingerprintOf(storeId: string): string | undefined               // undefined for the default store or when unreadable
    runOwnWrite<T>(storeId: string, action: () => T): T              // own-write protocol: fingerprintOf -> action -> refreshSnapshot({ fingerprintBefore }) for a folder store; just runs the action for the default store; NotFoundError for an unknown store. Returns the action's result. Not refreshed if the action throws
    refreshSnapshot(storeId: string, options?: RefreshSnapshotOptions): void   // StoreUnavailableError when unreadable; no-op for the default store
    acknowledge(storeId: string): void                               // records current content as reviewed; NotFoundError / StoreUnavailableError
}
```

> **Priority and shadowing:** the first store in priority order owns a project ID; later copies are shadowed: never listed, read, written or regenerated, only reported by `findConflicts()` and counted in `StoreSummary.conflicts`.
>
> **Visibility and ID reservation:** projects are listed for stores in status `ready`, `unsupported-version`, `path-conflict` or `read-only`. A registered store that is `unavailable` or has an `invalid-marker` hides its projects, but `isIdTaken()`/`locate()` still reserve the IDs from its last-known snapshot (`KnownProjects`), so a project ID stays globally unique while a drive is unmounted. An unregistered (disconnected) store reserves nothing. A caller turns an `'unavailable'` location into `StoreUnavailableError`.
>
> **Configuration source:** with `configPath`, `registrations()` re-reads `stores` from `config.json` through `parseStores()` on every call, so an external edit is seen without restart. If the file is unreadable or invalid the startup list (`config.stores`) is used and one warning per distinct error is emitted. Mutators persist through `saveConfigField('stores', ..., configPath)` and then update `config.stores` in place. Without `configPath` (tests) mutators change the in-memory list only and write no file. A mutation made while `config.json` is broken is based on the startup list and overwrites the file. The read-modify-write is not locked: concurrent CLI and server edits can lose an update.
>
> **`options.repositories`** is the single source of local repositories (alias validation, dangling-alias detection, summaries, reference building); it is passed to every `FolderProjectStore`.
>
> **Reads never write:** listing stores or projects leaves every `stores-state/` file byte-identical. The snapshot is written only by `refreshSnapshot()`, which write actions and the explicit refresh call. The reviewed fingerprint advances only when it equalled `fingerprintBefore` (an own write never hides a foreign change); `acknowledge()` sets it unconditionally.
>
> **`StoreSummary`** adds `conflicts`, `danglingAliases`, `contentChangedSinceReview` and `localStateQuarantinePath` to the backend status. A store whose path duplicates an earlier registration reports `path-conflict`.

### Store Orchestrator (`store-orchestrator.ts`)

Store lifecycle flows, built from one required deps object (a missing dependency is a compile error at the construction site).

```typescript
const STORE_AUDIT_SOURCE = 'store-audit'          // Source of every audit entry (Severity 'audit')

interface StoreOrchestratorDeps {                 // every field required
    registry: StoreRegistry                       // the same instance projectManager uses
    projectManager: ProjectManager
    repositories: LocalRepositoryLookup           // read-only; alias target validation
    errorLogManager: ErrorLogManager              // receives store-audit entries
    locations: Pick<AppConfig, 'storageFolder' | 'projectsFolder'>  // overlap checks; the registry keeps its config private
}

interface StorePreviewCustomFile { path: string; label: string; executable: boolean; autoExecuting: boolean }   // autoExecuting = isAutoExecutingConfigPath(path); advisory flag for the preview
interface StorePreviewRepository { id: string; name: string; url: string }
interface StorePreviewProject { id: string; name: string; directives: { project: number; workspaces: number }; customFiles: StorePreviewCustomFile[]; repositories: StorePreviewRepository[] }
interface StoreConflictEntry { projectId: string; ownerStoreId: string }
interface StorePreviewTemplate { id: string; path: string /* default directory/fileName */; label: string; executable: boolean; autoExecuting: boolean }   // classified by classifyTemplateFile, like StorePreviewCustomFile
interface StorePreview { path: string; marker: { id: string; name: string; description?: string }; status: StoreStatusCode; problems: StoreProblem[]; projects: StorePreviewProject[]; templates: StorePreviewTemplate[]; conflicts: StoreConflictEntry[]; idRegistered: boolean; hasLocalState: boolean }
interface CreateStoreInput { path: string; id: string; name: string; description?: string }
interface EditStoreInput { name?: string; description?: string; path?: string; trustAcknowledged?: boolean }   // empty description clears it; trustAcknowledged must be strictly `true` to re-point
class StoreTrustRequiredError extends Error {   // exported from store-orchestrator.ts; deliberately not a ConflictError (missing consent, not a state clash)
    constructor(storeId: string, readonly warning: string /* STORE_TRUST_WARNING */, readonly preview: StorePreview /* of the new folder; the folder field is `path` */)
}   // message: Re-pointing store "{id}" requires an explicit trust acknowledgement. {STORE_TRUST_WARNING}
interface StoreDisconnectResult { storeId: string; vanishedProjectIds: string[]; notice: string }  // notice = STORE_DISCONNECT_NOTICE
interface StoreAliasEntry extends RepositoryAlias { dangling: boolean }

class StoreOrchestrator {
    constructor(deps: StoreOrchestratorDeps)
    previewStore(storePath: string): StorePreview            // registers and writes nothing
    createStore(input: CreateStoreInput): StoreSummary
    connectStore(storePath: string, trustAcknowledged: boolean): StoreSummary
    editStore(storeId: string, changes: EditStoreInput): StoreSummary   // @throws StoreTrustRequiredError on a re-point without trustAcknowledged === true
    previewDisconnect(storeId: string): StoreDisconnectResult   // read-only: vanished project IDs + left-untouched notice; writes nothing
    disconnectStore(storeId: string): StoreDisconnectResult     // delegates to previewDisconnect(), then removes the registration
    listAliases(storeId: string): StoreAliasEntry[]
    setAlias(storeId: string, storeRepositoryId: string, localRepositoryId: string): StoreAliasEntry[]
    removeAlias(storeId: string, storeRepositoryId: string): StoreAliasEntry[]
    refreshStore(storeId: string): StoreSummary              // refreshes snapshot and description mirror
    acknowledgeStore(storeId: string): StoreSummary          // clears contentChangedSinceReview
    moveProject(projectId: string, targetStoreId: string): ProjectData   // delegates to ProjectManager.moveToStore; writes one `move-project` audit entry
}
```

> **Trust gate:** `connectStore` requires `trustAcknowledged === true` (strict) before any I/O; otherwise it throws a plain `Error` (HTTP 400). ID or path conflicts throw `StoreConflictError` (409) listing every collision, with no partial connect. The default store throws `StoreReadOnlyError` on edit/disconnect. Connect sets `ReviewedFingerprint`; re-pointing via `editStore({ path })` re-validates marker ID equality, connectable status and conflicts and retains the fingerprint.
>
> **Re-point trust gate:** pointing an existing registration at another folder brings in new content just as connecting does, so `editStore` throws `StoreTrustRequiredError` (carrying `STORE_TRUST_WARNING` and the new folder's preview) unless `trustAcknowledged === true`. The check runs after the preview, marker-ID, connectable-status and conflict checks and before any write; a `path` resolving to the current folder (any spelling `path.resolve()` normalises, e.g. a trailing `/.`) and name/description-only edits need no acknowledgement. A symlinked spelling of the same folder is treated as a re-point (safe direction). After a re-point the store is acknowledged (`registry.acknowledge()`) before the snapshot refresh, so `contentChangedSinceReview` is false, and the `edit-store` audit entry carries `TrustAcknowledged: true`. REST (`PUT /api/stores/:id`) and the CLI (`--trust`) forward `trustAcknowledged` and translate the error.
>
> **`autoExecuting` preview flag:** `previewStore` sets it on every custom file matching `AUTO_EXECUTING_CONFIG_PATHS`. It is a heuristic aid for the reader of the preview, never a gate: matching files are flagged, not rejected, because teams legitimately share them; the trust warning and acknowledgement remain the gate.
>
> **`moveProject` audit:** writes exactly one `move-project` entry (`Source: 'store-audit'`) keyed to the target store, with `ProjectId`, the source `StoreId` (read before the move) and `TargetStoreId` in the details.
>
> **`createStore`:** requires a strictly empty (or new) folder (even `.git` is refused), refuses a path overlapping `storageFolder`/`projectsFolder`, and refuses an ID for which `stores-state/{id}.json` exists (writes nothing).
>
> **`editStore`:** validates before any write; marker first, registration mirror second. Writability is required only when the marker must change, so re-pointing an unavailable store works.
>
> **`previewDisconnect` / `disconnectStore`:** `previewDisconnect()` is the read-only half (used by `paralizer storage disconnect` without `--yes`); `disconnectStore()` removes only the `config.json` registration entry; store tree, `stores-state/` and generated files stay untouched. Reconnecting requires trust again and restores Notes, Activity and aliases.
>
> **`previewStore`:** excludes the marker's own store ID from `conflicts`; `idRegistered` reports that case separately.
>
> **Audit:** operations `create-store`, `connect-store`, `edit-store`, `disconnect-store`, `set-alias`, `remove-alias`, `acknowledge-store`. `ErrorLogContext` has no store field, so the store ID is in `Message` and a JSON `Details` string (`StoreId`, `Fingerprint`, ...). Audit write failures go to stderr and never undo the action.

### Store Materialize Orchestrator (`store-materialize-orchestrator.ts`)

Materialize (re-create a store's projects on this machine) and store-wide regeneration, built from one required deps object. Separate from `StoreOrchestrator` because it needs `RepositoryManager` writes and `WorkspaceArtifactsOrchestrator`.

```typescript
const STORE_REGENERATE_SOURCE = 'store-regenerate'      // Source of the warning entries for failed regenerations
const STORE_REGENERATE_PROJECT_WORKSPACE_ID = '*'       // workspaceId of a whole-project `failed` entry
const MATERIALIZE_URL_LIMIT_HELP: string                // SCP (git@host:path) vs https:// limit; shown as MaterializePreview.help

interface StoreMaterializeOrchestratorDeps {            // every field required
    registry: StoreRegistry                             // the same instance projectManager uses
    projectManager: ProjectManager
    repositoryManager: RepositoryManager                // materialize registers missing repositories here
    workspaceArtifacts: WorkspaceArtifactsOrchestrator  // regenerateWorkspace choke-point
    errorLogManager: ErrorLogManager                    // store-audit and store-regenerate entries
    locations: Pick<AppConfig, 'projectsFolder'>        // "not set up" listing; WP-019/020 wiring must pass it
}

interface MaterializePreviewProject { projectId: string; rows: RepositoryResolutionRow[] }
interface MaterializeWarning { storeRepositoryId: string; code: 'alias-url-differs' | 'conflicting-references'; message: string }
interface MaterializePreview { storeId: string; projects: MaterializePreviewProject[]; warnings: MaterializeWarning[]; help: string }
interface MaterializeResolution { storeRepositoryId: string; action: ResolutionAction /* 'alias' | 'create-as' */; localId: string }
type MaterializeOutcome = 'unchanged' | 'created' | 'aliased' | 'created-as' | 'blocked'
interface MaterializeRowResult { storeRepositoryId: string; status: ResolutionStatus; outcome: MaterializeOutcome; localId?: string; reason?: string }
interface NotSetUpWorkspace { projectId: string; workspaceId: string; missingRepositoryIds: string[] }
interface StoreRegenerateProjectResult { projectId: string; refreshed: string[]; failed: { workspaceId: string; error: string }[]; renderFailures: { workspaceId: string; path: string; message: string }[] }   // renderFailures always present; copied from each regenerateWorkspace result; the workspace still counts as refreshed and no error-log entry is added
interface StoreRegenerateResult { projects: StoreRegenerateProjectResult[] }
type ParseMaterializeResolutionsResult = { ok: true; resolutions: MaterializeResolution[] } | { ok: false; message: string }
interface MaterializeApplyResult { storeId: string; rows: MaterializeRowResult[]; regenerate?: StoreRegenerateResult; regenerateError?: string; notSetUp: NotSetUpWorkspace[] }

class StoreMaterializeOrchestrator {
    constructor(deps: StoreMaterializeOrchestratorDeps)
    previewMaterialize(storeId: string): MaterializePreview                                   // read-only; NotFoundError / StoreUnavailableError
    applyMaterialize(storeId: string, resolutions?: ReadonlyArray<MaterializeResolution>): MaterializeApplyResult
    regenerateStore(storeId: string): StoreRegenerateResult                                   // NotFoundError (unknown) / StoreUnavailableError (unavailable or invalid marker)
}

function parseMaterializeResolutions(value: unknown): ParseMaterializeResolutionsResult          // shape validator for untrusted resolutions (HTTP body, CLI input)
```

> **Availability guard:** `previewMaterialize`, `applyMaterialize` (via its preview) and `regenerateStore` first call a private `requireReadableBackend(storeId)`: an unknown store throws `NotFoundError`; a status in `UNAVAILABLE_STORE_STATUSES` (folder removed, invalid marker, ...) throws `StoreUnavailableError` naming the store, path and status (a `ConflictError`, so 409 over HTTP). It returns the generic backend, so the default store still yields empty rows and regenerates. `applyMaterialize`'s best-effort regenerate keeps reporting `regenerateError` instead of throwing.
>
> **`parseMaterializeResolutions`:** validates only the shape of an untrusted list: an array whose elements are plain objects with a string `storeRepositoryId`, an `action` of `alias` or `create-as`, and a string `localId`; returns `{ ok: true, resolutions }` (whitelisted fields copied) or `{ ok: false, message }`. The values are judged later by `applyMaterialize`, which keeps a row `blocked` with a reason.
>
> **Classification:** `previewMaterialize` runs `planRepositoryResolution` per project over the store-side references (statuses `match`, `aliased`, `create`, `blocked-id-conflict`, `blocked-url-conflict`, `unresolvable`). The default store carries no references and yields no rows. Warnings: `alias-url-differs` (an alias targets a repository whose URL differs; once per store repository ID) and `conflicting-references` (two projects list one ID with different URLs; the first URL wins).
>
> **`applyMaterialize`:** rows are de-duplicated per store repository ID. `create` rows register the repository via `RepositoryManager.add` with the store's Id/Name/Description/Url after `isSafeStoreRepositoryUrl`; no credential is created. A resolution is rejected (row stays `blocked` with `reason`) for an unknown or duplicate store ID, a non-kebab-case `localId`, an action outside the row's `allowedActions`, a resolution on an already resolved row, an alias failing `validateSet` (missing target, non-injective), or `create-as` with an already used local ID or an already registered URL. `create-as` under another ID registers the repository, then sets the alias; if the alias write fails, only its own registration is removed. Existing local repositories are never modified. Alias writes append `set-alias` audit entries, and the whole apply appends `materialize-store` (`Source: 'store-audit'`); audit write failures go to stderr.
>
> **After apply:** the store is regenerated best-effort via `regenerateStore` (`regenerateError` is set when it could not start) and `notSetUp` lists workspaces whose project repositories lack a `.git` clone under `{projectsFolder}/{project}/{workspace}/{repo}`. Cloning stays the per-workspace setup action.
>
> **`regenerateStore`:** calls `WorkspaceArtifactsOrchestrator.regenerateWorkspace` per workspace, each in its own try/catch (full regeneration including custom files and `.code-workspace`, unlike `refreshProjectIndexes`; no stop at the first failure unlike `regenerateProject`). A project whose data cannot be read yields empty `refreshed` and one `failed` entry with `workspaceId: '*'`. Projects shadowed by an earlier store are skipped. Each failure appends a `warning` entry (`Source: 'store-regenerate'`, operation `regenerate-store`). Each completed run also appends one `audit` entry (`Source: 'store-audit'`, operation `regenerate-store`) with `StoreId`, `Projects`, `Refreshed` and `Failed` counts.

### Terminal Text (`terminal-text.ts`)

Sink-level sanitisers (`src/utils/`) for CLI output that carries store-sourced text. Used once, at the writer, through `terminalSafeWriters()` (`src/cli/terminal-safe-io.ts`, see "Terminal-Safe CLI Writers").

```typescript
function toTerminalSafe(text: string): string      // U+0000-0009, U+000B-001F, U+007F, U+0080-009F -> `\xNN` (lowercase hex); U+2028, U+2029, U+202A-202E, U+2066-2069 -> `\uNNNN` (upper-case hex); LF and other printable Unicode kept
function toJsonTerminalSafe(json: string): string  // raw U+007F-009F, U+2028, U+2029, U+202A-202E, U+2066-2069 in serialised JSON -> `\uNNNN` (upper-case hex); JSON.parse of the result deep-equals the original
```

The weak directional marks U+200E (LRM), U+200F (RLM) and U+061C (ALM) are intentionally left untouched: they occur in legitimate right-to-left text and cannot reorder a line on their own. Escaping every `Cf` character was rejected because it would mangle emoji ZWJ sequences and soft hyphens. The regexes are written with `\u` escapes only (a raw U+2028 in a regex literal is a syntax error).

### Own-Property Helpers (`own-property.ts`)

Shared lookups (`src/utils/`) for records keyed by untrusted strings such as workspace IDs. They never resolve inherited keys and work on `Object.create(null)` records and records with an own `hasOwnProperty` key.

```typescript
function hasOwnKey(record: object, key: string): boolean
function getOwn<T>(record: Record<string, T>, key: string): T | undefined   // undefined for non-own keys
```

### Custom Files (`custom-files.ts`)

Stateless writer/remover for a project's custom files inside one workspace folder. Same guard chain as the index files (`path-guard.ts`), with the **workspace folder** as the containment root — consumed via the composite `guardedFileTarget()`/`pruneEmptyParents()` helpers (see `Path Guard`, above) rather than a private guard/prune implementation of its own.

```typescript
interface CustomFilesResult { written: string[]; skipped: string[]; failed: { path: string; issues: VariableIssue[] }[] }   // workspace-relative paths

writeCustomFiles(projectsFolder: string, projectId: string, workspaceId: string, files: readonly CustomFile[], repositoryIds: readonly string[], lookup: VariableLookup): CustomFilesResult
removeCustomFileCopy(projectsFolder: string, projectId: string, workspaceId: string, file: CustomFile, repositoryIds?: readonly string[]): boolean
```

- **No-op when the workspace folder does not exist** (no `mkdir` of the root), like the index files.
- **Overwrites unconditionally** — local edits to a copy are lost on the next sync; the project definition is the single source of truth.
- Skips (never throws) targets that fail lexical containment, the realpath symlink-escape check (re-run after `mkdir -p` of the sub-folder), the directory-shape check, or that equal a reserved root index file. A target inside a repository folder is written when absent (and recorded in the workspace's `.paralizer-managed-files.json`, exported as `MANAGED_REPO_FILES_NAME`); a recorded file is overwritten like any copy, while an existing unrecorded file is left alone (not in `written`/`skipped`).
- **Rendering:** `lookup` is a required parameter so no caller can skip rendering (`builtinLookup(...)` built per workspace by `regenerateWorkspace()`). Each file goes through `renderCustomFileForWorkspace(file, lookup)` (`src/orchestration/custom-file-rendering.ts`, pure), returning `{ ok: true, content, executable } | { ok: false, issues }`; `content` has `applyLineEnding(rendered, file.LineEnding, file.FileName)` applied and `executable` comes from `isExecutableFile(file.FileName, rendered)`. A file that fails to render (syntax issue, undefined variable, output over 256 KB) is listed in `failed` with its issues, is not written, and any existing on-disk copy is left in place (never deleted). Repository-folder create-only rules are unchanged.
- POSIX: `chmod 755` for executable files (decided from the rendered content), `644` otherwise; skipped on win32.
- `removeCustomFileCopy()` deletes only a regular file/symlink at the guarded path, then prunes directories left empty (never the workspace root). Inside a repository folder (`repositoryIds`) it deletes only a regular file recorded as Paralizer-created, and pruning stops at the repository folder.

### Workspace Artifacts Orchestrator (`workspace-artifacts.ts`)

Single choke-point for the "per-workspace artefact set": the `.code-workspace` file (via `vscode-workspace.ts`) plus the three generated index files (via `workspace-index.ts`, above). Every caller needing to create, refresh, or remove a workspace's on-disk artefacts should go through this orchestrator rather than calling `generateWorkspaceFile()`/`writeWorkspaceIndexFiles()` directly, so a future third artefact only needs wiring in one place.

```typescript
interface RegenerateWorkspaceOverrides {
    workspaceMeta?: ProjectWorkspace;  // see note below
}

interface ProjectIndexRefreshResult {
    refreshed: string[];                                  // workspace IDs processed without error
    failed: { workspaceId: string; error: string }[];     // workspaces whose refresh threw
}

class WorkspaceArtifactsOrchestrator {
    constructor(config: AppConfig, projectManager: ProjectManager, repositoryManager: RepositoryManager, repositoryInfoSync?: RepositoryInfoSyncOrchestrator, errorLogManager?: ErrorLogManager, repositoryFileManager?: RepositoryFileManager)

    regenerateWorkspace(projectId: string, workspaceId: string, overrides?: RegenerateWorkspaceOverrides): WorkspaceRegenerationResult   // { customFiles: failed { path, issues }[] }
    regenerateProject(projectId: string): Record<string, WorkspaceRegenerationResult>   // keyed by workspace ID
    refreshProjectIndexes(projectId: string): ProjectIndexRefreshResult  // index-only, per-workspace isolated
    regenerateForRepository(repositoryId: string): void
    removeWorkspace(projectId: string, workspaceId: string): void
    removeCustomFileCopies(projectId: string, file: CustomFile): void  // deletes a custom file's copies from every workspace (pass the PREVIOUS definition when moving/renaming)
    removeWorkspaceCustomFileCopy(projectId: string, workspaceId: string, file: CustomFile): void  // same, for one workspace-level file in its own workspace only
}
```

> **Render failures:** `regenerateWorkspace()` returns the `failed` entries of `writeCustomFiles()` as `WorkspaceRegenerationResult.customFiles` and, when `errorLogManager` is present, logs each one (`Severity: 'error'`, `Source: 'custom-files'`, `Operation: 'render'`, `Context: { ProjectId, WorkspaceId, Path }` — `Path` is an optional `ErrorLogContext` field — message naming the file and variable). It does not throw, so index files and other custom files still sync; callers that ignore the result still compile. Repeated failures log duplicate entries (deferred).

> **Custom files:** `regenerateWorkspace()` also calls `writeCustomFiles()` (see `custom-files.ts` below), so every existing trigger of the artefact set (project/workspace/repository edits, setup, regenerate) syncs custom files too, and `WorkspaceIndexContext.customFiles` carries the `ListInAgents` rows rendered into the `AGENTS.md` "Custom Files" table (README.md is unaffected; the section is omitted when no file is listed).

> **Repository files listing (Milestone 2):** `repositoryFileManager` is an optional, last constructor parameter. When present, a private `buildRepositoryFileRows()` fills `WorkspaceIndexContext.repositoryFiles` by filtering `repositories` to `InfoSync?.Enabled === true`, listing each via `RepositoryFileManager.list()`, keeping only `ListInAgents` entries, and mapping to rows in `repositories`' own (`project.Repositories`) order — with **no filesystem check** against the workspace clone, so the "Repository Files" table in `AGENTS.md` is deterministic regardless of whether a teammate has actually pulled the file yet. `renderCliSection()` always renders a `paralizer custom-files list <projectId>` example, and adds the `paralizer repo-files` pointer line plus a `paralizer repo-files list --repo <firstRepoId>` example (the latter also needs at least one repository) only when `repositoryFiles` has at least one row. **Wiring status (as of WP-011):** `src/cli/custom-files.ts`'s `createDefaultCustomFilesDeps()` and `src/cli/repo-files.ts`'s `createDefaultRepoFilesDeps()` both now pass a real `RepositoryFileManager` as this argument, so the "Repository Files" table renders for both CLI paths' `regenerateProject()`/`regenerateForRepository()` calls; `src/server/index.ts` now also passes its `RepositoryFileManager` as the sixth constructor argument, so the table renders for GUI-triggered regeneration too and all three trigger paths produce the same context.

> **`buildIndexContext()` (private):** `buildIndexContext(project, workspaceId, workspaceMeta, repositories)` is the single place `regenerateWorkspace()` builds the `WorkspaceIndexContext` handed to `writeWorkspaceIndexFiles()` (it takes the `ProjectData` returned by `ProjectManager.getById()` and derives the project ID from `project.Id`). It calls `buildRepositoryFileRows()` for `repositoryFiles` and `buildSiblingWorkspaceRows()` for `siblingWorkspaces`. Add new derived index-context fields there rather than inline in `regenerateWorkspace()`.

> **`buildSiblingWorkspaceRows()` (private):** builds `siblingWorkspaces` from `project.Workspaces` (ordered `STABLE` first, then alphabetical) with `relativePath = '../' + id`, `absolutePath = path.join(projectsFolder, projectId, id)` and `guiUrl` via `this.guiUrl()`. No filesystem check, so a not-yet-set-up workspace is still listed. The current `workspaceId` is always included. **Rename case:** when `workspaceId` is not yet in `project.Workspaces` (rename in flight), the old ID is excluded by matching its stored metadata JSON against the `workspaceMeta` override (the pre-rename entry), which keeps the `RegenerateWorkspaceOverrides` contract unchanged; an explicit old-ID override would be sturdier. The renderer (`renderSiblingWorkspacesSection()`) is pure and emits the `## Workspaces` table `| Workspace | Folder | Absolute path | GUI |` with the current row marked `<id> (this workspace)`, paths in code spans (backticks stripped), placed right after the index body and before `## Custom Files`.

> **`.code-workspace` vs. index-file initialisation asymmetry:** `regenerateWorkspace()` preserves `generateWorkspaceFile()`'s existing unconditional-write behaviour (it writes, and `mkdir -p`s its parent, even for a workspace whose own folder does not exist yet), but `writeWorkspaceIndexFiles()` is a deliberate no-op in that same case (see `workspace-index.ts` above). Calling `regenerateWorkspace()` on an uninitialised workspace therefore still produces a `.code-workspace` file while silently skipping the three index files.

> **Repository resolution:** `regenerateWorkspace()` resolves `project.Repositories` against the live `RepositoryManager` store, silently skipping any ID no longer present (a repository can be deleted globally while still transiently listed on a project) — the deleted repository is omitted from both the `.code-workspace` folder list and the index-file repository table, never throwing.

> **`overrides.workspaceMeta`:** `WorkspaceOrchestrator.renameWorkspace()` moves the workspace folder on disk and regenerates the artefact set for the *new* workspace ID before `WorkspaceManager.rename()` updates `project.Workspaces` — at that point `project.Workspaces[newId]` does not exist yet. Passing the pre-rename `ProjectWorkspace` entry via `overrides.workspaceMeta` lets `regenerateWorkspace()` render the new artefacts without requiring the rename orchestration to reorder its own filesystem-before-metadata-validation flow. When omitted, `regenerateWorkspace()` throws if `workspaceId` is not present in `project.Workspaces`.

> **`refreshProjectIndexes()`:** index-only refresh of every workspace of a project. Per workspace, in its own `try/catch`, it resolves repositories (skipping IDs no longer in `RepositoryManager`), calls `buildIndexContext()` and `writeWorkspaceIndexFiles()` — it writes **no** `.code-workspace` file, **no** custom files and invokes **no** repository-info sync (`safeSync()`). A workspace whose write throws is recorded in `failed` (with the error message) while the remaining workspaces are still refreshed, unlike `regenerateProject()`, which aborts at the first failing workspace and repeats the repository-info sync per workspace and repository. A workspace whose folder does not exist is a no-op (`writeWorkspaceIndexFiles()` skips it) and is still listed in `refreshed`. Throws only when the project does not exist. Use it for changes that affect only the generated index files (e.g. sibling-workspace rows); `regenerateProject()` itself is unchanged.

> **`regenerateProject()`/`regenerateForRepository()`:** the former iterates every `project.Workspaces` entry; the latter enumerates all projects via `ProjectManager.list()` + `getById()`, regenerating (via `regenerateProject()`) each project that lists the given repository ID and skipping the rest. Both tolerate unavailable stores: a project whose store throws `StoreUnavailableError` is skipped and never fails the call.

> **`removeWorkspace()`:** calls both `removeWorkspaceFile()` and `removeWorkspaceIndexFiles()`, each already tolerant of a missing target — no folder-existence check is needed here.

> **`.workspace/info.json` is a repository-level artefact, not a per-workspace one:** `regenerateWorkspace()` calls `RepositoryInfoSyncOrchestrator.syncRepository()` (above) for every resolved repository, and `regenerateForRepository()` also calls it once up front — independent of project membership, so a repository that belongs to no project is still synced. Both route through a private `safeSync()` helper that catches and logs any thrown error (`Severity: 'warning'`, `Source: 'workspace-info'`, `Operation: 'sync'`) rather than propagating it, so a sync failure never breaks `.code-workspace`/index-file regeneration; `safeSync()` is a no-op when `repositoryInfoSync` was not injected. Because `regenerateForRepository()` delegates to `regenerateProject()` → `regenerateWorkspace()` for every project that lists the repository, a repository that does have projects is synced more than once per call — accepted as redundant-but-cheap, since `syncRepository()` is documented as a small info-file read + a files-folder read + hash when nothing changed.
>
> **Migrated onto by all three orchestrators:** `WorkspaceOrchestrator`, `ProjectOrchestrator`, and `RepositoryOrchestrator` (above) now construct-inject this orchestrator and call it exclusively for artefact generation/removal; `repository-orchestrator.ts`'s former private `regenerateWorkspaceFile()` helper has been deleted. A source-level guard test (`workspace-artifacts-chokepoint.test.ts`) asserts no module outside this file imports `generateWorkspaceFile`/`removeWorkspaceFile`/`writeWorkspaceIndexFiles`/`removeWorkspaceIndexFiles`, and its `TEMPORARY_EXCEPTIONS` allowlist — the mechanism for recording a file that still needs migrating onto this choke-point during an intentionally-incomplete migration — is currently empty by design: `src/server/routes/workspaces.ts`'s former `regenerate-workspace-file` route handler, the allowlist's one-time entry, has since been migrated onto `workspaceArtifacts.regenerateWorkspace()` and no longer imports any guarded identifier, so the stale entry was removed. Any future entry must satisfy two conditions — the named file must exist, and it must still reference a guarded module (`workspace-index.js` or `vscode-workspace.js`) via `referencesGuardedModule()` — both now mechanically enforced by the guard test's assertion (previously an existence-only check that could not detect a stale entry). `referencesGuardedModule()` catches every import shape (named, namespace, default, side-effect, dynamic `import()`, `require()`), not just static named imports, closing the import-shape bypasses the prior identifier-inside-named-import-clause detection missed; see the Choke-Point Guard Tests entry in `constraints.md` for the identifier-vs-specifier gating rationale. `WorkspaceArtifactsOrchestrator` itself is instantiated exactly once, in `src/server/index.ts`, and injected into `WorkspaceOrchestrator`, `registerWorkspaceRoutes()`, `registerRepositoryRoutes()`, and (as of a later WP) `registerProjectRoutes()` directly — see that registrar's updated signature above. `ProjectOrchestrator` (the class) still accepts `workspaceArtifacts` via constructor but is not itself instantiated in `index.ts`; the live project-lifecycle *routes* instead call `WorkspaceArtifactsOrchestrator` directly rather than through the `ProjectOrchestrator` class (see the Artefact Reconciliation note in `rest-api.md`'s Projects/Workspaces sections for the six lifecycle routes now wired this way).

### Generic Health Types (`health.types.ts`)

```typescript
interface HealthIssue {
    type: string;
    severity: 'error' | 'warning';
    message: string;
    fixAction: string;
    repositoryId?: string;
}

interface HealthReport {
    healthy: boolean;
    issues: HealthIssue[];
}
```

> **Shared shape across health report producers:** `HealthIssue`/`HealthReport` are the generic health-check shape used by every health report producer in the orchestration layer (currently workspace health; the repository-info sync health report introduced later in this plan reuses the same shape). Keeping a single definition here avoids the GUI health-alert component and this documentation diverging across multiple near-identical per-domain types. This module has no imports and no logic — it exists purely to hold the two interfaces.

### Workspace Health (`workspace-health.ts`)

```typescript
type WorkspaceHealthIssue = HealthIssue;   // from health.types.ts
type WorkspaceHealthReport = HealthReport; // from health.types.ts

function checkWorkspaceHealth(
    projectId: string,
    workspaceId: string,
    projectsFolder: string,
    repositoryIds: string[],
    errorLogManager?: ErrorLogManager,
): WorkspaceHealthReport
```

> **`WorkspaceHealthIssue`/`WorkspaceHealthReport` are now type aliases** of the generic `HealthIssue`/`HealthReport` from `health.types.ts` (not their own interfaces) — every existing import of these two names from `workspace-health.ts` continues to compile unchanged, and `checkWorkspaceHealth()`'s logic/signature are untouched.

> **Generated index-file check (Check 3):** `checkWorkspaceHealth()` calls `checkIndexFileStatus()` (from `workspace-index.ts`, above) exactly once, side-effect free, and folds its result into up to two issues: `workspace-index-missing` (`severity: 'warning'`, `fixAction: 'regenerate-workspace-file'`) when any of the three generated files is absent, and `workspace-index-unmanaged` (`severity: 'warning'`, `fixAction: 'none'`) when any is present but hand-authored (no begin marker) — no automated fix is offered for the latter, since regenerating would either be a silent no-op or clobber deliberate user content. `checkWorkspaceHealth()` never imports `GENERATED_BEGIN_MARKER` or reads an index file's content directly; `checkIndexFileStatus()` remains the single source of truth for marker detection, shared with the writer and remover in `workspace-index.ts`. `checkIndexFileStatus()` already returns empty arrays for an uninitialised workspace, so this check needs no separate folder-existence branch.

> **Credential-missing check (Check 4):** When `errorLogManager` is supplied, `checkWorkspaceHealth` performs an additional check: it queries all `Source: 'credentials'` log entries scoped to the workspace and inspects the most recent entry per repository. A `credential-missing` health issue is surfaced only when the most recent entry has `Severity: 'error'`. A `Severity: 'info'` entry — written by `WorkspaceOrchestrator.createWorkspace()` or `RepositoryOrchestrator.addRepositoryToProject()` after a successful credential-based clone — suppresses the stale error badge without deleting history. SSH clones (`credential === null`) do not produce a credentials log entry and are not evaluated by this check.

---

## Storage (`src/storage/`)

### Types (`storage.types.ts`)

```typescript
type SchemaVersion = number;

interface BaseStore {
    /**
     * Monotonically incrementing integer that tracks structural changes to the
     * persisted JSON shape. Versioning policy: adding an optional field is
     * backward-compatible (do NOT bump); bump SCHEMA_VERSION only for breaking
     * changes (removing/renaming a required field, or changing an existing
     * field's type). All concrete store types inherit this field and policy
     * via BaseStore.
     */
    SchemaVersion: SchemaVersion;
}
```

### Functions (`json-storage.ts`)

```typescript
class FileNotFoundError extends Error {
    filePath: string;
    constructor(filePath: string)
}

function readJsonFile<T>(filePath: string): T
function writeJsonFile<T>(filePath: string, data: T): void             // non-atomic; unchanged
function writeFileAtomic(filePath: string, content: string): void        // temp file in the same directory + rename; temp removed on failure; creates parent dirs
function writeJsonFileAtomic<T>(filePath: string, data: T): void         // same formatting as writeJsonFile, written via writeFileAtomic
function ensureDirectory(dirPath: string): void
function initializeStorage(config: AppConfig): void
```

---

## Utils (`src/utils/`)

### Description (`description.ts`)

```typescript
function normalizeDescription(value: unknown, maxLength: number, label: string): string | undefined
function assertMaxLength(value: string, maxLength: number, label: string): void
```

> Shared description rule for repositories and stores: `undefined`/`null` -> `undefined`; non-string throws `<label> description must be a string.`; trimmed length over `maxLength` throws `<label> description exceeds the maximum length of <maxLength> characters.` (boundary inclusive); empty after trim -> `undefined` (callers delete/omit the field). Used by `RepositoryManager.add()`/`update()` (`MAX_REPOSITORY_DESCRIPTION_LENGTH`, label `Repository`) and `parseStores()` (`MAX_STORE_DESCRIPTION_LENGTH`, label `Store`). Both limits are 500 (`config.constants.ts`).
>
> `assertMaxLength()` is the length-only part of that rule, shared so writes can enforce a cap without changing persisted bytes: it measures `value.length` as given (**no trimming**), passes at `maxLength` and throws `<label> exceeds the maximum length of <maxLength> characters.` at `maxLength + 1`. `normalizeDescription()` calls it with `<label> description` so its messages are unchanged. Used by `ProjectManager.create()`/`update()` (`MAX_PROJECT_NAME_LENGTH`, `MAX_PROJECT_DESCRIPTION_LENGTH`) and `WorkspaceManager.create()`/`update()` (`MAX_WORKSPACE_DESCRIPTION_LENGTH`); accepted values are stored untrimmed. `WorkspaceManager` first rejects a non-string description (`Workspace description must be a string.`, since untyped REST input can reach it despite the `string` parameter type) and only then calls `assertMaxLength()`; `assertMaxLength()`'s own signature is unchanged and it does not type-check. `ProjectManager` also rejects a project `Name` that is blank after trimming.

### Paths (`paths.ts`)

```typescript
interface FolderConfig {
    storageFolder: string;
    projectsFolder: string;
}

function getToolRoot(): string
function getConfigPath(): string  // Honours PARALIZER_CONFIG_PATH env var override
function getStorageFolder(config: FolderConfig): string
function getProjectsFolder(config: FolderConfig): string
```

### Slug (`slug.ts`)

```typescript
function toKebabCase(input: string): string
function isValidKebabCase(input: string): boolean
function inferSlugFromUrl(url: string): string
function isValidWorkspaceId(id: string): boolean
```

### Version (`version.ts`)

```typescript
function getToolVersion(): string
```

> No-argument accessor for the tool's own version, read from `package.json` at `getToolRoot()` (see `paths.ts`). Returns `'unknown'` — never throws — when the file is missing, unreadable, or lacks a non-empty string `version` field. Extracted specifically so callers (e.g. `registerVersionRoute()` in `src/server/routes/version.ts`) never need to know the tool's `package.json` path. The route's own `readVersion(pkgPath: string)` (private, unexported) remains separate and path-taking, since it also reads the GUI's distinct `package.json`.

---

## Custom Files CLI (`src/cli/custom-files.ts`)

Non-interactive `paralizer custom-files <list|show|add|update|delete|copy|move|preview|help>` command group. Dependency-injected for tests; mirrors the REST handlers (validate via `ProjectManager`, purge previous copies on move/rename/delete, then `regenerateProject()`).

```typescript
const EXIT_OK = 0; const EXIT_ERROR = 1; const EXIT_SYNC_FAILED = 2;   // 2 = saved, workspace sync failed
interface CustomFilesCliDeps {
    projectManager: Pick<ProjectManager, 'listCustomFiles' | 'addCustomFile' | 'updateCustomFile' | 'removeCustomFile' | 'listWorkspaceCustomFiles' | 'addWorkspaceCustomFile' | 'updateWorkspaceCustomFile' | 'removeWorkspaceCustomFile' | 'transferCustomFile'>;
    artifacts: Pick<WorkspaceArtifactsOrchestrator, 'regenerateProject' | 'removeCustomFileCopies' | 'regenerateWorkspace' | 'removeWorkspaceCustomFileCopy'>;
    readStdin: () => Promise<string>; out: (text: string) => void; err: (text: string) => void;   // raw writers: runCustomFilesCommand wraps them once with terminalSafeWriters()
    stdoutIsTerminal: boolean;   // required; default factory sets process.stdout.isTTY === true; only false makes `show` content byte-exact
    projectsFolder: string;      // absolute projects folder from config; `preview` uses it to build the built-in variable lookup ($WORKSPACE.PATH etc.)
}
const CUSTOM_FILES_HELP: string                                            // shown by `paralizer help` / `custom-files help`
runCustomFilesCommand(args: string[], deps: CustomFilesCliDeps): Promise<number>   // args after "custom-files"; returns exit code, never throws for user errors
createDefaultCustomFilesDeps(): CustomFilesCliDeps                          // loads config.json; throws if missing
```

> **`createDefaultCustomFilesDeps()` also wires `RepositoryInfoSyncOrchestrator`:** it constructs one (config + `RepositoryManager` + the same `RepositoryFileManager` the CLI uses, no `errorLogManager` — the CLI has none) and passes it as the 4th constructor argument to `WorkspaceArtifactsOrchestrator`, so `paralizer custom-files add/update/delete`'s `regenerateProject()` call also syncs each affected repository's `.workspace/info.json` and `.workspace/files/` via the same `safeSync()` choke-point described above.

- `<file>` references resolve by exact ID, then workspace-relative path (case-insensitive, `\` accepted), then unique ID prefix (>= 4 chars).
- `copy`/`move <project-id> <file> --to <target> [--workspace <ID>] [--directory <dir>] [--file-name <name>]` call `ProjectManager.transferCustomFile` and then sync like the REST transfer routes. Without `--workspace` the owners are projects (`--to` = project ID); with it they are workspaces of `<project-id>` (`--to` = workspace ID). `--workspace` is also accepted by `list`/`show` so agents can discover workspace-level files. Levels are never mixed.
- Content sources for `add`/`update`: `--content-file <path>` (`-` = stdin), `--stdin`, `--content <text>` (mutually exclusive). `update` changes only the given fields.
- `--line-ending <lf|crlf>` on `add`/`update` (validated by `readLineEnding()`); `list`/`show` (and `--json`) print `LineEnding`.
- `preview <project-id> <file> [--workspace <ID>] [--for <WS>]` renders through `renderCustomFileForWorkspace()` (the write-path renderer) and prints via `writeContent`; `--for` defaults to `STABLE`, mutually exclusive with `--workspace`; issues go to stderr (line and column) with exit 1; nothing is written. The REST preview should share the lookup-building logic rather than duplicate it.
- `handleTransfer` syncs through `syncOwner`; workspace-scoped mutations report "The workspace is in sync."
- `paralizer help` (`src/index.ts`) prints the general usage plus `CUSTOM_FILES_HELP`; it needs no `config.json`. Workspace `AGENTS.md` files point agents at this command instead of duplicating the docs.

## Directives CLI (`src/cli/directives.ts`)

Non-interactive `paralizer directives <list|add|update|delete|help> <project-id> [directive] [options]` command group for owner-defined agent directives. Dependency-injected for tests; mirrors the directive REST routes (validate and persist via `ProjectManager`, then re-render the generated index files).

```typescript
interface DirectivesCliDeps {
    projectManager: Pick<ProjectManager, 'listDirectives' | 'addDirective' | 'updateDirective' | 'removeDirective'>;
    artifacts: Pick<WorkspaceArtifactsOrchestrator, 'refreshProjectIndexes' | 'regenerateWorkspace'>;
    readStdin: () => Promise<string>; out: (text: string) => void; err: (text: string) => void;
}
const DIRECTIVES_HELP: string                                               // shown by `paralizer help` / `directives help`
runDirectivesCommand(args: string[], deps: DirectivesCliDeps): Promise<number>   // args after "directives"; returns exit code, never throws for user errors
createDefaultDirectivesDeps(): DirectivesCliDeps                            // loads config.json; throws if missing
```

- **Scope:** no `--workspace` maps to `{ kind: 'project' }` (project-wide), `--workspace <ID>` to `{ kind: 'workspace', workspaceId }`; an empty `--workspace` value is a usage error (exit 1). The explicit-scope rule of the manager is preserved.
- **Options:** `--text <text>` or `--stdin` supply the text for `add`/`update`; `--json` makes `list` machine-readable.
- **References:** `<directive>` resolves by exact ID or unique ID prefix (>= 4 chars) through `resolveFileReference()` without `relativePath`.
- **Sync and exit codes:** project scope calls `refreshProjectIndexes()` (exit 2 when any workspace failed); workspace scope calls `regenerateWorkspace()`. 0 = success, 1 = error (nothing changed), 2 = saved but sync failed — same as `custom-files`.
- `createDefaultDirectivesDeps()` wires the managers and `WorkspaceArtifactsOrchestrator` like `createDefaultCustomFilesDeps()`. `paralizer help` prints `DIRECTIVES_HELP` alongside the other command groups.

## Repo Roles CLI (`src/cli/repo-roles.ts`)

Non-interactive `paralizer repo-roles <list|set|clear|help> <project-id> [repo-id] [options]` command group for the per-project repository role text (the `Role / relations` column of the generated files). Dependency-injected for tests; reuses the exit codes and `parseCommandArgs()`/`UsageError` from `file-command-helpers.ts`.

```typescript
interface RepoRolesCliDeps {
    projectManager: Pick<ProjectManager, 'getById' | 'getRepositoryRoles' | 'setRepositoryRole'>;
    artifacts: Pick<WorkspaceArtifactsOrchestrator, 'refreshProjectIndexes'>;
    out: (text: string) => void; err: (text: string) => void;
}
const REPO_ROLES_HELP: string                                               // shown by `paralizer help` / `repo-roles help`
runRepoRolesCommand(args: string[], deps: RepoRolesCliDeps): Promise<number>     // args after "repo-roles"; returns exit code, never throws for user errors
createDefaultRepoRolesDeps(): RepoRolesCliDeps                              // loads config.json; throws if missing
```

- **Subcommands:** `list <project-id> [repo-id]` reports every repository of the project (or only `repo-id`), showing `(no role)` for an empty role; `--json` prints `[{ repositoryId, role }]`. `set <project-id> <repo-id> --text <text>` requires a non-blank `--text`; `clear <project-id> <repo-id>` removes the role (stores an empty text).
- **Validation:** the project must exist and `repo-id` must be listed in it (checked before mutating); role text is validated by `ProjectManager.setRepositoryRole()` (single paragraph, max 500 characters, no generated-marker text).
- **Sync and exit codes:** every `set`/`clear` is followed by `refreshProjectIndexes()`. 0 = success, 1 = error (nothing changed), 2 = saved but sync failed. `help` exits 0; calling with no subcommand prints help and exits 1.


#### `src/cli/remotes.ts`

Non-interactive `paralizer remotes <list|repoint|test|switch-credential|help>` command group. Calls the re-point and credential-switch orchestrators in-process (independent of the REST routes). `runRemotesCommand()` wraps its raw writers with `terminalSafeWriters()`, so `RemotesCliDeps` must supply `stdoutIsTerminal`.

```typescript
const REMOTES_TEST_TIMEOUT_MS = 20_000
const REMOTES_HELP: string                                                  // shown by `paralizer help` / `remotes help`
runRemotesCommand(args: string[], rawDeps: RemotesCliDeps): Promise<number>  // args after "remotes"; returns exit code
createDefaultRemotesDeps(): RemotesCliDeps                                  // built from createCoreServices()
```

- **Subcommands:** `list <repo-id>`; `repoint <repo-id> [--verify]`; `test <repo-id|url> [--credential <id>]` (probe, 20 s timeout); `switch-credential <repo-id>...|--all-on-host <host> --credential <id> [--path-from <p> --path-to <p>] [--url <repo-id>=<url>]... [--apply]`.
- **`switch-credential`:** without `--apply` prints the preview table (from `planCredentialSwitch()`) and exits 0; with `--apply` calls `switchCredential()` once per repository, prints one line per repository and per clone, continues past failures and exits non-zero when any repository or clone failed.
- `paralizer help` prints `REPO_ROLES_HELP` alongside the other command groups.

## File Command Helpers (`src/cli/file-command-helpers.ts`)

Milestone 2: the scope-neutral parts of `custom-files.ts`'s CLI plumbing, extracted so `repo-files.ts` (below) can reuse them without duplicating logic. Every per-scope difference (noun, list-hint text, how to render a relative path) is passed in by the caller rather than branched on internally.

```typescript
const EXIT_OK = 0; const EXIT_ERROR = 1; const EXIT_SYNC_FAILED = 2;

class UsageError extends Error {}

function parseCommandArgs(args: string[], options: Record<string, { type: 'string' | 'boolean'; multiple?: boolean }>): { values: Record<string, unknown>; positionals: string[] }
function requirePositionals(positionals: string[], count: number, usage: string, commandName: string): void   // throws UsageError with a command-name-aware message when short
const FILE_FIELD_OPTIONS: Record<string, { type: 'string' | 'boolean' }>   // the add/update option schema shared by both command groups
function readContentSource(values: Record<string, unknown>, readStdin: () => Promise<string>): Promise<string | undefined>   // enforces "exactly one of --content-file/--stdin/--content"; '-' as --content-file reads stdin
function readFlagPair(values: Record<string, unknown>, name: string): boolean | undefined   // resolves a --name/--no-name pair; undefined when neither given (update keeps the existing value)
function resolveFileReference<T>(files: readonly T[], ref: string, options: { relativePath?: (file: T) => string; noun: string; listHint: string }): T   // exact ID -> case-insensitive relative path (only when relativePath is given) -> unique ID prefix (>= 4 chars), in that order
function readStdin(): Promise<string>
function readLineEnding(values: { 'line-ending'?: string }): LineEndingSetting | undefined   // validates --line-ending (lf|crlf); throws UsageError otherwise; undefined when not given
function formatVariableIssues(issues: readonly VariableIssue[]): string[]   // one printable line per issue, with line and column when known
function printCommandError(err: unknown, write: (text: string) => void): void   // `Error: <message>`, followed by each issue of a VariableIssueError
```

> **Extraction boundary:** dispatch (the subcommand `switch`), help text, the post-mutation sync hook (`regenerateProject()` vs. `regenerateForRepository()`), and success/error wording stay in `custom-files.ts`/`repo-files.ts` respectively — only parsing, content-source resolution, flag-pair resolution, and reference resolution moved here. `custom-files.ts`'s behaviour (output, exit codes, `CustomFilesCliDeps`) is byte-identical before and after this extraction.
>
> **`resolveFileReference()`'s resolution order and `listHint`:** tries an exact `Id` match first, then a case-insensitive relative-path match (via the caller's optional `relativePath()`, with `\` accepted as well as `/`; skipped when the option is omitted, as for `directives`, which have no path), then a unique prefix of the ID of at least 4 characters (ambiguous or too-short prefixes are rejected). `noun` and `listHint` customise the "not found"/"ambiguous" error text per caller (e.g. `'custom file'` / `'paralizer custom-files list <project-id>'` vs. `'repository file'` / `'paralizer repo-files list --repo <repo-id>'`).

## Repository Files CLI (`src/cli/repo-files.ts`)

Milestone 2: non-interactive `paralizer repo-files <list|show|add|update|delete|help>` command group, mirroring `custom-files.ts` but scoped to a single repository (`--repo <repo-id>` instead of a leading project-ID positional) and never committing or pushing — publishing a change still requires Commit & Push in the Paralizer GUI (or the next `git pull` in a workspace, once someone else has published it).

```typescript
interface RepoFilesCliDeps {
    fileManager: Pick<RepositoryFileManager, 'list' | 'add' | 'update' | 'remove'>;
    infoSync: Pick<RepositoryInfoSyncOrchestrator, 'assertSyncEnabled'>;
    artifacts: Pick<WorkspaceArtifactsOrchestrator, 'regenerateForRepository'>;
    readStdin: () => Promise<string>; out: (text: string) => void; err: (text: string) => void;   // raw writers: runRepoFilesCommand wraps them once with terminalSafeWriters()
    stdoutIsTerminal: boolean;   // required; default factory sets process.stdout.isTTY === true; only false makes `show` content byte-exact
}
const REPO_FILES_HELP: string                                              // shown by `paralizer help` / `repo-files help`
runRepoFilesCommand(args: string[], deps: RepoFilesCliDeps): Promise<number>   // args after "repo-files"; returns exit code, never throws for user errors
createDefaultRepoFilesDeps(): RepoFilesCliDeps                              // loads config.json; throws if missing
```

> **Validation and sync path mirror the REST routes (WP-008):** every mutation (`add`/`update`/`delete`) calls `infoSync.assertSyncEnabled(repoId)` first — sync disabled throws `SyncPreconditionError`, mapped to exit `1` with nothing written; `list`/`show` work regardless of sync state. On success, `fileManager.add()`/`update()`/`remove()` runs the same `validateRepositoryFileInput()` validation as the REST layer — `applyImport()`'s `replaceAll()` path now validates too, via `validateRepositoryFileSet()` — then `artifacts.regenerateForRepository(repoId)` runs — a regeneration failure returns `EXIT_SYNC_FAILED` (`2`, "saved but regeneration failed"), matching `custom-files.ts`'s existing exit-code convention. `repo-files.ts` never shells out to git; its success/help text says "Commit & Push in the Paralizer GUI to publish" rather than describing a commit it never performs.
>
> **`createDefaultRepoFilesDeps()`:** constructs its own `RepositoryManager`/`RepositoryFileManager`/`ProjectManager`/`RepositoryInfoSyncOrchestrator`/`WorkspaceArtifactsOrchestrator` instances (no `errorLogManager`, same as `createDefaultCustomFilesDeps()`), passing the shared `RepositoryFileManager` into both `RepositoryInfoSyncOrchestrator`'s required constructor parameter and `WorkspaceArtifactsOrchestrator`'s optional trailing one, so the "Repository Files" `AGENTS.md` table (see `workspace-index.ts`, above) renders for `repo-files`-triggered regeneration too.

## Terminal-Safe CLI Writers (`src/cli/terminal-safe-io.ts`)

Shared sink wrapper for CLI command groups that print store-sourced text. A group wraps its injected raw writers once; handlers only ever see the wrapped ones. Consumed by `runStorageCommand`, `runCustomFilesCommand`, `runRepoFilesCommand`, `runDirectivesCommand`, `runRepoRolesCommand` and `runRegenerateCommand`. `custom-files` and `repo-files` pass `stdoutIsTerminal` from their deps, so `show` content is byte-exact only when redirected; the other groups print no raw content and pass no options.

```typescript
interface CliWriters { out: (text: string) => void; err: (text: string) => void }   // raw sinks; no newline appended
interface SafeCliWriters extends CliWriters {
    writeJson: (value: unknown) => void;      // JSON.stringify(value, null, 2) + "\n" through toJsonTerminalSafe(); lossless
    writeContent: (text: string) => void;     // verbatim when stdoutIsTerminal === false, else toTerminalSafe()
}
interface TerminalSafeWritersOptions { stdoutIsTerminal?: boolean }   // only an explicit `false` makes writeContent verbatim; absent means terminal
function terminalSafeWriters(raw: CliWriters, options?: TerminalSafeWritersOptions): SafeCliWriters   // out/err wrapped with toTerminalSafe()
```

`writeJson(undefined)` throws a `TypeError` (`JSON.stringify` yields `undefined`); no current caller passes it.

## Storage CLI (`src/cli/storage.ts`, `src/cli/store-services.ts`)

Milestone 2: non-interactive `paralizer storage <list|show|create|connect|edit|disconnect|refresh|alias|review|move|materialize|help>` command group, registered through `runCommandGroup` with `emptyArgsShowsHelp` on. Thin adapter over `StoreOrchestrator` and `StoreMaterializeOrchestrator`; `storage help` works without a config.

```typescript
interface StorageCliDeps {
    registry: Pick<StoreRegistry, 'listStores'>;
    stores: Pick<StoreOrchestrator, 'previewStore' | 'createStore' | 'connectStore' | 'editStore' | 'previewDisconnect'
        | 'disconnectStore' | 'refreshStore' | 'acknowledgeStore' | 'listAliases' | 'setAlias' | 'removeAlias' | 'moveProject'>;
    materialize: Pick<StoreMaterializeOrchestrator, 'previewMaterialize' | 'applyMaterialize'>;
    out: (text: string) => void; err: (text: string) => void;   // raw writers: runStorageCommand wraps them once with toTerminalSafe; handlers use an internal StorageIo (rest of deps + SafeCliWriters from terminalSafeWriters())
}
const STORAGE_HELP: string                                                  // shown by `paralizer help` / `storage help`
runStorageCommand(args: string[], deps: StorageCliDeps): Promise<number>    // args after "storage"; returns exit code, never throws for user errors
createDefaultStorageDeps(): StorageCliDeps                                  // built from createStoreServices(); throws if config.json is missing

// store-services.ts
interface CoreServices { config: AppConfig; repositoryManager: RepositoryManager; repositoryFileManager: RepositoryFileManager; registry: StoreRegistry;
    projectManager: ProjectManager; errorLogManager: ErrorLogManager; repositoryInfoSync: RepositoryInfoSyncOrchestrator; artifacts: WorkspaceArtifactsOrchestrator;
    remoteRepoint: RemoteRepointOrchestrator; credentialSwitch: CredentialSwitchOrchestrator }
interface StoreServices extends CoreServices { storeOrchestrator: StoreOrchestrator; materializeOrchestrator: StoreMaterializeOrchestrator }
createCoreServices(): CoreServices     // loads config once, builds StoreRegistry with configPath = getConfigPath(); used by every CLI group; throws if config cannot be loaded; no orchestrators for stores
createStoreServices(): StoreServices   // createCoreServices() plus both store orchestrators (storage and regenerate only)
```

> **Gates:** `connect` and `review` require `--trust` (otherwise the warning and preview are printed, exit `1`; the orchestrator enforces the trust gate itself); `disconnect` requires `--yes` (otherwise it prints the vanished projects and the left-untouched notice, exit `1`; with `--yes` only the registration is removed). `materialize` previews by default; `--apply` applies, with repeatable `--alias <store-repo-id>=<local-id>` and `--accept-suggested`; an invalid alias exits `1`. `edit --description ""` clears the description. `list`/`show` print Id, Name (not unique) and Description and never write; `list` and `materialize` accept `--json`.
>
> **Exit codes:** `0` ok, `1` usage error or refused/unknown input, `2` a sync/regeneration step failed.
>
> **Shared wiring:** `createDefaultStorageDeps()` and `createDefaultRegenerateDeps()` both use `createStoreServices()`; `createDefaultCustomFilesDeps()`, `createDefaultDirectivesDeps()`, `createDefaultRepoFilesDeps()` and `createDefaultRepoRolesDeps()` take their collaborators from `createCoreServices()` (same return shapes, no store orchestrators built). Store registrations from every CLI group are therefore read from and written to `getConfigPath()` (honours `PARALIZER_CONFIG_PATH`).

## Template Use Core (`src/orchestration/template-use.ts`)

The single from-template core shared by both from-template REST routes and `paralizer templates use` (moved from the deleted `src/server/template-copy.ts`).

```ts
interface TemplateUseRequest { templateStoreId: string; templateId: string; overrides: { directory?: string; fileName?: string }; acknowledgeRisk: boolean }
interface TemplateCopyNotices { executable: boolean; autoExecuting: boolean; crossStore: boolean }
interface TemplateCopyResult { created: CustomFile; notices: TemplateCopyNotices }
copyTemplateIntoOwner(templateManager: Pick<TemplateManager,'resolveForUse'>, projectManager: Pick<ProjectManager,'getStoreIdOf'|'listWorkspaceCustomFiles'|'createCustomFileFromTemplate'>, owner: CustomFileOwner, request: TemplateUseRequest): TemplateCopyResult
class RiskAcknowledgementRequiredError extends CodedError   // code 'risk-acknowledgement-required' (src/errors.ts)
```
- Order: store ID of the owner, unknown-workspace pre-check (before the template is read), one `resolveForUse()`, risk gate, then `createCustomFileFromTemplate()` from that resolved value. Artefact regeneration stays the caller's job.
- The gate throws `RiskAcknowledgementRequiredError` when the resolution requires acknowledgement and `acknowledgeRisk` is false; the CLI maps it to its `--yes` hint.
- `readCustomFileBody()` accepts an optional `lineEnding` (`'lf' | 'crlf'`, otherwise 400) and is shared with the template body readers. `readCustomFilePreviewBody(req, res, requireWorkspaceId = false)` returns `CustomFilePreviewBody { workspaceId?, directory, fileName, content, lineEnding? }` or sends a 400 and returns `undefined`; it uses `validateFileContent` (256 KB, no NUL) and `validateFileLocation`, with no label or description. The preview routes import it.
- `readCustomFileFromTemplateBody()` (`src/server/custom-file-body.ts`) now returns a `TemplateUseRequest` (`acknowledgeRisk` defaults to `false`; only a literal `true` acknowledges); the former `CustomFileFromTemplateBody` type is removed. Orchestration never imports from `src/server/`.

## Templates CLI (`src/cli/templates.ts`)

`paralizer templates <list|show|add|update|delete|save|use>`; `add`/`update` accept `--line-ending <lf|crlf>` and `list`/`show` print `LineEnding`; `use --workspace` reports "The workspace is in sync."; see the CLI/REST parity entry for `templates` in `constraints.md`.

```ts
interface TemplatesCliDeps {
    templateManager: Pick<TemplateManager, 'list' | 'listInStore' | 'get' | 'create' | 'update' | 'remove' | 'createFromCustomFile' | 'resolveForUse'>;
    projectManager: Pick<ProjectManager, 'getStoreIdOf' | 'listCustomFiles' | 'listWorkspaceCustomFiles' | 'createCustomFileFromTemplate'>;   // `use` passes these to copyTemplateIntoOwner()
    artifacts: Pick<WorkspaceArtifactsOrchestrator, 'regenerateProject' | 'regenerateWorkspace'>;
    readStdin: () => Promise<string>; out: (text: string) => void; err: (text: string) => void;   // raw writers, wrapped once with terminalSafeWriters()
    stdoutIsTerminal: boolean;
}
const TEMPLATES_HELP: string
runTemplatesCommand(args: string[], deps: TemplatesCliDeps): Promise<number>   // args after "templates"; exit 0 / 1 (error, nothing changed) / 2 (saved, sync failed)
createDefaultTemplatesDeps(): TemplatesCliDeps                                  // from createCoreServices()
```

## Regenerate CLI (`src/cli/regenerate.ts`)

Non-interactive `paralizer regenerate [<project-id>] [--workspace <ID>] | --store <store-id>` command. Re-renders the generated workspace artefacts for every workspace, one project's workspaces, or a single workspace, without writing any stored project data — so existing workspaces pick up new generated text after an upgrade. Custom-file render failures (variable commands that cannot be rendered) are printed as `<project>/<workspace>: render failed: <path>: <message>` after the workspace line in project, workspace and `--store` modes, and make the command exit `EXIT_SYNC_FAILED` (2); `REGENERATE_HELP` names them in its exit-code line. The message text comes from the shared `renderFailureMessage()` (`src/orchestration/custom-files.ts`). Dependency-injected for tests, like the custom-files CLI.

```typescript
interface RegenerateCliDeps {
    projectManager: Pick<ProjectManager, 'list' | 'getById'>;
    artifacts: Pick<WorkspaceArtifactsOrchestrator, 'regenerateWorkspace'>;
    storeRegenerator: Pick<StoreMaterializeOrchestrator, 'regenerateStore'>;   // required; used only for --store
    out: (text: string) => void; err: (text: string) => void;
}
const REGENERATE_HELP: string                                               // shown by `paralizer help` / `regenerate help`
runRegenerateCommand(args: string[], deps: RegenerateCliDeps): Promise<number>   // args after "regenerate"; returns exit code, never throws for user errors
createDefaultRegenerateDeps(): RegenerateCliDeps                            // loads config.json; wires RepositoryFileManager so the AGENTS.md Repository Files section is rendered; the store registry/orchestrators come from createStoreServices()
```

> **Behaviour:** each workspace is regenerated independently through `regenerateWorkspace()` inside its own try/catch; one failure does not stop the rest. One line per workspace is printed to stdout (`ok` or `failed: <message>`). Usage and unknown-project/workspace errors go to stderr. `--workspace` requires a project ID; `help`/`--help`/`-h` as the first argument prints `REGENERATE_HELP`.
>
> **`--store <store-id>`:** regenerates every project of the store through the injected `storeRegenerator.regenerateStore()`; combining it with a project ID or `--workspace` is a usage error (exit `1`), as is an unknown store. Project/workspace regeneration never calls `storeRegenerator`. `storeRegenerator` is required (not optional) so missing wiring is a compile error.
>
> **Exit codes:** `0` all ok, `1` usage error or unknown project/workspace/store, `2` at least one workspace failed. The generated "Paralizer CLI" section of workspace `AGENTS.md` deliberately does not mention `regenerate` (owner-only command).

## CLI Terminal UI (`src/cli/`)

### Terminal UI Utilities (`terminal-ui.ts`)

Output and input helpers for the interactive CLI menu. All output functions use `picocolors` for ANSI color rendering. All interactive functions require a real TTY (`process.stdin.isTTY === true`) — callers must guard accordingly before invoking `waitForKey`, `askQuestion`, or `askYesNo` in non-TTY environments (e.g., CI).

```typescript
// Output helpers
function printHeader(text: string): void
function printOption(key: string, label: string): void
function printSuccess(text: string): void
function printError(text: string): void
function printInfo(text: string): void
function clearScreen(): void

// Interactive input (TTY required)
function waitForKey(validKeys: string[]): Promise<string>
function askQuestion(prompt: string): Promise<string>
function askYesNo(prompt: string, defaultYes?: boolean): Promise<boolean>
```

#### Function details

| Function | Output / Behavior |
|---|---|
| `printHeader(text)` | Bold cyan text → `stdout` |
| `printOption(key, label)` | Bold yellow `[key]` + default-color label → `stdout` |
| `printSuccess(text)` | Green text → `stdout` |
| `printError(text)` | Red text → `stderr` |
| `printInfo(text)` | Dim blue text → `stdout` |
| `clearScreen()` | Writes ANSI reset sequence `\x1Bc` → `stdout` |
| `waitForKey(validKeys)` | Puts `stdin` in raw mode; resolves with the lowercased key when a key in `validKeys` is pressed. Ctrl+C exits the process (`process.exit(0)`). **TTY required — rejects with `Error` if `process.stdin.isTTY` is falsy.** |
| `askQuestion(prompt)` | Line-input prompt via `node:readline`; resolves with trimmed user input. |
| `askYesNo(prompt, defaultYes?)` | Displays `[Y/n]` or `[y/N]` indicator. Empty input resolves to `defaultYes` (default: `true`). Accepts `y`/`yes` → `true`, `n`/`no` → `false`; unrecognised input silently falls back to `defaultYes`. |

---

### Setup Wizard (`setup.ts`)

```typescript
interface SetupIO {
    ask: (prompt: string) => Promise<string>;
    confirm: (prompt: string, defaultYes?: boolean) => Promise<boolean>;
}

function runSetup(io?: SetupIO): Promise<void>

// Injectable helpers (exported for testing — treat as internal)
function _promptPath(
    label: string,
    defaultValue?: string,          // optional; undefined = no default shown
    _ask?: typeof askQuestion,
    _confirm?: typeof askYesNo,
): Promise<string>

function _promptNumber(
    label: string,
    defaultValue: number,
    min?: number,                   // optional; undefined = -Infinity
    max?: number,                   // optional; undefined = Infinity
    _ask?: typeof askQuestion,
): Promise<number>
```

Runs the interactive first-time configuration wizard. Guides the user through creating a valid `config.json` step by step.

**Wizard flow:**

1. Prints the header.
2. Checks for an existing `config.json` — if found, prompts whether to overwrite (returns without changes if the user declines).
3. Prompts for `projectsFolder` (required absolute or relative path). Offers to create the directory if it does not exist.
4. Prompts for `storageFolder` (default: `"data/storage"`, relative to tool root). Same creation-on-demand behaviour.
5. Prompts for `cloneDepth` (integer ≥ 0, default: `50`).
6. Prompts for `serverPort` (integer 1–65535, default: `4200`).
7. Prompts for `gitPollingIntervalSeconds` (integer ≥ 1, default: `30`). Note: the REST API enforces a minimum of 10 s at runtime.
8. Writes `config.json` with 4-space indentation.
9. Calls `initializeStorage()` to create the storage directory structure.
10. Prints a success summary with next steps.

**Constants (module-level):**

```typescript
// UI prompt hints only — not AppConfig defaults.
// Actual config defaults are sourced from DEFAULTS imported from config.ts.
const SETUP_DEFAULTS = {
    storageFolder: 'data/storage',  // hint shown in the storage-folder prompt
}
```

**Injectable helpers:** `_promptPath` and `_promptNumber` accept optional `_ask`/`_confirm` callback overrides so tests can exercise validation and retry logic without touching stdin. The `_` prefix signals internal-but-exported intent.

---

### Interactive CLI Menu (`menu.ts`)

```typescript
function showMenu(): Promise<void>
```

Runs the interactive CLI menu in a `while(true)` loop until the user quits or launches the GUI.

**Menu layout:**

```
repo-parallelizer vX.Y.Z

  [S] Setup — Run the setup wizard
  [C] Check install — Update dependencies and rebuild if stale
  [G] Launch GUI — Start server and open browser
  [Q] Quit
```

**Key dispatch table:**

| Key | Action | Loop behaviour |
|-----|--------|----------------|
| `s` | `await runSetup()` + `await pressAnyKeyToContinue()` | `break` → loops back to menu |
| `c` | `await checkAndRepairInstall()` + `await pressAnyKeyToContinue()` | `break` → loops back to menu (a rebuild re-execs the process) |
| `g` | `await launchGui()` | Does **not** return to menu — server keeps process alive |
| `q` | `return` | Exits `showMenu()` cleanly |

**Private helpers (not exported):**

| Helper | Description |
|--------|-------------|
| `getVersion()` | Reads `version` from `package.json` at tool root via `fs.readFileSync`. Cached after first call in a module-level `_version` variable. Returns `'unknown'` on any error. |
| `launchGui()` | Loads config (`loadConfig()`); on failure prints an error and returns to menu. Resolves `staticDir` as `<toolRoot>/gui/public`, calls `startServer()`, prints the server URL, then calls `openBrowser()`. Blocks forever via `await new Promise<never>(() => {})` — the HTTP server's event loop keeps Node.js alive. |
| `openBrowser(url)` | Spawns the OS default browser command (`open` on macOS, `cmd /c start` on Windows, `xdg-open` on Linux) with `{ detached: true, stdio: 'ignore' }` and calls `child.unref()` to prevent blocking. Browser spawn failures are silently swallowed — the URL is already visible in the terminal. |
| `pressAnyKeyToContinue()` | Prints `"Press any key to continue..."` and calls `waitForKey()` with a broad set of printable ASCII keys (a–z, 0–9, space, enter). Ctrl+C during this prompt exits the process (handled by `waitForKey`'s `\x03` guard). |

**Error handling:**
- Config load failure in `launchGui()` — caught, `printError` + `printInfo`, returns to menu.
- Server start failure in `launchGui()` — caught, `printError`, returns to menu.
- Post-start server crash — Node.js process exits; no recovery path (consistent with `src/index.ts`).

**TTY requirement:** `showMenu()` calls `waitForKey()` on every iteration — a real TTY is required. In non-TTY environments `process.stdin.setRawMode` will throw a `TypeError`. Guard with `process.stdin.isTTY` before calling.

---

## Server (`src/server/`)

### Server Lifecycle (`index.ts`)

```typescript
interface ServerConfig {
    serverPort?: number;
    staticDir: string;
    pollIntervalSeconds?: number;
    appConfig: AppConfig;
    configPath?: string;        // defaults to getConfigPath(); resolved once in startServer() and shared by StoreRegistry, registerStoreRoutes' registry and registerConfigRoutes
}

function startServer(config: ServerConfig): Promise<void>

// routes/stores.ts
function registerStoreRoutes(
    router: Router,
    storeOrchestrator: StoreOrchestrator,
    materializeOrchestrator: StoreMaterializeOrchestrator,
    registry: StoreRegistry,
): void  // /api/stores/*; PUT /:id accepts trustAcknowledged and answers StoreTrustRequiredError as 400 { error, trustWarning, preview } — see rest-api.md
function stopServer(): Promise<void>
```

### Application Launcher (`app-launcher.ts`)

> **Internal module** — not re-exported from `src/server/index.ts`. Import directly when needed:
> `import { launchApplication, launchTerminal, buildTerminalCommand } from './app-launcher.js'`

```typescript
function launchApplication(command: string, args: string[]): Promise<void>
function launchTerminal(directoryPath: string): Promise<void>
function buildTerminalCommand(
    directoryPath: string,
    platform: NodeJS.Platform,
): { command: string; args: string[]; cwd?: string }
```

`launchApplication` and `launchTerminal` both launch an external application as a detached, fire-and-forget child process (they share an internal `spawnDetached()` helper). The spawned process runs independently of the Node.js parent (`detached: true`, `stdio: 'ignore'`, `child.unref()`).

**Cross-platform behaviour:**
- **Windows (`process.platform === 'win32'`):** `shell: true` — routes through `cmd.exe` so `.cmd`/`.bat` launchers (e.g. `code.cmd`) are found on PATH.
- **All other platforms:** `shell: false` — direct process execution, no intermediate shell.

**Throws (both functions):**
- `Error('Failed to launch application: command must not be empty.')` — when the resolved command is empty or blank.
- `Error('Failed to launch application "<command>": <os-error-message>')` — when the OS-level spawn fails (e.g. command not found on PATH).

**Security note (Windows):** When `shell: true` is active, shell metacharacters in `command` or `args` elements can be interpreted by `cmd.exe`. Call sites **must** validate inputs against an allowlist of known application commands (e.g. `'code'`, `'github'`, `'open'`, `'cmd'`, `'x-terminal-emulator'`) before calling either function.

`buildTerminalCommand(directoryPath, platform)` is a pure, exported helper that resolves the platform-specific `{ command, args, cwd }` triple used by `launchTerminal()` — unit-testable without spawning a real terminal:
- `'darwin'` → `{ command: 'open', args: ['-a', 'Terminal', directoryPath] }`
- `'win32'` → `{ command: 'cmd', args: ['/c', 'start', 'cmd'], cwd: directoryPath }`
- any other platform (Linux, etc.) → `{ command: 'x-terminal-emulator', args: [], cwd: directoryPath }`

---

### Router (`router.ts`)

```typescript
type RouteHandler = (req: IncomingMessage, res: ServerResponse, params: Record<string, string>) => void | Promise<void>

class Router {
    get(pattern: string, handler: RouteHandler): this
    post(pattern: string, handler: RouteHandler): this
    put(pattern: string, handler: RouteHandler): this
    delete(pattern: string, handler: RouteHandler): this
    handle(req: IncomingMessage, res: ServerResponse): void
    /** Attaches an ErrorLogManager. When set, handler failures (async rejections
     *  and synchronous throws alike) are appended to the error log with source
     *  'route-handler' and operation set to the request URL. */
    setErrorLogManager(manager: ErrorLogManager): void
}
```

> **Response safety net (`handleUncaught()`):** a handler failure that escapes (async rejection or synchronous throw, joined onto one path) is logged, then answered only if `res.headersSent` and `res.writableEnded` are both false. Status is `errorStatus(err, 500)`; the body is the error message for 404/409 and the fixed `Internal server error.` otherwise, so file paths and stacks never reach the client. Logging and the send are each guarded, so the net never throws. This covers bare lookups such as `getById` that now throw `StoreUnavailableError` (409) where they never did; routes that choose their own fallback (`DELETE /api/projects/:id`, the `resolveWorkspace` helpers in workspaces/status/branches, `DELETE /api/repositories/:id`) call `errorStatus()` themselves.

### Static Server (`staticServer.ts`)

```typescript
function serveStatic(req: IncomingMessage, res: ServerResponse, baseDir: string): Promise<boolean>
```

### Polling Manager (`pollingManager.ts`)

```typescript
type FetchStatusFn = (repoPath: string) => Promise<GitStatusInfo>

class PollingManager {
    constructor(
        config: AppConfig,
        projectManager: ProjectManager,
        workspaceManager: WorkspaceManager,
        fetchStatusFn?: FetchStatusFn,
        errorLogManager?: ErrorLogManager,
    )

    start(intervalSeconds: number): void
    stop(): void
    restart(intervalSeconds: number): void  // stop() + start() — used by PUT /api/config/polling to apply a changed interval
    getStatus(repoPath: string): GitStatusInfo | null
    refreshWorkspace(projectId: string, workspaceId: string): Promise<void>
}
```

**`errorLogManager` (5th parameter, optional):** When provided, fetch failures inside `fetchWithStagger()` are logged at `warning` severity with `Source: 'polling'` and `Operation: 'status-poll'`. An in-memory dedup set (`failedPaths`) ensures at most one log entry per repo path per sweep-to-sweep cycle — repeated failures for the same path are not re-logged until the repo recovers (successful fetch clears the path from the set). When omitted, failures are silently swallowed and the manager behaves identically to prior behaviour.

### Request Guard (`request-guard.ts`)

```typescript
interface RequestRejection { status: 403 | 415; message: string }
function checkLocalRequest(req: IncomingMessage, port: number): RequestRejection | null
```

> Pure cross-site protection applied in the `createServer` callback before static serving and routing. `Host` must be `127.0.0.1:{port}` or `localhost:{port}` (403); POST/PUT/DELETE/PATCH with a foreign or `null` `Origin` are rejected (403); those methods must send `Content-Type: application/json` (415). Returns `null` when the request may proceed. See `constraints.md`.

### Request Utils (`requestUtils.ts`)

```typescript
function parseJsonBody(req: IncomingMessage): Promise<unknown>
function sendJson(res: ServerResponse, status: number, data: unknown): void
function sendError(res: ServerResponse, status: number, message: string): void
function sendErrorFrom(res: ServerResponse, err: unknown, fallback: number, defaultMessage: string): void   // { error, code?, issues? }; status from errorStatus(err, fallback); code for any CodedError, issues for VariableIssueError; error is err.message (defaultMessage for a non-Error)
function extractParams(pattern: string, url: string): Record<string, string> | null
function isPlainObject(value: unknown): value is Record<string, unknown>
function errorStatus(err: unknown, fallback: number): number   // NotFoundError -> 404, any ConflictError -> 409, else fallback
function readObjectBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined>  // sends 400 and returns undefined on failure
function readStringField(req: IncomingMessage, res: ServerResponse, field: string): Promise<string | undefined>  // sends 400 and returns undefined on failure
```

> **`readObjectBody()`:** the single entry point for parsing a JSON object request body. Invalid JSON (or an over-limit body) -> 400 with the parser message; array/scalar/`null` body -> 400 `Request body must be a JSON object.`. The caller returns immediately on `undefined` and validates its own fields afterwards, so each route keeps its own 400 messages. Adopted by every route that reads an object body (the former private copies in `routes/stores.ts` and `routes/repository-info-sync.ts`, and the inline `parseJsonBody()` + `isPlainObject()` blocks, are gone).

> **`readStringField()`:** built on `readObjectBody()`; reads a JSON object body with one required string field. Invalid JSON -> 400 with the parser message; non-object body -> 400 `Request body must be a JSON object.`; missing/non-string field -> 400 `Missing required field: <field> (string).`. Shared by the project and workspace directive/role routes (the former route-local copies and `readDirectiveText` no longer exist).

### Route Registration Functions (`routes/`)

```typescript
// repositories.ts
function registerRepositoryRoutes(
    router: Router,
    repoManager: RepositoryManager,
    appConfig: AppConfig,
    workspaceArtifactsOrchestrator: WorkspaceArtifactsOrchestrator,  // consulted by PUT /:id (regenerateForRepository()) after a successful update
    repositoryOrchestrator: RepositoryOrchestrator,  // consulted by DELETE /:id (deleteRepositoryGlobally())
    remoteRepointOrchestrator: RemoteRepointOrchestrator,  // consulted by GET /:id/remotes and POST /:id/repoint
    credentialSwitchOrchestrator: CredentialSwitchOrchestrator,  // consulted by POST /:id/switch-credential
    errorLogManager?: ErrorLogManager,  // optional — when provided, credential assign/clear ops and artefact-regeneration warnings emit audit/log entries
): void

// also exported: const CONNECTION_TEST_TIMEOUT_MS = 20_000  (probe timeout of POST /connection-test)

// projects.ts
function registerProjectRoutes(
    router: Router,
    projectManager: ProjectManager,
    workspaceArtifacts: WorkspaceArtifactsOrchestrator,
    repositoryOrchestrator: RepositoryOrchestrator,  // consulted by DELETE /:id/repositories/:repoId (removeRepositoryFromProject()), which also deletes clone folders from every workspace and emits the unlink-repository audit entry
    errorLogManager: ErrorLogManager,
    storeOrchestrator: StoreOrchestrator,  // PUT /:id/store calls moveProject() (writes the move-project audit entry)
    appConfig?: AppConfig,  // optional — supplies projectsFolder for built-in variables; POST /:id/custom-files/preview is registered only when passed
): void

// variables.ts
function registerVariableRoutes(router: Router): void  // GET /api/variables/builtins -> { variables: [{ name, description, safety }], commands: [{ name, usage }] }

// server/custom-file-preview.ts
function previewCustomFile(body: CustomFilePreviewBody, projectsFolder: string, projectId: string, workspaceId: string): CustomFilePreviewResponse
// builds a synthetic CustomFile (LineEnding only when the body sets it) and calls only renderCustomFileForWorkspace(file, builtinLookup(...));
// -> { ok: true, content, executable, lineEnding: 'lf'|'crlf'|null } | { ok: false, issues: VariableIssue[] }; shared by both preview routes

// server/custom-file-body.ts: readCustomFilePreviewBody(req, res, requireWorkspaceId = false): Promise<CustomFilePreviewBody | undefined>

// workspaces.ts
function registerWorkspaceRoutes(
    router: Router,
    workspaceManager: WorkspaceManager,
    workspaceOrchestrator: WorkspaceOrchestrator,
    appConfig: AppConfig,
    projectManager: ProjectManager,
    errorLogManager: ErrorLogManager,
    workspaceArtifactsOrchestrator: WorkspaceArtifactsOrchestrator,  // consulted by PUT /:wid, DELETE /:wid and PUT /:wid/rename after the WorkspaceManager call succeeds (regenerate/remove the artefact set; failures are logged as warnings)
    launchFn?: (command: string, args: string[]) => Promise<void>,  // test-only; defaults to launchApplication
    launchTerminalFn?: (directoryPath: string) => Promise<void>,  // test-only; defaults to launchTerminal
): void

// branches.ts
function registerBranchRoutes(router: Router, orchestrator: BranchOrchestrator, workspaceManager: WorkspaceManager): void

// status.ts
function registerStatusRoutes(router: Router, pollingManager: PollingManager, projectManager: ProjectManager, workspaceManager: WorkspaceManager, config: AppConfig): void

// error-log.ts
function registerErrorLogRoutes(router: Router, errorLogManager: ErrorLogManager): void

// notes.ts
function registerNotesRoutes(router: Router, projectManager: ProjectManager, workspaceManager: WorkspaceManager): void

// version.ts
function registerVersionRoute(router: Router): void

// repository-info-sync.ts
function registerRepositoryInfoSyncRoutes(
    router: Router,
    repoManager: RepositoryManager,  // kept for signature symmetry; every handler's 404 comes from `infoSync` instead
    infoSync: RepositoryInfoSyncOrchestrator,
    workspaceArtifacts: WorkspaceArtifactsOrchestrator,  // consulted best-effort by POST .../import (regenerateForRepository())
    errorLogManager?: ErrorLogManager,
): void
// POST .../import's body is parsed by validateFieldsInput() into { fields?: RepositoryInfoImportField[]; files?: RepositoryFileImportSelection[] } (Milestone 2, WP-008)
// — both optional and independently allowed to be empty; an unknown files path or action disallowed for a diff's kind is
// rejected by applyImport() itself (a plain Error, special-cased to 400 by this route's handler) rather than by validateFieldsInput().

// repository-files.ts (Milestone 2, WP-008) — repository-scoped counterpart of registerProjectRoutes()'s custom-files routes
function registerRepositoryFileRoutes(
    router: Router,
    repoManager: RepositoryManager,  // kept for signature symmetry; every handler's 404 comes from `fileManager`/`infoSync` instead
    fileManager: RepositoryFileManager,
    infoSync: RepositoryInfoSyncOrchestrator,  // every mutation calls assertSyncEnabled() then runs inside runLocked()
    workspaceArtifacts: WorkspaceArtifactsOrchestrator,  // consulted best-effort on mutation (regenerateForRepository())
    errorLogManager?: ErrorLogManager,
): void

// config.ts — accepts a named-options bag
interface ConfigRoutesOptions {
    router: Router;
    appConfig: AppConfig;
    configPath?: string;        // optional — defaults to tool-root config.json
    pollingManager?: PollingManager;   // optional — when provided, PUT /api/config/polling restarts the loop
    errorLogManager?: ErrorLogManager; // optional — when provided, credential create/update/delete ops emit audit log entries
}
function registerConfigRoutes(options: ConfigRoutesOptions): void
```

---

## GUI Client (`gui/public/js/api.js`)

Vanilla JS HTTP client for the SPA frontend. All methods return Promises and throw an `Error` (with `message` taken from the `error` field in the JSON body, and an `err.status` property set to the HTTP status code) on non-2xx responses.

**Import:** `import { api } from './api.js';`

### `api.repositories`

Full CRUD plus credential methods for the repositories resource.

```js
api.repositories.list()                          // GET /api/repositories
api.repositories.get(id)                         // GET /api/repositories/:id
api.repositories.create(data)                    // POST /api/repositories
api.repositories.update(id, data)               // PUT  /api/repositories/:id
api.repositories.delete(id)                      // DELETE /api/repositories/:id
api.repositories.touchRefreshTimestamp(id)       // POST /api/repositories/:id/refresh-timestamp
api.repositories.credentialOptions(id)           // GET /api/repositories/:id/credential-options
api.repositories.credentialOptionsForUrl(url)    // GET /api/repositories/credential-options?url=
api.repositories.updateCredential(id, credentialId) // PUT /api/repositories/:id/credential
api.repositories.remotes(id)                     // GET  /api/repositories/:id/remotes
api.repositories.repoint(id, { target?, verify? }) // POST /api/repositories/:id/repoint
api.repositories.switchCredential(id, { credentialId, url }) // POST /api/repositories/:id/switch-credential
api.repositories.connectionTest(data)            // POST /api/repositories/connection-test
api.repositories.credentialSwitch.preview(data)  // POST /api/repositories/credential-switch/preview
```

Remote re-pointing and credential switching (repository ID is `encodeURIComponent`-encoded in the path):

```js
// List clones and their origin state.
// Returns: Promise<{ clones: Array<Object>, skippedStores: string[] }>
api.repositories.remotes(id)

// Re-point origin remotes to the registered URL. With options.target
// ({ kind: 'main' } or { kind: 'workspace', projectId, workspaceId }) only
// that clone is re-pointed and a single CloneRepointResult is returned;
// without it every clone is and { clones, skippedStores, probe? } is returned.
// `target`/`verify` are left out of the body when undefined.
api.repositories.repoint(id, { target, verify })

// Switch credential and URL together (registry + every clone).
api.repositories.switchCredential(id, { credentialId, url })

// Probe a remote: data is { url, credentialId? } or { repositoryId }.
api.repositories.connectionTest(data)

// Dry-run of a credential switch: data is { repositoryIds, credentialId, pathRewrite? }.
// Returns: Promise<{ rows: Array<Object> }>
api.repositories.credentialSwitch.preview(data)
```

Credential-matching and association detail:

```js
// Fetch credentials compatible with an arbitrary (not-yet-registered or
// in-edit) repository URL's hostname, without requiring an existing
// repository record. Transforms the server's { credentials, autoSelected }
// response into a flat array.
// url: string — the Git remote URL to match credentials against
// Returns: Promise<Array<{ credentialId: string, label: string, host: string, auto: boolean }>>
api.repositories.credentialOptionsForUrl(url)

// Associate (or disassociate) a credential with a repository.
// id: string — repository ID
// credentialId: string — the credential ID to associate, or '' to clear
//   (normalized to `null` before being sent — the server expects `null`,
//   not '', to clear the association)
// Returns: Promise<Object> — the updated repository
api.repositories.updateCredential(id, credentialId)
```

> **`updateCredential` caller contract:** `credentialId` must always be a `string`. Passing `undefined` causes `JSON.stringify` to silently strip the key from the request body, producing an empty `{}` payload instead of `{ credentialId: null }`. Always pass `''` when the intent is to clear the association.

### `api.repositories.infoSync`

Opt-in `.workspace/info.json` sync methods, mirroring the server routes documented in `rest-api.md` and `RepositoryInfoSyncOrchestrator` above. Every method takes the repository ID through `encodeURIComponent`.

```js
api.repositories.infoSync.status(id)                                  // GET  /api/repositories/:id/info-sync
api.repositories.infoSync.saveSettings(id, { enabled, discardPendingChanges? })  // PUT  /api/repositories/:id/info-sync
api.repositories.infoSync.refresh(id)                                 // POST /api/repositories/:id/info-sync/refresh
api.repositories.infoSync.recreateMainFolder(id, discardPendingChanges?)  // POST /api/repositories/:id/info-sync/recreate-main-folder
api.repositories.infoSync.importPreview(id)                           // GET  /api/repositories/:id/info-sync/import
api.repositories.infoSync.applyImport(id, selections)                 // POST /api/repositories/:id/info-sync/import
api.repositories.infoSync.commitPush(id, message?)                    // POST /api/repositories/:id/info-sync/commit-push
```

- `status()`, `saveSettings()`, `refresh()`, `recreateMainFolder()`, and `applyImport()` resolve to the `InfoSyncStatus` shape (`enabled`, `mainFolder`, `state`, `pendingChanges`, `lastSyncedAt?`, `defaultCommitMessage`, `health`) — a JSDoc `@typedef {InfoSyncStatus}` above the `repositories` namespace in `api.js` documents the full field set, mirroring `RepositoryInfoSyncStatus` in `src/orchestration/repository-info-sync.ts`.
- `recreateMainFolder(id, discardPendingChanges?)` and `commitPush(id, message?)` take a plain positional optional parameter (not an options object) and build the request body internally (`{}` when the optional argument is `undefined`), keeping the no-argument call terse.
- `importPreview()` resolves to `{ state, fields: Array<{ field, current, incoming }> }` instead of `InfoSyncStatus`.
- `applyImport(id, selections)` (Milestone 2) accepts either a bare `fields` array (the pre-Milestone-2 call shape) or a `{ fields, files }` selections object — `fields` is `Array<'Name'|'Description'>`, `files` is `Array<{ path: string, action: 'add'|'discard'|'keep'|'delete'|'overwrite' }>` for the incoming `files/` diff. Only the keys actually supplied in the input end up in the request body; passing neither sends `{}` ("keep everything"). `repository-info-import-modal.js` (below) now always calls the `{ fields, files }` shape — sending `files: []` when the preview had no file diffs — and, for a selection containing at least one `discard`, awaits a `showConfirm()` confirmation naming the affected paths before calling `applyImport()`.

### `api.repositories.files`

Repository-level custom-file endpoints (Milestone 2) — the repository-scoped counterpart of `api.projects.customFiles`, below. Every mutation requires info sync to be enabled for the repository (the server responds `409` otherwise, per WP-008's routes); request bodies are camelCase, responses use the stored PascalCase `RepositoryFile` shape. Every method takes the repository/file IDs through `encodeURIComponent`.

```js
api.repositories.files.list(id)                    // GET    /api/repositories/:id/files
api.repositories.files.create(id, data)             // POST   /api/repositories/:id/files
api.repositories.files.update(id, fileId, data)      // PUT    /api/repositories/:id/files/:fileId
api.repositories.files.remove(id, fileId)            // DELETE /api/repositories/:id/files/:fileId
```

- `create()`/`update()`'s `data` shape: `{ directory?: string, fileName: string, label: string, description?: string, content: string, listInAgents?: boolean, executable?: boolean }`.
- `create()` resolves to the created file (HTTP 201); `update()` resolves to the updated file; `remove()` resolves to `void`.
- `normaliseRepositoryFile()` (`utils/normalise.js`) converts the PascalCase/camelCase `RepositoryFile` response into the camelCase shape (`id`, `directory`, `fileName`, `label`, `description`, `content`, `executable`, `listInAgents`, `dateModified`) consumed by the GUI views, mirroring `normaliseCustomFile()`'s picked-keys/default/strict-boolean-coercion pattern plus the two `RepositoryFile`-only fields (`executable`, `dateModified`).

### `api.config.credentials`

Manages named git credentials. Each credential has a unique `id`, a human-readable `label`, a `host`, and a `kind` (`token` or `ssh`). A `token` credential also has a `token`; an `ssh` credential holds no secret and may carry an optional `sshUser` and `sshPort` (git uses the user's `~/.ssh` keys and ssh-agent). All tokens are **always returned masked** by the API (e.g. `****abc1`) — the plaintext token is never surfaced in any response. The server exposes the masked value as `token`; the client treats a missing `kind` (legacy entry) as `token`.

```js
// Public credential shape (JSDoc typedef in api.js):
// { id, label, host, kind?: 'token'|'ssh', token?: string (masked), sshUser?: string, sshPort?: number }

// List all configured credentials.
// Returns: Promise<Array<GitCredentialPublic>>
api.config.credentials.list()

// Add a new credential (no id in the request body). Send only the selected kind's fields.
// data: { kind: 'token', label, host, token } | { kind: 'ssh', label, host, sshUser?, sshPort? }
// Returns: Promise<Array<GitCredentialPublic>>
api.config.credentials.add(data)

// Update an existing credential by ID.
// id: string — the credential ID to update
// data: { kind?, label, host?, token?, sshUser?, sshPort? } — `kind` must match the existing
//   credential (a kind change is rejected); omit token to leave the existing token unchanged;
//   for ssh, null sshUser/sshPort clears the optional field
// Returns: Promise<Array<GitCredentialPublic>>
api.config.credentials.update(id, data)

// Remove a credential by ID.
// id: string — URL-encoded automatically by the client
// Returns: Promise<void>
api.config.credentials.remove(id)
```

> **Token masking:** The server applies `maskToken()` before every API response. The client never receives or stores a plaintext token. The Token field uses `<input type="password">` in the UI.

> **Partial update — token retention:** When `update()` is called without a `token` key in `data` (e.g. the user edited only the label), the server retains the existing stored token unchanged. This is the expected behaviour for label-only edits during inline editing in the credentials table.

### `api.config.polling`

Read and update the server-side git polling interval. Changes take effect immediately (the background `PollingManager` is restarted).

```js
// Return the current polling interval.
// Returns: Promise<{ gitPollingIntervalSeconds: number }>
api.config.polling.get()

// Update the polling interval.
// seconds: number — must be a finite integer >= 10
// Returns: Promise<{ gitPollingIntervalSeconds: number }>
api.config.polling.set(seconds)
```

**Validation:** `set()` rejects with HTTP 400 when `seconds` is non-numeric, fractional, infinite, NaN, or below 10. On success the new interval is persisted to `config.json` and the live polling loop is restarted immediately.

### `api.config.notesDisplay`

Read and update the notes view display settings. Changes are persisted to `config.json` and take effect immediately.

```js
// Return the current notes display settings.
// Returns: Promise<NotesDisplayConfig>  // { notesCardHeight: number, notesColumns: number }
api.config.notesDisplay.get()

// Update the notes display settings (partial update — all fields optional).
// data: { notesCardHeight?: number, notesColumns?: number }
// Returns: Promise<NotesDisplayConfig>  // full settings after applying changes
api.config.notesDisplay.set(data)
```

**`NotesDisplayConfig` shape:**

| Field | Type | Range | Default | Description |
|---|---|---|---|---|
| `notesCardHeight` | `number` | `[120, 800]` | `220` | Height of each note card in pixels. |
| `notesColumns` | `number` | `[1, 6]` | `2` | Number of columns in the notes view grid. |

**Validation:** `set()` rejects with HTTP 400 when a provided field is non-numeric, non-integer, or outside its allowed range. Omitting a field leaves its current value unchanged. An empty body `{}` is valid and returns the current settings unchanged.

### `api.projects`

```js
api.projects.list()                      // GET /api/projects
api.projects.get(id)                     // GET /api/projects/:id
api.projects.create(data)               // POST /api/projects
api.projects.update(id, data)           // PUT  /api/projects/:id
api.projects.rename(id, newId)          // PUT  /api/projects/:id/rename
api.projects.delete(id)                 // DELETE /api/projects/:id
api.projects.addRepository(pid, rid)    // POST /api/projects/:id/repositories
api.projects.removeRepository(pid, rid) // DELETE /api/projects/:id/repositories/:repoId
```

### `api.workspaces`

```js
api.workspaces.list(pid)                     // GET /api/projects/:id/workspaces
api.workspaces.get(pid, wid)                 // GET /api/projects/:id/workspaces/:wid
api.workspaces.create(pid, data)             // POST /api/projects/:id/workspaces
api.workspaces.update(pid, wid, data)        // PUT  /api/projects/:id/workspaces/:wid
api.workspaces.rename(pid, wid, newId)       // PUT  /api/projects/:id/workspaces/:wid/rename
api.workspaces.delete(pid, wid)              // DELETE /api/projects/:id/workspaces/:wid
api.workspaces.setup(pid, wid)               // POST /api/projects/:id/workspaces/:wid/setup
api.workspaces.health(pid, wid)              // GET /api/projects/:id/workspaces/:wid/health
api.workspaces.regenerateFile(pid, wid)      // POST /api/projects/:id/workspaces/:wid/regenerate-workspace-file
api.workspaces.launch.vscode(pid, wid)       // POST /api/projects/:id/workspaces/:wid/launch/vscode
api.workspaces.launch.githubDesktop(pid, wid, rid)  // POST /api/projects/:id/workspaces/:wid/launch/github-desktop/:rid
api.workspaces.launch.terminal(pid, wid)     // POST /api/projects/:id/workspaces/:wid/launch/terminal
```

### `api.branches`

```js
api.branches.list(pid, wid)            // GET /api/projects/:id/workspaces/:wid/branches
api.branches.switch(pid, wid, assignments) // POST /api/projects/:id/workspaces/:wid/branches/switch
```

### `api.status`

```js
api.status.get(pid, wid)      // GET /api/projects/:id/workspaces/:wid/status
api.status.refresh(pid, wid)  // POST /api/projects/:id/workspaces/:wid/status/refresh
```

### `api.config.webserverUrl`

```js
api.config.webserverUrl.get()       // GET /api/config/webserver-url
api.config.webserverUrl.set(url)    // PUT /api/config/webserver-url
```

### `api.errorLog`

```js
api.errorLog.list(params?)  // GET /api/error-log[?...]
api.errorLog.get(id)        // GET /api/error-log/:id
api.errorLog.clear()        // DELETE /api/error-log
api.errorLog.sources()      // GET /api/error-log/sources
api.errorLog.count()        // GET /api/error-log?limit=0 (returns { entries: [], total: N })
```

### `api.notes`

```js
api.notes.list()   // GET /api/notes — returns all workspace notes grouped by project
```

### `api.version`

```js
api.version.get()  // GET /api/version — returns { appVersion: string, guiVersion: string }
```

---

## GUI Components (`gui/public/js/components/`)

### `createModalShell` (`components/modal-shell.js`)

Shared overlay/modal DOM construction, ARIA wiring, Escape/backdrop-cancel handling, Tab/Shift+Tab focus trap, focus restoration, and busy-gating primitive used by every modal dialog (`confirm-dialog.js`; future modal consumers build on it too).

```js
import { createModalShell } from './components/modal-shell.js';

// options: {
//   titleText: string,             — text shown in the modal's title heading
//   ariaLabelledbyId: string,      — id applied to the title heading and referenced by aria-labelledby
//   ariaDescribedbyId?: string,    — id referenced by aria-describedby, when the caller has a description element
//   className?: string,           — additional class applied to the .modal element alongside the base 'modal' class
//   onCancel: () => void,         — invoked on Escape or backdrop click (while not busy)
// }
// Returns: {
//   overlay: HTMLDivElement,             — the .modal-overlay element (not yet attached to the DOM)
//   modal: HTMLDivElement,               — the .modal element, already appended to overlay; callers append their own body/actions content here
//   mount: (initialFocusEl?: HTMLElement) => void,  — attaches overlay to document.body, wires listeners, and moves focus
//   close: () => void,                   — detaches overlay, removes listeners, and restores focus to the pre-open element
//   setBusy: (busy: boolean) => void,    — toggles whether Escape/backdrop-cancel are currently no-ops
// }
const shell = createModalShell({ titleText, ariaLabelledbyId, ariaDescribedbyId, className, onCancel });
shell.modal.appendChild(bodyEl);
shell.mount(initialFocusEl);
// … later, on submit or successful confirm:
shell.close();
```

> **Caller responsibility:** the shell has no knowledge of which buttons a caller built — callers remain responsible for disabling their own Confirm/Cancel/Submit buttons in response to `setBusy()`.

> **Tab trap re-queries focusables:** the trap recomputes the focusable set on every Tab/Shift+Tab keydown, so content replaced after `mount()` (e.g. a multi-stage dialog) is wrapped correctly between its new first and last focusables. `aria-disabled` buttons stay in the cycle (only the real `disabled` attribute removes an element), and Escape is ignored while busy. Pinned by `modal-shell.test.mjs`; no API change.

### `showRepositoryModal` (`components/repository-modal.js`)

Create/edit modal for a repository. A single implementation serves both flows since they share all five fields (URL, Name, ID, Description, Credential), differing only in pre-fill values and which fields are disabled. Built on `createModalShell` with `className: 'modal--form'`.

```js
import { showRepositoryModal } from './components/repository-modal.js';

// config: {
//   mode: 'create'|'edit',
//   repo?: { id, name, url, description?, credentialId? },  — required (and only used) in 'edit' mode
// }
// Returns: Promise<Repository>  — normalised, saved repository;
//   rejects with Error('User cancelled') on Cancel/Escape/backdrop-click.
const repo = await showRepositoryModal({ mode: 'create' });
const repo = await showRepositoryModal({ mode: 'edit', repo: existingRepo });
```

- URL is required and editable in both modes; Name is optional and editable in both modes.
- ID is editable in create mode; disabled and excluded from the edit-mode `update()` payload.
- Description is an optional textarea field, editable in both modes, pre-filled from `repo.description || ''` in edit mode. The create payload omits it when blank; the update payload always includes it (even `''`) so clearing persists.
- Credential is a `<select>` repopulated after every `api.repositories.credentialOptionsForUrl()` fetch, selecting: the stored credential ID when still present among the options, else the single option flagged `auto: true` when exactly one exists, else `''` (None).
- Edit mode fetches credential options once on mount (keyed by `repo.url`); create mode skips the initial fetch. Both modes debounce (~400ms) a re-fetch on URL-field `input` events.
- Submit: create mode calls `create()` then `updateCredential()` when a credential is selected; edit mode calls `update(repo.id, { name, url })` then `updateCredential()` only when the selection differs from `repo.credentialId ?? ''`. A rejected `updateCredential()` still resolves the Promise with the pre-credential-update repository (with an error toast); a rejected primary call re-enables all controls, shows a toast, and keeps the modal open.

### `buildHealthAlert` (`components/health-alert.js`)

Shared health-alert renderer, extracted from `workspace-detail.js`'s formerly-private `buildHealthAlertSection()` so a second health-reporting view (the repository info-sync section) can reuse the same markup and fix-action dispatch. See `gui-frontend.md`'s **Health Alert Component** section for the full behaviour contract (markup/classes, the `actions` registry, the `'none'`/unrecognised-`fixAction` fallback).

```js
import { buildHealthAlert } from './components/health-alert.js';

// report: HealthReport { healthy, issues: Array<{ type, severity, message, fixAction, repositoryId? }> }
// options: {
//   title: string,
//   actions: Record<string, { label: string, loadingLabel?: string, onClick(issue): void|Promise<void> }>,
// }
// Returns: HTMLElement | null — null when report.healthy is true (nothing to render)
const healthEl = buildHealthAlert(status.health, { title: 'Workspace info sync issues', actions: { ... } });
```

### `showRepositoryInfoImportModal` (`components/repository-info-import-modal.js`)

Per-field diff/choice modal for the `incoming`/`conflict` info-sync states. Built on `createModalShell` with `className: 'modal--form'`. See `gui-frontend.md`'s **Repository Info Import Modal Component** section for the full field-row/focus/default-choice contract.

```js
import { showRepositoryInfoImportModal } from './components/repository-info-import-modal.js';

// config: { repoId: string, repoName?: string, preview: { state: 'incoming'|'conflict', fields: RepositoryInfoFieldDiff[] } }
// Returns: Promise<{ applied: boolean }> — never rejects
const { applied } = await showRepositoryInfoImportModal({ repoId, repoName, preview });
```

- Only `Name`/`Description` rows are rendered (filters defensively even though `diffRepositoryInfo()` already excludes `Url` upstream); each row is a `<fieldset>`/`<legend>` with Keep/Import radios, defaulting to Import for `incoming` and Keep for `conflict`.
- `Apply` calls `api.repositories.infoSync.applyImport(repoId, selectedFields)` itself (selecting no fields is valid — "keep all"); a rejection is shown inline in a `role="alert"` paragraph without closing the modal.

### `showInfoCommitDialog` (`components/info-commit-dialog.js`)

Commit & Push confirmation dialog that performs the commit itself. Built on `createModalShell` with `className: 'modal--form'`. See `gui-frontend.md`'s **Info Commit Dialog Component** section for the full validation/focus contract.

```js
import { showInfoCommitDialog } from './components/info-commit-dialog.js';

// config: { repoId: string, pendingFiles?: string[], defaultMessage?: string }
// Returns: Promise<{ message: string, result: CommitPushResult }|null> — the trimmed,
//   committed message plus the CommitPushResult from commitPush() (`{ committed, pushed,
//   commitSha?, filterFallback? }`) on success; null on Cancel/Escape/backdrop-click. Never rejects.
const outcome = await showInfoCommitDialog({ repoId, pendingFiles: status.pendingChanges, defaultMessage: status.defaultCommitMessage });
```

- The message textarea enforces a trimmed length of 1–`MAX_INFO_COMMIT_MESSAGE_LENGTH` (500, duplicated client-side — see the commit constants note above) with a live character counter and `aria-invalid`/`aria-describedby` wiring; the Commit button stays disabled while invalid.
- `Commit & Push` calls `api.repositories.infoSync.commitPush(repoId, trimmedMessage)` itself; a 409/502 rejection is shown inline in a `role="alert"` paragraph without closing the modal (so the caller's own inline alert is never used for Commit & Push errors — see the section builder, below).
- **Caller (Milestone 2):** `repository-info-sync-section.js`'s `doCommitPush()` reads `outcome.result.commitSha`/`outcome.result.filterFallback` to build its toast — see `rest-api.md`'s `commitPush()` entry and `data-flows.md` §16 for the exact wording — and treats a `null` outcome (cancel) as a no-op, same as Milestone 1.

---

## GUI Views (`gui/public/js/views/`)

View functions follow the router contract: `async function render*(container, params)`. Each function populates `container` with DOM elements and may return a cleanup function. All view functions are registered in `gui/public/js/app.js`.

| Export | Module | Signature | Description |
|---|---|---|---|
| `renderNotesCollected` | `views/notes-collected.js` | `async (container: Element, _params: {}) => void` | Renders the two-panel Notes Collected view. Left sidebar lists all workspaces grouped by collapsible project groups (uses `api.notes.list()` + `normaliseNotesResponse()`); workspaces with notes carry `.has-notes`. Right panel shows editable note cards — one per workspace with a non-empty note on initial load. Clicking a sidebar item for an existing card scrolls to it; clicking one without a card creates a new empty card and focuses the textarea. Each card auto-saves after 1000 ms of inactivity via `api.workspaces.update()`; saving empty text removes the card and clears the sidebar indicator. Route: `#/notes`. |

### `buildRepositoryInfoSyncSection` (`views/repository-info-sync-section.js`)

Section builder (not a routed view) mounted inside `repository-detail.js` directly after the Credential section. See `gui-frontend.md`'s **Repository Info Sync Section** for the full rendered-order, button-matrix, focus-management and accessibility contract.

```js
import { buildRepositoryInfoSyncSection } from './views/repository-info-sync-section.js';

// repo: { id: string, name?: string } — a normalised repository (normaliseRepo())
// options: {
//   onRepositoryChanged?: (updatedRepo) => void,   // called only after a successful import
//   onConfigureCredential?: () => void,            // wired by the caller to focus the Credential section
// }
// Returns: { element: HTMLElement, cleanup: () => void }
const { element, cleanup } = buildRepositoryInfoSyncSection(repo, { onRepositoryChanged, onConfigureCredential });
```

---

## GUI Utilities (`gui/public/js/utils/`)

### `utils/constants.js`

| Export | Type | Value | Description |
|---|---|---|---|
| `STABLE_WS_ID` | `string` | `'STABLE'` | The workspace ID that is always treated as the stable reference workspace. Enforced at the storage layer. Import from here — do not hardcode `'STABLE'` in views or components. |
| `APP_NAME_SHORT` | `string` | `'Paralizer'` | Short application name used in browser tab titles. Import from here — do not hardcode the string in views. |

### `utils/dom.js`

| Export | Signature | Description |
|---|---|---|
| `clearElement` | `(el: Element) => void` | Removes all child nodes from a DOM element via a `removeChild` loop. Preferred over `el.innerHTML = ''` — avoids invoking the HTML parser and is safe when children hold event listeners. |

### `utils/normalise.js`

| Export | Signature | Description |
|---|---|---|
| `normaliseRepo` | `(raw) => { id, name, url, description, credentialId, LastRefreshedAt, infoSync }` | Maps PascalCase/camelCase backend keys to a consistent camelCase shape. `infoSync` maps `raw.InfoSync` to `{ enabled, lastSyncedAt }` only — `InfoSync.LastWrittenHash` (a machine-local sync-detection detail) is never exposed, and `infoSync` is left `undefined` when the backend omits `InfoSync` (sync never configured for that repository). |
| `normaliseProject` | `(raw) => { id, name, description, repositories, storeId, repositoryRoles, customFiles }` | Normalises project objects. `storeId` defaults to `''`; `repositoryRoles` is a copy (`{}` when absent or not a plain object); `customFiles` is `[]` when absent. |
| `normaliseWorkspace` | `(raw) => { id, description, initialized, folderPath, notes }` | Normalises workspace objects. `notes` maps `raw.Notes ?? raw.notes ?? ''`. |
| `normaliseNotesResponse` | `(response) => { projects: Array<{ projectId, projectName, workspaces: Array<{ workspaceId, notes }> }> }` | Transforms the PascalCase `GET /api/notes` response into a camelCase structure grouped by project. |
