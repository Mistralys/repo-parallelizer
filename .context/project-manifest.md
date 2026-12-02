# Project - Manifest Documentation
_SOURCE: Agent project manifest — tech stack, API surface, constraints, data flows, REST API, GUI frontend_
# Agent project manifest — tech stack, API surface, constraints, data flows, REST API, GUI frontend
```
// Structure of documents
└── docs/
    └── agents/
        └── project-manifest/
            └── README.md
            └── api-surface.md
            └── constraints.md
            └── curation-log.md
            └── data-flows.md
            └── gui-frontend.md
            └── rest-api.md
            └── tech-stack.md

```
###  Path: `/docs/agents/project-manifest/README.md`

```md
# Project Manifest — repo-parallelizer

> **Source of Truth** for AI agent sessions. Describes the codebase structure, public API surface, data flows, and conventions without reproducing implementation logic.

| Section | File | Description |
|---|---|---|
| Tech Stack & Patterns | [tech-stack.md](tech-stack.md) | Runtime, language, frameworks, architectural patterns, build tools. |
| File Tree | [project-folder-structure.md](../../.context/project-folder-structure.md) | Directory structure (CTX-generated via `ctx generate`). |
| Public API Surface | [api-surface.md](api-surface.md) | Exported types, classes, and function signatures — no implementations. |
| Key Data Flows | [data-flows.md](data-flows.md) | Main interaction paths through the system. |
| Constraints & Conventions | [constraints.md](constraints.md) | Established rules, conventions, and non-obvious gotchas. |
| REST API | [rest-api.md](rest-api.md) | HTTP endpoints served by the built-in server. |
| GUI Frontend | [gui-frontend.md](gui-frontend.md) | SPA architecture, views, components, and routing. |
| Curation Log | [curation-log.md](curation-log.md) | Standing decisions and verification history. |

```
###  Path: `/docs/agents/project-manifest/api-surface.md`

```md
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

---

## Configuration (`src/config/`)

### Types (`config.types.ts`)

```typescript
/** A single named Git credential entry used to authenticate against a remote host. */
interface GitCredentialEntry {
    id: string;     // unique identifier; referenced by Repository.CredentialId
    label: string;  // human-readable display name shown in the UI
    host: string;   // hostname this credential applies to (e.g. "github.com")
    token: string;  // Personal Access Token, password, or other credential string
}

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
}

interface PathStatusEntry {
    code: string;  // two-char XY status code from `git status --porcelain` (e.g. "M ", "??")
    path: string;  // path relative to the repository root
}

interface RunGitOptions {
    timeoutMs?: number;
    maxBufferBytes?: number;
}
```

> **`CloneOptions.filter`/`noCheckout`:** a server that does not support partial clone (`uploadpack.allowFilter` unset) rejects a `filter`-bearing clone with a message containing `FILTER_UNSUPPORTED_WARNING` (exported from `git-clone.ts`). `noCheckout` is intended to be paired with `setSparseCheckout()` (below) so only the desired paths are ever written to disk.

### CLI (`git-cli.ts`)

```typescript
function runGit(args: string[], cwd?: string, options?: RunGitOptions): Promise<GitResult>
function runGitOrThrow(args: string[], cwd?: string): Promise<string>
```

> **`runGitOrThrow()` credential stripping:** applies `stripEmbeddedCredentials()` (from `git-credentials.ts`) to `stderr` before interpolating it into the thrown `Error` message, so a credential-embedded URL that git echoes back in a failure message (e.g. `fatal: repository https://ghp_token@host/... not found`) is never exposed to a caller that surfaces the thrown message in logs or an API response.

### Credentials (`git-credentials.ts`)

```typescript
function extractHost(url: string): string | null
function hostsEqual(a: string, b: string): boolean
function resolveCredential(url: string, credentials: GitCredentialEntry[], credentialId?: string): GitCredentialEntry | null
function injectCredentialToken(url: string, token: string): string
function hasEmbeddedCredentials(url: string): boolean
function stripEmbeddedCredentials(input: string): string
```

> **Note:** The legacy `injectCredentials()` function was removed. All call sites use the `resolveCredential()` + `injectCredentialToken()` pipeline.

**Credential resolution pipeline** — the standard call sequence for authenticated git operations:

```ts
const entry = resolveCredential(repoUrl, config.gitCredentials, repo.credentialId);
const authenticatedUrl = entry ? injectCredentialToken(repoUrl, entry.token) : repoUrl;
```

`resolveCredential` applies two strategies in order:
1. **Explicit ID** (`credentialId` provided) — returns the entry whose `id` matches, or `null` for a stale reference.
2. **Auto-selection** (`credentialId` omitted) — filters by URL hostname; returns the single match, or `null` for zero or multiple matches (ambiguous).

> **SECURITY — `resolveCredential` with explicit `credentialId`:** When a `credentialId` is supplied, no host cross-validation is performed. The caller is responsible for ensuring the URL's host is consistent with the credential's configured `host` before using the resolved token (enforce this in orchestrators, not in the utility itself).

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
function fetchBranch(repoPath: string, branch: string, options?: { filter?: 'blob:none'; timeoutMs?: number }): Promise<GitResult>
function pushHead(repoPath: string, branch: string, timeoutMs?: number): Promise<GitResult>
function mergeFastForward(repoPath: string, branch: string): Promise<GitResult>
function countAheadBehind(repoPath: string, branch: string): Promise<{ ahead: number; behind: number }>
function changedPathsBetween(repoPath: string, fromRef: string, toRef: string): Promise<string[]>
function remoteUrlsMatch(a: string, b: string): boolean
```

> **Safe-refname validation:** every `branch`/`fromRef`/`toRef` argument above is validated against a shared pattern (`^[A-Za-z0-9._/-]+$`, rejecting a leading `-` and any `..` segment) before being interpolated into a refspec or passed as a positional ref argument. An invalid value resolves immediately (`GitResult` with `exitCode: 128`, or `{ ahead: 0, behind: 0 }` / `[]` for the non-`GitResult` functions) without invoking git.
>
> **`fetchBranch()`/`pushHead()`:** operate on one explicit branch via a literal refspec (`+refs/heads/<branch>:refs/remotes/origin/<branch>` for fetch, `HEAD:refs/heads/<branch>` for push) rather than git's default "whatever is configured" behavior used by `fetchRemote()` in `git-branch.ts`.
>
> **`setRemoteUrl()` — SECURITY:** when `url` embeds a credential token, that token is written to `.git/config` on disk for as long as the URL remains configured. A caller that temporarily points `origin` at an authenticated URL (to pair with `fetchBranch()`/`pushHead()`) must restore the plain URL via a second `setRemoteUrl()` call immediately afterward.
>
> **`remoteUrlsMatch()`:** normalises both URLs before comparing — strips embedded credentials, lowercases the hostname, and drops a trailing `/` and/or `.git` suffix. Handles both WHATWG-parseable URLs and SCP-style SSH URLs (`git@host:org/repo.git`).

### Branch (`git-branch.ts`)

```typescript
function listBranches(repoPath: string): Promise<BranchInfo[]>
function getCurrentBranch(repoPath: string): Promise<string | null>
function getDefaultBranch(repoPath: string): Promise<string>
function createBranch(repoPath: string, branchName: string): Promise<GitResult>
function switchBranch(repoPath: string, branchName: string): Promise<GitResult>
function branchExists(repoPath: string, branchName: string, remote?: string): Promise<boolean>
function fetchRemote(repoPath: string, remote?: string, timeoutMs?: number): Promise<GitResult>
```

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
    DateModified: string;
}
type CustomFileInput = Omit<CustomFile, 'Id' | 'DateModified'>;

validateCustomFileInput(input: CustomFileInput, repositoryIds: readonly string[], others: readonly CustomFile[]): CustomFileInput  // throws Error with a user-presentable message
normaliseDirectory(raw: string): string          // re-exported from file-definition.ts
customFileRelativePath(file: Pick<CustomFile, 'Directory' | 'FileName'>): string
isExecutableFile(fileName: string, content: string): boolean   // re-exported from file-definition.ts; .sh/.bash/.zsh/.ksh/.command or '#!' shebang
applyLineEndingPolicy(fileName: string, content: string): string // re-exported from file-definition.ts; .bat/.cmd → CRLF; executable shell files → LF; others as typed
const RESERVED_ROOT_FILE_NAMES: readonly string[]               // README.md, AGENTS.md, CLAUDE.md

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

### Remote Auth (`remote-auth.ts`)

Shared credential resolve/inject/explain helper, extracted from the duplicated inline block formerly in `WorkspaceOrchestrator.createWorkspace()` and `RepositoryOrchestrator.addRepositoryToProject()`, so both orchestrators (and future managed-clone git operations) resolve a repository's git-ready remote URL through one place.

```typescript
type RemoteAuthResolution =
    | { ok: true; url: string; credential: GitCredentialEntry | null }
    | { ok: false; host: string; message: string };

function resolveRemoteAuth(repo: Repository, credentials: GitCredentialEntry[]): RemoteAuthResolution
```

> **SECURITY — `url` must not be persisted:** the success variant's `url` may carry an embedded credential token (via `injectCredentialToken()`). It must be consumed immediately by the single git call it was resolved for (`git clone`, `git remote set-url`, etc.) and never stored on disk, logged, or returned across an API/HTTP boundary. See the `RemoteAuthResolution` JSDoc in `remote-auth.ts` for the full contract.

> **Consumers:** `WorkspaceOrchestrator.createWorkspace()` and `RepositoryOrchestrator.addRepositoryToProject()` (both below) call `resolveRemoteAuth()` instead of inlining `resolveCredential()`/`extractHost()`/`injectCredentialToken()`; behavior, error message text, and error-log entries are unchanged from the former inline block.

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
    writeMarker(marker: StoreMarker): void      // the only store.json writer; atomic; StoreReadOnlyError on overlap
    getMarker(): StoreMarker | undefined        // parsed store.json; undefined when missing/unreadable/unsupported
    computeContentFingerprint(): string | undefined   // sha256 over per-project fingerprints in ID order; machine-local state never contributes; undefined when unreadable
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
interface StorePreview { path: string; marker: { id: string; name: string; description?: string }; status: StoreStatusCode; problems: StoreProblem[]; projects: StorePreviewProject[]; conflicts: StoreConflictEntry[]; idRegistered: boolean; hasLocalState: boolean }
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
interface StoreRegenerateProjectResult { projectId: string; refreshed: string[]; failed: { workspaceId: string; error: string }[] }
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
interface CustomFilesResult { written: string[]; skipped: string[] }   // workspace-relative paths

writeCustomFiles(projectsFolder: string, projectId: string, workspaceId: string, files: readonly CustomFile[], repositoryIds: readonly string[]): CustomFilesResult
removeCustomFileCopy(projectsFolder: string, projectId: string, workspaceId: string, file: CustomFile): boolean
```

- **No-op when the workspace folder does not exist** (no `mkdir` of the root), like the index files.
- **Overwrites unconditionally** — local edits to a copy are lost on the next sync; the project definition is the single source of truth.
- Skips (never throws) targets that fail lexical containment, the realpath symlink-escape check (re-run after `mkdir -p` of the sub-folder), the directory-shape check, that sit in a repository folder, or that equal a reserved root index file.
- POSIX: `chmod 755` for executable files, `644` otherwise; skipped on win32.
- `removeCustomFileCopy()` deletes only a regular file/symlink at the guarded path, then prunes directories left empty (never the workspace root).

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

    regenerateWorkspace(projectId: string, workspaceId: string, overrides?: RegenerateWorkspaceOverrides): void
    regenerateProject(projectId: string): void
    refreshProjectIndexes(projectId: string): ProjectIndexRefreshResult  // index-only, per-workspace isolated
    regenerateForRepository(repositoryId: string): void
    removeWorkspace(projectId: string, workspaceId: string): void
    removeCustomFileCopies(projectId: string, file: CustomFile): void  // deletes a custom file's copies from every workspace (pass the PREVIOUS definition when moving/renaming)
}
```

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

Non-interactive `paralizer custom-files <list|show|add|update|delete|help>` command group. Dependency-injected for tests; mirrors the REST handlers (validate via `ProjectManager`, purge previous copies on move/rename/delete, then `regenerateProject()`).

```typescript
const EXIT_OK = 0; const EXIT_ERROR = 1; const EXIT_SYNC_FAILED = 2;   // 2 = saved, workspace sync failed
interface CustomFilesCliDeps {
    projectManager: Pick<ProjectManager, 'listCustomFiles' | 'addCustomFile' | 'updateCustomFile' | 'removeCustomFile'>;
    artifacts: Pick<WorkspaceArtifactsOrchestrator, 'regenerateProject' | 'removeCustomFileCopies'>;
    readStdin: () => Promise<string>; out: (text: string) => void; err: (text: string) => void;   // raw writers: runCustomFilesCommand wraps them once with terminalSafeWriters()
    stdoutIsTerminal: boolean;   // required; default factory sets process.stdout.isTTY === true; only false makes `show` content byte-exact
}
const CUSTOM_FILES_HELP: string                                            // shown by `paralizer help` / `custom-files help`
runCustomFilesCommand(args: string[], deps: CustomFilesCliDeps): Promise<number>   // args after "custom-files"; returns exit code, never throws for user errors
createDefaultCustomFilesDeps(): CustomFilesCliDeps                          // loads config.json; throws if missing
```

> **`createDefaultCustomFilesDeps()` also wires `RepositoryInfoSyncOrchestrator`:** it constructs one (config + `RepositoryManager` + the same `RepositoryFileManager` the CLI uses, no `errorLogManager` — the CLI has none) and passes it as the 4th constructor argument to `WorkspaceArtifactsOrchestrator`, so `paralizer custom-files add/update/delete`'s `regenerateProject()` call also syncs each affected repository's `.workspace/info.json` and `.workspace/files/` via the same `safeSync()` choke-point described above.

- `<file>` references resolve by exact ID, then workspace-relative path (case-insensitive, `\` accepted), then unique ID prefix (>= 4 chars).
- Content sources for `add`/`update`: `--content-file <path>` (`-` = stdin), `--stdin`, `--content <text>` (mutually exclusive). `update` changes only the given fields.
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
    projectManager: ProjectManager; errorLogManager: ErrorLogManager; repositoryInfoSync: RepositoryInfoSyncOrchestrator; artifacts: WorkspaceArtifactsOrchestrator }
interface StoreServices extends CoreServices { storeOrchestrator: StoreOrchestrator; materializeOrchestrator: StoreMaterializeOrchestrator }
createCoreServices(): CoreServices     // loads config once, builds StoreRegistry with configPath = getConfigPath(); used by every CLI group; throws if config cannot be loaded; no orchestrators for stores
createStoreServices(): StoreServices   // createCoreServices() plus both store orchestrators (storage and regenerate only)
```

> **Gates:** `connect` and `review` require `--trust` (otherwise the warning and preview are printed, exit `1`; the orchestrator enforces the trust gate itself); `disconnect` requires `--yes` (otherwise it prints the vanished projects and the left-untouched notice, exit `1`; with `--yes` only the registration is removed). `materialize` previews by default; `--apply` applies, with repeatable `--alias <store-repo-id>=<local-id>` and `--accept-suggested`; an invalid alias exits `1`. `edit --description ""` clears the description. `list`/`show` print Id, Name (not unique) and Description and never write; `list` and `materialize` accept `--json`.
>
> **Exit codes:** `0` ok, `1` usage error or refused/unknown input, `2` a sync/regeneration step failed.
>
> **Shared wiring:** `createDefaultStorageDeps()` and `createDefaultRegenerateDeps()` both use `createStoreServices()`; `createDefaultCustomFilesDeps()`, `createDefaultDirectivesDeps()`, `createDefaultRepoFilesDeps()` and `createDefaultRepoRolesDeps()` take their collaborators from `createCoreServices()` (same return shapes, no store orchestrators built). Store registrations from every CLI group are therefore read from and written to `getConfigPath()` (honours `PARALIZER_CONFIG_PATH`).

## Regenerate CLI (`src/cli/regenerate.ts`)

Non-interactive `paralizer regenerate [<project-id>] [--workspace <ID>] | --store <store-id>` command. Re-renders the generated workspace artefacts for every workspace, one project's workspaces, or a single workspace, without writing any stored project data — so existing workspaces pick up new generated text after an upgrade. Dependency-injected for tests, like the custom-files CLI.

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

### Documentation Generator (`docs.ts`)

```typescript
function generateDocs(): Promise<void>
```

Runs `ctx generate` from the tool root to produce the `.context/` documentation bundle.

**Behaviour:**
1. Calls `isCtxAvailable()` (private) — uses `spawnSync('ctx', ['--version'], { stdio: 'ignore' })` to check PATH. Returns `true` when no spawn error occurs **and** the exit status is non-null.
2. If `ctx` is found — spawns `ctx generate` from `getToolRoot()` with `stdio: ['ignore', 'inherit', 'inherit']` so the user sees real-time output. Resolves with a success or failure message based on the process exit code.
3. If `ctx` is not found — prints an error and installation instructions (`https://github.com/context-hub/generator`) via `printError` / `printInfo`, then returns.

**Error handling:**
- Spawn errors (e.g. permission denied after the PATH check) are caught and reported via `printError`.
- Non-zero exit codes print the code alongside the failure message.
- `exit code ?? 1` is used as a defensive fallback for SIGKILL terminations.

---

### Interactive CLI Menu (`menu.ts`)

```typescript
function showMenu(): Promise<void>
```

Runs the interactive five-option CLI menu in a `while(true)` loop until the user quits or launches the GUI.

**Menu layout:**

```
repo-parallelizer vX.Y.Z

  [S] Setup — Run the setup wizard
  [C] Check install — Update dependencies and rebuild if stale
  [G] Launch GUI — Start server and open browser
  [D] Generate Docs — Run CTX Generator
  [Q] Quit
```

**Key dispatch table:**

| Key | Action | Loop behaviour |
|-----|--------|----------------|
| `s` | `await runSetup()` + `await pressAnyKeyToContinue()` | `break` → loops back to menu |
| `c` | `await checkAndRepairInstall()` + `await pressAnyKeyToContinue()` | `break` → loops back to menu (a rebuild re-execs the process) |
| `g` | `await launchGui()` | Does **not** return to menu — server keeps process alive |
| `d` | `await generateDocs()` + `await pressAnyKeyToContinue()` | `break` → loops back to menu |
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
    errorLogManager?: ErrorLogManager,  // optional — when provided, credential assign/clear ops and artefact-regeneration warnings emit audit/log entries
): void

// projects.ts
function registerProjectRoutes(
    router: Router,
    projectManager: ProjectManager,
    workspaceArtifacts: WorkspaceArtifactsOrchestrator,
    repositoryOrchestrator: RepositoryOrchestrator,  // consulted by DELETE /:id/repositories/:repoId (removeRepositoryFromProject()), which also deletes clone folders from every workspace and emits the unlink-repository audit entry
    errorLogManager: ErrorLogManager,
    storeOrchestrator: StoreOrchestrator,  // PUT /:id/store calls moveProject() (writes the move-project audit entry)
): void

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

Manages named git credentials. Each credential has a unique `id`, a human-readable `label`, a `host`, and a `token`. All tokens are **always returned masked** by the API (e.g. `****abc1`) — the plaintext token is never surfaced in any response.

```js
// List all configured credentials.
// Returns: Promise<Array<{ id: string, label: string, host: string, maskedToken: string }>>
api.config.credentials.list()

// Add a new credential (no id in the request body).
// data: { label: string, host: string, token: string }
// Returns: Promise<Array<{ id: string, label: string, host: string, maskedToken: string }>>
api.config.credentials.add(data)

// Update an existing credential by ID.
// id: string — the credential ID to update
// data: { label?: string, token?: string } — omit token to leave the existing token unchanged
// Returns: Promise<Array<{ id: string, label: string, host: string, maskedToken: string }>>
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

```
###  Path: `/docs/agents/project-manifest/constraints.md`

```md
# Constraints & Conventions

## TypeScript Import Extensions

All relative imports **must** include the `.js` extension:

```typescript
// Correct
import { MyClass } from './my-module.js';

// Wrong — compile error + runtime failure
import { MyClass } from './my-module';
```

This is a strict requirement of the `Node16` module resolution setting. TypeScript maps `.js` → `.ts` at compile time and emits `.js` unchanged for Node.js at runtime.

## Git Subprocess Security

- All Git commands use `shell: false` — no shell expansion, globbing, or metacharacter processing.
- Arguments are passed as a typed `string[]` directly to `spawn()`.
- Error messages use only `args[0]` (the subcommand name), never the full args array, to avoid leaking credential-bearing URLs.
- `RepositoryManager.add()` redacts embedded credentials from URLs before interpolating into error messages.
- `runGit()` always sets `GIT_TERMINAL_PROMPT=0` and `GIT_ASKPASS=echo` on every spawned subprocess. This prevents interactive credential prompts and credential-helper (osxkeychain, libsecret) blocking on unauthenticated requests. Do not remove either env var.
- **Standing rule — credential stripping in git error output:** When credential injection is wired into future WPs (i.e., `injectCredentialToken()` is used to append tokens to URLs before passing to `runGit()`/`runGitOrThrow()`), all code paths that surface `GitResult.stderr` in thrown Error messages, log output, or API responses **must** apply `stripEmbeddedCredentials()` (from `src/git/git-credentials.ts`) to the stderr string first. Git may echo the credentialed URL back in error messages (e.g., `fatal: repository https://ghp_token@github.com/... not found`), which would expose the PAT. This is a non-optional security control for every credential-injection WP.
- **Credential injection lifetime contract:** `injectCredentialToken()` must only be called immediately before a git subprocess invocation — never stored or returned through API boundaries. The injected URL must not appear in log output, API responses, or Error messages without first passing through `stripEmbeddedCredentials()`. `src/orchestration/remote-auth.ts`'s `resolveRemoteAuth()` is the shared helper that performs the resolve/inject sequence for `WorkspaceOrchestrator` and `RepositoryOrchestrator` (and is intended for managed-clone git operations); its `RemoteAuthResolution.url` success value carries this same contract — callers must consume it immediately and never persist, log, or return it across an API boundary.
- **Pre-embedded-credentials passthrough:** If a repo URL already contains embedded credentials (detected via `hasEmbeddedCredentials()`) orchestrator implementations **must** call `hasEmbeddedCredentials()` before invoking `resolveCredential()` + `injectCredentialToken()` and decide explicitly whether to strip and re-inject or reject the URL.- **Token masking rule (API responses):** The `gitCredentials` field in `AppConfig` / `config.json` stores **plaintext** tokens. No API handler, logger, or error message may expose a plaintext token in any response. All credential API responses must pass the array through `buildMaskedCredentials()` (in `src/server/routes/config.ts`) before serialisation — this applies `maskToken()` to every `token` field in each `GitCredentialEntry`, producing `****` + last-4-chars (e.g. `****abc1`). Tokens shorter than 4 characters are fully masked as `****`. This is a non-optional security control: any new credential endpoint **must** apply `buildMaskedCredentials()` before calling `sendJson()`.
## Credential Field Validation

### Hostname Format (`host` field)

The `host` field in a `GitCredentialEntry` must not contain `/`, `\`, null bytes (`\0`), or whitespace characters. These characters are invalid in a hostname and are rejected with HTTP 400 by `PUT /api/config/credentials`. The validation regex is `/[/\\\0\s]/`. Valid examples: `github.com`, `gitlab.example.com`.

**Case-insensitivity:** `host` is lowercased at storage time by both `parseGitCredentials()` (config file load/migration) and `PUT /api/config/credentials` (API create/update) — hostnames are case-insensitive per RFC 4343. Every host-comparison call site (`resolveCredential()`, `buildCredentialOptionsResponse()`, the host-incoherence auto-clear, and the `PUT /:id/credential` host-coherence guard) additionally compares via `hostsEqual()` rather than `===`, as defense-in-depth for any already-persisted mixed-case data.

### Per-Field Length Limits

| Field | Maximum length |
|---|---|
| `id` | 100 characters |
| `label` | 200 characters |
| `host` | 253 characters |
| `token` | 500 characters |

These limits are enforced both at the API boundary (`PUT /api/config/credentials` → HTTP 400 on violation) and during config file parsing (`parseGitCredentials()` → `Error` thrown on violation). Values exactly at each limit are accepted.

**API whitespace normalization:** `PUT /api/config/credentials` trims leading and trailing whitespace from `id`, `label`, and `token` before storage. This is intentional UX normalization (e.g., clipboard pastes with trailing newlines). The stored value may therefore differ from what was submitted. The `host` field is handled differently: whitespace is rejected outright (HTTP 400) rather than stripped, because whitespace is structurally invalid in a hostname.

**Config parser trim-on-parse:** `parseGitCredentials()` trims leading and trailing whitespace from all four credential fields before returning. Specifically:
- **New-format array entries** (`GitCredentialEntry[]`): all four fields (`id`, `label`, `host`, `token`) are trimmed in the final `.map()` pass before the array is returned.
- **Legacy-format entries** (`Record<string, string>` hostname→token map): all three of `label`, `host`, and `token` are trimmed when constructing each `GitCredentialEntry`. `label` is derived from the hostname key after trimming, consistent with the new-format path.

The in-memory `GitCredentialEntry[]` returned by `parseGitCredentials()` therefore always contains normalized (trimmed) values for all fields in both formats. The API route handler also produces and stores clean (trimmed) values, ensuring consistency between programmatically created credentials and those loaded from a manually edited `config.json`.

### Description Rule (repositories and stores)

Repository and store descriptions share one rule, `normalizeDescription()` in `src/utils/description.ts`: trimmed, capped at 500 characters (`MAX_REPOSITORY_DESCRIPTION_LENGTH` / `MAX_STORE_DESCRIPTION_LENGTH`), empty means absent, non-string rejected. Do not re-implement it per entity. Duplicate descriptions/store names are allowed.

### Project and Workspace Length Caps

Project and workspace free text is capped in `src/config/config.constants.ts`: `MAX_PROJECT_NAME_LENGTH` (200), `MAX_PROJECT_DESCRIPTION_LENGTH` (2000), `MAX_WORKSPACE_DESCRIPTION_LENGTH` (2000); a store holds at most `STORE_MAX_PROJECTS` (1000, `store-project-file.ts`) projects. Caps are enforced at every write entry (`ProjectManager.create/update`, `WorkspaceManager.create/update`), in `serialiseProject()` and in the store parser, so a project cannot be created locally and then vanish after a move into a store. Writes use `assertMaxLength()` (length only, **no trimming**) rather than `normalizeDescription()`, because trimming would change persisted bytes; accepted values are stored untrimmed. A project `Name` blank after trimming is rejected. Default-store data is not re-validated on read. A store marker `Name` whose trimmed length is 0 is invalid.

### Folder Store Write Funnel

All mutations of a folder store tree go through `FolderProjectStore`'s `write()`, `remove()`, `rename()` and `writeMarker()` — never write under `.workspace/` directly. The funnel is the single place where store-tree writes happen. The `locations` (`storageFolder`/`projectsFolder`) constructor argument is required, so the store-root overlap (`path-conflict`) check cannot be skipped; every construction (registry, orchestrator, tests) passes it. Hostile-content tests build store directories by hand, not through the serialiser.

**Accepted risk (L-6) — check-to-use race.** Symlink and path checks on a store tree (for example the `.workspace` folder and marker file checks) run before the read or write that uses the path, so a local attacker could swap a path component in between. This is accepted: an attacker with write access to the store folder already controls its content, and Node has no portable `openat`/`O_NOFOLLOW` per path component to close the window. Revisit this when Node offers a portable no-follow open, or a second writer of the store tree is added outside `FolderProjectStore`: the write funnel above is the single place a hardened open could be added.

### Store Registrations (`config.json` `stores`)

`parseStores()` validates the machine-local `stores` list: kebab-case `id` that is not the reserved `default` and unique; non-empty `path` unique after `path.resolve()` only (no realpath or case-folding, so symlinked or case-variant duplicates are not detected at parse time; connect-time code should add a realpath check); a legacy `git` key on an entry is ignored on load (unknown keys are dropped, not rejected, so an existing `config.json` still loads) and disappears from `config.json` on the next write.

### Store Connect Flow and Path Input

`StoreOrchestrator.connectStore()` is the server-side trust gate: without `trustAcknowledged === true` it throws a plain `Error` (map to HTTP 400); ID/path conflicts throw `StoreConflictError` (409); default-store edit/disconnect throws `StoreReadOnlyError`. The orchestrator does not check that store paths are absolute — the route layer (WP-019) must reject relative paths and non-boolean `trustAcknowledged` values before calling it. Audit entries use `Source: 'store-audit'`.

**Re-point requires trust.** `editStore({ path })` that resolves to a different folder throws `StoreTrustRequiredError` unless `trustAcknowledged === true` (strict), enforced in the orchestrator before any write, because a re-point imports content like a connect. Callers that do not forward the flag fail closed. **Refusals are signalled only by `StoreTrustRequiredError` and never pre-checked:** REST (`PUT /api/stores/:id`) and the CLI (`storage edit --path`, which needs `--trust`) pass `trustAcknowledged` through unchanged and translate the typed error into their own output; neither compares paths itself, because only the orchestrator knows whether a path is a real re-point (an unchanged `path` succeeds without trust). **Auto-executing paths are flagged, not rejected:** `isAutoExecutingConfigPath()` / `AUTO_EXECUTING_CONFIG_PATHS` (`store-trust.ts`) mark preview custom files such as `.vscode/tasks.json` or `.mcp.json` with `autoExecuting`; the list is a heuristic aid, not a security boundary, and the trust warning plus acknowledgement remain the gate. `moveProject` is audited as `move-project`, keyed to the target store with the source store in the details.

### CLI Store Registries and `PARALIZER_CONFIG_PATH`

Every CLI group obtains its collaborators from the shared graph in `src/cli/store-services.ts`: `createCoreServices()` (config loaded once; `StoreRegistry` built with `configPath: getConfigPath()`, so `PARALIZER_CONFIG_PATH` is honoured; managers, error log, artefact orchestrator) for all groups, and `createStoreServices()` (the core graph plus the two store orchestrators) for `storage` and `regenerate`. Do not construct a `ProjectManager` or `StoreRegistry` separately in a CLI group; take it from `createCoreServices()`. Constructors in this graph must stay side-effect free (the only I/O is `loadConfig()`). `storage connect`/`review` (`--trust`) and `disconnect` (`--yes`) print the preview/notice and exit `1` without the flag; the preview echoes untrusted store content, which reaches the terminal only through the escaping sink described in "Storage CLI Output Sink (terminal-safe)" below. `storage materialize` and `regenerate --store` exit non-zero with the same message when the store is unavailable.

### Storage CLI Output Sink (terminal-safe)

**Every CLI group that prints store-sourced text must wrap its injected writers with `terminalSafeWriters()` (`src/cli/terminal-safe-io.ts`) once before dispatch; do not copy the sanitising closures into the group.** `runStorageCommand` is the reference use: `out` and `err` go through `toTerminalSafe()` (`src/utils/terminal-text.ts`, which also escapes the Unicode line/paragraph separators U+2028/U+2029 and the strong bidi controls U+202A-202E and U+2066-2069 as `\uNNNN`; LRM/RLM/ALM are left alone), and `writeJson` goes through `toJsonTerminalSafe()`. `writeContent` is verbatim only when the options carry an explicit `stdoutIsTerminal: false` (absent means terminal, the safe default). Handlers receive that wrapped `StorageIo` (a type alias over the remaining deps plus `SafeCliWriters`), never the raw `StorageCliDeps`, and the top-level `catch` writes through the wrapped `err`. New output lines in `src/cli/storage.ts` must write through `deps.out`/`deps.err`, and JSON output through `deps.writeJson` (lossless: it parses to the identical value). Formatters stay pure. LF is kept on purpose, as an accepted limit: the sink receives joined multi-line text, and an unescaped LF can only split a line because CR and ESC are escaped. `runCustomFilesCommand` and `runRepoFilesCommand` follow the same pattern (handlers typed as the deps plus `SafeCliWriters`). Their deps carry a required `stdoutIsTerminal: boolean` (default factories: `process.stdout.isTTY === true`), which they pass to `terminalSafeWriters()`: `show` content goes through `writeContent` (byte-exact when redirected, so `show ... > /tmp/deploy.sh` stays a faithful export; escaped on a terminal), `show --json` and `list --json` through `writeJson`, and every other line through the escaping `out`/`err`. `directives`, `repo-roles` and `regenerate` wrap their deps the same way (no `stdoutIsTerminal`, since they print no raw content): store-sourced text (directive text, repository and project/workspace IDs, role text, error messages) is escaped and their `--json` output goes through `writeJson`. `src/cli/docs.ts` and the interactive TUI do not use deps-based writers and are out of scope.

### Host/Credential Coherence (`PUT /api/repositories/:id/credential`)

When assigning a credential to a repository, the API validates that `credential.host` matches the hostname extracted from the repository's URL via `extractHost()`. If they do not match, the request is rejected with HTTP 400 and a descriptive error message indicating both the credential's host and the repository URL's host. This guard prevents silent credential misrouting. The check is skipped when:
- `credentialId` is `null` (clearing the association is always allowed).
- The repository URL is not an HTTPS URL (SSH URLs return `null` from `extractHost()`).

## Stateless Managers

All model managers (`RepositoryManager`, `ProjectManager`, `WorkspaceManager`) re-read their backing JSON file from disk on **every** public method call. There is no in-memory cache. This ensures concurrent writes from other processes are always reflected.

### Single-record mutator consolidation (`mutate()` pattern)

When a manager accumulates multiple single-record mutators that each repeat the same `load → findIndex → NotFoundError → produce-replacement → save` sequence, consolidate them behind a private `mutate(id, operationLabel, fn)` helper rather than leaving each mutator to re-implement the sequence inline. `fn` should receive `(existing, store)` — not just `existing` — so a mutator needing a cross-record check (e.g. a duplicate-URL scan against every other record) can run it against `store` inside the same load/save transaction instead of issuing a separate `load()` call. `operationLabel` is interpolated into the shared `NotFoundError` message; when retrofitting this pattern onto existing mutators, the label text must reproduce each mutator's pre-existing error message byte-for-byte. See `RepositoryManager.mutate()` (`repository.manager.ts`) for the reference implementation, migrated onto by `update()`, `updateCredential()`, `touchRefreshTimestamp()`, `setInfoSyncSettings()` and `recordInfoSyncWrite()`.

## ID Validation Rules

| Entity | Format | Validation Function |
|---|---|---|
| Repository ID | Lowercase kebab-case (`a-z0-9`, segments separated by `-`) | `isValidKebabCase()` |
| Project ID | Lowercase kebab-case | `isValidKebabCase()` |
| Workspace ID | 2–10 uppercase ASCII letters (`A-Z`) | `isValidWorkspaceId()` |

Path-traversal sequences, uppercase characters (for kebab-case IDs), spaces, and other invalid formats are rejected with a descriptive error.

## The STABLE Workspace Invariant

Every project has exactly one workspace with ID `"STABLE"`. It is auto-created when a project is created and **cannot be removed or renamed**. The STABLE workspace is intended for the remote's default branch.

## Path Resolution

Both `storageFolder` and `projectsFolder` in `config.json` accept relative or absolute paths:

- **Relative paths** are resolved against the tool root (directory containing `package.json`), regardless of the current working directory when the tool is invoked.
- **Absolute paths** are used as-is.

## Configuration

- `config.json` is created by copying `config.dist.json`. It is not committed (gitignored).
- The `_instructions` key in `config.dist.json` is an editorial note and is not a valid config field. Remove it from `config.json`.
- `initializeStorage()` is idempotent — re-running it does not overwrite existing files.
- **`DEFAULTS` Pick maintenance:** The exported `DEFAULTS` constant in `src/config/config.ts` is typed as `Pick<AppConfig, 'cloneDepth' | 'serverPort' | 'gitPollingIntervalSeconds' | 'notesCardHeight' | 'notesColumns'>`. When a new non-optional, non-required `AppConfig` field with a sensible default is added, **three** coordinated changes are required: (1) add the field key to the `Pick` union, (2) add the field's default value to the `DEFAULTS` object literal, and (3) add the fallback guard in `loadConfig()` (e.g. `typeof raw['field'] === 'number' ? raw['field'] : DEFAULTS.field`). Omitting step (1) is a TypeScript compile error; omitting steps (2)–(3) causes the field to be `undefined` at runtime for configs that predate the new field.
- **`_defaultsCoverageGuard` pattern:** Immediately after `DEFAULTS`, a `const _defaultsCoverageGuard: AppConfig = { ...DEFAULTS, projectsFolder: '', storageFolder: '' } satisfies AppConfig` expression is declared and voided. The `satisfies AppConfig` clause is a compile-time completeness guard: if a new required field is added to `AppConfig` without a corresponding entry in `DEFAULTS` or the guard literal, TypeScript emits a type error at that exact line. Do not remove this guard — it is the automated enforcement mechanism for the DEFAULTS maintenance rule above.

## Schema Version Policy

The `SchemaVersion` field on `BaseStore` tracks structural changes to persisted JSON store files. The rule is defined in `src/storage/storage.types.ts`:

- **Do NOT bump `SCHEMA_VERSION`** when adding an **optional** field. Existing JSON files that lack the field are still valid — no migration is required.
- **Do bump `SCHEMA_VERSION`** (and add a migration step) for breaking changes: removing a required field, renaming a field, or changing the type of an existing field in a way that would cause older JSON files to fail validation or produce incorrect behaviour.

**Example:** `Repository.CredentialId` is an optional field addition — existing `repositories.json` files remain valid without it. No `SCHEMA_VERSION` bump was needed for this change.

## Custom Files

- A project's `CustomFiles` are copied into **every** workspace folder (relative to the workspace root) and overwritten on each sync — never treat a copy as a source of truth.
- Targets must stay inside the workspace folder: validated on save (`validateCustomFileInput`) **and** re-guarded on every write/delete (`custom-files.ts` reuses `path-guard.ts`'s `guardedFileTarget()`/`pruneEmptyParents()` helpers). Never write a custom file without going through `writeCustomFiles()`.
- The generic, scope-neutral file rules (path-segment safety, directory normalisation, label/description/content validation, the executable heuristic, the line-ending policy) live in `src/models/file-definition.ts`, not in `custom-file.ts` — `custom-file.ts` re-exports them under its established public names. A future scope that stores its own files (e.g. a repository-level custom file) should build on `file-definition.ts` directly rather than duplicating these rules.
- Reserved at the workspace root: `README.md`, `AGENTS.md`, `CLAUDE.md`. Repository folder names (first path segment) are off limits. Paths are unique case-insensitively (cross-OS).
- Text only (UTF-8, no NUL, max 256 KB). Line endings: `.bat`/`.cmd` CRLF, executable shell files LF, all else as typed. Executable bit (POSIX only) for `.sh/.bash/.zsh/.ksh/.command` or a `#!` first line.
- **CLI/REST parity:** `paralizer custom-files` (`src/cli/custom-files.ts`) must keep the same mutation sequence as the REST handlers in `routes/projects.ts` (validate via `ProjectManager`, purge previous copies when moved/renamed/deleted, then `regenerateProject()`). Never write workspace copies directly from the CLI.
- **Agent pointer, not docs:** the generated workspace `AGENTS.md` carries a short "Paralizer CLI" section (installation path + `paralizer help`). Command documentation lives only in `CUSTOM_FILES_HELP` / `printUsage()`; do not duplicate it into generated files.
- Adding `CustomFiles` was an optional-field addition: no `SCHEMA_VERSION` bump.

## Generated-Marker Safety

- Any user-supplied text embedded in a generated file (`README.md` / `AGENTS.md` / `CLAUDE.md`) must pass through `neutraliseGeneratedMarkers()` (`src/utils/single-paragraph-text.ts`). `mergeGeneratedContent()` truncates at the first end marker, so marker text inside a value would corrupt the regenerated region and hand-written text after it.
- Table cells go through `escapeMarkdownCell()`, which applies the neutraliser plus `collapseToSingleLine()`. Do not re-implement the marker rule in a model or validator; import the shared utility (models must not import from the orchestration layer).
- `GENERATED_BEGIN_MARKER` and `GENERATED_END_MARKER` must both contain `GENERATED_MARKER_TOKEN`.
- Free text that must render as one list item (e.g. agent directives) is validated with `normaliseSingleParagraph()`, which rejects marker text instead of neutralising it.

## Agent Directives

- Directives live in the data model (`ProjectData.Directives` project-wide, `ProjectWorkspace.Directives` per workspace) and are accessed only through `ProjectManager`'s `listDirectives`/`addDirective`/`updateDirective`/`removeDirective` — never edit them in the generated region, which is overwritten.
- **Explicit scope, no default.** Every directive method requires a `DirectiveScope`; a missing/unknown kind or blank `workspaceId` is a validation error, so an undefined route parameter can never silently edit project-wide rules.
- A directive is one paragraph: newlines collapse to spaces, max `DIRECTIVE_MAX_LENGTH` (1000) characters, at most `DIRECTIVES_MAX_COUNT` (50) per scope, unique case-insensitively within its scope, and free of generated-marker text (rejected via `normaliseSingleParagraph()`, not neutralised).
- Workspace lookups must use `hasOwnKey()`/`getOwn()` from `src/utils/own-property.ts`; a bare `project.Workspaces[id]` or an `in` check resolves inherited keys (`__proto__`, `constructor`, `toString`) and allows `Object.prototype` pollution.

> **Resolved:** every workspace-map lookup in `ProjectManager` and `WorkspaceManager` now goes through the own-property helpers (previously only `resolveDirectiveScope()` was guarded). Inherited IDs throw `NotFoundError` (`getById` returns `undefined`), and `addWorkspace()` rejects IDs failing `isValidWorkspaceId()` with a plain `Error` before assignment. New code that looks up a record by an untrusted string key must use the helpers, not an inline expression.
- Renderers must escape directive text on output (it is user-controlled). `workspace-index.ts` does this with `sanitiseListText()` (marker neutralisation + single-line collapse); user rules render as bullets in the one flat `## Agent Directives` list (project rules, then workspace rules, after the fixed bullets) — never under separate scope headings. A directive that sanitises to empty is treated as absent.
- Adding `Directives` was an optional-field addition: no `SCHEMA_VERSION` bump.

## Repository Roles

- A repository's "Role / relations" text lives per project (`ProjectData.RepositoryRoles`, keyed by repository ID), never on the global `Repository` or in `.workspace/info.json` — that would leak one project's relations into every project and change the sync payload/hash contract.
- Access only through `ProjectManager.setRepositoryRole()`/`getRepositoryRoles()`. The text is one paragraph, max `REPOSITORY_ROLE_MAX_LENGTH` (500) characters, free of generated-marker text (`validateRepositoryRole()`); empty text clears the role. The repository must be listed on the project.
- Optional and removed with the repository (`removeRepository()`). Repository IDs are immutable keys. Adding `RepositoryRoles` was an optional-field addition: no `SCHEMA_VERSION` bump.
- Renderers must escape role text on output (it is user-controlled). The `Role / relations` column goes through `escapeMarkdownCell()` (pipes escaped, newlines collapsed, markers neutralised) and is rendered only when at least one repository has a non-empty role. `buildIndexContext()` reads roles with an own-property check.

## Store Local State (Milestone 2)

- Machine-local folder-store data (Activity, Notes, aliases, snapshot, reviewed fingerprint) lives only in `{storageFolder}/stores-state/{storeId}.json`, one file per store, never inside the store tree. Access it only through `StoreLocalState`.
- Every write is an atomic read-modify-write (`writeJsonFileAtomic`); no-op mutations write nothing.
- Reads never write. An unreadable file (parse failure, non-object, wrong/missing `SchemaVersion`) is quarantined to `{storeId}.json.corrupt-{timestamp}` by the next write, never overwritten or migrated, so routine Activity writes cannot destroy the only copy of Notes.
- Never delete a store's state file on disconnect/unregister. Use `hasOwnKey`/`getOwn` for map access (prototype-free dicts).

## Repository Custom Files (Milestone 2)

Conventions for the repository-level counterpart to project custom files (`src/models/repository/repository-file.ts`, `repository-file.manager.ts`, `src/orchestration/repository-files.ts`). See `data-flows.md` §11 for the storage layout and `api-surface.md` for the model/manager/orchestration signatures.

- **Untrusted content — output-encode at render time.** `Label`, `Description`, and `Content` on a `RepositoryFile` can originate from a teammate's git commit (via the sync's incoming-change path), not only from Paralizer's own REST/CLI validation — treat them as untrusted input. Any GUI, REST, or CLI surface that renders these fields (Milestone 2's later work packages) must apply output encoding appropriate to its rendering context (HTML-escape for the GUI, no raw `innerHTML`/template interpolation) rather than assuming `validateRepositoryFileInput()` at save time makes the content safe to render as-is downstream.
- **Reader/writer never follow symlinks.** `readRepositoryFilesFolder()` classifies every symlink (file or directory) and any other non-regular entry as `unsafeEntries` instead of descending into or reading it; `writeRepositoryFiles()`'s delete pass re-confirms each deletion candidate with `lstat` immediately before `unlink` and never removes a symlink or non-regular entry, reporting it in `skipped` instead.
- **Hash is content-shape-aware, not best-effort.** `canonicalFilesForHash()` must change when a binary, oversized, or unreadable regular file is added or modified (via a raw-byte hash or a fixed `unreadable` marker) so sync conflict detection cannot be bypassed by a problem file; a symlink or other non-regular entry never contributes to the hash. The hash branches on `RepositoryFolderFile.contentKind` (how the content was decoded: `'text'` / `'raw'` / `'unreadable'`), never on whether `problem` is set — a `'text'` file that also carries a problem must hash identically to the same file without it.
- **Incoming metadata violations and case collisions are problem files, not silently dropped.** `readRepositoryFilesFolder()` flags a `'text'` folder file whose joined/defaulted metadata fails `repositoryFileMetadataProblem()` (over-length/empty `Label`, over-length `Description`), and a `'text'` folder file whose path collides with another folder file's once both are lowercased, with `problem` set — same treatment as the existing binary/oversized/invalid-path/unreadable problem sources (returned, never dropped, contributing to the sync hash). Both checks run only on a `'text'` file with no earlier problem, after the existing unreadable → path-segment → oversized → binary checks, and leave `content`/`contentKind` as `'text'` unchanged.
- **CLI/REST parity, scoped to the repository (Milestone 2).** `paralizer repo-files` (`src/cli/repo-files.ts`) must keep the same validate-then-sync sequence as the REST handlers (`assertSyncEnabled()` first, then `RepositoryFileManager.add()`/`update()`/`remove()`, then `regenerateForRepository()`), reusing the scope-neutral parsing/content-source/reference-resolution logic in `src/cli/file-command-helpers.ts` (also used by `custom-files.ts`) rather than duplicating it. Unlike `custom-files`, `repo-files` never commits or pushes — that remains a separate, explicit Commit & Push action.
- **`replaceAll()` validates the full set.** `RepositoryFileManager.replaceAll()` — the bulk mutator used by `applyImport()` after a diff is resolved — runs the entire incoming set through `validateRepositoryFileSet()` (the 64-file count cap, case-insensitive path uniqueness, and every per-file `validateRepositoryFileInput()` rule) before writing anything; a rejected set leaves the on-disk store untouched. This closes the gap left open at the end of Milestone 2, where `replaceAll()` trusted its caller to have already validated. Any future caller of `replaceAll()` gets the same guarantee for free — see `api-surface.md`.
- **`applyImport()` validates before mutating, gated on whether the import actually mutates files (WP-004).** `applyImport()` runs `validateRepositoryFileSet()` on the resulting file set, and calls `replaceAll()`, only when at least one resolved file action is `add`, `overwrite` or `delete` — the same `filesMutated` condition gates both, so the pre-check and the `replaceAll()` choke point always agree on when the set needs validating. That validation runs **before** the `Name`/`Description` field update (`RepositoryManager.update()`), so a rejected set never leaves a partial import (fields applied, files not) — the repository's fields, file store, managed clone, and recorded hash are all left untouched, and the error names the offending file even when it is an untouched, already-stored one. A field-only import (every file action `keep`/`discard`) skips this validation and never rewrites the file store — it cannot introduce an invalid file, and validating the untouched stored set unconditionally would make it fail on an unrelated legacy row it never touches.
- **Files write-pass logging (WP-004).** `RepositoryInfoSyncOrchestrator.logFilesWriteOutcome()` appends an error-log entry for a `writeRepositoryFiles()` result's non-empty `skipped` (a `warning`, listing the refused write targets) and non-empty `removed` (an `info`, listing the deleted paths), both `Source: 'workspace-info'` with `Context.RepositoryId` set, and `Operation` set to `'sync-files'` (from `syncRepository()`) or `'import'` (from `applyImport()`). It does nothing when both lists are empty or no `errorLogManager` was injected — this logs the write transition itself, not a health issue's first appearance, so no persisted "last seen" state is needed.
- **Case-only duplicate `Files` paths make `info.json` invalid.** `readRepositoryInfoFile()` rejects (`status: 'invalid'`, mapped to `invalid-file` by `evaluateRepositoryInfoSync()`) an `info.json` whose `Files` array has two entries sharing the same lowercased `Path`, naming both colliding `Path` strings in the error message — such a file would otherwise collapse silently in every downstream lowercased-path map.

## Repository Info Sync

Conventions for the opt-in `.workspace/info.json` sync (`src/orchestration/repository-info.ts`, `repository-main-folder.ts`, `repository-info-sync.ts`; routes in `src/server/routes/repository-info-sync.ts`). See `data-flows.md` §16 for the full decision table and trigger flow.

- **No credentials in the info file, ever.** `info.json` never carries a token or `CredentialId`. The file's `Url` field is written via `buildInformationalUrl()`, which always passes the repository's registered `Url` through `stripEmbeddedCredentials()` first.
- **PascalCase keys.** `SchemaVersion`, `Id`, `Name`, `Url`, `Description`, `Settings`, `Files` — consistent with every other Paralizer-persisted file (`repositories.json`, `projects.json`). No camelCase mapping layer for this file. Each `Files` entry carries exactly `Path`, `Label`, `Description`, `Executable`, `ListInAgents` — never a `ContentHash` or `Id` (content lives under `.workspace/files/`, not in `info.json`; see `repository-files.ts` in `api-surface.md`).
- **Unknown-key preservation.** `renderRepositoryInfoFile()` preserves unknown top-level keys and unknown `Settings` keys already present in `existingRaw` when re-rendering, so an older Paralizer version never strips data written by a newer one. `Files` is a known top-level key (`KNOWN_TOP_LEVEL_KEYS`) rendered once from the payload — it is never also preserved as an "unknown" key, avoiding duplication.
- **Schema version policy for the info file:** `REPOSITORY_INFO_SCHEMA_VERSION` (currently `1`) is a plain number comparison in `readRepositoryInfoFile()` — `SchemaVersion > REPOSITORY_INFO_SCHEMA_VERSION` classifies the file as `unsupported-schema` (health issue, no write). This is a separate versioning scheme from `Repository.InfoSync` itself, which follows the normal optional-field, no-bump `storage.types.ts` policy (see Schema Version Policy, above). `SchemaVersion` was **not** bumped for Milestone 2's `Files` addition — it is additive and M1 readers already preserve unknown top-level keys, so a bump would make an M1 installation misclassify the file as `unsupported-schema` and stop syncing.
- **`Url` is informational only.** It is excluded from `hashRepositoryInfoPayload()`, from `diffRepositoryInfo()`, and is rejected (400) as an `applyImport()` field. A file that differs from Paralizer's data only in `Url` evaluates as `in-sync` and is never rewritten for that reason alone — see AC-02b in the plan and the decision table in `data-flows.md` §16. `Files`, by contrast, **does** participate in `hashRepositoryInfoPayload()` — but only when non-empty, so a repository with no files keeps its exact Milestone 1 hash across the upgrade (see `hashRepositoryInfoPayload()`'s compatibility-rule note in `api-surface.md`).
- **Write-only-if-changed.** Both `writeRepositoryInfoFile()` and `writeRepositoryInfoReadme()` compare the rendered bytes against the file's current bytes (when present) and skip the write when identical. This is a deliberate departure from `writeWorkspaceIndexFiles()`'s unconditional-write convention (see Pattern Alignment in the plan) — the info folder is committed to git, so churn there is user-visible and shows up as a spurious pending change.
- **Managed-only main folder.** The main folder is always `{storageFolder}/repositories/{repoId}/`, computed by `resolveMainFolderPath()`. No REST body field, GUI control, or `RepositoryInfoSyncSettings` property ever accepts a folder path override — see Deferred Item 5 in the plan if that changes later.
- **Managed clone token-at-rest convention.** The managed clone's `origin` remote holds the token-injected URL, matching every other workspace clone — a clean `origin` would break partial-clone lazy blob fetches for private HTTPS repositories. `origin` is re-set to the current authenticated URL before every fetch/push so credential rotation takes effect immediately (`RepositoryInfoSyncOrchestrator`'s private re-auth step before `fetchBranch()`/`pushHead()`).
- **Pathspec-limited staging, staged-index commit (updated, Milestone 2).** `commitAndPush()` always *stages* via `infoFolderPathspec()` (the info folder name with a trailing `/`) — `git add -A -- <pathspec>` — then `getStagedPaths()` guards that nothing staged lies outside that folder (`SyncPreconditionError` otherwise, before any commit), so a hand-edited file elsewhere in the managed clone is never swept into the commit even if someone edits the clone by hand. The commit itself (`commitStaged()`) takes **no pathspec** — it commits whatever is currently staged directly, rather than `commitPaths()`'s pathspec-scoped commit used before Milestone 2 — because a pathspec commit rebuilds the listed entries from the working tree and discards an index-only `update-index --chmod` change under `core.filemode=false` (see `commitStaged()`'s docs in `api-surface.md`).
- **Default-branch-only push.** `commitAndPush()` refuses (`SyncPreconditionError`, 409) unless the managed clone's current branch equals its resolved default branch — defensive, since the managed clone should never be manually checked out to another branch.
- **Refname validation for the new git functions.** `git-remote.ts`'s branch-accepting functions (`fetchBranch()`, `pushHead()`, `mergeFastForward()`, `countAheadBehind()`) and `git-commit.ts`'s `commitPaths()`/`commitStaged()` identity fields all reject a leading `-` and (for refnames) anything outside `^[A-Za-z0-9._/-]+$` with no `..` — see Known Input Validation Gaps, below, for the pre-existing functions this does **not** yet cover.
- **The 502 convention.** Routes in `repository-info-sync.ts` map `RemoteOperationError`/`MainFolderGitError` (remote git failures — fetch/push/clone rejected or unreachable) to HTTP 502, distinguishing them from 500 (internal/orchestrator bug) used by every other route module. Every message reaching a 502 response is credential-stripped; a permission-denied push additionally carries a "credential needs write access" hint.

## Test Conventions

- **Test runner:** Node.js built-in test runner (`node --test`).
- **Cleanup:** All tests creating temporary files must register a `process.on('exit')` handler for synchronous cleanup, in addition to `afterAll`. The `'exit'` event fires on `SIGINT` or crash.
- **Network tests:** Tests requiring outbound internet set `SKIP_NETWORK_TESTS=1` to self-skip.
- **Fake-git binary pattern:** To test CLI argument construction (e.g., verifying credential-injected URLs are passed correctly to `cloneRepository()`), use a fake git binary stub rather than module mocking or network calls. The stub is a shell script placed in a uniquely-prefixed temp directory that is prepended to `process.env.PATH` for the test duration; it writes all received arguments to a capture file and exits with a non-zero code. The original PATH is always restored in a `finally` block. This approach is necessary because modern git (2.x/libcurl) strips embedded credentials from its own error messages, making the injected-URL string unavailable in `stderr`. The shared implementation lives in `src/tests/test-helpers.ts` (`setupFakeGit()`). **Note:** PATH mutation is not concurrency-safe — this pattern is safe only because the test runner executes test files sequentially.
- **Choke-point guard tests (identifier vs. specifier gating):** Tests that scan `src/` for unauthorized access to a guarded module (e.g. `src/tests/workspace-artifacts-chokepoint.test.ts`) should gate on the *module specifier* (the import path string), not just an identifier name, so that every import shape — named, namespace, default, side-effect, dynamic `import()`, and `require()` — is caught by a single shared detection function used by both the main scan and any allowlist-entry validity check. Within that function, apply two tiers: for **static named-import clauses**, still require a guarded identifier to actually appear in the clause (`GUARDED_IDENTIFIERS`), since the module file may also export unrelated, non-guarded members that legitimate callers import; for **opaque forms** (namespace, default, side-effect, dynamic `import()`, `require()`), gate on specifier match alone, since these forms give no statically-visible identifier to filter on. A retained identifier-level match may be kept solely to enrich the offender message — it must never gate the assertion itself. Prove the detection function with synthetic fixtures (one per import shape, plus a negative control on an unrelated module), each cleaned up via `process.on('exit')`. See `referencesGuardedModule()` / `namedGuardedIdentifiers()` in `src/tests/workspace-artifacts-chokepoint.test.ts` for the reference implementation.

## GUI Frontend Conventions

- **Router injection:** Views needing programmatic navigation export `setRouter(router)` and receive the router via dependency injection from `app.js`. Direct imports of `router.js` from views are forbidden (circular dependency).
- **Cleanup contract:** Views with side-effects (intervals, event listeners) must return a cleanup function from their render entry point. The router calls it before rendering the next view.
- **No framework:** Vanilla JavaScript with ES modules. No build step for the frontend.
- **JSON key normalisation:** The backend uses PascalCase keys (`Id`, `Name`, `Url`). The `normalise.js` utility maps them to camelCase for frontend use.

## Vendor CSS Assets

The `gui/public/css/vendor/` directory contains CSS files copied from `node_modules` by the `copy-vendor` npm script. These are **generated artifacts** and must not be committed to version control (gitignored). After cloning the repo, run `npm install` — the `postinstall` hook will automatically populate the vendor directory. Currently contains `pico.classless.min.css` from `@picocss/pico`.

## Build Output

- Compiled output goes to `dist/`. Source maps are generated alongside each `.js` file.
- `dist/` is excluded from version control.
- `dist/index.js` does not carry the executable bit after `tsc`. Use `npm link` or `node dist/index.js`.

## Request Body Limit

`parseJsonBody()` enforces a **1 MB** request body size limit.

### Object Body Parsing Convention

A route that reads a JSON object body must call `readObjectBody(req, res)` from `src/server/requestUtils.ts` and return immediately when it yields `undefined` (the helper has already sent the 400). Do not write an inline `parseJsonBody()` + `isPlainObject()` pair. Validate individual fields after the helper returns, keeping the route's own 400 messages; use `readStringField()` for the one-required-string-field case. `isPlainObject()` remains for validating nested values, not the body itself.

## Timeout Constants

| Constant | Value | Used By |
|---|---|---|
| `CLONE_TIMEOUT_MS` | 120,000 ms (2 min) | `cloneRepository()` via orchestrators |
| `FETCH_TIMEOUT_MS` | 30,000 ms (30 sec) | `fetchRemote()` via polling and branch operations |
| `PUSH_TIMEOUT_MS` | 60,000 ms (1 min) | `pushHead()` (`git-remote.ts`), consumed by `RepositoryInfoSyncOrchestrator.commitAndPush()` |

## Config Validation Constants

All validation bounds for `AppConfig` fields are defined in `src/config/config.constants.ts` and imported by route handlers. Route-level validation enforces integer-only values within these ranges; `loadConfig()` applies defaults but does not clamp out-of-range values.

| Constant | Value | Field | Description |
|---|---|---|---|
| `MIN_CLONE_DEPTH` | 0 | `cloneDepth` | Minimum clone depth (unbounded history) |
| `MAX_CLONE_DEPTH` | 2,147,483,647 | `cloneDepth` | Maximum clone depth |
| `MIN_SERVER_PORT` | 1 | `serverPort` | Minimum server port |
| `MAX_SERVER_PORT` | 65,535 | `serverPort` | Maximum server port |
| `MIN_POLLING_INTERVAL_SECONDS` | 10 | `gitPollingIntervalSeconds` | Minimum polling interval (seconds) |
| `MAX_POLLING_INTERVAL_SECONDS` | 86,400 | `gitPollingIntervalSeconds` | Maximum polling interval (24 hours) |
| `MIN_NOTES_CARD_HEIGHT` | 120 | `notesCardHeight` | Minimum note card height (px) |
| `MAX_NOTES_CARD_HEIGHT` | 800 | `notesCardHeight` | Maximum note card height (px) |
| `DEFAULT_NOTES_CARD_HEIGHT` | 220 | `notesCardHeight` | Default note card height (px) |
| `MIN_NOTES_COLUMNS` | 1 | `notesColumns` | Minimum column count in the notes view grid |
| `MAX_NOTES_COLUMNS` | 6 | `notesColumns` | Maximum column count in the notes view grid |
| `DEFAULT_NOTES_COLUMNS` | 2 | `notesColumns` | Default column count in the notes view grid |

## Type-Audit Acceptance Criterion

Any work package that adds or modifies exported types must include the following acceptance criterion:

> **Type audit:** Exported types match the plan specification — verify that each new/modified interface property name, type, and optionality align with the plan before marking the WP complete.

QA work packages that follow implementation WPs should cross-check type signatures against the plan, paying particular attention to optional (`?`) vs. required properties and union types.

## Known Input Validation Gaps

- `branchExists()` and `fetchRemote()` do not validate the `'-'` prefix guard that `createBranch()` and `switchBranch()` enforce. These are lower-risk (no data-loss path) and a guard is planned for a future cleanup.
- `branchName` in `branchExists()` is not validated against a safe refname pattern — a path-traversal value may yield a false-positive. Callers must validate before passing untrusted input.
- By contrast, the new repository-info-sync git functions (`git-remote.ts`'s `fetchBranch()`, `pushHead()`, `mergeFastForward()`, `countAheadBehind()`, and `git-commit.ts`'s `commitPaths()` identity fields) **do** validate every branch/identity argument against a `-`-prefix guard and, for refnames, the safe pattern above — see Repository Info Sync, above. `branchExists()`/`fetchRemote()` are not retrofitted onto the same validator by this plan; that remains the pre-existing gap described in the previous two bullets.
- `repository-main-folder.ts` itself still logs nothing for create/remove; `RepositoryInfoSyncOrchestrator` (`repository-info-sync.ts`) now logs around every call site that creates or removes the managed clone (`saveSettings()`, `recreateManagedClone()`), but at `Severity: 'info'`/`'warning'` (`Operation: 'clone-main-folder'`/`'remove-main-folder'`), not `Severity: 'audit'` like the `unlink-repository`/`delete-repository-global` entries below — a future touchback could raise these to `audit` severity for parity.

> **Resolved:** `repository-main-folder.ts`'s `createManagedClone()` destination guard previously used only `fs.existsSync()`, not the two-layer lexical+realpath guard its own `removeManagedClone()` used. Both functions now share one private `guardedManagedFolderDestination()` helper (the strict-descendant lexical check plus `escapesRootViaRealpath()`, moved out of `removeManagedClone()` unchanged); `createManagedClone()` throws `MainFolderPreconditionError` on refusal before ever reaching git, and `removeManagedClone()` keeps its pre-existing `false`-on-refusal behaviour. See `api-surface.md` and `data-flows.md` §16 for the `ensureRootExists` mechanism this extraction also required.

> **Resolved:** `RepositoryOrchestrator.removeRepositoryFromProject()`'s clone-path containment check now uses a two-layer guard — a strict-descendant lexical check (rejecting equality with `projectsFolder` itself, unlike the equality-permitting `isLexicallyContained()` used by the writer path) followed by a realpath symlink-escape check (`escapesRootViaRealpath()`, from the shared `src/utils/path-guard.ts` module) that catches a planted symlink a lexical check alone cannot see through. Both `removeRepositoryFromProject()` and `deleteRepositoryGlobally()` now also emit `Severity: 'audit'` entries via the injected `errorLogManager` (`Operation: 'unlink-repository'` per affected project, `Operation: 'delete-repository-global'` as a cascade summary carrying every affected project ID in `Details`), closing the OWASP A09 audit-trail gap on the system's most destructive operation. See `api-surface.md` for signatures.

### Local API cross-site guard

`src/server/request-guard.ts` (`checkLocalRequest`) runs for every request before static serving and routing: `Host` must be `127.0.0.1:{port}`/`localhost:{port}` (403), state-changing methods with a foreign/`null` `Origin` are rejected (403) and must send `Content-Type: application/json` (415). Test clients that hit the real server must send the JSON content type on POST/PUT/DELETE, even without a body.

### Local API trust model

Decision (2026-12-02): the local API has **no per-session token**; the cross-site guard above is the whole defence. Reasons:

1. The server binds to `127.0.0.1` only, so it is not reachable from other machines.
2. The Host/Origin/Content-Type guard blocks browser-borne requests (DNS rebinding, cross-site form posts and `fetch`).
3. A process running as the same OS user can read any token (config, process memory, the SPA itself), so a token adds no protection against it.
4. The CLI does not use HTTP: it calls the services in-process, so a token would protect nothing it does.

The remaining case, other OS users on a shared machine reaching the loopback port, is an unsupported deployment. **Revisit trigger:** binding to a non-loopback interface, or supporting multi-user machines. See `curation-log.md` for the standing decision.

```
###  Path: `/docs/agents/project-manifest/curation-log.md`

```md

# Curation Log

Why this manifest looks the way it does, and when it was last verified.
Read freely — Standing Decisions explains the deliberate gaps and conventions.
Written by the manifest curator and reviewer only; no other agent edits this file.

## Standing Decisions

| Date | Decision | Rationale |
|---|---|---|
| 2026-12-01 | Paralizer has no built-in store sync. A folder store may be kept under git, a sync tool, or local only; the user runs whatever tool they prefer. The cancelled built-in git sync (former Milestone 3) is not planned. | Owner decision. Keeps the store layer free of git state, credentials and conflict handling. Do not reintroduce sync-related fields (for example a registration `git` object) or "M3" seams. |
| 2026-12-02 | The local API has no per-session token. The Host/Origin/Content-Type guard plus the `127.0.0.1` binding is the defence. Revisit when the server binds to a non-loopback interface or multi-user machines become supported. | A same-user process can read any token, the CLI does not use HTTP, and the shared-machine case is unsupported; the cost would touch every route test. See `constraints.md` "Local API trust model". |
| 2026-12-02 | The check-to-use race on store trees (L-6) is an accepted risk. Revisit when Node offers a portable no-follow open, or a second writer of the store tree appears outside `FolderProjectStore`. | An attacker with write access to the store folder already controls its content, and `FolderProjectStore` is the single write funnel where a hardened open would go. See `constraints.md` "Folder Store Write Funnel". |

## History

### 2026-09-09 · Update · Manifest Curator v3.4.0

**Scope:** All six manifest section documents (`tech-stack.md`, `constraints.md`, `data-flows.md`, `api-surface.md`, `rest-api.md`, `gui-frontend.md`), the manifest index (`README.md`), and the out-of-manifest `AGENTS.md` (dispatched to AGENTS.md Curator v2.1.0).
**Commit:** `ddacee5` (branch `feature-repo-dialog`; working tree held the two finding-sink artefacts as uncommitted files — no source changes since the review passes)
**Baselines:** Commit `ddacee5`; every manifest document was treated as fully verified prose from the preceding Manifest Reviewer passes. This pass made no new discovery — it drew solely on the reconciled finding sinks.
**Coverage:** All 31 findings across both finding sinks reconciled and applied. No new claim verification was attempted beyond re-reading each finding's cited evidence pointer before editing. Cross-document propagation checked for each corrected subject (configure-credential nav, Operation labels, storage layout, negative-limit semantics). `constraints.md`, `api-surface.md`, `rest-api.md`, and `gui-frontend.md` sections not touched by a finding were not re-verified this pass.
**Changes:** `tech-stack.md` — corrected `files` field row to the curated per-subdirectory list; removed the stale `.npmignore` checklist item (findings 1, 2). `constraints.md` — added `MIN/MAX_CLONE_DEPTH` and `MIN/MAX_SERVER_PORT` rows to the Config Validation Constants table (finding 3). `data-flows.md` — rewrote flows 3, 4, 5 to remove false orchestrator invocations from plain HTTP endpoints; amended flow 6 DateModified condition; documented the missing `hasEmbeddedCredentials()` pre-check gap in flow 9; added `error-log.json` to the storage layout (flow 11); corrected credential success-log Operation labels in flow 14; fixed `configure-credential` navigation note in §12 (findings 7–13, 30 propagation). `api-surface.md` — corrected `ErrorLogListOptions.limit` negative-value semantics; added `PollingManager.restart()`; added `migrateWorkspaceFiles()`; fixed `ProjectWorkspace` re-export declaration; fixed `_promptPath`/`_promptNumber` parameter optionality; added `registerErrorLogRoutes`, `registerNotesRoutes`, `registerVersionRoute`; expanded GUI client section to document all namespaces including `api.version.get()` and `api.errorLog.sources()` (findings 14–20). `rest-api.md` — corrected polling upper-bound note; corrected negative-limit semantics; added `POST /api/repositories/:id/refresh-timestamp`; corrected workspace-create body field (`workspaceId`); added 400 to `PUT /api/projects/:id`; removed false filesystem-cleanup claim from `DELETE /api/projects/:id`; corrected `DELETE /api/projects/:id/workspaces/:wid` error codes; removed nonexistent 400 from workspace setup endpoint; added `GET /api/version` section (findings 5, 6, 21–27). `gui-frontend.md` — qualified "full re-render" claim; removed hardcoded API group count; corrected `configure-credential` navigation; added `api.errorLog.sources()` and `api.version.get()` to the client inventory (findings 28–31). `README.md` (manifest index) — removed stale `Last generated` date; added `curation-log.md` link (finding 6). `AGENTS.md` — dispatched to AGENTS.md Curator v2.1.0; "Architecture" Project Stats row corrected to include Error Log layer and separate Server/CLI (finding 4). Finding sinks `findings-gpt-terra.md` and `findings-claude-sonnet-5.md` retained — not deleted, as the user did not instruct deletion.
**Findings:** 7 high, 21 medium, 1 low — all 31 reconciled from the two external sinks. No findings rejected on re-verification (claude-sonnet-5 Pass 2 confirmed all gpt-terra findings held). Headline findings reconciled: false orchestrator flows in project/repository/workspace creation (7–9); credential guard gap (11); wrong credential-success operation labels (12); missing storage file (13); negative-limit semantics wrong in both `api-surface.md` and `rest-api.md` (14, 6); polling missing upper bound (5); multiple REST endpoint omissions and wrong error codes (21–27); GUI architecture overstated; configure-credential loses repo context (30).
**Notes:** Conditional Standing Decisions check: no conditional decisions exist — check declined. Finding sinks not deleted per instruction omission; curator will delete them on the user's instruction. `AGENTS.md` edit confirmed by dispatched agent.

### 2026-09-09 · Review · Manifest Reviewer v5.2.0

**Scope:** Continuation of the resolved manifest scope, focused on all `gui-frontend.md` architecture, router, route, API client, reusable component, utility, theme, lifecycle, title, and view-behavior claims against their JavaScript owners.
**Commit:** `ddacee5` (branch `feature-repo-dialog`; working tree had uncommitted CTX output and review artefacts)
**Baselines:** Commit `ddacee5`; `gui-frontend.md` contained partly verified unread prose from earlier passes, and this pass verified the remaining document against `gui/public/js/`. No commits exist in `ddacee5..HEAD`.
**Coverage:** Complete frontend-claim coverage for `gui-frontend.md`. Remaining work: `constraints.md`, cross-document contradiction/register/omission checks, class-naming documents, and root-document scope-drift checks.
**Changes:** none — review only.
**Findings:** 1 high, 2 medium, 1 low — 4 originated, 0 confirmed. Headline findings: `configure-credential` opens the repository list instead of the affected repository; the architecture falsely states all mutations re-render; the API group count is wrong; and live `sources`/`version` client methods are omitted.
**Notes:** Conditional Standing Decisions remain declined by the user; none exist. This source-review pass did not change application code.

### 2026-09-09 · Review · Manifest Reviewer v5.2.0

**Scope:** Continuation of the resolved manifest scope, focused on `rest-api.md`: every endpoint table, detailed request/response branch, and registered route across repositories, projects, workspaces, launch, branches, status, error log, credentials, polling, webserver URL, notes display, notes, and version.
**Commit:** `ddacee5` (branch `feature-repo-dialog`; working tree had uncommitted CTX output and review artefacts)
**Baselines:** Commit `ddacee5`; `rest-api.md` was previously partly reviewed and this pass verified its remaining claims against all source route statements. No commits exist in `ddacee5..HEAD`.
**Coverage:** Complete REST endpoint/table and described-branch coverage for `rest-api.md`. GUI behavioral claims, remaining constraints, class-naming documents, and cross-document register/omission/contradiction audits remain uncovered.
**Changes:** none — review only.
**Findings:** 1 high, 6 medium, 0 low — 7 originated, 0 confirmed. Headline findings: refresh-timestamp and version endpoints are omitted; workspace create uses `workspaceId`, not `id`; project deletion does not clean workspace files; and multiple endpoint table error-code lists do not match their handlers.
**Notes:** Conditional Standing Decisions remain declined by the user; none exist. This source-review pass did not change application code.

### 2026-09-09 · Review · Manifest Reviewer v5.2.0

**Scope:** Continuation of the resolved manifest scope, focused on the complete exported declaration inventory in `api-surface.md`: configuration, Git, Error Log, models, orchestration, storage, utilities, CLI, server, route registration, and GUI client.
**Commit:** `ddacee5` (branch `feature-repo-dialog`; working tree had uncommitted CTX output and review artefacts)
**Baselines:** Commit `ddacee5`; `api-surface.md` was partly verified in the prior passes and this pass checked its remaining declaration claims against their owning exported statements. No commits exist in `ddacee5..HEAD`.
**Coverage:** Complete declaration and signature coverage for `api-surface.md`. Deep behavioral verification, the cross-document contradiction sweep, source-wide register/omission checks, and remaining `rest-api.md`/`gui-frontend.md`/`constraints.md` claims remain uncovered.
**Changes:** none — review only.
**Findings:** 0 high, 7 medium, 0 low — 7 originated, 0 confirmed. Headline findings: ErrorLog negative-limit behavior is wrong; public polling restart and workspace migration APIs are omitted; workspace type re-export and setup helper optionality are misdocumented; route registrations and most GUI client APIs are omitted.
**Notes:** Conditional Standing Decisions remain declined by the user; none exist. This declaration-focused pass did not run a code-mutating command.

### 2026-09-09 · Review · Manifest Reviewer v5.2.0

**Scope:** Continuation of the resolved manifest scope, focused on fully verifying all 14 flows in `data-flows.md` against their owning CLI, server, route, orchestration, git, storage, model, and GUI statements.
**Commit:** `ddacee5` (branch `feature-repo-dialog`; working tree had uncommitted CTX output and review artefacts)
**Baselines:** Commit `ddacee5`; `data-flows.md` was previously explicitly unverified. No commits exist in `ddacee5..HEAD`.
**Coverage:** All `data-flows.md` endpoint, control-flow, branch, literal, and storage-layout claims were verified. The broader Pass 1 gaps in `api-surface.md`, `rest-api.md`, `gui-frontend.md`, `constraints.md`, class-naming documents, register, omission, and contradiction audits remain.
**Changes:** none — review only.
**Findings:** 4 high, 3 medium, 0 low — 7 originated, 0 confirmed. Headline findings: the project/repository/workspace creation flows incorrectly claim their ordinary HTTP endpoints invoke filesystem orchestrators; credential injection is active but its documented guard is absent; the branch timestamp and credential success-operation claims are wrong; and the storage layout omits `error-log.json`.
**Notes:** Conditional Standing Decisions remain declined by the user; none exist. `npm test` passed during this continuation.

### 2026-09-08 · Review · Manifest Reviewer v5.2.0

**Scope:** Resolved: manifest documents `README.md`, `tech-stack.md`, `api-surface.md`, `data-flows.md`, `constraints.md`, `rest-api.md`, and `gui-frontend.md`; routed `AGENTS.md`, `CLAUDE.md`, and `.context/project-folder-structure.md`; class-naming documentation candidates under `docs/agents/implementation-history/`; no diagrams found. Covered: the manifest index, packaging, config-validation, polling, credential-options, routing, architecture-stat, CTX, and limited unread-prose claims. Uncovered documents and categories are stated in the report.
**Commit:** `ddacee5` (branch `feature-repo-dialog`; working tree had uncommitted CTX output and review artefacts)
**Baselines:** Commit `ddacee5`; unread prose established by `git diff main...HEAD -- docs/agents/project-manifest`: `api-surface.md`, `gui-frontend.md`, and `rest-api.md` were new relative to `main` and received targeted checks. Other manifest prose was not treated as unread solely because an earlier pass exists.
**Coverage:** Partial. Claim inventory and targeted source verification covered `README.md`, `tech-stack.md`, `constraints.md`, `rest-api.md`, parts of `api-surface.md`/`gui-frontend.md`, and `AGENTS.md`; `data-flows.md`, the remaining claim categories, contradiction comparison, and class-naming history documents were not reached.
**Changes:** none — review only.
**Findings:** 4 high, 1 medium, 1 low — 2 originated, 4 confirmed from the independent `claude-sonnet-5` finding sink. Headline findings: the documented npm `files` field and `.npmignore` checklist are stale; `AGENTS.md` omits the Error Log architecture layer; config validation bounds are omitted; polling's documented missing maximum contradicts the route; and the manifest index retains superseded date metadata.
**Notes:** Conditional Standing Decisions were declined by the user; no conditional decisions exist. `ddacee5..HEAD` contains zero commits, so the preceding review's commit baseline was not invalidated; no reverted-decision leads appeared in `main..HEAD`.

### 2026-09-08 · Review · Manifest Reviewer v5.2.0

**Scope:** Resolved scope: the manifest directory (all 7 documents plus this log, which did not yet exist), the change set since `main` (`api-surface.md`, `gui-frontend.md`, `rest-api.md`), and routed documents (`AGENTS.md`/`CLAUDE.md`). No diagrams or other class-naming documents were found. Covered in full: `tech-stack.md`, `AGENTS.md`. Covered in part: `constraints.md`, `api-surface.md`, `rest-api.md`, `gui-frontend.md`, `README.md` (link/existence check only). Not covered: `data-flows.md`.
**Commit:** ddacee5 (branch `feature-repo-dialog`; working tree had uncommitted changes limited to `.context/`-generated files, not manifest source)
**Baselines:** Commit `ddacee5`. Unread prose established by diffing the manifest against `main` (merge-base `11ff152`): `api-surface.md`, `gui-frontend.md`, and `rest-api.md` carry genuinely new, never-reviewed prose; `tech-stack.md`, `constraints.md`, `data-flows.md`, and `README.md` were unchanged since `main` but treated as fully unread in this pass since no prior `curation-log.md` entry existed to certify otherwise.
**Changes:** none — review only.
**Findings:** 3 high, 1 medium, 0 low — 4 originated, 0 confirmed. Headline findings: (1) `tech-stack.md`'s `files`-field table row no longer matches `package.json` — the actual field is a curated per-subdirectory list that already excludes compiled test artefacts; (2) `tech-stack.md`'s pre-publish checklist tells an agent to add a `.npmignore` that already exists with the exact content requested; (3) `constraints.md`'s Config Validation Constants table omits the `MIN`/`MAX_CLONE_DEPTH` and `MIN`/`MAX_SERVER_PORT` constants that gate `cloneDepth`/`serverPort` in `loadConfig()`; (4) `AGENTS.md`'s Project Stats "Architecture" row drops the Error Log layer that `tech-stack.md`'s own Layered Architecture section lists as the 3rd of 7 layers.
**Notes:** First pass — no prior `curation-log.md` existed, so this entry establishes the baseline for future passes. Conditional Standing Decisions: none exist yet, so the pre-pass check was not applicable (nothing to ask about). `data-flows.md` (all 14 flows) was not verified against source and remains the largest coverage gap for a follow-up pass. The report and this pass's finding sink (`findings-claude-sonnet-5.md`) are scaffolding for the user to dispatch fixes from and delete afterward — nothing in the manifest depends on either.

```
###  Path: `/docs/agents/project-manifest/data-flows.md`

```md
# Key Data Flows

## 1. Application Startup (CLI)

```
index.ts (entry point)
  └→ loadConfig()                         # Read config.json from tool root
  └→ initializeStorage(config)            # Create storage dirs + seed files (idempotent)
  └→ Instantiate managers:
       RepositoryManager(config)
       ProjectManager(config, repoManager)
       WorkspaceManager(projectManager)
       ErrorLogManager(config)
  └→ Instantiate orchestrators:
       WorkspaceOrchestrator(config, projectManager, workspaceManager, repoManager)
       ProjectOrchestrator(config, projectManager, workspaceOrch)
       RepositoryOrchestrator(config, projectManager, repoManager)
       BranchOrchestrator(config, projectManager, workspaceManager)
  └→ Interactive CLI menu loop
```

## 2. Application Startup (GUI Server)

```
startServer(serverConfig)
  └→ Resolve configPath once (config.configPath ?? getConfigPath())
  └→ Instantiate managers (same as CLI, including ErrorLogManager(config)) plus one shared StoreRegistry(configPath), StoreOrchestrator, StoreMaterializeOrchestrator
  └→ Migrate workspace files; log store statuses: "[repo-parallelizer] Project stores: <id> (<status>), ..." (read-only, no auto-regeneration)
  └→ Instantiate Router
  └→ Register all REST routes via register*Routes() helpers
  └→ PollingManager.start(intervalSeconds)    # Begin periodic git status polling
  └→ http.createServer() → Router.handle() + serveStatic()
  └→ Listen on serverPort (default 4200)
```

## 3. Create a Project

```
User → POST /api/projects { name, repositoryIds, description?, id? }
  └→ ProjectManager.create()                  # Validate IDs, assertIdFree() (owning store + orphaned workspace folder), then write via the target store's backend (default store unless storeId given)
       └→ Auto-creates STABLE workspace entry with current timestamp
  └→ Return persisted ProjectData record
```

> **Filesystem setup is separate:** `POST /api/projects` only persists the project record — it does not clone repositories or write workspace files. Call `POST /api/projects/:id/workspaces/:wid/setup` afterward to initialize the workspace on disk.

## 4. Add a Repository to a Project

```
User → POST /api/projects/:id/repositories { repositoryId }
  └→ ProjectManager.addRepository()           # Append repo ID to project data
  └→ Return updated ProjectData record
```

> **No clone or workspace regeneration here:** `POST .../repositories` only appends the repository ID to the project's data record. Cloning and artefact-set regeneration (`.code-workspace` plus the three generated index files, via `WorkspaceArtifactsOrchestrator.regenerateProject()`) are performed by `RepositoryOrchestrator.addRepositoryToProject()`, which is invoked by a separate orchestration path (not by this REST endpoint) and is not yet wired into any live route as of this WP.  
> To clone the newly-added repository into existing workspaces after adding it, use the workspace setup endpoint for each workspace.

## 5. Create a Workspace

```
User → POST /api/projects/:id/workspaces { workspaceId, description? }
  └→ WorkspaceManager.create()                # Validate ID, add workspace entry
  └→ Return persisted WorkspaceInfo record
```

> **Filesystem setup is separate:** `POST /api/projects/:id/workspaces` only persists the workspace record. Call `POST /api/projects/:id/workspaces/:wid/setup` to clone repositories and generate the on-disk artefact set. That endpoint invokes `WorkspaceOrchestrator.createWorkspace()`, which runs the clones and then calls the injected `WorkspaceArtifactsOrchestrator.regenerateWorkspace()` — producing the `.code-workspace` file and the three generated index files (`README.md`, `AGENTS.md`, `CLAUDE.md`) together, rather than the `.code-workspace` file alone.

## 6. Branch Switch (Multi-Repository)

```
User → POST /api/projects/:id/workspaces/:wid/branches/switch { assignments: { repoId: branchName } }
  └→ BranchOrchestrator.switchBranches()
       └→ For each repoId in assignments (concurrent via Promise.all):
            branchExists(repoPath, branchName)?
              ├→ yes: switchBranch(repoPath, branchName)   # git checkout
              └→ no:  createBranch(repoPath, branchName)   # git checkout -b
            └→ On failure: scan stderr for conflict patterns
       └→ WorkspaceManager.update() → set DateModified  (only when at least one switch succeeded)
       └→ Return BranchSwitchResult { results: { [repoId]: { success, conflict, error? } } }
```

## 7. Git Status Polling

```
PollingManager.start(intervalSeconds)
  └→ setInterval:
       └→ For each project in ProjectManager.list():
            For each workspace in WorkspaceManager.list():
              For each repository in project.Repositories:
                fetchAndGetStatus(repoPath)    # git fetch + status snapshot
                └→ Store result in internal Map keyed by repoPath
       └→ persistLastActivity()               # post-sweep: compute max lastActivity per
                                              # project and call updateLastActivity(); no-ops
                                              # for projects with all-null lastActivity values
```

`refreshWorkspace()` (on-demand polling) also calls `persistLastActivity()` after its fetch sweep so that `ProjectData.LastActivity` stays current after any single-workspace refresh.

> **Timestamp comparison note:** `persistLastActivity()` finds the maximum `lastActivity` via lexicographic string comparison, which is correct only when all ISO 8601 timestamps share a consistent timezone offset (always `Z` for git commit timestamps normalised by the git layer). Do not mix timezone offsets without updating this method.

```
User → GET /api/projects/:id/workspaces/:wid/status
  └→ For each repository in project:
       pollingManager.getStatus(repoPath)      # Return cached GitStatusInfo or null
  └→ Response: { [repoId]: GitStatusInfo | null }
```

## 8. GUI SPA Navigation

```
Browser → hash change (e.g. #/projects/my-app)
  └→ Router._resolve(hash)
       └→ Match against registered patterns
       └→ Extract named params (e.g. { id: "my-app" })
       └→ Router._render(viewFn, params)
            └→ Call previous view's cleanup function (if any)
            └→ Clear #app container
            └→ viewFn(container, params)        # View builds DOM + fetches API data
            └→ Store returned cleanup function (if any)
```

## 9. Credential-Bearing Git Operation (Private Repository)

```
Orchestrator receives a repo URL (e.g. https://github.com/org/private.git)
  └→ resolveCredential(url, config.gitCredentials, repo.credentialId)?
       │  # Looks up GitCredentialEntry[] by credentialId, or auto-selects
       │  # the sole entry whose host matches extractHost(url)
       ├→ found: injectCredentialToken(url, credential.token)
       │         # Returns https://ghp_token@github.com/org/private.git
       │         # Token injected via WHATWG URL API (percent-encoded, not string concat)
       └→ absent: pass original URL (auth will fail fast — GIT_ASKPASS=echo)
  └→ cloneRepository(injectedUrl, destination, options)
       └→ runGit(['clone', injectedUrl, ...])
            └→ spawn() env: { GIT_TERMINAL_PROMPT:'0', GIT_ASKPASS:'echo' }
  └→ On error (result.stderr contains 'auth'):
       └→ stripEmbeddedCredentials(result.stderr)  ← REQUIRED before surfacing
            # Removes ghp_token from error string before logging / API response
```

**Credential injection rules (standing constraints):**
- `injectCredentialToken()` must only be called immediately before a git subprocess call — never stored or passed through API boundaries.
- `stripEmbeddedCredentials()` must be applied to any `GitResult.stderr` and `Error.message` before the string is logged or returned in an API response.
- **Embedded credentials are stripped at the manager boundary, not in the orchestrators:** `RepositoryManager.add()`/`update()` call `hasEmbeddedCredentials(url)` and store the `stripEmbeddedCredentials()` result, so a persisted repository URL never carries credentials. The clone orchestrators (`WorkspaceOrchestrator`, `RepositoryOrchestrator`) therefore proceed directly to `resolveCredential()` + `injectCredentialToken()` without their own pre-check; any new code path that takes a URL from outside the manager (user input, a store-sourced reference) must run `hasEmbeddedCredentials()` first and decide explicitly whether to strip and re-inject or reject.

---

## 10. Workspace Setup — Clone Failure Error Propagation

```
WorkspaceOrchestrator.createWorkspace() on clone failure:
  └→ cloneRepository() → GitResult.stderr  (e.g. "fatal: Authentication failed for https://...")
       └→ [FUTURE WP — MANDATORY] stripEmbeddedCredentials(gitResult.stderr)
            # Must be applied before assigning to OrchestrationRepoResult.error
            # Prevents PAT exposure when credential injection is active
       └→ OrchestrationRepoResult.error = (sanitised) stderr string
  └→ API response: { failures: [{ repositoryId, error }] }
  └→ Browser (project-detail.js):
       for (const failure of failures):
         showToast(`Failed to clone "${failure.repositoryId}": ${failure.error}`, 'error', 8000)
         # message set via textContent — NOT innerHTML — so server-controlled strings are XSS-safe
```

**Standing security rule:** Once credential injection is active, `stripEmbeddedCredentials()` (from
`src/git/git-credentials.ts`) **must** be applied to `gitResult.stderr` in
`workspace-orchestrator.ts` and `repository-orchestrator.ts` before the string is assigned to
`OrchestrationRepoResult.error` / `WorkspaceCloneResult.error`. This is a blocking prerequisite for
the credential injection WP — without it, PATs will appear in API JSON responses and the browser
toast UI.

---

## 11. Storage File Layout

```
{storageFolder}/
  ├── repositories.json              # { Repositories: [...], SchemaVersion: 1 }
  ├── projects-index.json            # { Projects: [{ Id, Name }], SchemaVersion: 1 }
  ├── error-log.json                 # { Entries: [...], SchemaVersion: 1 }
  ├── projects/
  │    └── {project-id}.json         # Full ProjectData (workspaces embedded)
  ├── stores-state/                  # Created lazily on first write; one file per folder store (Milestone 2)
  │    └── {store-id}.json           # StoreLocalState: Activity, Notes, aliases, snapshot, reviewed fingerprint; quarantined as .corrupt-{timestamp} if unreadable
  ├── repository-files/              # Created lazily, one store per repository with ≥1 custom file
  │    └── {repo-id}.json            # { Files: [...], SchemaVersion: 1 } — RepositoryFileManager, Milestone 2
  └── repositories/                  # Created lazily, only for repositories with InfoSync.Enabled
       └── {repo-id}/                # Managed main folder — a partial, sparse-checkout clone
            └── .workspace/
                 ├── info.json       # RepositoryInfoFile — see §16
                 ├── README.md       # Generated, not data — see §16
                 └── files/          # Committed-to-git file tree — see §17 (Milestone 2)
                      └── {path}     # One entry per RepositoryFile.Path, write-only-if-changed

{projectsFolder}/
  └── {project-id}/
       ├── {project-id}-STABLE.code-workspace    # VS Code workspace file
       ├── {project-id}-DEV.code-workspace       # (per workspace)
       └── STABLE/
            ├── README.md                         # Generated index (marker-fenced — see api-surface.md)
            ├── AGENTS.md                         # Generated index + agent-directives block
            ├── CLAUDE.md                         # Generated "@AGENTS.md" pointer
            ├── {repo-slug}/                      # Git clone
            └── ...
       └── DEV/
            ├── README.md / AGENTS.md / CLAUDE.md # Same three generated files (per workspace)
            ├── {repo-slug}/                      # Git clone
            └── ...
```

> **Generated index files:** as of `WorkspaceOrchestrator.createWorkspace()`'s migration onto `WorkspaceArtifactsOrchestrator` (the production-reachable path via `POST .../setup`), the three files above are written alongside the `.code-workspace` file for every workspace whose folder exists on disk. They are absent for a workspace that has not yet been set up. See the Orchestration section of `api-surface.md` (`workspace-index.ts`, `workspace-artifacts.ts`) for the rendering/merge/write-guard contract, and §12 below for how their status feeds into the health check.

> **Repository custom files store:** `{storageFolder}/repository-files/{repo-id}.json` is `RepositoryFileManager`'s per-repository data document (Milestone 2) — the repository-level counterpart to project custom files, which live inline in `projects/{project-id}.json` (`CustomFiles`) instead of their own per-aggregate file. Keeping it as a separate per-repository JSON document, rather than embedding `Files` in `repositories.json`, keeps the frequently re-read `repositories.json` small. `repositories.json` itself is never read or written by this manager. See `api-surface.md`'s `repository-file.ts` / `repository-file.manager.ts` entries for the model and CRUD contract.

> **Store local state:** `{storageFolder}/stores-state/{store-id}.json` is the machine-local overlay of one folder store (`StoreLocalState`, `api-surface.md`). It is written atomically on every effective change, never travels with the store, is never deleted when a store is unregistered, and an unreadable copy is renamed to `{store-id}.json.corrupt-{timestamp}` on the next write (never overwritten) so Notes survive corruption.

> **Managed main folder:** unlike every path above, `{storageFolder}/repositories/{repo-id}/` is **not** a per-workspace artefact — it is a single, repository-level clone shared across every project/workspace that contains the repository (or none at all). It exists only while `Repository.InfoSync.Enabled` is `true` for that repository, and is removed when sync is disabled, the managed clone is recreated, or the repository itself is deleted (§15). See §16 for its full lifecycle.

---

### 11a. Folder Store Layout and Write Order

A folder store (`FolderProjectStore`) lives at a registered root: `.workspace/store.json` (marker, written only by `writeMarker()`; read by `readStoreMarkerAt()` in `store-marker-reader.ts`), `.workspace/projects/{id}/project.json` and `.workspace/projects/{id}/custom-files/{id}/{FileName}`. `LastActivity` and `Notes` never enter this tree; they live in the machine-local `stores-state/{storeId}.json` via `StoreLocalState`.

`write(project)`: assert writable (status `ready`) -> check alias write collisions (`StoreConflictError`) -> translate local repository IDs to store IDs -> serialise -> write content files atomically -> write `project.json` atomically -> remove orphaned content files (symlinks unlinked, not followed). An interruption leaves the old or the new `project.json`. `rename()` writes the new directory, removes the old one, then re-keys local state; `remove()` deletes the directory and the local-state entries. `read(id)` reverses the alias translation, validates via `parseProject()` and merges local state.


### 11a-bis. ProjectManager Persistence Routing

`ProjectManager` owns no persistence of its own. Every read resolves the owning backend via `StoreRegistry.locate()`/`backendOf()` (a project in an unavailable store throws `StoreUnavailableError`); every mutator reads the project, edits it and writes it back through that backend, then refreshes the registry's last-known snapshot with the pre-write fingerprint. `create()` picks the target store (default when omitted) and requires it to be available and writable; `create()` and `rename()` first call `assertIdFree()`, which rejects IDs owned by any store and IDs whose `{projectsFolder}/{id}` workspace folder exists without a visible owner (disconnecting a store releases only the registry entry, so the folder keeps the ID reserved). `updateLastActivity()` goes through `backend.writeLocalState()` and is silent when the store is unavailable. `assertWritable()` is the pre-check for callers that must fail before side effects.

**Notes routing (machine-local for folder stores).** For a folder-store project, `Notes` live only in the machine-local overlay (`stores-state/{storeId}.json`), never in `project.json`; default-store projects keep them inline. `WorkspaceManager.update()` calls `setWorkspaceNotes()` when `changes` carry `Notes` and no `Description` (no `DateModified` bump on a folder store, `project.json` bytes unchanged), and `updateWorkspace()` otherwise (Description to `project.json` with dates bumped, Notes to the overlay). `renameWorkspace()` writes the shared record, then re-keys the overlay entry; `removeWorkspace()` clears it. All overlay writes go through `applyLocalNotes()`, a no-op for the default store. `getById()`, `list()` and `WorkspaceManager.list()` return notes from the overlay, so `GET /api/notes` covers both store kinds.

**Moving a project (`moveToStore`).** Resolve source (resuming an interrupted move via `StoreRegistry.holdersOf()`) and target, require target `ready` and source writable, `target.write()` plus `target.writeLocalState()` (Notes, LastActivity), read back and compare, then `source.remove()`. Verification failure removes the partial target copy; a later failure leaves both copies and the next call resumes. Moving into the default store writes the legacy layout with Notes inline. Notes lifecycle: default to folder moves inline notes into the overlay, folder to default restores them inline, folder A to B re-keys them, removing a project clears its overlay entry, and a new project reusing the ID in another store starts with no notes.

### 11b. Store Registry: Configuration Re-read and Snapshot Rules

`StoreRegistry` keeps no cache. With a `configPath`, each public call (1) re-reads `stores` from `config.json` via `parseStores()`; (2) on a read or validation error falls back to the startup `config.stores` and warns once per distinct message; (3) builds the default backend, then one `FolderProjectStore` per registration in order (a registration resolving to the same real path as an earlier one is flagged `duplicateOf` and becomes `path-conflict`). Mutations (`registerStore`/`updateRegistration`/`unregisterStore`) validate with `parseStores()`, call `saveConfigField('stores', ..., configPath)` and then update `config.stores` in place; without `configPath` only the in-memory list changes.

**Reads never write.** `listAllProjects()`, `listStores()`, `locate()` and the other readers leave `stores-state/` byte-identical. The last-known project snapshot (the ID reservation source while a registered store is unavailable) is written only by `refreshSnapshot()`.

**Own-write protocol (callers, e.g. the project manager rewiring):** `fp = registry.fingerprintOf(storeId)` before the write, perform the write, then `registry.refreshSnapshot(storeId, { fingerprintBefore: fp })`. The reviewed fingerprint advances to the new content only if it equalled `fp`, so a foreign change already pending review stays flagged (`contentChangedSinceReview`). Create and connect use `acknowledge()` instead.

### 11b-bis. Store Re-point Trust Flow (`editStore`)

`StoreOrchestrator.editStore(id, { path, trustAcknowledged })` is the single place that decides whether a `path` change is a real re-point.

1. The orchestrator resolves the new path; one resolving to the store's current folder is a plain edit and needs no acknowledgement.
2. A different folder without `trustAcknowledged === true` (strict) throws `StoreTrustRequiredError` **before any write**; the error carries the trust warning (as `message`) and the `preview` of the target folder (custom files flagged `autoExecuting` where `isAutoExecutingConfigPath()` matches).
3. Neither surface pre-checks, since only the orchestrator knows whether the path is a re-point; each translates the typed error into its own output and forwards the caller's flag unchanged:
   - **REST** (`PUT /api/stores/:id`): answers 400 with `{ error, trustWarning, preview }`; the client re-sends with `trustAcknowledged: true` after the user reviews the preview.
   - **CLI** (`paralizer storage edit --path`): passes `trustAcknowledged: values.trust === true`; on `StoreTrustRequiredError` writes the warning to stderr and `formatPreview(err.preview)` to stdout (auto-running files suffixed ` [AUTO-RUN CONFIG]`), then `Nothing was changed. Review the preview, then re-run with --trust.` to stderr and exits `1`. Other errors propagate. Scripts that re-point must add `--trust`.
4. Audit (`store-audit`): accepted edits (including trusted re-points) are logged by `editStore` as `edit-store`; `moveProject` writes a `move-project` entry keyed to the target store with the source store in the details, and `regenerateStore` writes `regenerate-store` (see 11c).

### 11c. Store Materialize and Store-Wide Regeneration

`StoreMaterializeOrchestrator` (routed via `/api/stores/:id/materialize` and `/api/stores/:id/regenerate`) re-creates a connected store's projects on this machine.

1. **Preview** (`previewMaterialize`): read each project via `FolderProjectStore.readStoreSide()` (store-side repository IDs), classify references against local repositories and the store's machine-local alias map, add warnings, return with the SCP-versus-https help text. Writes nothing.
2. **Apply** (`applyMaterialize(storeId, resolutions)`): re-plan, validate resolutions, then per row: `match`/`aliased` unchanged; `create` -> `RepositoryManager.add` (safe URL only, no credential); `alias` -> alias map `validateSet` then write to `stores-state/{storeId}.json`; `create-as` -> checks, add under the chosen local ID, then alias (rolled back on failure). Rejected or missing resolutions leave the row `blocked` with a reason. Audit entries (`store-audit`): `materialize-store`, `set-alias`. Preview, apply and regenerate answer 409 (`StoreUnavailableError`) for an unavailable store (folder removed, invalid marker) and 404 for an unknown one; the default store yields empty rows.
3. **Regenerate** (`regenerateStore`, also run best-effort at the end of apply): per project, `getById` then `regenerateWorkspace(projectId, workspaceId)` per workspace, each isolated; failures are collected as `failed` entries (`workspaceId: '*'` for a project that cannot be read) and logged as `store-regenerate` warnings. Each run also writes one `regenerate-store` audit entry (`store-audit`) with the store ID and the project, refreshed and failed counts. Repository IDs missing from the repository store are skipped silently by `regenerateWorkspace`, so the project renders with local IDs only after aliases/creates are applied.
4. **Not set up:** the apply result lists workspaces lacking a `.git` clone for some project repository; cloning is the existing per-workspace setup action.

**CLI entry points:** all CLI groups share one service graph from `src/cli/store-services.ts`, in two layers. `createCoreServices()` loads config once and builds the `StoreRegistry` with `getConfigPath()`, so every group (`custom-files`, `directives`, `repo-files`, `repo-roles`, `storage`, `regenerate`) sees stores registered under `PARALIZER_CONFIG_PATH`; it also wires the error log, which the older groups previously lacked. `createStoreServices()` composes the two store orchestrators on top for `paralizer storage ...` and `paralizer regenerate --store <id>`.


## 12. Workspace Health Check

```
User → GET /api/projects/:id/workspaces/:wid/health
  └→ projectManager.getById(projectId)          # 404 if project unknown
  └→ workspaceManager.getById(projectId, wid)   # 404 if workspace unknown
  └→ fs.existsSync(workspaceFolder)?
       ├→ false (uninitialized): sendJson 200 { healthy: true, issues: [] }
       └→ true (initialized):
            checkWorkspaceHealth(projectId, workspaceId, projectsFolder, repositoryIds,
                                 errorLogManager)
              └→ Check 1: fs.existsSync(getWorkspaceFilePath(...))
                   └→ absent → issue { type: 'workspace-file-missing', severity: 'warning',
                                        fixAction: 'regenerate-workspace-file' }
              └→ Check 2: for each repoId in repositoryIds:
                   fs.existsSync(path.join(projectsFolder, projectId, wid, repoId, '.git'))
                   └→ absent → issue { type: 'repository-not-cloned', severity: 'warning',
                                        fixAction: 'setup-workspace', repositoryId }
              └→ Check 3: checkIndexFileStatus(projectsFolder, projectId, workspaceId)
                   (read-only probe from workspace-index.ts — see §5/Orchestration docs;
                    already returns empty arrays for an uninitialized workspace)
                   ├→ missing.length > 0    → issue { type: 'workspace-index-missing',
                   │                                   severity: 'warning',
                   │                                   fixAction: 'regenerate-workspace-file' }
                   └→ unmanaged.length > 0  → issue { type: 'workspace-index-unmanaged',
                                                       severity: 'warning', fixAction: 'none' }
              └→ Check 4 (when errorLogManager provided):
                   errorLogManager.list({ source: 'credentials' })
                   └→ Filter to entries scoped to this workspace (matching ProjectId + WorkspaceId)
                   └→ De-duplicate by RepositoryId, keeping only the most recent entry per repo
                        (list() returns entries newest-first)
                   └→ For each most-recent entry:
                        ├→ Severity: 'error'  → issue { type: 'credential-missing',
                        │                               severity: 'warning',
                        │                               fixAction: 'configure-credential',
                        │                               repositoryId }
                        └→ Severity: 'info'   → suppress (stale badge resolved — see §14)
              └→ Return WorkspaceHealthReport { healthy: issues.length === 0, issues }
            sendJson 200 WorkspaceHealthReport
```

**GUI integration:**
- `project-detail.js`: health fetched in parallel with status for all initialized workspaces via `Promise.allSettled`. Failing fetches degrade gracefully (health cell left empty).
- `workspace-detail.js`: health report fetched on initial load and every poll cycle. Unhealthy workspaces render a `.health-alert` card with per-issue rows and fix action buttons. A `workspace-file-missing` or `workspace-index-missing` issue renders a **"Regenerate Files"** button (`fixAction: 'regenerate-workspace-file'`, relabelled from "Regenerate File" — the button calls `POST .../regenerate-workspace-file`, which regenerates the full artefact set: `.code-workspace` plus all three generated index files). A `workspace-index-unmanaged` issue (`fixAction: 'none'`) renders as a message row with no button. A `credential-missing` issue renders a **"Configure"** button (`fixAction: 'configure-credential'`) that navigates to `#/repositories` (the repositories list — the affected repository ID is not preserved in the navigation).

---

## 13. Regenerate Workspace File

```
User → POST /api/projects/:id/workspaces/:wid/regenerate-workspace-file
  └→ projectManager.getById(projectId)          # 404 if project unknown
  └→ workspaceManager.getById(projectId, wid)   # 404 if workspace unknown
  └→ fs.existsSync(workspaceFolder)?
       └→ absent → sendError 400 "Workspace folder does not exist. Run setup first."
  └→ workspaceArtifactsOrchestrator.regenerateWorkspace(projectId, workspaceId)
       ├→ generateWorkspaceFile(...)            # writes .code-workspace (unconditional)
       └→ writeWorkspaceIndexFiles(...)          # writes/merges README.md, AGENTS.md, CLAUDE.md
  └→ sendJson 200 { success: true }
```

**No git operations are performed.** This endpoint regenerates the `.code-workspace` file and the three generated index files via the `WorkspaceArtifactsOrchestrator` choke-point (see `api-surface.md`) — it performs no cloning. All repository clones remain untouched. Use `POST .../setup` to clone missing repositories.

---

## 13a. Agent Directives (data layer)

```
ProjectManager.add/update/removeDirective(projectId, scope, ...)
  └→ resolveDirectiveScope()      # scope required; project -> ProjectData.Directives, workspace -> ProjectWorkspace.Directives (own-property lookup)
  └→ validateDirectiveInput()     # normaliseSingleParagraph + duplicate + count limit
  └→ persist in projects/{id}.json (Directives); refresh DateModified (directive, project, and workspace for workspace scope)
```

Directives are stored inline in the project JSON (no separate store file), so they travel with `renameWorkspace()` and disappear with `removeWorkspace()`. A legacy record without `Directives` lists `[]`. As of WP-012 the generated-file rendering consumes them: `buildIndexContext()` passes the texts (stored order) as `projectDirectives`/`workspaceDirectives`, and `renderAgentDirectives()` appends them (via `sanitiseListText()`) to the single `## Agent Directives` list of `AGENTS.md`.

## 13a-2. Repository Roles (data layer)

```
ProjectManager.setRepositoryRole(projectId, repositoryId, text)
  └→ repository must be listed in ProjectData.Repositories (else NotFoundError)
  └→ validateRepositoryRole()     # '' = clear; else normaliseSingleParagraph, max 500
  └→ persist in projects/{id}.json (RepositoryRoles); empty map is deleted; refresh DateModified
ProjectManager.removeRepository() └→ drops the repository's RepositoryRoles entry
```

Roles are per-project and optional, stored inline in the project JSON (the global `Repository` and the `.workspace/info.json` sync payload are untouched). A legacy record without `RepositoryRoles` reads as `{}`. Data layer only as of WP-011: nothing renders the roles yet.

## 13b. Custom Files Sync

```
Triggers: POST/PUT/DELETE /api/projects/:id/custom-files[/:fileId]
          + every existing regenerateWorkspace()/regenerateProject() caller (setup, project/workspace/repo edits, regenerate)
  └→ projectManager.add/update/removeCustomFile()     # validate + persist in projects/{id}.json (CustomFiles)
  └→ (PUT with changed Directory/FileName, or DELETE)
       workspaceArtifacts.removeCustomFileCopies(projectId, previousDefinition)
         └→ per workspace: guard chain → rm file → prune empty dirs up to the workspace root
  └→ workspaceArtifacts.regenerateProject(projectId)
       └→ per workspace: writeWorkspaceIndexFiles() (AGENTS.md "Custom Files" = ListInAgents rows)
                         writeCustomFiles()            (mkdir -p, overwrite, chmod 755 for scripts)
```

The CLI (`paralizer custom-files add|update|delete`) runs the same chain in-process: it loads `config.json`, builds the managers and the orchestrator itself (no running server needed), and calls the same `ProjectManager` + choke-point methods. Exit code 2 signals "saved, but sync failed".

The folder-must-exist rule applies: an uninitialised workspace receives nothing until it is set up (setup regenerates artefacts). Local edits to a copy are overwritten; removal is driven by the stored definition, not a separate ledger of written files.

> **Repository info sync shares the same choke-point.** Every `regenerateWorkspace()`/`regenerateProject()`/`regenerateForRepository()` call above also runs `RepositoryInfoSyncOrchestrator.syncRepository()` for each resolved repository (`regenerateForRepository()` runs it once up front, independent of project membership) — so a custom-files add/update/delete, a project/workspace/repository edit, or a manual regenerate all keep `.workspace/info.json` current as a side effect, with no separate trigger wiring. See §16.

> **Sibling workspaces listing in `AGENTS.md`:** `WorkspaceArtifactsOrchestrator.buildIndexContext()` fills `WorkspaceIndexContext.siblingWorkspaces` via `buildSiblingWorkspaceRows()`, deriving one row per entry of `project.Workspaces` (STABLE first, then alphabetical; `../<id>` folder, `path.join(projectsFolder, projectId, id)` absolute path, GUI URL) with no filesystem access. During a rename the new ID is listed and the old ID is excluded (recognised by its metadata matching the `workspaceMeta` override). `renderWorkspaceAgents()` renders the `## Workspaces` table into `AGENTS.md` only — never `README.md` — after the index body and before `## Custom Files`, and omits it when fewer than two workspaces exist. See `api-surface.md`.

> **Sibling refresh on workspace create, rename and delete:** because every workspace's `AGENTS.md` lists all siblings, a lifecycle change makes the other workspaces' tables stale. After the primary mutation (and, for rename/delete, after the existing artefact block) the change calls `WorkspaceArtifactsOrchestrator.refreshProjectIndexes(projectId)` best-effort, which rewrites only the index files of every workspace of the project. There are two trigger sites: (1) the REST handlers `POST /api/projects/:id/workspaces`, `PUT .../workspaces/:wid/rename` and `DELETE .../workspaces/:wid` (the GUI path), via the router-local `refreshSiblingsBestEffort()` helper; delete only refreshes when `workspaceManager.remove` succeeded, so a 404 triggers nothing; and (2) the last step of `WorkspaceOrchestrator.renameWorkspace()` and `deleteWorkspace()`. The REST routes do **not** call those orchestrator methods (they rename/delete the record only and carry their own refresh), so the two sites never double-fire. The refresh runs even when the preceding artefact block threw, and never changes the response or throws out of the orchestrator: a thrown error or a `failed` entry is logged as a `warning` (Source `workspace-index`, Operation `refresh-siblings`). Project rename already regenerates every workspace and needs no extra trigger.

> **Repository Files listing in `AGENTS.md` (Milestone 2):** `writeWorkspaceIndexFiles()` now also renders a "Repository Files" table into `AGENTS.md` from `WorkspaceIndexContext.repositoryFiles` — `ListInAgents` files from sync-enabled repositories only, built with no filesystem check (so it stays accurate regardless of whether a teammate has pulled the file yet). `WorkspaceArtifactsOrchestrator` takes an optional, last constructor parameter (`repositoryFileManager?: RepositoryFileManager`) to populate this; as of WP-011, `src/cli/custom-files.ts` and the new `src/cli/repo-files.ts` both pass one through their `createDefault*Deps()` factories, so the section renders for both CLI paths' regeneration calls. `src/server/index.ts` passes the same `RepositoryFileManager` as the sixth constructor argument, so GUI-triggered and CLI-triggered regeneration produce the same context. See `api-surface.md`'s `workspace-index.ts`/`WorkspaceArtifactsOrchestrator` entries.

## 14. Credential Success Log Entry and Stale Badge Suppression

When a workspace setup or repository addition completes a **credential-based clone** (i.e. a credential was resolved and injected), both `WorkspaceOrchestrator.createWorkspace()` and `RepositoryOrchestrator.addRepositoryToProject()` write a success entry to the error log. The `Operation` value differs by call site:

```
Successful credential-based clone — WorkspaceOrchestrator:
  └→ errorLogManager.append({
         Severity: 'info',
         Source:   'credentials',
         Operation: 'workspace-setup',
         Context:  { ProjectId, WorkspaceId, RepositoryId },
         Message:  'Credential used successfully for clone.',
     })

Successful credential-based clone — RepositoryOrchestrator:
  └→ errorLogManager.append({
         Severity: 'info',
         Source:   'credentials',
         Operation: 'add-repository',
         Context:  { ProjectId, WorkspaceId, RepositoryId },
         Message:  'Credential used successfully for clone.',
     })
```

This entry serves as a **badge-suppression signal** for `checkWorkspaceHealth()` (§12, Check 3). The flow from clone to badge resolution is:

```
1. User assigns credential → PUT /api/repositories/:id/credential
2. User runs setup        → POST /api/projects/:id/workspaces/:wid/setup
3. Clone succeeds with credential
     └→ Orchestrator writes Source: 'credentials', Severity: 'info' entry
4. GET /api/projects/:id/workspaces/:wid/health
     └→ checkWorkspaceHealth checks most-recent Source: 'credentials' entry per repo
          ├→ Severity: 'info'  → suppress credential-missing badge (badge cleared)
          └→ Severity: 'error' → surface credential-missing badge (badge shown)
```

**SSH clones are excluded:** when `resolveCredential()` returns `null` (e.g. SSH URL, no matching credential), no credentials log entry is written for that repository. The badge-suppression mechanism only applies to repositories that have undergone at least one credential-based clone attempt.

---

## 15. Global Repository Deletion Cascade

```
User → DELETE /api/repositories/:id
  └→ repositoryManager.getById(id)?              # 404 if unknown, checked by the route
  └→ RepositoryOrchestrator.deleteRepositoryGlobally(repositoryId)
       ├→ repositoryManager.getById(repositoryId)?          # 404 if unknown (orchestrator's own check)
       ├→ resolveRootRealPath(projectsFolder)                # resolved once, reused per project
       ├→ pre-flight: for each visible project referencing repositoryId, projectManager.assertWritable()
       │      (read-only store → StoreReadOnlyError naming projects/stores, nothing changed;
       │       unavailable store → skipped, warning entry names it; check-then-act race documented)
       ├→ for each affected (writable) project:
       │      └→ removeRepositoryFromProject(projectId, repositoryId)
       │             ├→ project.Repositories.includes(repositoryId)?
       │             │      → throws "is not listed in project" on violation, before any delete
       │             ├→ per workspace: guard clone path, then delete
       │             │      ├→ layer 1: strict-descendant lexical check
       │             │      │      (rejects equality with projectsFolder — unlike the
       │             │      │      equality-permitting isLexicallyContained() used by
       │             │      │      the writer path — so a malformed ID can never
       │             │      │      resolve to the projects root)
       │             │      │      → throws "Security check failed" on violation, no delete
       │             │      ├→ layer 2: escapesRootViaRealpath() symlink-escape check
       │             │      │      → throws "Security check failed" on violation, no delete
       │             │      └→ fs.rmSync(clonePath, { recursive: true, force: true })  # if it passed both layers and exists
       │             ├→ projectManager.removeRepository(projectId, repositoryId)
       │             ├→ errorLogManager?.append({ Severity: 'audit', Source: 'repository-audit',
       │             │       Operation: 'unlink-repository', Context: { ProjectId, RepositoryId } })
       │             │       # emitted unconditionally once the two mutations above succeed —
       │             │       # regardless of the regeneration step's outcome below
       │             ├→ try: workspaceArtifacts.regenerateProject(projectId)
       │             │   catch: errorLogManager?.append({ Severity: 'warning', Source: 'workspace-index',
       │             │       Operation: 'unlink-repository', Context: { ProjectId, RepositoryId } })
       │             │       # logged and swallowed — does not propagate, does not erase the audit entry above
       │             affectedProjectIds.push(projectId)      # recorded by the caller loop
       ├→ repositoryManager.remove(repositoryId)              # drop the global store entry
       ├→ if repositoryInfoSync injected:
       │      try: repositoryInfoSync.removeManagedFolder(repositoryId)   # plain filesystem removal, no settings mutation
       │          managedFolderRemoved = true
       │      catch: errorLogManager?.append({ Severity: 'warning', Source: 'workspace-info',
       │          Operation: 'delete-repository-global', Context: { RepositoryId } })
       │          # logged and swallowed — the repository record is already gone, so this is best-effort cleanup
       ├→ if repositoryFileManager injected (Milestone 2):
       │      try: repositoryFileManager.removeStore(repositoryId)   # deletes repository-files/{repoId}.json; no-op if absent
       │          fileStoreRemoved = true
       │      catch: errorLogManager?.append({ Severity: 'warning', Source: 'workspace-info',
       │          Operation: 'delete-repository-global', Context: { RepositoryId } })
       │          # same best-effort shape as the managed-folder step above
       └→ errorLogManager?.append({ Severity: 'audit', Source: 'repository-audit',
              Operation: 'delete-repository-global', Context: { RepositoryId },
              Message: '... Managed main folder removed.' if managedFolderRemoved else '' +
                       ' Repository file store removed.' if fileStoreRemoved else '',
              Details: JSON.stringify(affectedProjectIds) })
              # emitted ONLY after repositoryManager.remove() succeeds
  └→ sendNoContent 204
```

**Store guards:** `removeRepositoryFromProject()` calls `projectManager.assertWritable(projectId)` first, so a project in a read-only or unavailable store throws before any clone folder is deleted. `ProjectOrchestrator.deleteProject()` does the same before removing the project folder. `PollingManager` and `WorkspaceArtifactsOrchestrator.regenerateForRepository()` skip projects in unavailable stores (polling logs one aggregated `info` entry per sweep listing the skipped project IDs) and never fail on them. Startup `migrateWorkspaceFiles` receives the merged project IDs across all stores.

**Completion boundaries:** the association check and the two path-traversal guard layers all throw *before* any mutation, so a guard failure or an unlisted repository leaves no `unlink-repository` entry behind (an incomplete project never gets a misleading "success" audit line). Once `projectManager.removeRepository()` succeeds, the audited event is complete and its `unlink-repository` entry is emitted **unconditionally** — a subsequent failure in `workspaceArtifacts.regenerateProject()` (best-effort downstream reconciliation) is caught and logged as a separate `Severity: 'warning'` entry instead of propagating, so it can no longer erase the audit record of a deletion that genuinely happened. If `repositoryManager.remove()` throws after the per-project cascade has already completed, `deleteRepositoryGlobally()` propagates the throw and writes no `delete-repository-global` summary entry — but the `unlink-repository` entries already emitted during the cascade are **not rolled back**, since they describe cascade steps that genuinely did complete. The managed-main-folder removal step and the (Milestone 2) file-store removal step both run only after `repositoryManager.remove()` has succeeded; a removal failure in either is logged as a warning (`Source: 'workspace-info'`) rather than thrown, and the summary audit entry's message gains the corresponding trailing sentence only when that step actually succeeded (or, for the file-store step, did not throw — `removeStore()` no-ops silently when no store exists, so the sentence does not strictly imply a store was present).

**Two distinct roots, same pattern as the write-guard chain (§13's sibling note in `api-surface.md`):** the lexical check compares against `path.resolve(projectsFolder)`; the realpath check compares against a separately-resolved `resolveRootRealPath(projectsFolder)`. Both checks and the shared symlink-resolution logic live in `src/utils/path-guard.ts` (see `api-surface.md`), the same module consumed by `workspace-index.ts`'s write-guard chain (§13).

**Now shared with the project-level unlink route:** the project-level "unlink one repository from one project" route (`DELETE /api/projects/:id/repositories/:repoId`) now delegates directly to this same `removeRepositoryFromProject()` method (see `rest-api.md`'s **Repository Unlink Delegation** note), so it produces the identical clone-folder deletion, data-record update, and `unlink-repository` audit entry described above — it is no longer a separate, unaudited mutation path.

---

## 16. Repository Info Sync

Opt-in, per-repository sync of `.workspace/info.json` (Id/Name/Description, plus an informational `Url`) into a Paralizer-managed main folder — a partial, sparse-checkout clone at `{storageFolder}/repositories/{repoId}/` (§11). See `api-surface.md` for `repository-info.ts`/`repository-main-folder.ts`/`repository-info-sync.ts` signatures, `rest-api.md` for the route table, and `constraints.md`'s "Repository Info Sync" section for the content/security rules.

**Trigger (filesystem-only, synchronous):**

```
WorkspaceArtifactsOrchestrator.regenerateWorkspace()/regenerateProject()/regenerateForRepository()
  └→ safeSync(repositoryId):  # per resolved repository; regenerateForRepository() also runs it
                               # once up front, independent of project membership
       try: repositoryInfoSync.syncRepository(repositoryId)
              ├→ resolve main folder; absent/not-a-git-repo → state 'disabled' or 'main-folder-unavailable', no-op
              ├→ readRepositoryInfoFile() + hashRepositoryInfoPayload() + evaluateRepositoryInfoSync()
              ├→ on 'write-required': guard chain → mkdir .workspace/ → write info.json only if bytes differ
              │      → recordInfoSyncWrite(hash)  # RepositoryManager.InfoSync.LastWrittenHash/LastSyncedAt
              ├→ independently, write .workspace/README.md only if bytes differ — EXCEPT in states
              │      'disabled' | 'main-folder-unavailable' | 'id-mismatch' | 'incoming' | 'conflict'
              └→ on 'in-sync' with a stale/missing baseline: record the hash only, no write
       catch: errorLogManager?.append({ Severity: 'warning', Source: 'workspace-info', Operation: 'sync' })
              # logged and swallowed — a sync failure never makes artefact regeneration throw
```

**Decision table** (`evaluateRepositoryInfoSync()`, driven by a hash of `[Id, Name, Description]` only — `Url` never participates):

| Folder file | Condition | State | Action |
|---|---|---|---|
| absent | — | `write-required` | write (create) — also when a previously-synced file was deleted upstream |
| invalid | — | `invalid-file` | none; health issue |
| unsupported-schema | — | `unsupported-schema` | none; health issue |
| ok | `Id` ≠ repository `Id` | `id-mismatch` | none; health issue |
| ok | folder hash = data hash | `in-sync` | none (record hash as baseline if it differs) |
| ok | no baseline (`LastWrittenHash` unset), folder ≠ data | `conflict` | none; import dialog |
| ok | folder = baseline, data ≠ baseline | `write-required` | write silently (local edit) |
| ok | folder ≠ baseline, data = baseline | `incoming` | none; "Import available" |
| ok | folder ≠ baseline, data ≠ baseline | `conflict` | none; import dialog |

A missing `.workspace/info.json` is never an error — it is simply created on the next sync (including the first sync after enabling), and a file deleted upstream after an earlier sync is recreated silently. Both show up only as a pending change, never a health issue.

**User-triggered flows (async, git-backed), all serialised per repository by an in-process mutex (`Map<repoId, Promise>`):**

```
PUT /api/repositories/:id/info-sync { enabled, discardPendingChanges? }   # saveSettings()
  ├→ enabling:  createManagedClone()  →  guard the destination (same two-layer path-traversal
  │              check removeManagedClone() already applies — throws MainFolderPreconditionError
  │              on refusal, before touching git)  →  partial clone (--filter=blob:none) + cone
  │              sparse-checkout of .workspace/ on the default branch  →  persist { InfoSync: { Enabled: true } }
  │              → syncRepository()  # may land state 'conflict' if the clone already carries a
  │                                   # differing file — see AC-17b
  │              → clone's own filterFallback (server rejected the partial-clone filter) merged
  │                 onto the returned status as filterFallback: true (omitted otherwise)
  └→ disabling: refuse 409 (PendingChangesError) unless discardPendingChanges  →  removeManagedClone()
                → persist InfoSync removed (LastWrittenHash does not survive the flip either way)
                → no clone/fetch performed; filterFallback never set

POST /api/repositories/:id/info-sync/refresh                              # refresh()
  └→ re-set origin to the current authenticated URL → fetchBranch() → mergeFastForward() when
     behind and nothing pending (on-demand only — no background polling, Open Question 4)
     → fetchResult.stderr containing FILTER_UNSUPPORTED_WARNING merged onto the returned status
       as filterFallback: true (omitted otherwise)
     → syncRepository()

POST /api/repositories/:id/info-sync/recreate-main-folder { discardPendingChanges? }  # recreateManagedClone()
  └→ refuse 409 (PendingChangesError) unless discardPendingChanges → removeManagedClone()
     → persist InfoSync with LastWrittenHash cleared (preserving LastSyncedAt) → createManagedClone()
     → clone's own filterFallback merged onto the returned status as filterFallback: true (omitted
       otherwise) → syncRepository()

GET  /api/repositories/:id/info-sync/import                               # getImportPreview()
  └→ requires state 'incoming'|'conflict', file status 'ok', Id match → diffRepositoryInfo() (fields)
     + diffRepositoryFiles() joined with problem data (files, Milestone 2) → { state, fields, files }
     (route forwards the preview object as-is, `files` included — `repository-info-import-modal.js`
     renders a Files row per diff, see gui-frontend.md)

POST /api/repositories/:id/info-sync/import { fields?, files? }           # applyImport()
  └→ resolves every files: { path, action }[] selection via resolveFileImportAction() up front (both
     parsed/forwarded by the route, Milestone 2) → builds the resulting file set
     → filesMutated = true iff a resolved action is add/overwrite/delete (WP-004)
          ├→ filesMutated: validateRepositoryFileSet() on the resulting set BEFORE any mutation — a
          │     rejection (400, naming the offending file even when it is an untouched stored one)
          │     leaves fields/store/clone/hash all untouched; its normalised output replaces the set
          └→ apply selected fields via RepositoryManager.update() (Url/CredentialId/managed clone
               untouched) — runs only after file validation
     → filesMutated: RepositoryFileManager.replaceAll() with the (validated) resulting set — skipped
       entirely for a field-only import (no validation, no store rewrite), even against a legacy
       stored file that breaks a rule
     → rewrite file, writeRepositoryFiles() (logFilesWriteOutcome(), operation 'import' — WP-004),
       recordInfoSyncWrite()  → state becomes 'in-sync' (or 'write-required' if some local values
       were kept) → audit log entry (fields + per-file actions) → route calls
       regenerateForRepository() best-effort

POST /api/repositories/:id/info-sync/commit-push { message? }             # commitAndPush()
  └→ refuse 409 (SyncPreconditionError) when folder unavailable, remote mismatched, not on
     default branch, or state is incoming/conflict/invalid-file/id-mismatch/unsupported-schema
     → re-set origin → fetchBranch() → ff-only merge if behind and the info folder wasn't touched
       upstream (else refuse 409 — "import first")
     → stagePaths(infoFolderPathspec()) → getStagedPaths() guard (refuse 409 if anything staged lies
       outside .workspace/, Milestone 2) → getIndexModes()/setIndexExecutable() fix up the executable
       bit on staged repository files (Milestone 2 — commits the staged index, not a pathspec, so the
       chmod survives under core.filemode=false) → commitStaged(…, INFO_COMMIT_AUTHOR_NAME/EMAIL)
     → pushHead() → re-fetch → audit log entry
```

**Health issues** (`fixAction` in parentheses), surfaced only on the repository detail page and the repositories-list Sync badge — never in the per-workspace health report (Open Question 10): `info-sync-main-folder-missing` (`recreate-main-folder`), `info-sync-remote-mismatch` (`recreate-main-folder`), `info-sync-wrong-branch` (`recreate-main-folder`), `info-sync-behind-remote` (`refresh`), `info-sync-pending-changes` (`commit-push`), `info-sync-import-available` (`import`), `info-sync-conflict` (`import`), `info-sync-invalid-file` (`none`), `info-sync-id-mismatch` (`none`), `info-sync-unsupported-schema` (`none`), `info-sync-credential-missing` (`configure-credential`). Milestone 2 adds three files-folder issues, raised by a read-only sweep (`buildFilesHealthIssues()`) that runs only when the main folder is usable: `info-sync-files-unsafe-entry` (`none`) for a symlink or other non-regular entry under `files/`, `info-sync-files-invalid-incoming` (`import`) for an incoming file carrying any problem (binary, oversized, unreadable, invalid/reserved path segment, metadata violation, or case collision), and `info-sync-files-write-skipped` (`none`) when the shared write-target guard refuses one of the repository's own files.

**Credential handling:** `resolveRemoteAuth()` (`src/orchestration/remote-auth.ts`) resolves and injects the credential; the managed clone's `origin` keeps the token-injected URL (matching every other workspace clone), re-set before every fetch/push so credential rotation takes effect. See `constraints.md`'s "Repository Info Sync" section for the full set of content/security rules (no credentials in the file, write-only-if-changed, pathspec-limited commit, default-branch-only push, the 502 convention).

**Clone destination guard:** `createManagedClone()` and `removeManagedClone()` share one private guard (`guardedManagedFolderDestination()` in `repository-main-folder.ts`) — the same two-layer path-traversal check (strict-descendant lexical containment, then a realpath symlink-escape check) as `removeRepositoryFromProject()`'s clone-folder deletion guard (§15). `createManagedClone()` throws `MainFolderPreconditionError` on refusal before ever reaching git (mapped to `SyncPreconditionError`/409 the same way an empty-remote precondition is); `removeManagedClone()` keeps its pre-existing `false`-on-refusal, no-filesystem-touch behaviour. `createManagedClone()` additionally has the guard create the managed root directory first (it is about to create a folder under it anyway) — without that, the very first clone ever performed against a fresh `{storageFolder}/repositories/` would be falsely rejected whenever an ancestor directory sits behind a symlink (e.g. macOS's `/tmp` → `/private/tmp`), since `resolveRootRealPath()` cannot realpath a root that does not exist yet.

---

## 17. Repository Files

Repository-level custom files (Milestone 2) — small per-repository files such as wrapper scripts — flow through the same managed main folder as Repository Info Sync (§16), but as their own committed-to-git subtree (`.workspace/files/`) rather than a single synced JSON file. Paralizer is the authority for *content and metadata*; delivery to a teammate's workspace clone happens only through git, never by Paralizer copying bytes into a workspace folder (contrast with project custom files, §13b).

**Mutation (REST `/api/repositories/:id/files*` or `paralizer repo-files`, both behind the same per-repository lock as §16's routes):**

```
POST/PUT/DELETE .../files[/:fileId]  or  paralizer repo-files add|update|delete
  └→ assertSyncEnabled(repoId)?                       # 409 / exit 1 if sync is off — no write, no CLI commit ever
  └→ validateRepositoryFileInput()                    # same rules as project custom files, plus the file-count cap
  └→ RepositoryFileManager.add()/update()/remove()    # repository-files/{repoId}.json — content + metadata, no commit
  └→ workspaceArtifacts.regenerateForRepository(repoId)   # best-effort; logs a warning on failure, does not fail the call
       └→ repositoryInfoSync.syncRepository(repoId)        # same trigger §16 uses for info.json
            ├→ evaluateRepositoryInfoSync() now hashes [Id, Name, Description, Files] (§16's table, Files tuple appended
            │      only when non-empty — hash-compatible with Milestone 1 when Files is empty)
            └→ on 'write-required': writeRepositoryFiles(mainFolder, fileManager.list())   # repository-files.ts
                 ├→ write content + POSIX executable bit for every file whose content or mode differs from disk
                 ├→ delete every regular file under files/ no longer in the data set (set-difference pass)
                 ├→ symlinks / other non-regular entries under files/ are never deleted — reported via skipped
                 │     → surfaces later as an `info-sync-files-unsafe-entry` health issue (rest-api.md)
                 └→ logFilesWriteOutcome(repoId, result, 'sync-files')   # WP-004, repository-info-sync.ts
                       ├→ result.skipped non-empty → warning log entry (Source: 'workspace-info')
                       ├→ result.removed non-empty → info log entry (Source: 'workspace-info')
                       └→ both empty, or no errorLogManager injected → no entry appended
       └→ regenerateWorkspace()/regenerateProject() also rebuild every workspace's AGENTS.md, whose "Repository
            Files" table lists this repository's ListInAgents files from Paralizer's own data — no filesystem
            check against the workspace clone (see api-surface.md's `workspace-index.ts` note)
```

**Publish (Commit & Push, same action and route as §16 — `POST .../commit-push`):** commits whatever is staged under `.workspace/` (`info.json`, `README.md`, and `files/` together, via `commitStaged()`), fixing up the staged index's executable bit first (`getIndexModes()`/`setIndexExecutable()`) so a wrapper script's `+x` bit survives the commit under `core.filemode=false`, then pushes to the repository's default branch. There is no separate "publish files" action — one Commit & Push covers every pending change under `.workspace/`.

**Delivery (git only, outside Paralizer's control):** a teammate's workspace clone receives the new/changed/removed file only on its own next `git pull` of the repository. Paralizer never writes into a workspace clone's working tree for this feature — the managed main folder (`{storageFolder}/repositories/{repo-id}/`, §11) and every workspace clone are independent checkouts of the same remote. A project-level script in that workspace can then invoke the file (e.g. `sh .workspace/files/vendor-install.sh`) once it exists on disk; Paralizer's role ends at commit & push.

**Import (incoming/conflict states, `GET`/`POST .../info-sync/import`):** `getImportPreview()` now also returns a `files` diff (`diffRepositoryFiles()` joined with problem-file data) alongside the `fields` diff §16 already describes; `applyImport()` accepts a parallel `files: { path, action }[]` selection resolved via `resolveFileImportAction()` and applied through `RepositoryFileManager.replaceAll()` before the merged info.json rewrite. Both the preview's `files` and the apply call's `files` selections are parsed/forwarded by the REST route; `repository-info-import-modal.js` always sends the `{ fields, files }` selections shape (sending `files: []` when the preview had no file diffs) and confirms via `showConfirm()` before submitting any `discard` action — see `gui-frontend.md`'s **Repository Info Import Modal Component** section.

**Atomic validation and no-op write skip (WP-004):** `applyImport()` only calls `RepositoryFileManager.replaceAll()`, and only validates the resulting file set via `validateRepositoryFileSet()`, when at least one resolved file action is `add`/`overwrite`/`delete` (`filesMutated`) — see §16's apply flow above. That validation runs before the `Name`/`Description` field update, so a rejected set (400, naming the offending file — even one already stored and untouched by this import) leaves the repository's fields, file store, managed clone and recorded hash all unchanged. A field-only import (every file action `keep`/`discard`) never validates the stored set and never rewrites the file store, so a legacy row that already breaks a rule cannot block an unrelated field import.

**Deletion cascade (§15):** `RepositoryOrchestrator.deleteRepositoryGlobally()` now also best-effort removes the repository's file store (`RepositoryFileManager.removeStore()`, `repository-files/{repoId}.json`) alongside the managed main folder, independently of whether sync was ever enabled — see §15's cascade diagram above.

```
###  Path: `/docs/agents/project-manifest/gui-frontend.md`

```md
# GUI Frontend

The frontend is a vanilla JavaScript SPA with no build step, served as static files by the built-in HTTP server from `gui/public/`.

## Architecture

- **Routing:** Hash-based client-side router (`#/path`) with named parameter extraction (`:id`, `:wid`).
- **Module system:** Native ES modules loaded by the browser. No bundler.
- **State management:** None — every view fetches fresh data from the REST API on render. Most mutations trigger a full view re-render; however, some views perform targeted in-place DOM updates without a full re-render (e.g. `workspace-detail.js` inserts the "Open in VS Code" button and updates the status/health DOM in place on each poll cycle).
- **Styling:** Pico CSS (classless variant) as base layer, with a custom `styles.css` override layer using CSS custom properties. Light/dark theme switching via `data-theme` attribute on `<html>`.

## Router

The `Router` class (`gui/public/js/router.js`) manages view lifecycle:

1. Listens for `hashchange` events.
2. Matches the hash against registered patterns.
3. Calls the previous view's cleanup function (if returned).
4. Clears the `#app` container.
5. Calls the matched view function with `(container, params)`.
6. Stores any cleanup function returned by the view.

## Routes

| Hash Pattern | View | Description |
|---|---|---|
| `#/` | `dashboard.js` | Project listing with a filter/sort toolbar and a "Create Project" form. The toolbar (`.project-filter-toolbar`) sits between the page header and the project list and contains three labelled controls — each has a visible `<label class="filter-label">` with a `for`/`id` binding: a debounced search input (`id="project-filter-search"`, `type="search"`, ~250 ms), a repository filter `<select id="project-filter-repo">` populated from `api.repositories.list()` (always rendered; disabled with a "No repositories" placeholder when no repos exist or when the fetch fails — a toast is shown on failure), and a sort `<select id="project-filter-sort">` with `alpha` (Alphabetical, default) and `activity` (Last Activity) options. All three controls fire an `onFilterChange(FilterState)` callback on change. The current filter state (`{ search, repoId, sort }`) is maintained in `renderDashboard` and flows into `buildFilterToolbar`, `applyFiltersAndSort`, and `renderProjectGrid`. `applyFiltersAndSort(filterState, allProjects)` is a pure exported function — it receives the project list as an explicit parameter (no closure over module state) and can be unit-tested without DOM involvement. Filter changes re-apply the current state to the in-memory `_allProjects` cache without re-fetching; creating a new project re-fetches all project data from the API and re-applies the current filter/sort state. An empty-state message — "No projects match the current filters." vs "No projects yet." — distinguishes filtered-empty from truly-empty lists. |
| `#/repositories` | `repositories.js` | Repository CRUD table. Each row's **Name** column renders as a clickable `<a class="repo-name-display repo-name-link">` element linking to `#/repositories/${encodeURIComponent(repo.id)}`. A **Description** column (`<td class="repo-description-cell">`) renders `truncateDescription(repo.description)` — the description trimmed to `DESCRIPTION_TRUNCATE_LENGTH` (60) characters with a trailing `…` when longer, full untruncated text always available via the cell's `title` attribute — or `—` when the repository has no description. Both create and edit use a single shared modal component, `showRepositoryModal({ mode, repo })` (`components/repository-modal.js`): a "+ Add Repository" button opens it in create mode (URL required, Name/ID/Description optional, ID auto-inferred from the URL when left blank), and each row's Edit button opens it in edit mode, pre-filled with the row's URL/Name/ID/Description/Credential — URL, Name, and Description are editable in edit mode, but the ID field is disabled (repository IDs cannot be renamed post-creation). The Credential field is present in both modes (previously only settable from the Repository Detail page), populated via `api.repositories.credentialOptionsForUrl(url)` and re-fetched on URL edits. A **Credential** column shows a CSS-styled badge built by `buildCredentialBadge()` from `utils/dom.js`: `.credential-badge.credential-badge--set` (green checkmark, `aria-label="Credential configured"`) when a credential is associated, or `.credential-badge.credential-badge--none` (muted dash, `aria-label="No credential configured"`) when none is set. A **Sync** column shows a view-local `buildSyncBadge()` span (`.sync-badge.sync-badge--on`/`.sync-badge--off`) reflecting the already-normalised `repo.infoSync?.enabled` — no per-row network request is made to render the list. State is never conveyed by colour alone: the badge carries visible text ("On"/"Off") in addition to its `aria-label` ("Workspace info sync enabled"/"Workspace info sync off"). |
| `#/repositories/:id` | `repository-detail.js` | Repository overview: when present, `repo.description` is rendered as a `<p class="project-meta-description text-secondary">` under the header (reusing `project-detail.js`'s existing class rather than introducing a new one), followed by a **Credential** section, a **Workspace info sync** section, and a table of every workspace across every project that contains the given repository. The Credential section (built by `buildCredentialSection(repoId, storedCredentialId)`) fetches `GET /api/repositories/:id/credential-options` asynchronously and renders a `<select>` dropdown with a "None" option plus each matching credential as `label (host)`. The sole option matching with `auto=true` (when exactly one exists) is labeled with a "(recommended match)" suffix but is never pre-selected on its own — only a stored `credentialId` pre-selects an option, so a repository with no stored credential keeps showing "None", matching the repositories list's "No credential configured" badge. Changes call `PUT /api/repositories/:id/credential` to persist the selection. The Credential section's heading (`.section-title`) carries `tabIndex = -1` so it can be scrolled to and focused programmatically — see the Workspace info sync section's `configure-credential` fix action, below. The **Workspace info sync** section (`buildRepositoryInfoSyncSection(repo, { onRepositoryChanged, onConfigureCredential })`, `views/repository-info-sync-section.js`) is mounted directly after the Credential section; `onRepositoryChanged` is `applyRepositoryUpdate()`, which mutates the already-fetched `repo` object in place (`Object.assign`) and rebuilds/swaps only the header DOM, so the workspace-table row builders keep seeing current `repo.name`/`repo.description` values without needing to be rebuilt — no full navigation. See [Repository Info Sync Section](#repository-info-sync-section) below. A **Files** section (`buildRepositoryFilesSection(repo, infoSyncStatus, { onChanged })`, `views/repository-files-section.js`, Milestone 2) is mounted directly after the Workspace info sync section, using the same `infoSyncStatus` fetched once for that section; its `onChanged` callback rebuilds the Workspace info sync section from scratch (there is no public refresh method on that M1-owned module) so a file add/update/delete updates its pending-changes list and Commit & Push availability. See [Repository Files Section](#repository-files-section) below. The workspace table rows show Project (link to `#/projects/:pid`), Workspace (link to `#/projects/:pid/workspaces/:wid`), and the shared Branch/Status/Actions cells from `buildRepoStatusCells`. STABLE workspace rows show plain-text branch names; all other rows have a clickable branch-switch trigger. A "Refresh" button re-discovers the full project/workspace set (calls `api.projects.list()` + the full fan-out) and diffs against the existing rows: new rows are appended, removed rows are dropped, and existing rows are updated in-place via `api.status.refresh()` — protected by a `refreshInProgress` mutex. A 404 response for the repository renders a "not found" message with a link back to `#/repositories`. An empty-state message is shown when no projects contain the repository. Individual project/workspace fetch failures are handled gracefully via `Promise.allSettled` — partial results are displayed and a warning toast is shown when any fetch failed. The webserver URL is fetched once during initial load; the "Browse" button is shown only when `webserverUrl` is configured. `buildRepoStatusCells` is called with an `onError` callback (`(msg) => showToast(msg, 'error')`) so Git GUI button failures are surfaced as toasts without a dynamic `import('./toast.js')` inside the component. |
| `#/projects/:id` | `project-detail.js` | Project metadata, tabbed workspace/repository/custom-files/danger-zone management. The **Custom Files** tab (after Repositories) is built by `buildCustomFilesSection()` from `project-custom-files.js` using `project.CustomFiles` from the already-fetched project; the active tab is remembered per project in a module-level `_activeTab`, so the full re-render after a mutation keeps the user on the same tab. The tab bar wraps on narrow screens. The workspace table includes a **Health** column: initialized workspaces with health issues show a warning badge with issue count; healthy and uninitialized workspaces show an empty cell. Health is fetched in parallel with status for all initialized workspaces via `Promise.allSettled` (graceful degradation — fetch failures leave the health cell empty). The project's repository table (`buildRepositoriesSection`) includes a **Credential** column built by `buildCredentialBadge()` from `utils/dom.js`: `.credential-badge.credential-badge--set` when a credential is associated, `.credential-badge.credential-badge--none` when none is set. It also has a **Role / relations** column: an inline click-to-edit cell built per row by `buildRepositoryRoleCell()` from `project-repository-roles.js` (see [Repository role cell](#repository-role-cell-viewsproject-repository-rolesjs)); `buildRepositoriesSection` takes the stored roles as a new optional trailing parameter, read from the raw `project.RepositoryRoles` (`normaliseProject()` exposes `repositoryRoles` and `customFiles`, which this view now reads). The **Storage** section (`buildProjectStorageSection({ project, stores, onMoved })`, `views/project-storage-section.js`) shows the project's current store, a move `<select>` (ready folder stores only) calling `api.projects.moveToStore`, and a link to `#/settings/storage`; it fetches nothing itself and returns `null` when no folder store exists. The view loads stores via `api.stores.list().catch(() => [])` in its existing `Promise.all`, so a failure still renders the page. The delete confirm appends a sentence naming the store ("It is also removed from store ...") when `storeId` is set and not `default`. On the dashboard (`#/`), the create-project form gains a store select (only when a ready folder store exists; the default choice omits `storeId`) and rows show a store badge when more than one store exists. |
| `#/projects/:id/workspaces/:wid` | `workspace-detail.js` | Live git status with countdown-based polling and manual refresh. Health report fetched in parallel on initial load and on every poll/refresh cycle. Unhealthy workspaces render a `.health-alert` card (via the shared `buildHealthAlert()` component, `components/health-alert.js` — see [Health Alert Component](#health-alert-component) below) with per-issue rows and fix buttons (`Regenerate File` for `regenerate-workspace-file` issues, `Fix Setup` for `setup-workspace` issues, `Configure` for `configure-credential` issues — navigates to `#/repositories`, losing the affected repository context; the user must locate the repository manually to assign a credential). The header management row includes an **"Open in VS Code"** button followed by an **"Open in Terminal"** button (both shown only when `workspace.initialized` is `true`; both dynamically inserted after a successful Setup without a full re-render — "Open in Terminal" is inserted immediately after "Open in VS Code"). The repository status table has a 4th **"Actions"** column; each repository row contains a **"Browse"** button (shown only when `webserverUrl` is configured, opens `{webserverUrl}/{projectId}/{workspaceId}/{repoId}/` in a new tab via `window.open`) followed by a **"Git GUI"** button that calls `api.workspaces.launch.githubDesktop()`. The webserver URL is fetched once during the initial data load (in parallel with other requests) via `api.config.webserverUrl.get()`. In non-STABLE workspaces, each **Branch** cell is a clickable trigger (`<button class="branch-switch-trigger">`) that opens an inline quick-switch popover via `showBranchQuickSwitch()`. STABLE workspace branch cells remain plain text. `buildRepoStatusCells` is called with an `onError` callback so Git GUI button failures show as toasts. DOM clearing uses `clearElement()` from `utils/dom.js` throughout (no `innerHTML = ''` assignments). A **Description** section and a **Notes** section (both built by the shared `buildTextFieldSection()`) are appended below the repository status table, Description first: each contains a `<textarea id="workspace-description-textarea">` / `<textarea id="workspace-notes-textarea">` pre-populated from `workspace.description` / `workspace.notes`, a 1000 ms debounced `input` listener that calls `api.workspaces.update()`, and an `aria-live="polite"` status span that shows "Saving…" / "Saved" / "Save failed." feedback. A successful Description save also updates `workspace.description` in the view's closure; the static, muted description text in the header row does not live-update. A **Workspace directives** section (`buildWorkspaceDirectivesSection(projectId, wid)`, `views/workspace-directives.js` — see [Workspace directives section](#workspace-directives-section-viewsworkspace-directivesjs) below) is appended directly below Notes; `workspace-detail.js` only imports and appends it. **Credential-error badge:** when a clone fails because no credential is configured, the view replaces the generic "No data" badge with an amber `<a class="status-badge status-badge-credential">` (built by the internal `buildMissingCredentialBadge(repoId)`) that links to `#/repositories/:id`. This badge is distinct from the `buildCredentialBadge()` span in `utils/dom.js` (`.credential-badge--set` / `.credential-badge--none`), which shows *assignment status* in the repository and project-detail lists — not a clone-failure indicator. |
| `#/projects/:id/workspaces/:wid/branch-switch` | `branch-switch.js` | 3-step branch switch wizard. |
| `#/settings` | `settings.js` | Settings view with a tab shell (**General** default, **Storage**; see the `#/settings/:tab` row) wrapping four sections: **Git Credentials** (add, inline-edit, and delete named per-host PATs; each credential has a Label, Host, and Token; the credentials table renders columns Label / Host / Token / Actions; clicking Edit enables inline editing of Label and Token — Host is read-only; clicking Save calls `PUT /api/config/credentials` with the credential id; clicking Delete calls `DELETE /api/config/credentials/:id` with a confirmation dialog that warns about affected repositories), **Repositories Refresh Delay** (configurable `gitPollingIntervalSeconds`), **Webserver URL** (base URL of the local webserver; enables the "Browse" button in the workspace-detail view), and **Notes Display** (card height in px and column count for the notes grid, backed by `GET/PUT /api/config/notes-display`). All non-credentials sections share a single **"Save Settings"** footer button that calls each section's `save()` function in parallel via `Promise.all()`. The Notes Display section is built by `buildNotesDisplaySection()`, which uses CSS classes `notes-display-section` (section wrapper), `notes-display-input-row` (flex row for label + input + unit), `notes-display-label` (label element), `notes-display-input` (number input), and `notes-display-unit` (unit span, e.g. "px"). |
| `#/settings/:tab` | `settings.js`, `settings-storage.js` | Deep link to a Settings tab (`general` or `storage`; unknown values fall back to General). The tab shell reuses `nav.tab-nav` / `.tab-btn` / `.tab-panel`; clicking a tab switches panels and updates the hash with `history.replaceState` (no re-render). The Storage tab is built lazily by `buildStorageTab(): { element, cleanup }` and has no Save footer; `renderSettings` returns a cleanup that sets its `destroyed` flag. It shows the store table (default store read-only), conflicts/problems list, content-changed banners ("Mark reviewed"), per-store Edit/Refresh/Materialize/Regenerate/Aliases/Disconnect and Create/Connect actions, and an alias panel (`buildAliasPanel`). Dialogs: `components/store-form-dialog.js`, `store-connect-dialog.js` (path, preview, `store-trust-warning.js` acknowledgement, connect), `store-materialize-dialog.js`. The notice texts in `store-trust-warning.js` duplicate `src/models/store/store-trust.ts` (drift test). No Storage link in the top nav. |
| `#/error-log` | `error-log.js` | Paginated, filterable error log table with expandable detail rows and "Clear All" action. Severity filter options: **All Severities** / **Error** / **Warning** / **Audit** / **Info**. Each option corresponds to a `.severity-{value}` CSS badge class applied to the severity column. |
| `#/notes` | `notes-collected.js` | Two-panel notes view: a left sidebar listing all workspaces grouped by collapsible project groups (workspaces with notes carry a `.has-notes` class and a blue dot indicator), and a right scrollable main panel of editable note cards. On initial load only workspaces with non-empty notes show cards. Clicking a sidebar item for a workspace with a card scrolls the main panel to it; clicking one without a card creates a new empty card and focuses the textarea. Each card header contains a clickable workspace ID link to `#/projects/:pid/workspaces/:wid`. Textareas auto-save after 1000 ms of inactivity via `api.workspaces.update()`; saving empty text removes the card and clears the sidebar indicator. A `.notes-empty-state` message is shown when no cards are present. |

> **Maintainer note — Settings sections:** `settings.js` has a module-level JSDoc block (at the top of the file) that lists all active settings sections. When adding or removing a `build*Section()` factory from `settings.js`, update that JSDoc list to keep it in sync with the route description in this table.

## API Client

`api.js` exports a namespaced `api` object with the following top-level groups:

- `api.repositories` — `list()`, `get(id)`, `create(data)`, `update(id, data)`, `delete(id)`, `touchRefreshTimestamp(id)`, `credentialOptions(id)`, `credentialOptionsForUrl(url)`, `updateCredential(id, credentialId)`
- `api.projects` — `list()`, `get(id)`, `create(data)`, `update(id, data)`, `rename(id, newId)`, `delete(id)`, `addRepository(pid, rid)`, `removeRepository(pid, rid)`, `setRepositoryRole(pid, rid, role)`, `moveToStore(id, storeId)`, `customFiles.{list,create,update,remove}`, `directives.{list,create,update,remove}`
- `api.workspaces` — `list(pid)`, `get(pid, wid)`, `create(pid, data)`, `update(pid, wid, data)`, `rename(pid, wid, newId)`, `delete(pid, wid)`, `setup(pid, wid)`, `health(pid, wid)`, `regenerateFile(pid, wid)`, `launch.vscode(pid, wid)`, `launch.githubDesktop(pid, wid, rid)`, `launch.terminal(pid, wid)`, `directives.{list,create,update,remove}`
- `api.branches` — `list(pid, wid)`, `switch(pid, wid, assignments)`
- `api.status` — `get(pid, wid)`, `refresh(pid, wid)`
- `api.config.credentials` — `list()`, `add(data)`, `update(id, data)`, `remove(id)`
- `api.config.polling` — `get()`, `set(seconds)`
- `api.config.webserverUrl` — `get()`, `set(url)`
- `api.config.notesDisplay` — `get()`, `set(data)`
- `api.errorLog` — `list(params?)`, `get(id)`, `clear()`, `sources()`, `count()`
- `api.notes` — `list()`
- `api.version` — `get()`

### `api.repositories` — Credential Methods

| Method | HTTP | Description |
|---|---|---|
| `credentialOptions(id)` | `GET /api/repositories/:id/credential-options` | Fetch credentials compatible with the repository's URL hostname. Returns an array of `{ credentialId, label, host, auto }` objects. An empty array is returned when no credentials match or the URL is non-HTTPS (e.g. SSH). |
| `credentialOptionsForUrl(url)` | `GET /api/repositories/credential-options?url=` | Fetch credentials compatible with an arbitrary (not-yet-registered or in-edit) URL's hostname, without requiring an existing repository. Transforms the server's `{ credentials, autoSelected }` response into the same flat `{ credentialId, label, host, auto }[]` array as `credentialOptions(id)`. Used by the create/edit repository modal. |
| `updateCredential(id, credentialId)` | `PUT /api/repositories/:id/credential` | Associate a credential with the repository, or clear the association. Pass `''` (empty string) to clear — the client normalizes it to `null` before sending, which is what the server expects. Returns the updated repository object. |

**`updateCredential` caller contract:** `credentialId` must always be a `string`. Passing `undefined` causes `JSON.stringify` to silently strip the key from the request body, producing an empty `{}` payload instead of `{ credentialId: null }`. Always pass `''` when the intent is to clear the association — the client converts it to `null` internally.

**`credentialOptions` auto-match semantics:** Each returned option includes an `auto` boolean, `true` only on the sole entry when exactly one credential matches the host. The GUI never pre-selects on `auto` alone — it only labels that option with a `(recommended match)` suffix (same wording in both the create/edit modal and the repository detail page's Credential section). Only a stored `CredentialId`/`credentialId` pre-selects an option; a repository with none stored always shows "None" selected, regardless of how many (if any) options are auto-matched.

---

### `api.workspaces` — Health & File Methods

| Method | HTTP | Description |
|---|---|---|
| `health(pid, wid)` | `GET /api/projects/:id/workspaces/:wid/health` | Fetch the health report for an initialized workspace. Returns `{ healthy: boolean, issues: Array<{ type: string, severity: string, message: string, fixAction: string, repositoryId?: string }> }`. |
| `regenerateFile(pid, wid)` | `POST /api/projects/:id/workspaces/:wid/regenerate-workspace-file` | Regenerate the workspace's full artefact set (the `.code-workspace` file and the three generated index files) from the current repository list, without cloning. Returns `{ success: boolean }`. |

**`health()` issue `fixAction` values:**
- `regenerate-workspace-file` — missing or stale `.code-workspace` file, or a missing generated index file (`workspace-index-missing`); surface a `Regenerate Files` button (relabelled from `Regenerate File`). `POST .../regenerate-workspace-file` now regenerates the full artefact set (`.code-workspace` plus all three index files), so the relabel matches the endpoint's actual behaviour.
- `setup-workspace` — uncloned repository; surface a `Fix Setup` button.
- `none` — a hand-authored (unmanaged) index file (`workspace-index-unmanaged`); no automated fix is offered, so the issue renders as a message row with no button.

### `api.projects.setRepositoryRole` — Repository Role Method

`api.projects.setRepositoryRole(projectId, repoId, role)` sets (or, with empty text, clears) a repository's `Role / relations` text within a project. It issues `PUT /api/projects/:id/repositories/:repoId/role` with body `{ role }` (path segments `encodeURIComponent`-encoded) and resolves to `{ role }`, the stored, server-normalised text. Used by the repository table's role cell.

### `api.stores` — Project Store Methods

Store endpoints under `/api/stores` (see `rest-api.md`); path segments are `encodeURIComponent`-encoded. `api.projects.moveToStore(id, storeId)` moves a project between stores.

| Method | Request |
|---|---|
| `list()` | `GET /api/stores` (built-in default store first) |
| `preview(path)` | `POST /api/stores/preview` body `{ path }` |
| `create(data)` | `POST /api/stores/create` |
| `connect(path, trustAcknowledged)` | `POST /api/stores/connect` body `{ path, trustAcknowledged }` |
| `update(id, data)` | `PUT /api/stores/:id` |
| `disconnect(id)` | `DELETE /api/stores/:id` (unregisters only) |
| `refresh(id)` / `acknowledge(id)` | `POST /api/stores/:id/refresh` / `.../acknowledge` |
| `aliases.list(storeId)` / `set(...)` / `remove(...)` | `/api/stores/:id/aliases[/:storeRepositoryId]` |
| `materializePreview(id)` / `materializeApply(id, resolutions)` | `GET` / `POST /api/stores/:id/materialize`; `resolutions` defaults to `[]` so the body is always an array |
| `regenerate(id)` | `POST /api/stores/:id/regenerate` |

### `api.projects.directives` / `api.workspaces.directives` — Agent Directive Methods

Owner-defined agent directives, rendered into the generated `AGENTS.md`. Request bodies are `{ text }`; responses use the stored PascalCase shape (`{ Id, Text }`). The server re-renders the generated files after every mutation. Path segments are `encodeURIComponent`-encoded.

| Method | Scope | Description |
|---|---|---|
| `api.projects.directives.list(pid)` / `create(pid, text)` / `update(pid, directiveId, text)` / `remove(pid, directiveId)` | project-wide (every workspace) | `GET`/`POST` `/api/projects/:id/directives`, `PUT`/`DELETE` `/api/projects/:id/directives/:directiveId`. `create` returns the created directive (HTTP 201). |
| `api.workspaces.directives.list(pid, wid)` / `create(pid, wid, text)` / `update(pid, wid, directiveId, text)` / `remove(pid, wid, directiveId)` | one workspace | Same shapes under `/api/projects/:id/workspaces/:wid/directives`. |

> **Naming rule (documented in the `api.js` header):** a top-level entity (project, workspace, repository) is removed with `delete(id)`; an item of a nested collection (custom files, directives, aliases, credentials, files) with `remove(...)`. `api.projects.customFiles.delete` was renamed to `remove` to follow it. Exception by meaning: `api.stores.disconnect(id)` only unregisters a store and leaves its folder untouched, so it is not a delete.

### `api.workspaces.launch` — External-App Launch Methods

External-application launchers are grouped under the `api.workspaces.launch` sub-namespace. New launcher methods should be added here rather than as flat methods on `api.workspaces`.

| Method | HTTP | Description |
|---|---|---|
| `launch.vscode(pid, wid)` | `POST /api/projects/:id/workspaces/:wid/launch/vscode` | Open the workspace's `.code-workspace` file in VS Code. No request body. Returns `{ success: boolean }`. 400 if the workspace file does not exist on disk (run setup first). 500 on OS-level spawn failure (logged under Source: `'app-launcher'`, Operation: `'launch-vscode'`). |
| `launch.githubDesktop(pid, wid, rid)` | `POST /api/projects/:id/workspaces/:wid/launch/github-desktop/:rid` | Open a repository's local clone directory in GitHub Desktop. No request body. Returns `{ success: boolean }`. 400 if the repository directory does not exist on disk (run setup first). 500 on OS-level spawn failure (logged under Source: `'app-launcher'`, Operation: `'launch-github-desktop'`). |
| `launch.terminal(pid, wid)` | `POST /api/projects/:id/workspaces/:wid/launch/terminal` | Open the workspace's root folder in a native terminal window. No request body. Returns `{ success: boolean }`. 400 if the workspace's on-disk root folder does not exist (run setup first). 500 on OS-level spawn failure (logged under Source: `'app-launcher'`, Operation: `'launch-terminal'`). |

**Caller contract:** All path parameters (`pid`, `wid`, `rid`) are passed through `encodeURIComponent` inside `api.js`. Callers are responsible for validating that these values are not `undefined`/`null` before invoking these methods — `encodeURIComponent` will coerce them to the strings `'undefined'`/`'null'` rather than throwing.

### `api.errorLog` Reference

| Method | HTTP | Description |
|---|---|---|
| `list(params?)` | `GET /api/error-log[?...]` | Fetch error log entries with optional filtering and pagination. |
| `get(id)` | `GET /api/error-log/:id` | Fetch a single entry by numeric ID. |
| `clear()` | `DELETE /api/error-log` | Delete all entries. Resolves with `undefined` on HTTP 204. |
| `count()` | `GET /api/error-log?limit=0` | Fetch only the total count (no entries payload). Useful for badges. |

**`list()` params shape:**

```js
api.errorLog.list({
    severity: 'error',   // optional — 'error' | 'warning' | 'audit' | 'info'
    source:   'clone',   // optional — exact-match on Source field
    limit:    10,        // optional — max entries to return (default 100 server-side)
    offset:   0,         // optional — zero-based page offset
})
```

All params are optional. Omitting `params` entirely (or passing `undefined`) sends a bare `GET /api/error-log`.

**`clear()` 204 contract:** The underlying `request()` helper resolves with `undefined` when the server returns HTTP 204 (no body). Callers should not try to read a response value from `clear()`.

**`count()` pattern:** Sends `GET /api/error-log?limit=0`. The server returns `{ entries: [], total: N }`. Read `response.total` for the count. This is the recommended approach for polling a badge counter without transferring entry data.

### `api.config.polling` Reference

| Method | HTTP | Description |
|---|---|---|
| `get()` | `GET /api/config/polling` | Fetch the current polling interval. Resolves with `{ gitPollingIntervalSeconds: number }`. |
| `set(seconds)` | `PUT /api/config/polling` | Update the polling interval. `seconds` must be a finite integer ≥ 10. Resolves with `{ gitPollingIntervalSeconds: number }`. |

**Used by:** `settings.js` (`buildRefreshDelaySection()`) to populate the number input on mount and to persist the updated value on save.

## Reusable Components

| Component | File | Export | Purpose |
|---|---|---|---|
| Branch Quick Switch | `components/branch-quick-switch.js` | `showBranchQuickSwitch(options): Promise<{ switched: boolean, newBranch?: string }>` | Inline popover anchored below a branch cell. Fetches available branches via `api.branches.list()`, shows a filterable list with a text input, and calls `api.branches.switch()` on confirm. `options`: `{ anchorEl, projectId, wid, repoId, currentBranch }`. Dynamically imported on first click via `import()` to avoid loading for STABLE workspaces. |
| Confirm Dialog | `components/confirm-dialog.js` | `showConfirm(title, message): Promise<void>` | Modal with Cancel/Confirm. Resolves on confirm, rejects on cancel. Built on the shared `modal-shell.js` primitive (overlay/modal/ARIA DOM, Escape/backdrop-cancel, focus trap, focus restoration); `showConfirm()` supplies its own body/actions content and passes `confirmBtn` as the initial-focus target. |
| File Definition Table & Editor | `components/file-definition-editor.js` | `buildFileDefinitionTable(options): HTMLElement`, `buildFileDefinitionEditor(options): HTMLFormElement` | Callback-driven table and add/edit form for a file definition (label/directory/file name/description/content + "List in AGENTS.md"), extracted from the project Custom Files tab so a second consumer (a repository-level files section) can reuse them without duplicating the form. Neither function binds to a project/repository or calls an API directly — see [File Definition Table & Editor](#file-definition-table--editor-component) below. |
| Form Helpers | `components/form-helpers.js` | `createFormField()`, `validateRequired()`, `showFieldError()`, `clearFieldError()`, `WORKSPACE_ID_PATTERN` | Form field generation and validation. |
| Health Alert | `components/health-alert.js` | `buildHealthAlert(report, { title?, actions? }): HTMLElement\|null` | Renders a `HealthReport` as a `.health-alert` card with one `.health-alert-issue` row per issue; returns `null` for an absent/healthy/empty report. See [Health Alert Component](#health-alert-component) below. |
| Info Commit Dialog | `components/info-commit-dialog.js` | `showInfoCommitDialog({ repoId, pendingFiles?, defaultMessage? }): Promise<string\|null>` | Confirms **and performs** the "Commit & Push" action for a repository's managed `.workspace/info.json` clone. Built on `modal-shell.js` with `className: 'modal--form'`. See [Info Commit Dialog Component](#info-commit-dialog-component) below. |
| Modal Shell | `components/modal-shell.js` | `createModalShell(options): { overlay, modal, mount(initialFocusEl?), close(), setBusy(busy) }` | Shared overlay/modal DOM construction, Escape/backdrop-cancel wiring, Tab/Shift+Tab focus trap, focus restoration, and busy-gating primitive. `options`: `{ titleText, ariaLabelledbyId, ariaDescribedbyId?, className?, onCancel }`. Callers append their own body/actions content to `modal`, then call `mount()`/`close()`. Used by `confirm-dialog.js`, `repository-modal.js`, `repository-info-import-modal.js`, and `info-commit-dialog.js`. |
| Repo Status Cells | `components/repo-status-cells.js` | `buildRepoStatusCells(opts)`, `makeBranchTrigger(branchName, ariaLabel)`, `updateRepoStatusCells(row, repoId, statusInfo, isStable, onBranchCellClick)` | Shared factory for the Branch, Status badge, and Actions `<td>` cells used across repository rows. See [Repo Status Cells Component](#repo-status-cells-component) below. |
| Repository Info Import Modal | `components/repository-info-import-modal.js` | `showRepositoryInfoImportModal({ repoId, repoName?, preview }): Promise<{ applied: boolean }>` | Per-field diff/choice modal offered when a repository's managed `.workspace/info.json` differs from Paralizer's own data (`incoming`/`conflict` states). Built on `modal-shell.js` with `className: 'modal--form'`. See [Repository Info Import Modal Component](#repository-info-import-modal-component) below. |
| Repository Modal | `components/repository-modal.js` | `showRepositoryModal({ mode, repo }): Promise<Repository>` | Create/edit modal for a repository (URL, Name, ID, Description, Credential). Built on `modal-shell.js` with `className: 'modal--form'`. See [Repository Modal Component](#repository-modal-component) below. |
| Store Connect Dialog | `components/store-connect-dialog.js` | `showStoreConnectDialog()`, `renderStorePreview(target, preview)` | Connect flow for a folder store: path, preview (name, description, directive counts, executable files, repository URLs, local-state notice), trust acknowledgement, connect; surfaces a conflict error. `renderStorePreview` marks each custom file with `autoExecuting: true` with an `auto-runs` badge (`store-status-badge store-status-badge--auto-runs`, set via `textContent`, never `innerHTML`) and adds `store-preview-auto-runs` to the list. `styles.css` styles the badge in the warning group (`--badge-modified`, alongside `--read-only` and `--create`) and gives `.store-preview-auto-runs` a left border in `var(--color-warning)`. |
| Store Form Dialog | `components/store-form-dialog.js` | `showStoreFormDialog({ mode, store })` | Create/edit dialog with ID, Name and Description; sends the trimmed description and shows the server validation message (no client-side duplicate-name check). In create mode, a non-empty ID that fails `KEBAB_CASE_PATTERN` shows an inline field error and blocks the submit (after `validateRequired`); the server stays authoritative. |
| Store Materialize Dialog | `components/store-materialize-dialog.js` | `showStoreMaterializeDialog({ store })`, `MATERIALIZE_STATUS_TEXT` | Shows the six materialize outcomes, explains blocked rows, prefills resolution controls from the suggestion and sends the chosen resolutions on apply. Each non-empty (trimmed) `localId` is validated against `KEBAB_CASE_PATTERN` before Apply: an invalid value shows an inline `role="alert"` error and keeps Apply disabled (together with the preview-ready gate); the check is re-synced after an apply failure and matches what `getResolution` sends. A 409 from the preview or apply request is shown as the server's error message in the dialog. The server remains the authority and still rejects invalid IDs. |
| Store Trust Warning | `components/store-trust-warning.js` | `buildStoreTrustWarning({ onChange })`, `STORE_TRUST_WARNING`, `STORE_DISCONNECT_NOTICE` | Warning text plus an "I trust this store" checkbox that gates the connect button. The notice texts duplicate `src/models/store/store-trust.ts` (drift-tested). |
| Status Badge | `components/status-badge.js` | `createStatusBadge(gitStatusInfo): HTMLElement` | Git status badge with branch pill and detail chips. |
| Theme Toggle | `components/theme-toggle.js` | `createThemeToggle(): HTMLButtonElement` | Light/dark mode toggle button. Reads/persists theme in `localStorage`. |
| Toast | `components/toast.js` | `showToast(message, type, duration): HTMLElement\|null` | Auto-dismissing notification in `#toast-container`. Message is rendered via `textContent` (not `innerHTML`) — server-controlled strings including git error output are XSS-safe to pass directly. |

### Health Alert Component

`components/health-alert.js` exports `buildHealthAlert(report, options)`, extracted from `workspace-detail.js`'s formerly-private `buildHealthAlertSection()` if-chain so a second health-reporting view (the repository info-sync section) can reuse the same rendering without duplicating markup or the fix-action dispatch.

- **`report`**: a `HealthReport` (`{ healthy: boolean, issues: Array<{ type, severity, message, fixAction, repositoryId? }> }`) or `null`. Returns `null` when the report is absent, `healthy`, or has no issues — the caller should skip appending anything in that case.
- **`options.title`**: heading text shown above the issue rows. Defaults to `'Workspace health issues detected'`.
- **`options.actions`**: a registry mapping a `fixAction` string to `{ label, loadingLabel?, onClick(issue) }`. This replaces the growing if-chain the original `workspace-detail.js` dispatcher used — a caller adds one registry entry per fix action rather than a new branch. An issue whose `fixAction` has no matching entry (including the explicit `'none'` sentinel, or any `fixAction` the caller does not recognise) renders as a message-only row with no button.
- `onClick(issue)` may return a `Promise`; the button is disabled and its label swapped to `loadingLabel` (falling back to `label`) for the duration, then restored.
- Markup and CSS classes (`.health-alert`, `.health-alert-title`, `.health-alert-issue`, `__message`, `__action`) are unchanged from the original `workspace-detail.js` implementation. No `innerHTML` assignment is used.

`workspace-detail.js`'s `buildHealthAlertSection()` now calls `buildHealthAlert()` with a three-entry `actions` registry (`regenerate-workspace-file`, `setup-workspace`, `configure-credential`) reproducing its three original fix buttons — see the `workspace-detail.js` row in the Views table, above.

> **Resolved latent risk (Milestone 2, this plan's cross-cutting WP):** `buildActionCell()`'s click handler now wraps the awaited `onClick(issue)` call in a `catch` (logging via `console.error`, no new import) ahead of the existing `finally` that re-enables the button and restores its label — a rejecting `onClick` (including the repository info-sync section's lengthened `import` → `discard`-confirmation → apply chain) no longer raises an unhandled promise rejection. This closes the gap previously carried forward from WP-011's QA/code-review, where only `workspace-detail.js`'s callers caught internally and a new caller had to do the same; a caller may still catch internally for its own purposes, but the component itself is now the safety net.

### File Definition Table & Editor Component

`components/file-definition-editor.js` exports `buildFileDefinitionTable(options)` and `buildFileDefinitionEditor(options)`, extracted from the project Custom Files tab's formerly-private `buildFileTable()`/`buildEditorForm()` so a second consumer (a repository-level files section) can reuse the same table/form without duplicating markup, Tab-key handling, dirty-change tracking, or accessibility wiring. Both operate on the *normalised* (camelCase) file shape used by the views (`normaliseCustomFile()` in `views/project-custom-files.js` bridges from the PascalCase API shape) and are purely callback-driven — neither binds to a project/repository ID or calls `api.*` itself; the calling view decides what "edit", "delete", and "save" mean.

- **`buildFileDefinitionTable({ files, formatPath, caption?, pathColumnHeader?, statusColumn?, onEdit, onDelete })`**: renders the scrollable `.custom-files-table-wrap`/`.custom-files-table` with Label, a path column (header text via `pathColumnHeader`, cell text via `formatPath(file)`), an optional extra `statusColumn` (`{ header, render(file), ariaLabel?(file) }` — e.g. the project view's "In AGENTS.md" column), and Actions (Edit/Delete). `onEdit(file)` fires on click; `onDelete(file)` may return a `Promise` — the row's Delete button disables for its duration and re-enables only on rejection (a resolution is assumed to be followed by the caller re-rendering or removing the row). Any confirmation dialog belongs in the `onDelete` callback, not in the table.
- **`buildFileDefinitionEditor({ file, showExecutable?, pathPrefixLabel?, computeExecutableHint?, formatPathPreview?, onSave, onDelete?, onClose })`**: the add/edit form (Label*, Directory, File name*, Description, Content with the Tab-key/Escape handling, and the "List in the workspace AGENTS.md" switch). `showExecutable` (default `false`) additionally renders a manual **"Executable"** checkbox — omitted when the executable bit is decided purely by the content/extension heuristic, as in the project view. `onSave(payload)` receives `{ label, directory, fileName, description, content, listInAgents[, executable] }` (the `executable` key is present only when `showExecutable` is `true`) and must reject with an `Error` whose `message` is shown inline on failure. Passing `onDelete` adds a Delete button to the form itself (in addition to any table-row Delete action); omitting it means the form offers no delete action of its own. `onClose()` fires after a confirmed Cancel (when dirty) or a successful in-form delete. `computeExecutableHint(fileName, content)` and `formatPathPreview(directory, fileName)` customise the live "Will be written to …" summary line; both default to no hint / a plain untidied join respectively, so a caller that wants the project view's exact tidying rules passes its own formatter (e.g. `formatCustomFilePath`).
- No `innerHTML` is used anywhere in either function (enforced by `file-definition-editor.test.mjs`). Markup/CSS classes (`.custom-files-table`, `.custom-file-form`, `.custom-file-content`, `.custom-file-switch`, `.custom-file-summary`, `.custom-file-form-error`, `.unsaved-indicator`) are unchanged from the original project-view implementation.

`views/project-custom-files.js`'s `buildFileTable()`/`buildEditorForm()` now delegate to these two functions, supplying its own project-specific `onEdit`/`onDelete`/`onSave` wiring (`api.projects.customFiles.*`, `showConfirm`, toasts) and the "In AGENTS.md" `statusColumn`; its exported API (`normaliseCustomFile`, `formatCustomFilePath`, `isExecutableHint`, `buildCustomFilesSection`) and its own section shell (busy/error state, delete confirmation, reload) are unchanged — see the Custom Files tab entry, below.

### Directive List Editor Component

`components/directive-list-editor.js` exports `buildDirectiveListEditor(options)`: an ordered list of single-paragraph directives with inline add, edit and delete. It is scope-agnostic and callback-driven (it never calls `api.*` itself), so the same component can serve project-wide and workspace-scoped directives. Options: `directives` (initial `{ Id, Text }[]`), `maxLength` (counter limit), `maxCount` (the add button is disabled at the limit), `scopeLabel` (e.g. `"project"`, used in labels and the empty state), `onCreate(text)`, `onUpdate(id, text)`, `onDelete(id)` and `reload()` (re-reads the list). After every successful mutation the editor calls `reload()` and re-renders in place, so the host view needs no re-render.

- A character counter (`n / max`) sits under the textarea; the form only blocks empty text — the server is authoritative for length, duplicates, count and generated-marker text.
- A rejected save or delete shows the server message inline (`role="alert"`) next to the control; the editor stays open.
- Delete asks for confirmation through `confirm-dialog.js`; delete results are announced via `toast.js`.
- All text is rendered through `textContent` (no `innerHTML`). Styles live in a directive section at the end of `styles.css`. Tests: `directive-list-editor.test.mjs`.

### Repo Status Cells Component

`components/repo-status-cells.js` encapsulates the reusable Branch, Status badge, and Actions cell-building logic shared between the workspace-detail and repository-detail views. It exports three named functions:

#### `buildRepoStatusCells(opts)`

Builds the three shared status `<td>` cells for a single repository row.

| Option | Type | Required | Description |
|---|---|---|---|
| `repoId` | `string` | Yes | Unique repository identifier. |
| `repoName` | `string` | Yes | Human-readable display name; used in aria-labels. Falls back to `repoId` when no richer name is available. |
| `statusInfo` | `Object\|null` | Yes | `GitStatusInfo` from the API, or `null` when no status data is available yet. |
| `projectId` | `string` | Yes | ID of the parent project. |
| `wid` | `string` | Yes | ID of the parent workspace. |
| `isStable` | `boolean` | No | When `true`, the branch cell renders as plain text (no clickable trigger). |
| `onBranchCellClick` | `function` | No | Callback `(anchorEl, repoId, currentBranch)` wired to the branch trigger button. Only active when `isStable` is falsy. |
| `webserverUrl` | `string\|null` | No | Base URL of the local webserver. When truthy, a "Browse" button is inserted before the "Git GUI" button inside `actionsCell`. |
| `onError` | `function` | No | Callback `(message: string) => void` invoked when the "Git GUI" button's click handler fails. When omitted the error is silently swallowed. Consumer views should pass `(msg) => showToast(msg, 'error')`. |

**Returns:** `{ branchCell: HTMLTableCellElement, badgeCell: HTMLTableCellElement, actionsCell: HTMLTableCellElement }`

- `branchCell` carries class `repo-branch-cell`.
- `badgeCell` carries class `repo-badge-cell`; its inner `<div data-repo-id>` wrapper is the polling target.
- `actionsCell` carries class `repo-actions-cell`; contains a "Git GUI" button (always present) and an optional "Browse" button.

#### `makeBranchTrigger(branchName, ariaLabel)`

Builds a `<button class="branch-switch-trigger">` styled as inline text. Extracted to avoid duplicating setup in both `buildRepoStatusCells` (initial render) and `updateRepoStatusCells` (polling updates). The click handler is wired by the caller.

**Returns:** `HTMLButtonElement`

#### `updateRepoStatusCells(row, repoId, statusInfo, isStable, onBranchCellClick)`

Updates an existing repository row's Branch and badge cells in-place.

| Param | Type | Description |
|---|---|---|
| `row` | `HTMLTableRowElement` | The `<tr>` to update. |
| `repoId` | `string` | Repository identifier (used to find the `div[data-repo-id]` badge wrapper). |
| `statusInfo` | `Object\|null` | New `GitStatusInfo` from the API, or `null`. |
| `isStable` | `boolean` | When `true`, the branch cell is rebuilt as plain text. |
| `onBranchCellClick` | `function` | Wired to the branch trigger button in non-STABLE workspaces. |

Cells are located by CSS class (`.repo-branch-cell`) and badge wrapper attribute (`div[data-repo-id]`) — **not** by hardcoded cell indices — so callers can prepend additional cells without breaking this function.

> **aria-label fallback:** The branch trigger button aria-label is constructed as `"Switch branch for <name>"` where `<name>` is `row.dataset.repoName` when present on the `<tr>`, falling back to `repoId` when the attribute is absent or empty.

> **Error handling:** The "Git GUI" button calls `opts.onError(message)` when provided, or silently swallows the error when `onError` is absent. The button is disabled during the async call and re-enabled in the `finally` block regardless of outcome. The previous dynamic `import('./toast.js')` inside the click handler has been removed; callers inject the error handler via the `onError` option.

### Repository Modal Component

`components/repository-modal.js` exports `showRepositoryModal({ mode, repo })`, a single component serving both the "Add Repository" and "Edit Repository" flows — the two modes share all five fields (URL, Name, ID, Description, Credential), differing only in pre-fill and which fields are disabled.

| Param | Type | Description |
|---|---|---|
| `mode` | `'create'\|'edit'` | Which flow to render. |
| `repo` | `{ id, name, url, description?, credentialId? }` | Required (and only used) when `mode === 'edit'`. Supplies the pre-fill values and the baseline `credentialId` used for the unchanged-selection comparison at submit. |

**Returns:** `Promise<Repository>` — resolves with the normalised, saved repository; rejects with `Error('User cancelled')` on Cancel/Escape/backdrop-click.

**Fields:**
- **URL** — required in both modes, always editable.
- **Name** — optional in both modes, always editable.
- **ID** — editable in create mode (a non-empty value that fails `KEBAB_CASE_PATTERN` shows an inline error and blocks the submit; an empty value is still inferred from the URL; the server stays authoritative); disabled (via `.disabled = true`, since `createFormField()` has no `disabled` option) and excluded from the edit-mode payload.
- **Description** — a `'textarea'`-type field (`createFormField('Description', 'textarea', 'description', { placeholder: 'Optional — short description.' })`), optional in both modes, pre-filled from `repo.description || ''` in edit mode. The `create()` payload omits `description` entirely when the trimmed value is blank (mirroring the optional-field pattern already used for `name`/`id`); the `update()` payload always includes `description` (even `''`), so clearing the field in edit mode persists the clear through `PUT /api/repositories/:id`.
- **Credential** — a `<select>` scaffolded with a "None" option, repopulated after every `credentialOptionsForUrl()` fetch, plus a hint `<span>` below it (hidden unless there is something to explain).

**Credential selection priority:** after each fetch, the select's value is chosen by `computeSelectedCredentialId(options, storedCredentialId)`: (1) the stored credential ID when still present among the fetched options, (2) `''` (None) otherwise. The sole option flagged `auto: true` (when exactly one exists) is never auto-selected — its label is decorated with a `(recommended match)` suffix instead, so a repository with no stored `CredentialId` always shows "None" selected, consistent with the repositories list's "No credential configured" badge. `storedCredentialId` is `repo.credentialId ?? ''` in edit mode and `''` in create mode, fixed for the lifetime of the modal instance.

**Empty-state hint:** when the fetched `options` array is empty, the hint `<span>` explains why: "Credentials can only be matched to HTTPS URLs…" when the URL's scheme isn't `https:` (mirroring the server's `extractHost()` HTTPS-only check), or "No saved credential is configured for this URL's host." otherwise. The hint is cleared when the URL is blank or `options` is non-empty.

**Fetch timing:** edit mode fetches `credentialOptionsForUrl(repo.url)` once on mount; create mode skips the initial fetch (no repository exists yet to match credentials against). In both modes, an `input` listener on the URL field debounces (~400ms) a re-fetch and rebuild of the select whenever the URL changes.

**Submit sequencing:** `validateRequired(form, ['url'])` guards the call; a single `resolvedRepo` variable is reassigned as each call succeeds. Create mode: `api.repositories.create()` → `normaliseRepo()`, then `api.repositories.updateCredential()` when a credential is selected. Edit mode: `api.repositories.update(repo.id, { name, url })` → `normaliseRepo()`, then `updateCredential()` only when the selection differs from `storedCredentialId`. A rejected `updateCredential()` call is caught independently — it shows an error toast but still resolves the Promise with the pre-credential-update `resolvedRepo`, since the primary save already succeeded. A rejected primary `create()`/`update()` call re-enables Submit/Cancel/Escape/backdrop-click, shows an error toast, and keeps the modal open without resolving/rejecting.

**Busy-gating:** while any of the three API calls is in flight, `shell.setBusy(true)` disables Escape/backdrop-cancel and the component separately disables the Submit/Cancel buttons (the shell has no knowledge of caller-specific buttons — see the Modal Shell entry above).

### Repository Info Import Modal Component

`components/repository-info-import-modal.js` exports `showRepositoryInfoImportModal({ repoId, repoName, preview })`, the per-field (and, as of Milestone 2, per-file) diff dialog offered when a repository's managed `.workspace/info.json` carries values that differ from Paralizer's own data (info-sync states `incoming` and `conflict`). Built on `modal-shell.js` with `className: 'modal--form'`.

| Param | Type | Description |
|---|---|---|
| `repoId` | `string` | Repository ID; forwarded to `api.repositories.infoSync.applyImport()`. |
| `repoName` | `string` (optional) | Shown in the modal title when present (`Import workspace info — {repoName}`), otherwise `Import workspace info`. |
| `preview` | `{ state: 'incoming'\|'conflict', fields: Array<{ field, current, incoming }>, files?: Array<{ path, kind: 'incoming-only'\|'local-only'\|'changed', changes?, problem? }> }` | The diff preview, as returned by `api.repositories.infoSync.importPreview()`. `files` (Milestone 2) is optional for backward compatibility with a pre-Milestone-2 preview payload — a missing or non-array value renders no file rows. |

**Returns:** `Promise<{ applied: boolean }>` — **always resolves, never rejects**, unlike `confirm-dialog.js`'s `showConfirm()`: `{ applied: true }` after a successful Apply, `{ applied: false }` on Cancel/Escape/backdrop-click.

**Field filtering:** only `Name` and `Description` are importable (`Url` is informational-only and never imported — see `repository-info.ts`'s `diffRepositoryInfo()`, which already excludes it server-side). The modal re-filters `preview.fields` against a literal `IMPORTABLE_FIELDS` set defensively, so a `Url` row is never rendered even if the preview payload ever carried one.

**Per-field row:** each differing field renders as a `<fieldset>`/`<legend>` naming the field, "Current"/"Incoming" value blocks (an empty value renders the placeholder `"(empty)"` rather than a blank block), and a Keep/Import radio pair. The default radio selection is `"import"` when `preview.state === 'incoming'` and `"keep"` when `preview.state === 'conflict'`; a `conflict` state also shows an explanatory paragraph above the field rows.

**Files table (Milestone 2):** when `preview.files` is non-empty, a "Files" heading and one `<fieldset>` row per `RepositoryFileDiff` render below the field rows. Each row names the path, a kind label ("Added in repository" / "Removed in repository" / "Changed"), the differing-field summary for `changed` diffs, any `problem` text, and the two radios allowed for that diff's `kind` — a literal `FILE_ACTION_CONFIG` table mirrors the server's `ALLOWED_FILE_IMPORT_ACTIONS` (`src/orchestration/repository-info.ts`) exactly: `add`/`discard` for `incoming-only`, `keep`/`delete` for `local-only`, `overwrite`/`keep` for `changed`. Defaults follow the field rows' per-state pattern: state `incoming` defaults to the action that takes the incoming side (`add`/`delete`/`overwrite`); state `conflict` defaults to the action that keeps Paralizer's own data (`discard`/`keep`/`keep`, regardless of diff kind — Open Question 7's resolution, consistent with M1's existing "keep" default for conflicting fields). A `problem` diff always defaults to, and is locked onto, its one safe action — the destructive radio is rendered but `disabled` rather than omitted, so a selection the server would reject can never be submitted.

**Apply:** sends the fields whose Import radio is checked and every file row's currently-selected action to `api.repositories.infoSync.applyImport(repoId, { fields: selectedFields, files: selectedFiles })` (WP-012's selections-object call shape) — an empty field selection (every field left on Keep) is valid and sent as `[]`, and a preview with no `files` sends `files: []`. When the current file selection contains at least one `discard` — the one destructive action, since it removes an incoming-only file from the managed clone and the next Commit & Push removes it from the repository — clicking Apply first awaits `showConfirm()` listing exactly the affected paths; cancelling (the Promise rejects) leaves the modal open with the selection untouched and sends nothing, while confirming proceeds to the `applyImport()` call. A selection with no `discard` applies directly, with no confirmation step. A failed `applyImport()` call shows the error inline in a `role="alert"` paragraph and re-enables the form; it does not close the modal.

**Double-click guard:** the Apply handler disables the button immediately on click — before the possibly-awaited discard confirmation — so a rapid double-click can send at most one `applyImport()` request even while a confirmation dialog is pending.

**Busy-gating and focus:** `shell.setBusy(true)` disables Escape/backdrop-cancel during the `applyImport()` call; the Apply/Cancel buttons are separately disabled. Initial focus lands on the first row's (field row, or file row when there are no field diffs) currently-selected radio, or is left to the shell's default when there are no differing fields or files.

**Styled by WP-014:** `.info-import-file`, `.info-import-file__kind`, `.info-import-file__changes`, `.info-import-file__problem`, and `.info-import-files-heading` gained their rule blocks in `styles.css` alongside the Repository Files section below, rather than shipping unstyled — see that section's CSS note.

### Info Commit Dialog Component

`components/info-commit-dialog.js` exports `showInfoCommitDialog({ repoId, pendingFiles, defaultMessage })`. Unlike a typical confirmation dialog, this component **performs** the "Commit & Push" action itself (calling `api.repositories.infoSync.commitPush()`) rather than just collecting a message for the caller to act on — this lets a 409 (upstream changed the info folder) or 502 (push failed, possibly with the credential write-access hint) surface inline in the dialog's own `role="alert"` region. Built on `modal-shell.js` with `className: 'modal--form'`.

| Param | Type | Description |
|---|---|---|
| `repoId` | `string` | Repository ID; forwarded to `api.repositories.infoSync.commitPush()`. |
| `pendingFiles` | `string[]` (optional) | Paths with uncommitted changes in the managed main folder, rendered as a scrollable, bounded-height list with wrapping paths. Shows "No pending files." when empty/absent. |
| `defaultMessage` | `string` (optional) | Server-suggested commit message (`InfoSyncStatus.defaultCommitMessage`) used to pre-fill the textarea. |

**Returns:** `Promise<{ message: string, result: CommitPushResult }\|null>` — resolves with the **trimmed, already-committed** message plus the `CommitPushResult` returned by `commitPush()` (`{ committed, pushed, commitSha?, filterFallback? }`) after a successful Commit & Push; resolves with `null` on Cancel/Escape/backdrop-click. Never rejects. A non-null return is the caller's signal that the commit already happened and the section's status should be re-fetched — there is no separate "apply" step. **Milestone 2:** widened from the message-only `string\|null` return so the caller can name the pushed commit SHA/branch and surface a `filterFallback` notice (see **Known gaps**, below — now resolved).

**Validation:** the commit message textarea has a live character counter (`"{n} / 500 characters"`) and inline validation (`aria-invalid`, `aria-describedby`) requiring a trimmed length of 1–500; the Commit & Push button is disabled while invalid, re-validated on every keystroke and again (defensively) at click time.

**Commit & Push:** on click, with a valid message, calls `api.repositories.infoSync.commitPush(repoId, trimmedMessage)`. A failed call (including the 409/502 write-access-hint cases) shows the error inline in a `role="alert"` paragraph, re-enables the form, and keeps the dialog open without resolving.

**Busy-gating and focus:** `shell.setBusy(true)` plus the message textarea, Commit & Push, and Cancel controls are all disabled while the request is in flight. Initial focus lands on the commit message field.

---

### Repository Info Sync Section

`views/repository-info-sync-section.js` exports `buildRepositoryInfoSyncSection(repo, { onRepositoryChanged?, onConfigureCredential? }): { element: HTMLElement, cleanup: function(): void }`, the "Workspace info sync" section on the repository detail page (mounted directly after the Credential section — see the `#/repositories/:id` row in the Routes table, above). It is a single state-machine component: the whole section body is rebuilt from scratch on every state change via one `safeRender()` entry point rather than patched in place, since the state space is small and the DOM is cheap to recreate.

**Rendered order** (top to bottom, matching the plan's step 16 spec): section heading (`<h2 class="section-title" tabIndex="-1">`, focus target for the rules below) → toggle/Save row → status block (`<dl role="status" aria-live="polite">`) → pending-files list (only when `status.pendingChanges` is non-empty) → health alert (`buildHealthAlert()`, only when unhealthy) → action row (Refresh / Import… / Commit & Push).

**Toggle/Save row:** the `role="switch"` checkbox only updates a local `pendingEnabled` value — it never calls `saveSettings` itself. The Save button is disabled unless `pendingEnabled !== status.enabled` (dirty) or a request is in flight; its label becomes "Cloning repository…" / "Removing clone…" while `saveSettings()` is in flight for an enable/disable. A help paragraph (`id="info-sync-help-{repoId}"`, tied to the checkbox via `aria-describedby`) explains that enabling creates a managed clone, writes/keeps `.workspace/info.json` in sync (recreating it if deleted), offers existing differing data for import, that committing is a separate step, and that credentials are never written to the file. A failed `saveSettings()` call re-fetches status silently (`reloadStatusSilently()`), reverts `pendingEnabled` to the re-fetched `status.enabled`, and shows the error inline in a `role="alert"` paragraph above the toggle row — it never leaves a half-saved toggle state. Disabling while `status.pendingChanges` is non-empty first calls `showConfirm()` listing the pending files; declining aborts, confirming retries `saveSettings(repoId, { enabled: false, discardPendingChanges: true })`.

**Button-enablement matrix** (`computeButtonMatrix(status, busy)`, plan step 16(b)): a `BASE_BUTTON_MATRIX` keyed by state (`disabled`, `main-folder-unavailable`, `in-sync`, `write-required`, `incoming`, `conflict`, `invalid-file`, `id-mismatch`, `unsupported-schema`) gives each of Refresh/Import/Commit a `{ hidden?, disabled?, primary?, reason? }` entry; any state missing from the matrix falls back to the `invalid-file` row. `in-sync` with a non-empty `pendingChanges` is treated as `write-required` (an already-written file with uncommitted changes in the managed clone is still hash-"in-sync" but has something to commit). While `busy` is true, every non-hidden button is forced `disabled` with the shared reason `"A request for this section is already in progress."`, overriding any state-specific reason. Each button is built by `buildReasonedButton(id, label)`, which pairs the `<button>` with a visually-hidden (`.sr-only`) reason `<span id="${id}-reason">`; `applyButtonState()` wires `title` + `aria-describedby` to that span whenever the button is disabled with a reason, and toggles `.btn-primary`/`.btn-secondary` for the `primary` flag (Import is `primary` in the `incoming`/`conflict` states).

**State labels:** `STATE_LABELS` maps all nine `InfoSyncStatus.state` values to their display text (`in-sync` → "Up to date", `write-required` → "Will be written on next sync", `incoming` → "Import available", `conflict` → "Conflict", `disabled` → "Off", `main-folder-unavailable` → "Main folder unavailable", `invalid-file` → "Invalid info file", `id-mismatch` → "Id mismatch", `unsupported-schema` → "Unsupported file version"), rendered as a `.status-pill.info-sync-state--{state}` pill — state is never conveyed by colour alone, the pill always carries the label text.

**Loading / error feedback:** before the first `status` load resolves, the body shows a `role="status"`/`aria-live="polite"` "Loading sync status…" placeholder (`section[aria-busy="true"]`); a failed initial load replaces the whole body with the error message in a `role="alert"` paragraph plus a "Retry" button that re-runs `load()`. Save/Refresh/recreate-main-folder/import-preview failures instead keep the existing body and prepend the inline `role="alert"` error described above. Success toasts (`showToast(..., 'success')`): "Sync enabled"/"Sync disabled" after Save, one of three Refresh outcomes chosen by `describeRefreshOutcome()` ("Incoming changes found — import available." / "Fetched and fast-forwarded." / "Already up to date." — a best-effort read of the before/after status, since `InfoSyncStatus` carries no explicit "did we fast-forward" flag), "Main folder recreated." after recreate, "Import applied." after a successful import, and `describeCommitOutcome(result)` after Commit & Push — `` `Pushed {sha7} to {branch}.` `` when both `result.commitSha` and `status.mainFolder.defaultBranch` are known, falling back to `"Committed and pushed."` otherwise. A shared module-private `notifyFilterFallback(result, transfer)` helper then shows a separate info toast ("The remote does not support partial-clone filtering — a full {clone|fetch} was used.") whenever the action's own response carries `filterFallback: true` — called after Save (only when enabling, `transfer: 'clone'`), Refresh (`'fetch'`), recreate-main-folder (`'clone'`), and Commit & Push (`'fetch'`), so the four call sites share one copy of the text and condition instead of each re-implementing it.

**Conflict auto-open:** `autoOpenedConflicts` is a **module-level** `Set<repoId>` (not per-render, not per-instance) — a repository whose `conflict` state has already auto-opened the import modal during the current page visit never reopens it, even after a re-render triggered by Save/Refresh/Commit/import, navigating away and back, or a user cancelling the auto-opened modal. `maybeAutoOpenConflict()` is called after every status-changing action and the initial load; it is a no-op while `modalOpen` or `busy`, or once the repo ID is already in the set. Since an auto-open has no human "opener" to return focus to, it explicitly focuses the section heading immediately before calling `doImport()`, giving `modal-shell.js`'s own focus-restoration a sane target. The health alert's Import… fix action (and the action row's Import… button) remain the always-reachable manual fallback regardless of auto-open state.

**Focus management:** `safeRender()` is the single rebuild entry point every handler calls; it checks whether focus was inside the section before the rebuild and, if the previously-focused element no longer exists afterwards, moves focus to the section heading. This one mechanism satisfies "focus moves to the section heading when the opener was replaced" for every action that can destroy the focused control (Save, Refresh, recreate-main-folder, a successful import) without special-casing each one individually.

**Post-action refresh split (plan step 16(e)):** a successful import is the only action that can change `Name`/`Description`, so it alone re-fetches the full repository (`api.repositories.get(repoId)`) and calls `options.onRepositoryChanged(updatedRepo)` — wired by `repository-detail.js` to `applyRepositoryUpdate()`, which patches the page header without a full navigation. Save, Refresh, recreate-main-folder, and Commit & Push only re-fetch this section's own `InfoSyncStatus` via `reloadStatusSilently()`/the action's own response; they never call `onRepositoryChanged`.

**Health alert integration:** `buildHealthActions()` registers five `fixAction` handlers consumed by the shared `buildHealthAlert()` component (title: "Workspace info sync issues") — `recreate-main-folder`, `refresh`, `commit-push`, `import`, and `configure-credential` (which calls `options.onConfigureCredential()`, wired by `repository-detail.js` to scroll to and focus the Credential section's heading).

**Known gap vs. the original plan spec, resolved by Milestone 2's cross-cutting WP:** `showInfoCommitDialog()` previously resolved with only the trimmed commit message (no `commitSha`/`defaultBranch`), so Commit & Push showed a generic "Committed and pushed." toast rather than the plan's "Pushed {short sha} to {default branch}." wording — see **Returns**, above, and `describeCommitOutcome()`, below.

**Remaining known gap vs. the original plan spec, resolved:** `saveSettings()`, `refresh()` and `recreateManagedClone()` return `RepositoryInfoSyncRemoteStatus` (`RepositoryInfoSyncStatus` plus an optional `filterFallback`, see `api-surface.md`; `api.js`'s matching `InfoSyncRemoteStatus` JSDoc typedef documents the same shape for the GUI layer) and the `PUT /info-sync`/`POST /refresh`/`POST /recreate-main-folder` responses pass it through unchanged (see `rest-api.md`). Save (on enable), Refresh and recreate-main-folder now read `result.filterFallback` off those responses via the shared `notifyFilterFallback()` helper described above, alongside Commit & Push's existing `CommitPushResult.filterFallback` — all four call sites now surface the plan's `filterFallback` info toast through the one helper.

**Cleanup:** `cleanup()` sets an internal `destroyed` flag checked by every async continuation (`load()`, `doImport()`, `doRefresh()`, `doRecreateMainFolder()`, `doCommitPush()`) so a response arriving after the view has navigated away never touches a detached DOM tree.

**CSS accessibility floor — in-run check only:** the section's, both modals', and the Sync badge's rule blocks in `styles.css` (`.repository-info-sync*`, `.status-pill`/`.info-sync-state--*`, `.info-sync-action-row`, `.info-import-*`, `.sync-badge*`, `.info-commit-pending-files`) use only `var(--…)` colours, `flex-wrap` on the action row, `overflow-wrap: anywhere` on the main folder path and diff values, a stacked import-diff-row layout plus a ≥16px input/textarea font size inside the existing `@media (max-width: 768px)` block, and introduce no animation outside the existing `@media (prefers-reduced-motion: reduce)` block. `gui/public/js/__tests__/styles.info-sync.test.mjs` is the first GUI test that reads `styles.css` as plain text and asserts these string-level rules — the GUI suites are jsdom-only with no browser tooling configured, so it is the only in-run check for this floor; measured contrast, real reflow at 320px/200% zoom, and keyboard-only walkthroughs remain a manual, post-run verification.

---

### Repository Files Section

`views/repository-files-section.js` exports `buildRepositoryFilesSection(repo, status, { onChanged? }): { element: HTMLElement, cleanup: function(): void }`, the **Files** section on the repository detail page (Milestone 2) — mounted directly after the Workspace info sync section (see the `#/repositories/:id` row in the Routes table, above). It renders small per-repository files (mainly wrapper scripts) that Paralizer writes into the repository's managed main folder (`.workspace/files/`) while info sync is enabled; the files reach workspace clones only through git (Commit & Push from the managed clone, then a pull in each workspace) — Paralizer never copies them into workspaces directly.

Like `views/project-custom-files.js`, it wraps the shared `buildFileDefinitionTable()`/`buildFileDefinitionEditor()` (`components/file-definition-editor.js` — see [File Definition Table & Editor Component](#file-definition-table--editor-component) above) with its own section shell, and reuses that view's `formatCustomFilePath()`/`isExecutableHint()` helpers rather than duplicating them (both are pure, scope-neutral).

| Param | Type | Description |
|---|---|---|
| `repo` | `{ id: string, name?: string }` | Normalised repository, as already fetched by `repository-detail.js`. |
| `status` | `{ enabled: boolean }\|null` | The repository's info-sync status (only `enabled` is read) at mount time, from the same `api.repositories.infoSync.status()` fetch `repository-detail.js` uses for the info sync section — no duplicate request. `null` (e.g. that fetch failed) is treated as disabled, the safer default. |
| `options.onChanged` | `function(): void` (optional) | Called after every successful add/update/delete so the caller can refresh the info-sync section's own status (pending changes, Commit & Push availability). Not called for a failed mutation or a cancelled delete confirmation. `repository-detail.js` wires this to rebuild the Workspace info sync section from scratch, since that M1-owned section exposes no public refresh method. |

**Intro text (verbatim):** "Files are written to the repository's `.workspace/files/` folder and reach workspaces only after Commit & Push and a pull. Paralizer never copies them into workspaces."

**Read-only while sync is disabled:** the list and table stay visible, but every mutation control (Add File button, each row's Edit/Delete buttons) is `disabled` with a shared `title` hint ("Enable workspace info sync above to manage repository files."), and a visible `.repository-files-enable-hint` paragraph ("Enable workspace info sync above to add, edit, or delete repository files.") is shown above the table/empty-state. Opening the editor is a no-op while disabled, defensively, even though the only controls that reach it are already disabled.

**Table column:** the shared table's `statusColumn` is repurposed as a "Run with" column — `sh .workspace/files/<path>` for a file whose `executable` flag is set, an em dash (with `aria-label="Not executable"`) otherwise.

**Executable checkbox:** the editor form passes `showExecutable: true` (see [File Definition Table & Editor Component](#file-definition-table--editor-component)). For a **new** file only, `wireExecutableAutoCheck()` keeps the checkbox tracking `isExecutableHint(fileName, content)` live as those fields change, until the user manually toggles the checkbox — after which the manual choice sticks and the heuristic no longer overrides it. An **existing** file's checkbox shows (and defaults to) its saved, explicit `executable` flag untouched by the heuristic.

**Normalisation:** `normaliseRepositoryFile(f)` mirrors `project-custom-files.js`'s `normaliseCustomFile()` (PascalCase-or-camelCase backend shape → the camelCase shape the shared editor/table expect), widened with the explicit `executable` boolean repository files carry — project custom files have no such field, only the client-side heuristic hint.

**Delete confirmation:** `showConfirm('Delete Repository File', ...)` names the file's label and path and explains it is removed from the managed clone on the next sync, and from the repository itself once committed and pushed.

**CRUD wiring:** add/update/delete call `api.repositories.files.create/update/remove(repoId, ...)` directly (no intermediate per-view API layer); a successful mutation shows a success toast, closes the editor, re-fetches this section's own file list, and — unless the section has been torn down in the meantime — invokes `onChanged`.

**Cleanup:** `cleanup()` sets an internal `destroyed` flag checked by the async load/afterChange continuations, so a response arriving after the view has navigated away never touches a detached DOM tree.

**CSS:** the section's and the import modal's Files table rule blocks (`.repository-files-*`, `.info-import-file*`, `.info-import-files-heading`) in `styles.css` reuse the existing custom-files classes where sensible and use only `var(--…)` colours, consistent with the rest of the page.

Tests: `gui/public/js/views/repository-files-section.test.mjs`.

---

### Custom Files tab (`views/project-custom-files.js`)

CRUD for the files a project copies into every workspace (`api.projects.customFiles.{list,create,update,remove}`). The table and the add/edit form are built by the shared `buildFileDefinitionTable()`/`buildFileDefinitionEditor()` (`components/file-definition-editor.js` — see [File Definition Table & Editor Component](#file-definition-table--editor-component) above); this view owns only the project-specific wiring (the API calls, `showConfirm`/toast text, the "In AGENTS.md" status column) and its own section shell (busy/error state, delete confirmation, reload).

- **List:** table (`.custom-files-table`, inside a `.custom-files-table-wrap` scroll container) with label + description, workspace-relative path, "Listed" state for AGENTS.md (the view's `statusColumn`), and Edit/Delete buttons whose `aria-label`s include the file label. Empty state: "No custom files yet." An intro paragraph states that copies are overwritten on sync and removed on delete/move.
- **Editor form** (`.custom-file-form`, one at a time, shared by add and edit): Label*, Directory, File name*, Description, Content (`.custom-file-content`: monospace, `wrap=off`, no spellcheck, no highlighting) and a **"List in the workspace AGENTS.md"** checkbox with `role="switch"`, default off. No manual Executable checkbox — this view does not pass `showExecutable`, so the executable bit stays purely heuristic. A polite live region shows the resulting path and "marked executable" (client mirror of `isExecutableFile`, display only, via the `computeExecutableHint`/`formatCustomFilePath` hooks). Server rejections are shown inline in a `role="alert"` paragraph; the form stays open.
- **Keyboard:** in the content textarea Tab inserts a tab character; Escape makes the next Tab/Shift+Tab move focus normally (no keyboard trap) — the field hint says so.
- **Dirty tracking:** an "Unsaved changes" indicator; Cancel asks for confirmation (`showConfirm`) when dirty. Delete uses `showConfirm` and states that copies in all workspaces are removed from disk.
- Exports `normaliseCustomFile`, `formatCustomFilePath`, `isExecutableHint`, `buildCustomFilesSection`. Tests: `project-custom-files.test.mjs`.

### Repository role cell (`views/project-repository-roles.js`)

Inline click-to-edit **Role / relations** cell of the project's repository table (`.repos-table`). `buildRepositoryRoleCell(projectId, repoId, initialRole)` returns a `<td class="repo-role-cell">`. It shows a `.repo-role-display` button (placeholder `Add role…` with `.repo-role-display--empty` when no role is set); a click swaps it for a `.repo-role-input` text input (`maxLength` 500).

- **Saving:** on blur or Enter, via `api.projects.setRepositoryRole(projectId, repoId, text)`. A `settled` flag ensures one save per edit (Enter followed by blur does not save twice). Unchanged text makes no request. Saving empty (or whitespace-only) text clears the role. The cell displays the server-normalised `role` returned by the `PUT`.
- **Escape** cancels the edit without saving. A failed save shows an error toast, keeps the editor open and re-enables it for retry.
- Role text is rendered with `textContent` / `input.value` only (no `innerHTML` for user text).
- Exports `buildRepositoryRoleCell`, `REPOSITORY_ROLE_MAX_LENGTH` (client mirror of the server limit) and `ROLE_PLACEHOLDER`. Tests: `project-repository-roles.test.mjs`, `api.directives.test.mjs`. CSS: `.repo-role-*` rules in `styles.css`.

### Directives tab (`views/project-directives.js`)

Project-wide agent directives, shown in the **Directives** tab (`{ id: 'directives', label: 'Directives' }`) of `project-detail.js`, which only imports the module, registers the tab entry and appends the panel. `buildProjectDirectivesSection(projectId)` fetches the list itself via `api.projects.directives.list` (not from the project payload) and hosts `buildDirectiveListEditor()` wired to `api.projects.directives.{create,update,remove,list}`, so a mutation never forces a full project-view re-render. An intro paragraph explains that directives are written into every workspace's `AGENTS.md` and that workspace-specific directives are managed per workspace.

- Exports `buildProjectDirectivesSection`, `DIRECTIVE_MAX_LENGTH` and `DIRECTIVES_MAX_COUNT` (client mirrors of the server's limits, used only for the counter and the add-button limit). Tests: `project-directives.test.mjs`, `api.directives.test.mjs`.

### Workspace directives section (`views/workspace-directives.js`)

Workspace-scoped agent directives, shown as the **Workspace directives** section below Notes on the workspace page. `buildWorkspaceDirectivesSection(projectId, wid)` returns a `<section class="workspace-directives-section">` (heading, intro paragraph, body) and mirrors `views/project-directives.js`: it fetches the list itself via `api.workspaces.directives.list` and hosts `buildDirectiveListEditor()` (`scopeLabel: 'workspace'`) wired to `api.workspaces.directives.{create,update,remove,list}` — never the project endpoints — so a mutation never forces a workspace-view re-render or touches the status poll. The intro explains that directives are written into this workspace's generated `AGENTS.md` only and that project-wide directives are managed on the project page. A failed load renders a `role="alert"` `.form-error` message in place of the editor.

- Exports `buildWorkspaceDirectivesSection`. It imports `DIRECTIVE_MAX_LENGTH` and `DIRECTIVES_MAX_COUNT` from `project-directives.js` (a cross-view coupling; a shared constants module is a possible cleanup). Loading/error scaffolding duplicates the project view's.
- Keeps directive logic out of the large `workspace-detail.js`, which holds only the import and the `appendChild` mount. Tests: `workspace-detail.directives.test.mjs` (list, create and load-failure paths against the workspace endpoints).

## Utilities

| Utility | File | Export | Purpose |
|---|---|---|---|
| Normalise | `utils/normalise.js` | `normaliseRepo()`, `normaliseProject()`, `normaliseWorkspace()`, `normaliseNotesResponse()` | Maps PascalCase backend keys to camelCase frontend keys. `normaliseProject` also returns `storeId` (default `''`), `repositoryRoles` (a copy; `{}` when absent or not a plain object) and `customFiles` (`[]` when absent). `normaliseWorkspace` includes `folderPath` (from `FolderPath`) and `notes` (from `Notes ?? notes ?? ''`). `normaliseNotesResponse()` transforms the `GET /api/notes` PascalCase response into a camelCase `{ projects: [...] }` structure. |
| Constants | `utils/constants.js` | `STABLE_WS_ID`, `APP_NAME_SHORT`, `CREDENTIAL_MISSING_SENTINEL`, `DEFAULT_STORE_ID`, `KEBAB_CASE_PATTERN` | Shared GUI constants. `STABLE_WS_ID = 'STABLE'` is the canonical definition; `APP_NAME_SHORT = 'Paralizer'` is the short app name used in browser tab titles; `CREDENTIAL_MISSING_SENTINEL = 'requires a credential for host'` is the sentinel substring matched against orchestrator clone-error messages to detect missing-credential failures (imported by `workspace-detail.js`). `DEFAULT_STORE_ID = 'default'` is the single GUI declaration of the built-in project store's ID (mirrors `DEFAULT_STORE_ID` in `src/models/store/store.types.ts`; imported by `dashboard.js`, `settings-storage.js` and `project-storage-section.js`, which no longer keep local copies); `KEBAB_CASE_PATTERN` (`/^[a-z0-9]+(-[a-z0-9]+)*$/`) mirrors the rule of `isValidKebabCase()` in `src/utils/slug.ts` and currently has no GUI consumer (available for client-side ID validation). Import from here instead of hardcoding the strings in views. The dashboard keeps no module-level store state: the store list loaded in `renderDashboard` is threaded explicitly through `renderProjectList` and `renderProjectGrid(listContainer, filtered, hasAnyProjects, stores)`. |
| DOM | `utils/dom.js` | `clearElement(el)`, `buildCredentialBadge(credentialId)` | DOM utilities. `clearElement` removes all children from an element via `removeChild` loop (preferred over `innerHTML = ''`). `buildCredentialBadge(credentialId)` builds a CSS-styled `<span>` with `.credential-badge` and either `.credential-badge--set` (green checkmark, credential present) or `.credential-badge--none` (muted dash, no credential); always includes an `aria-label` for accessibility. Used by `repositories.js` and `project-detail.js` to eliminate duplicated badge construction code. |

## Theme Switching

The GUI supports manual light/dark mode switching:

- **Mechanism:** The `data-theme` attribute on `<html>` controls the active theme (`"light"` or `"dark"`). Pico CSS v2 reads this attribute for its base styling. The custom `styles.css` remaps all `--color-*` custom properties in a `:root[data-theme="dark"]` block.
- **Toggle:** A `createThemeToggle()` button in the top nav bar (`#theme-toggle-container`) switches between modes on click.
- **Persistence:** The selected theme is stored in `localStorage` under the key `"theme"` and restored on page load.
- **Default:** `"light"` when no stored preference exists.

## Key Patterns

### Router Injection (Avoiding Circular Dependencies)

Views that need `router.navigate()` export a `setRouter(router)` function. `app.js` calls `setRouter()` before `router.start()`. Views never import `router.js` directly.

Views using router injection: `dashboard.js`, `project-detail.js`, `workspace-detail.js`, `branch-switch.js`, `repository-detail.js`.

### Cleanup Contract

Views with side-effects (e.g. `setInterval` polling) return a synchronous cleanup function from their entry point. The router calls it before rendering the next view. The cleanup must be returned **before** any async operations, so the router can register it immediately.

Views returning cleanup: `workspace-detail.js` (clears 1-second countdown interval).

### Page Title Convention

Every view sets `document.title` using `APP_NAME_SHORT` from `utils/constants.js`. The router's `_render()` method resets the title to `APP_NAME_SHORT` before calling each view, preventing stale titles from carrying over during async data loads.

- **Static views** (dashboard, repositories, settings, error-log, branch-switch): Set `document.title` synchronously at the top of the render function using the pattern `'{Section Name} - ' + APP_NAME_SHORT`.
- **Entity-detail views** (project-detail, repository-detail, workspace-detail): Set `document.title` inside the `.then()` callback after the data fetch resolves, once the entity name is available.

| View | Title format |
|---|---|
| Dashboard | `Dashboard - Paralizer` |
| Repositories | `Repositories - Paralizer` |
| Repository Detail | `{repo.name} - Paralizer` |
| Project Detail | `{project.name} - Paralizer` |
| Workspace Detail | `{project.name} {wid} - Paralizer` |
| Branch Switch | `Branch Switch - Paralizer` |
| Settings | `Settings - Paralizer` |
| Error Log | `Error Log - Paralizer` |

### Workspace Detail View (`workspace-detail.js`)

The workspace detail view (`#/projects/:id/workspaces/:wid`) renders live git status for all repositories in a workspace.

**Key behaviours:**

- **Initial load:** Calls `api.status.refresh()` (force-refresh via live git-fetch) instead of `api.status.get()` (cached), ensuring fresh data even when the polling cache is empty.
- **Refresh toolbar:** A `.workspace-refresh-toolbar` row between the header and the status table displays a countdown label ("Next refresh in Xs") and a "Refresh Now" button. The countdown ticks every second; when it reaches 0, an automatic poll is triggered via `api.status.get()`. The "Refresh Now" button triggers a force-refresh via `api.status.refresh()` and resets the countdown.
- **Countdown-based polling:** Replaces the previous `setInterval(fn, 10000)` approach. A 1-second `setInterval` decrements a counter. At zero it triggers `doPoll()` (cached). A `refreshInProgress` flag prevents race conditions between manual and automatic refreshes.
- **Reactive missing-repos row:** After each poll or manual refresh, the "X repositories have no data" message is re-evaluated. When all repos have status data, the row is removed. When the count changes, the text updates.
- **Setup button in-place update:** After a successful workspace setup, the DOM is mutated in-place: the setup button is removed from `mgmtRow`, an "Open in VS Code" button (`buildOpenVscodeButton`) followed by an "Open in Terminal" button (`buildOpenTerminalButton`) are each inserted before the Rename button, and `workspace.initialized` is set to `true` in the local variable. Only after these DOM mutations does `onSetupSuccess()` fire, triggering an immediate force-refresh and starting the countdown — no router re-render needed.
- **Retry Setup:** The retry button also triggers `doRefresh()` after a successful re-setup instead of reloading the page.
- **Per-repo quick branch switch:** In non-STABLE workspaces, each branch cell in the status table renders a `<button class="branch-switch-trigger">` (styled as inline text with a dotted underline). Clicking it expands an inline popover via `showBranchQuickSwitch()` (dynamically imported from `components/branch-quick-switch.js`), anchored below the clicked cell. The popover shows a filterable list of local branches and a text input pre-filled with the current branch; confirming calls `api.branches.switch()` with a single-entry assignment and triggers `doRefresh()`. STABLE workspace branch cells are plain text with no click behaviour. Both `buildStatusTableSection()` and the inlined polling-update loop receive `isStable` and `onBranchCellClick` parameters so polling updates preserve the clickable style.
- **Repo status cells:** The Branch, Status badge, and Actions `<td>` cells for each repository row are built and updated via `buildRepoStatusCells()` and `updateRepoStatusCells()` from `components/repo-status-cells.js`. These functions locate cells by CSS class (`.repo-branch-cell`, `div[data-repo-id]`) rather than by hardcoded cell indices, so additional cells can be prepended to a row without breaking polling updates.
- **Cleanup contract:** The returned cleanup function clears the 1-second countdown interval.
- **Description and Notes sections:** Both appended below the repository status table (Description first, Notes second) by the shared `buildTextFieldSection(label, idSuffix, initialValue, onSave)` builder. `buildNotesSection(initialNotes, onSave)` remains as a one-line wrapper calling `buildTextFieldSection('Notes', 'notes', initialNotes, onSave)` for call-site readability; the Description section calls `buildTextFieldSection('Description', 'description', workspace.description, onSave)` directly. See [`buildTextFieldSection()`](#buildtextfieldsectionlabel-idsuffix-initialvalue-onsave) below.

#### `buildTextFieldSection(label, idSuffix, initialValue, onSave)`

Builds a `<section class="workspace-{idSuffix}-section">` containing a labelled textarea and a debounced auto-save mechanism. Internal helper — not exported from `workspace-detail.js`. Generalised from the original single-field `buildNotesSection()`; passing `idSuffix: 'notes'` reproduces its original DOM byte-for-byte. Shared by the Description and Notes sections, which are both plain string fields on the same workspace resource, saved through the same `api.workspaces.update()` call.

| Parameter | Type | Description |
|---|---|---|
| `label` | `string` | Visible label text for the field (e.g. `'Notes'`, `'Description'`). |
| `idSuffix` | `string` | Kebab-case suffix used to derive element IDs and class names (e.g. `'notes'`, `'description'`). |
| `initialValue` | `string` | Pre-populated value from the workspace (`workspace.notes` or `workspace.description`); written directly to `textarea.value`. |
| `onSave` | `(value: string) => Promise<void>` | Called with the current textarea value after a 1000 ms debounce. Should persist the field via `api.workspaces.update(projectId, wid, { notes })` or `{ description }`. The Description section's `onSave` also updates `workspace.description` in the render closure after a successful save; the Notes section's `onSave` does not update a closure variable. |

**Returns:** `HTMLElement` — the `<section>` element ready to be appended to the view container.

**DOM structure** (IDs/classes derived from `idSuffix`, shown here for `idSuffix: 'notes'`):

```
<section class="workspace-notes-section">
  <label for="workspace-notes-textarea" class="workspace-notes-label">Notes</label>
  <textarea id="workspace-notes-textarea" class="workspace-notes-textarea">…</textarea>
  <span class="workspace-notes-status" aria-live="polite" hidden>…</span>
</section>
```

The Description section renders the equivalent structure with `workspace-description-section` / `-label` / `-textarea` / `-status` class and ID names.

**Layout:** `.workspace-{idSuffix}-section` uses a CSS grid (`grid-template-columns: 1fr auto`): the label and save-status span share row 1 — label left, status right-aligned — and the textarea spans both columns in row 2. This ensures the save-status indicator is always adjacent to the label rather than appearing below the textarea.

**Behaviour:**

- A `debounceTimer` (closure-scoped per section instance) is cleared and rescheduled on every `input` event; the `onSave` call fires after 1000 ms of inactivity.
- Before `await onSave(...)`: sets `statusEl.textContent = 'Saving…'` and makes the span visible.
- On success: sets `statusEl.textContent = 'Saved'`; hides the span after 3 seconds.
- On error: sets `statusEl.textContent = 'Save failed.'` (span remains visible).
- The `aria-live="polite"` attribute ensures screen readers announce status changes without interrupting current speech.

**Note:** The static, muted description text rendered inline in `buildHeaderSection()` (quick-glance summary near the workspace header) is intentionally left unchanged and does not live-update after a Description-section save — it is a separate, read-only rendering of the same underlying value.

### Tabbed Navigation (Project Detail)

The project detail view organises content into three tabs: **Repositories**, **Workspaces**, and **Danger Zone**. Tabs are implemented with `.tab-nav` / `.tab-btn` / `.tab-panel` CSS classes and ARIA `role="tablist"` / `role="tab"` / `role="tabpanel"` attributes. Switching is handled by a single delegated click listener on the tab nav container. Only one panel is visible at a time (`.tab-panel.active`).

### Error Log View (`error-log.js`)

The error log view (`#/error-log`) renders a paginated, filterable table of error log entries fetched from `GET /api/error-log`.

**Key behaviours:**

- **Filter bar:** Severity and Source dropdowns re-fetch entries on change via `api.errorLog.list()`. The severity dropdown is driven by `SEVERITY_OPTIONS` in `error-log.js` and contains five entries: `all` ("All Severities"), `error` ("Error"), `warning` ("Warning"), `audit` ("Audit"), `info` ("Info"). Source options are **fetched dynamically** from `GET /api/error-log/sources` (`api.errorLog.sources()`) on view mount and after "Clear All" — no hardcoded list. The filter bar is rebuilt after each sources fetch via `rebuildFilterBar()`.
- **Expandable detail rows:** Each data row (`<tr class="error-log-entry-row">`) is keyboard-accessible (`role="button"`, `tabindex="0"`, `aria-expanded`). Clicking or pressing Enter/Space toggles a hidden `<tr class="error-log-detail-row">` below it containing a `<pre class="error-log-detail-pre">` with the entry's `details` field.
- **Severity badges:** Rendered via `buildSeverityBadge()` as a `<span class="severity-badge severity-{value}">` element. Supported CSS classes and their visual semantics:
  - `.severity-error` — red/danger (`--badge-error` / `--badge-error-bg`)
  - `.severity-warning` — amber/warning (`--color-warning` / `--color-warning-light`)
  - `.severity-audit` — blue/indigo (`--badge-ahead` / `--badge-ahead-bg`)
  - `.severity-info` — neutral/grey (`--color-text-muted` / `--color-border-light`)
  - Unknown severities fall back to no colour modifier (`.severity-badge` base styles only).
- **Timestamps:** Displayed as relative time (e.g. "3 min ago") with the full ISO timestamp in the `title` tooltip. Falls back to the raw string on parse failure.
- **Clear All:** Prompts a `showConfirm()` dialog before calling `api.errorLog.clear()` (HTTP DELETE). Resets filters and reloads on success.
- **XSS safety:** All dynamic text is set via `textContent`, never `innerHTML`.
- **No router injection:** `error-log.js` does not export `setRouter()` — it never needs to navigate away programmatically.
- **No cleanup function:** `renderErrorLog` returns no cleanup — there is no polling or other side-effect to tear down.
- **Shared time utility:** `relativeTime()` is imported from `utils/time.js` (shared with `status-badge.js`'s `formatLastActivity()`).

**Nav badge:** The `#error-log-badge` span inside the "Error Log" nav link displays a live error count. `nav-badge.js` polls `api.errorLog.count()` every 30 seconds and hides the badge when the count is 0. The error-log view calls `refreshNavBadge()` after "Clear All".

```
###  Path: `/docs/agents/project-manifest/rest-api.md`

```md
# REST API

All endpoints are served by the built-in HTTP server on `serverPort` (default `4200`). Request and response bodies are JSON. The GUI SPA is served as static files from the same server.

---

## Request Guard (all endpoints)

Every request, including static files, passes `checkLocalRequest()` (`src/server/request-guard.ts`) before routing:

| Status | Condition |
|---|---|
| 403 | `Host` is not `127.0.0.1:{port}` or `localhost:{port}`. |
| 403 | POST/PUT/DELETE/PATCH carries a foreign or `null` `Origin` header. |
| 415 | POST/PUT/DELETE/PATCH without `Content-Type: application/json` (even without a body). |

The GUI client always sends JSON, so it is unaffected; scripts calling the API must send the JSON content type.

---

## Repositories

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/repositories` | 200 | — | List all repositories. |
| `GET` | `/api/repositories/:id` | 200 | 404 | Get a single repository by ID. |
| `POST` | `/api/repositories` | 201 | 400 | Register a new repository. Body: `{ url, name?, id?, description? }`. |
| `PUT` | `/api/repositories/:id` | 200 | 400, 404 | Update repository metadata. Body: `{ name, url?, description? }`. Best-effort regenerates every referencing project's workspace artefact sets so an edited description/URL is reflected without a manual regenerate step (see **Artefact Reconciliation** above). |
| `DELETE` | `/api/repositories/:id` | 204 | 404, 500 | Delete a repository globally via `RepositoryOrchestrator.deleteRepositoryGlobally()`: removes the repository from every project that references it, deletes its clone folders on disk, and regenerates each affected workspace's `.code-workspace`/index-file artefact set. 404 when the ID does not exist (checked by the route before calling the orchestrator). 500 on any other orchestrator failure. |
| `PUT` | `/api/repositories/:id/credential` | 200 | 400, 404 | Assign or clear a git credential for a repository. Body: `{ credentialId: string \| null }`. |
| `GET` | `/api/repositories/:id/credential-options` | 200 | 404 | List credentials compatible with the repository's host, with tokens masked. |
| `POST` | `/api/repositories/:id/refresh-timestamp` | 200 | 404 | Persist the repository's manual refresh timestamp to the current UTC time and return the updated `Repository` object. Used by the repository-detail view's Refresh button. |
| `GET` | `/api/repositories/credential-options` | 200 | 400 | List credentials compatible with an arbitrary URL's host (no existing repository required), with tokens masked. Query: `?url=`. |

### `PUT /api/repositories/:id` — Update Repository Metadata

Updates a repository's `Name` and, optionally, its `Url`.

**Request body:**

| Field | Type | Required | Description |
|---|---|---|---|
| `name` | `string` | **Yes** | New display name. Must be a non-empty string after trimming. |
| `url` | `string` | No | New remote URL. When provided, must be a non-empty string after trimming. Embedded credentials are stripped before storage, mirroring `POST /api/repositories`. The repository `Id` is never affected by a URL change. |
| `description` | `string` | No | New description. When provided, must be a string no longer than `MAX_REPOSITORY_DESCRIPTION_LENGTH` (500) characters after trimming — validated at the route via a shared `validateDescription()` helper before `RepositoryManager` re-validates and trims it. Supplying an empty or whitespace-only string clears the stored `Description` field entirely. Omitting `description` leaves the existing value untouched. |

**400 cases:**
- `name` is missing, not a string, or empty after trimming.
- `url` is present but not a string, or empty after trimming.
- `url` (after credential-stripping) duplicates another repository's URL — the manager's error message is returned verbatim, e.g. `A repository with URL "https://github.com/org/repo.git" already exists (ID: "repo").`.
- `description` is present but not a string, or exceeds `MAX_REPOSITORY_DESCRIPTION_LENGTH` characters after trimming — e.g. `Field description exceeds the maximum length of 500 characters.`.

**404:** repository not found.

**200 Response:** the full updated `Repository` object.

> **Host-incoherence auto-clear:** when `url` is provided and changes the repository's host (as computed by `extractHost()`), any existing `CredentialId` that no longer matches the new host is automatically cleared — the response reflects the repository with `CredentialId` removed. An audit log entry is appended with `Source: 'credential-audit'` and `Operation: 'clear-credential'` (same shape as `PUT /:id/credential`'s clear operation). The auto-clear is skipped when the URL edit keeps the same host, or when the new URL is an SSH URL (`extractHost()` returns `null`) — SSH auth is not handled by credential tokens, so the association is left untouched.

### `PUT /api/repositories/:id/credential` — Assign or Clear a Credential

Associates a configured git credential with a repository, or clears any existing association.

**Request body:**

| Field | Type | Required | Description |
|---|---|---|---|
| `credentialId` | `string \| null` | **Yes** | ID of the credential to assign. Pass `null` to clear the current association. Must reference an entry in `appConfig.gitCredentials` when a string. |

**400 cases:**
- `credentialId` is not a string and not `null` (e.g. missing field, number, boolean, object).
- `credentialId` is a string that does not match any configured credential ID.
- `credentialId` references a credential whose `host` does not match the repository URL's hostname (host-coherence guard). Example error: `Credential "my-cred" is configured for host "gitlab.com" but repository URL resolves to "github.com".`

**404:** repository not found.

**200 Response:** the full updated `Repository` object.

> **Null-clear semantics:** when `credentialId` is `null`, the `CredentialId` field is **removed** from the persisted repository record entirely — it is not stored as `null`. A repository with no credential has no `CredentialId` key in its JSON.

> **Host-coherence guard:** when assigning a credential, the API verifies that `credential.host` matches the hostname extracted from the repository URL. The check is skipped for SSH URLs (where `extractHost()` returns `null`) and when `credentialId` is `null` (clearing the association is always allowed). This prevents misrouted credential injection where a token for one host would be injected into git operations targeting a different host.

> **Audit logging:** each successful assign or clear operation emits an audit log entry with `Source: 'credential-audit'` and `Operation: 'assign-credential'` or `'clear-credential'`. The `Context` field includes `{ RepositoryId: id }`. The credential token is never included in the audit entry.

**Request body (assign):**
```json
{ "credentialId": "github-personal" }
```

**Request body (clear):**
```json
{ "credentialId": null }
```

**Response (200):**
```json
{
    "Id": "my-repo",
    "Url": "https://github.com/org/my-repo.git",
    "Name": "my-repo",
    "CredentialId": "github-personal"
}
```

---

### `GET /api/repositories/:id/credential-options` — List Compatible Credentials

Returns the subset of configured git credentials whose `host` matches the repository's remote URL hostname. Tokens are always masked before being sent to the client.

**404:** repository not found.

**200 Response shape:**

```json
{
    "credentials": [
        { "id": "github-personal", "label": "GitHub personal account", "host": "github.com", "token": "***" }
    ],
    "autoSelected": "github-personal"
}
```

| Field | Type | Description |
|---|---|---|
| `credentials` | `GitCredentialEntry[]` | Credentials whose `host` matches the repository URL's hostname. Tokens are replaced with `"***"`. Empty array `[]` when no credentials match or when the repository uses a non-HTTPS URL (e.g. SSH). |
| `autoSelected` | `string` *(optional)* | ID of the sole matching credential. **Present only when `credentials` contains exactly one entry.** Omitted when zero or two-or-more credentials match. |

> **SSH / non-HTTPS URLs:** repositories whose URL is not an HTTPS URL (e.g. `git@github.com:org/repo.git`) always return `{ "credentials": [] }` with no `autoSelected`. The host cannot be extracted from SSH URLs, so no credentials are ever shown for them.

> **Known inconsistency — token mask format:** this endpoint masks tokens with the hardcoded string `"***"` (3 asterisks), while `GET /api/config/credentials` uses the `maskToken()` helper which produces `"****"` + last-4 characters (4 asterisks prefix, e.g. `"****abc1"`). Both surfaces guarantee the full token is never exposed; the format difference is a pre-existing inconsistency and will be unified in a future cleanup pass.

---

### `GET /api/repositories/credential-options` — List Compatible Credentials for an Arbitrary URL

Returns the subset of configured git credentials whose `host` matches the hostname extracted from the `url` query parameter — without requiring an existing repository record. Used by the create/edit repository modal to match credentials live as the user types or edits a URL, before the repository exists (create mode) or as the URL field is edited in place (edit mode). Tokens are always masked before being sent to the client.

**Query parameters:**

| Field | Type | Required | Description |
|---|---|---|---|
| `url` | `string` | **Yes** | The Git remote URL to match credentials against. `400` when missing or empty. |

**400:** `url` query parameter is missing or an empty/whitespace-only string.

**200 Response shape:** identical to `GET /:id/credential-options` above — `{ credentials: GitCredentialEntry[], autoSelected?: string }`.

> **Shared computation:** this endpoint and `GET /:id/credential-options` both delegate the filter/mask/`autoSelected` computation to the same internal helper, so their behavior cannot drift apart. The only difference is how each derives the hostname to match against — from a repository's stored URL (`:id` variant) versus the raw `url` query parameter (this variant).

> **SSH / non-HTTPS URLs:** as with the by-ID variant, a `url` from which no host can be extracted (e.g. an SSH URL) always returns `{ "credentials": [] }` with no `autoSelected`.

> **Known inconsistency — token mask format:** same `"***"` masking convention and pre-existing inconsistency with `GET /api/config/credentials` noted above.

---

## Repository Info Sync (`/api/repositories/:id/info-sync`)

Opt-in, per-repository sync of `Id`, `Name`, `Description`, and an informational `Url` into a Paralizer-managed main-folder clone's versioned `.workspace/info.json`. Every handler delegates to `RepositoryInfoSyncOrchestrator` (see `api-surface.md`), which serialises all mutating operations per repository via an internal async lock. As of Milestone 2, repository-level custom files (`files/` under the managed clone's `.workspace`) are also synced through this same import flow — see **`POST .../import` Body (Milestone 2: `files`)** below and **Repository Files** further down for the dedicated CRUD routes.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/repositories/:id/info-sync` | 200 | 404 | Get the current sync status (enabled flag, main-folder inspection, sync state, pending changes, health). |
| `PUT` | `/api/repositories/:id/info-sync` | 200 | 400, 404, 409, 502 | Save settings (enable/disable sync). Body: `{ enabled, discardPendingChanges? }`. |
| `POST` | `/api/repositories/:id/info-sync/refresh` | 200 | 404, 409, 502 | Re-inspect the main folder and re-evaluate sync state without writing anything. |
| `POST` | `/api/repositories/:id/info-sync/recreate-main-folder` | 200 | 400, 404, 409, 502 | Delete and re-clone the managed main folder. Body (optional): `{ discardPendingChanges? }`. |
| `GET` | `/api/repositories/:id/info-sync/import` | 200 | 404, 409 | Preview the per-field diff between Paralizer's data and the incoming `.workspace/info.json`. Only valid when state is `incoming` or `conflict`. |
| `POST` | `/api/repositories/:id/info-sync/import` | 200 | 400, 404, 409 | Apply selected fields and/or per-file actions from the incoming file onto the repository's data. Body: `{ fields?, files? }` — both optional and independently allowed to be empty or omitted (an empty body `{}` is valid and means "keep everything"). `fields` is an array of `'Name'` and/or `'Description'`; `files` is an array of `{ path, action }` selections for the incoming `files/` diff (Milestone 2). Triggers a best-effort `workspaceArtifacts.regenerateForRepository()` call after a successful apply (failure is logged as a warning, Source: `'workspace-index'`, Operation: `'info-sync-import'`, and does not affect the response). |
| `POST` | `/api/repositories/:id/info-sync/commit-push` | 200 | 400, 404, 409, 502 | Commit the local `.workspace/info.json` changes in the main folder and push them to the remote. Body (optional): `{ message? }`. |

### Error Mapping

Every handler maps errors thrown by the orchestrator onto HTTP status codes through one shared dispatcher, so the mapping cannot drift between routes:

| Error type | Status |
|---|---|
| Body validation failure (checked before calling the orchestrator) | 400 |
| `NotFoundError` (unknown repository ID) | 404 |
| `PendingChangesError` / `SyncPreconditionError` / `MainFolderPreconditionError` (all extend `ConflictError`; any `ConflictError` maps to 409 via `errorStatus()`) | 409 |
| `RemoteOperationError` / `MainFolderGitError` | 502 — message is always credential-stripped |
| anything else | 500 (generic message) |

> **Store errors:** `StoreUnavailableError` and `StoreReadOnlyError` (both `ConflictError`) surface as 409 with the message as body, from any route. `Router.handle()` also answers an otherwise-unanswered handler failure: 404/409 carry the message, anything else gets the fixed `Internal server error.` body. `DELETE /api/projects/:id` maps `getById` and `remove` failures through `errorStatus()` (unknown ID stays 404); `DELETE /api/repositories/:id` maps a `StoreReadOnlyError` from the project cascade to 409.

### Request Body Validation

| Field | Used by | Type | Required | Description |
|---|---|---|---|---|
| `enabled` | `PUT /info-sync` | `boolean` | **Yes** | Enables or disables sync for the repository. |
| `discardPendingChanges` | `PUT /info-sync`, `POST .../recreate-main-folder` | `boolean` | No | When `true`, allows the operation to proceed even though it would discard pending local changes in the main folder. Omitting it (or `false`) causes a `PendingChangesError` (409) when changes are pending. |
| `fields` | `POST .../import` | `Array<'Name' \| 'Description'>` | No | Fields to import from the incoming file. Any value other than `'Name'`/`'Description'` (e.g. `'Url'`) is rejected with 400. Omitted or an empty array both mean "keep all local values" — the file is still rewritten from Paralizer's data and the state resolves to `in-sync`. `Url` is never an importable field: it is informational only and is never synced from the folder back into Paralizer's data. |
| `files` | `POST .../import` | `Array<{ path: string; action: string }>` | No | Per-file import selections for the incoming `files/` diff (Milestone 2). Each `action` must be one of `'add'`, `'discard'`, `'keep'`, `'delete'`, `'overwrite'` — any other value (including `'skip'`) is rejected with 400 at the route layer. Omitted or an empty array both mean "keep all local files" (the actual default per file is resolved by `applyImport()`'s `defaultFileImportAction()` based on that file's diff kind). An unknown `path` or an action disallowed for a given file's diff kind is rejected with 400 by `applyImport()` itself (not the route-level structural check). When at least one resolved action is `add`/`overwrite`/`delete` (WP-004), the resulting file set is additionally validated via `validateRepositoryFileSet()` before anything is mutated — a rejection (the 64-file cap, case-insensitive path uniqueness, or a per-file rule, naming the offending file even when it is an untouched, already-stored one) also returns 400, with the repository's fields, file store, managed clone and recorded hash all left unchanged. An import whose file actions are all `keep`/`discard` skips this validation entirely, since it cannot introduce an invalid file. |
| `message` | `POST .../commit-push` | `string` | No | Commit message. When present, trimmed length must be between 1 and `MAX_INFO_COMMIT_MESSAGE_LENGTH`. When omitted, a default message (`Update <folder-name> for "<repositoryId>" via Paralizer`) is used. |

### `GET /api/repositories/:id/info-sync` Response Shape

```json
{
    "enabled": true,
    "mainFolder": { "path": "/path/to/main-folder", "exists": true, "isGitRepo": true },
    "state": "in-sync",
    "pendingChanges": [],
    "lastSyncedAt": "2026-11-20T12:00:00.000Z",
    "defaultCommitMessage": "Update .workspace for \"my-repo\" via Paralizer",
    "health": { "healthy": true, "issues": [] }
}
```

| Field | Type | Description |
|---|---|---|
| `enabled` | `boolean` | Whether info sync is turned on for this repository. |
| `mainFolder` | `object \| null` | Inspection of the managed main-folder clone (path plus existence/git-repo checks). `null` only when `enabled` is `false`. |
| `state` | `string` | One of `'disabled'`, `'main-folder-unavailable'`, `'in-sync'`, `'write-required'`, `'incoming'`, `'conflict'`, `'invalid-file'`, `'id-mismatch'`, `'unsupported-schema'`. `'incoming'`/`'conflict'` are the only states that permit `GET .../import`. |
| `pendingChanges` | `string[]` | Paths changed in the main folder's `.workspace` subtree that have not yet been committed and pushed. |
| `lastSyncedAt` | `string` *(optional)* | ISO 8601 timestamp of the last successful sync write. Absent when never synced. |
| `defaultCommitMessage` | `string` | Pre-filled commit message offered by the Commit & Push dialog. |
| `health` | `HealthReport` | `{ healthy: boolean, issues: [] }` — same shape as the workspace health report (see **Health Issue Types** below), scoped to this repository's info sync. |

`PUT /info-sync`, `POST .../refresh`, `POST .../recreate-main-folder`, and `POST .../import` all return this same status shape on success.

`PUT /info-sync` (on enable), `POST .../refresh` and `POST .../recreate-main-folder` may additionally include a top-level `filterFallback: true` field when the clone or fetch they performed fell back to a full transfer because the server does not support partial-clone filtering — omitted (not `false`) when no fallback occurred. `GET /info-sync` and `POST .../import` never include this field, since neither performs a clone or fetch of its own.

### `GET /api/repositories/:id/info-sync/import` Response Shape

```json
{
    "state": "incoming",
    "fields": [
        { "field": "Name", "current": "my-repo", "incoming": "My Repo" },
        { "field": "Description", "current": "", "incoming": "A short description." }
    ]
}
```

`state` is always `'incoming'` or `'conflict'` here (any other state causes a 409 before this response can be produced). `fields` lists only the fields that actually differ between Paralizer's current data and the incoming file.

### `POST /api/repositories/:id/info-sync/commit-push` Response Shape

```json
{ "committed": true, "pushed": true, "commitSha": "a1b2c3d", "filterFallback": false }
```

| Field | Type | Description |
|---|---|---|
| `committed` | `boolean` | Whether a new commit was created (`false` when there was nothing to commit). |
| `pushed` | `boolean` | Whether the commit was pushed to the remote. |
| `commitSha` | `string` *(optional)* | Short SHA of the created commit. Absent when `committed` is `false`. |
| `filterFallback` | `boolean` *(optional)* | `true` when the remote rejected a partial/filtered fetch and the orchestrator fell back to a full fetch (see `FILTER_UNSUPPORTED_WARNING` in `git-clone.ts`). |

### Repository Info Sync Issue Types

Issues reported in the `health` field above, each carrying `{ type, severity, message, fixAction }` (the same `HealthIssue` shape as the workspace health report's **Health Issue Types**, below). None carry a `repositoryId` — the report is already scoped to a single repository via the URL's `:id`.

| `type` | Severity | `fixAction` | When |
|---|---|---|---|
| `info-sync-main-folder-missing` | `warning` | `recreate-main-folder` | The managed folder does not exist. |
| `info-sync-main-folder-missing` | `error` | `recreate-main-folder` | The managed folder exists but is not a git repository. (Same `type` as the row above — `deriveMainFolderIssues()` remaps both `main-folder-missing` and `main-folder-not-git` onto this one `info-sync-*` type; only the severity and message differ.) |
| `info-sync-remote-mismatch` | `error` | `recreate-main-folder` | The managed clone's `origin` no longer matches the repository's registered `Url` (e.g. the URL was edited via the repository form). |
| `info-sync-wrong-branch` | `warning` | `recreate-main-folder` | The managed clone is checked out to a branch other than the default (defensive — only possible if the clone was edited by hand). |
| `info-sync-behind-remote` | `warning` | `refresh` | The managed clone is behind `origin`'s default branch. |
| `info-sync-pending-changes` | `warning` | `commit-push` | The `.workspace` folder has uncommitted changes in the managed clone. |
| `info-sync-import-available` | `warning` | `import` | State `incoming` — the folder changed upstream and Paralizer's data did not; no write occurred. |
| `info-sync-conflict` | `warning` | `import` | State `conflict` — both sides changed (or no baseline existed and they differ); no write occurred. |
| `info-sync-invalid-file` | `error` | `none` | `.workspace/info.json` is unparseable JSON, not an object, or is missing/has non-string synced fields. |
| `info-sync-id-mismatch` | `error` | `none` | The file's `Id` does not match the repository's own `Id`. |
| `info-sync-unsupported-schema` | `warning` | `none` | The file's `SchemaVersion` is greater than `REPOSITORY_INFO_SCHEMA_VERSION`. |
| `info-sync-credential-missing` | `warning` | `configure-credential` | No credential resolves for the repository's host, so a git operation (fetch/push) cannot authenticate. |
| `info-sync-files-unsafe-entry` | `warning` | `none` | A symlink or other non-regular entry sits under the managed clone's `files/` folder (Milestone 2); it is never followed, read, or deleted, so it stays reported until a human removes it by hand. |
| `info-sync-files-invalid-incoming` | `warning` | `import` | A regular file under `files/` carries any problem (binary, oversized, unreadable, an invalid/reserved path segment, a metadata violation, or a case collision with another folder file). |
| `info-sync-files-write-skipped` | `warning` | `none` | One of the repository's own files (`RepositoryFileManager.list()`) resolves to a write target that the shared guard chain refuses (a symlink escape, or a path segment already occupied by a plain file). |

---

## Repository Files (`/api/repositories/:id/files`)

Repository-level custom files (Milestone 2) — small per-repository files such as wrapper scripts, stored and synced by Paralizer through git. This is the repository-scoped counterpart of the **Projects** section's `/api/projects/:id/custom-files*` routes below, with one key difference: every mutation here is gated on info sync being enabled for the repository (see **Enabled-only mutations** below), since repository files travel through the `.workspace/files/` tree managed by Repository Info Sync (commit & push, then a pull in each workspace) rather than being copied directly into workspace folders.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/repositories/:id/files` | 200 | 404 | List the repository's custom files (array of `RepositoryFile`, PascalCase; empty when none). Always available, even when info sync is disabled. |
| `POST` | `/api/repositories/:id/files` | 201 | 400, 404, 409 | Create a repository file. Body (camelCase): `{ fileName, label, content, directory?, description?, listInAgents?, executable? }`. Returns the created `RepositoryFile`. |
| `PUT` | `/api/repositories/:id/files/:fileId` | 200 | 400, 404, 409 | Replace a repository file's editable fields (same body as `POST`). |
| `DELETE` | `/api/repositories/:id/files/:fileId` | 204 | 404, 409 | Delete the file definition. |

**Enabled-only mutations:** `GET` always works; every mutation (`POST`/`PUT`/`DELETE`) first calls `assertSyncEnabled(id)` and maps the resulting `SyncPreconditionError` to `409` — nothing is written while info sync is disabled for the repository.

**Locking:** every mutation runs inside the same per-repository async lock (`runLocked`) that `RepositoryInfoSyncOrchestrator` uses for `saveSettings`/`refresh`/`applyImport`/`commitAndPush`, so a file CRUD call can never race a concurrent import or commit-and-push on the same repository.

**Artefact regeneration:** a successful mutation calls `workspaceArtifacts.regenerateForRepository(id)`, which syncs the managed clone's `.workspace/files/` tree and regenerates every workspace's `AGENTS.md`. Best-effort: a failure is logged as a `warning` (Source: `'workspace-index'`) and does not change the response. Unlike the project custom-files routes, there is no separate "remove copies" call on move/rename/delete — the sync's write-only-if-changed pass already deletes any regular file under `files/` that is no longer in the data.

**Validation (400):** same field rules as project custom files (see **Custom-file validation** below) via `validateRepositoryFileInput()`, including the file-count cap, enforced by `RepositoryFileManager`.

---

## Project Stores (`/api/stores`)

Project store lifecycle, review, repository aliases, materialize and store-wide regeneration (Milestone 2). Routes are thin adapters over `StoreOrchestrator` and `StoreMaterializeOrchestrator`; configuration persistence happens in the shared `StoreRegistry`, which holds the server's single resolved `configPath`. Error body is `{ error }`. Validation errors are 400, an unknown store 404, and any `Store*Error` (`ConflictError` family) 409 via `errorStatus()`.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/stores` | 200 | — | List all stores (built-in default store first) with status. |
| `POST` | `/api/stores/preview` | 200 | 400 | Preview a folder as a store without registering it. Body: `{ path }`. |
| `POST` | `/api/stores/create` | 201 | 400, 409 | Create and register a new folder store. Body: `{ path, id, name, description? }`. A duplicate `name` is accepted. |
| `POST` | `/api/stores/connect` | 201 | 400, 409 | Connect an existing folder store. Body: `{ path, trustAcknowledged }`. Trust-gated, see below. |
| `PUT` | `/api/stores/:id` | 200 | 400, 404, 409 | Edit a store. Body: any of `{ name?, description?, path?, trustAcknowledged? }` (at least one of name/description/path; empty `description` clears it; length/type validated, 400; `trustAcknowledged` must be a boolean, else 400). Re-pointing `path` to a different folder is trust-gated, see below and [data-flows.md 11b-bis. Store Re-point Trust Flow](data-flows.md#11b-bis-store-re-point-trust-flow-editstore). |
| `DELETE` | `/api/stores/:id` | 200 | 404, 409 | Disconnect a store (registration only; the folder is left untouched). Response carries the vanished project IDs and the left-untouched notice. |
| `GET` | `/api/stores/:id/aliases` | 200 | 404 | List repository aliases of the store. |
| `PUT` | `/api/stores/:id/aliases/:storeRepositoryId` | 200 | 400, 404 | Map a store repository ID to a local repository. Body: `{ localId }` (string, else 400). |
| `DELETE` | `/api/stores/:id/aliases/:storeRepositoryId` | 200 | 404 | Remove an alias. |
| `POST` | `/api/stores/:id/refresh` | 200 | 404, 409 | Re-read the store from disk and report changes. |
| `POST` | `/api/stores/:id/acknowledge` | 200 | 404, 409 | Acknowledge the store's current content as reviewed. |
| `GET` | `/api/stores/:id/materialize` | 200 | 404, 409 | Materialize preview: classify each store project's repository references against local repositories. |
| `POST` | `/api/stores/:id/materialize` | 200 | 400, 404, 409 | Apply materialize. Body: `{ resolutions? }`. The list is validated by `parseMaterializeResolutions`: an array whose every element is an object with string `storeRepositoryId`, `action` of `alias` or `create-as`, and string `localId`; otherwise 400 with the parser message (for example `resolutions[0].action must be one of: alias, create-as.`). Values are judged later by the orchestrator. |
| `POST` | `/api/stores/:id/regenerate` | 200 | 404, 409 | Regenerate workspace artefacts of every project in the store. |

**Trust gate:** the server has no authentication and binds to `127.0.0.1`, so `POST /api/stores/connect` enforces trust from request content. Without `trustAcknowledged: true` it answers 400 with `{ error, trustWarning, preview }` (`trustWarning` is `STORE_TRUST_WARNING`; `preview` is `null` when the folder cannot be previewed) and registers nothing. **Edit trust gate** (flow: [data-flows.md, 11b-bis. Store Re-point Trust Flow](data-flows.md#11b-bis-store-re-point-trust-flow-editstore)): `PUT /api/stores/:id` passes `trustAcknowledged` unchanged to `editStore` with no route pre-check. When the orchestrator throws `StoreTrustRequiredError` (a `path` that resolves to a different folder without `trustAcknowledged: true`), the route answers 400 with the same `{ error, trustWarning, preview }` shape as connect, where `preview` describes the new folder and is non-null; a `path` equal to the current one, or an edit of name/description only, needs no acknowledgement. Every other error keeps its `errorStatus` mapping. Success statuses: create and connect 201, everything else 200.

> Materialize preview/apply and regenerate answer 409 (`StoreUnavailableError`) for an unavailable store (folder removed, invalid marker) and 404 for an unknown one, so a client can tell "nothing to do" from "store missing". The default store still answers empty rows. Malformed `resolutions` elements answer 400. The store preview (`POST /api/stores/preview`, and the `preview` in a trust-gate 400) lists custom files with an `autoExecuting` flag marking paths that can run code when a folder is opened (advisory, never a gate). Like every state-changing API route, these answer 403 for a foreign `Host` or `Origin` and 415 without `Content-Type: application/json` (see the request guard at the top of this document).

## Projects

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/projects` | 200 | — | List all projects (index entries, each carrying `StoreId`). |
| `GET` | `/api/projects/:id` | 200 | 404 | Get full project data by ID. Response includes a `StoreId` field (owning store, from `getStoreIdOf()`; not part of `ProjectData`) and includes an optional `LastActivity?: string` field (ISO 8601) when the project has recorded git activity via the polling layer; absent on projects that have never been polled. |
| `POST` | `/api/projects` | 201 | 400 | Create a new project. Body: `{ name, repositoryIds, description?, id?, storeId? }`; `storeId` (non-empty string, else 400) selects the target store, default store otherwise. An orphaned workspace folder for the ID is rejected with 400 (also on rename). |
| `PUT` | `/api/projects/:id` | 200 | 400, 404 | Update project metadata. Body: `{ Name?, Description? }`. 400 when body is not a valid JSON object or contains no recognized updatable fields. Best-effort regenerates every workspace's artefact set (see **Artefact Reconciliation** above). |
| `PUT` | `/api/projects/:id/rename` | 200 | 400, 404 | Rename project (change ID). Body: `{ newId }`. Regenerates every workspace's `.code-workspace`/index-file artefact set under the new project ID and removes it under the old one (best-effort — see **Artefact reconciliation** below). |
| `PUT` | `/api/projects/:id/store` | 200 | 400, 404, 409 | Move the project to another store without regenerating artefacts, via `StoreOrchestrator.moveProject` (writes the `move-project` audit entry). Body: `{ storeId }` (non-empty string). Response: project data plus `StoreId`. |
| `DELETE` | `/api/projects/:id` | 204 | 404 | Delete project data record. Does not remove workspace folders or clone directories from disk. Best-effort removes each workspace's `.code-workspace`/index-file artefact set (see **Artefact reconciliation** below). |
| `POST` | `/api/projects/:id/repositories` | 200 | 400, 404 | Add repository to project. Body: `{ repositoryId }`. Best-effort regenerates every workspace's artefact set so the new repository appears in each generated index (see **Artefact reconciliation** below). |
| `DELETE` | `/api/projects/:id/repositories/:repoId` | 204 | 404, 500 | Unlink a repository from one project via `RepositoryOrchestrator.removeRepositoryFromProject()` (see **Repository unlink delegation** below) — deletes the repository's clone folder from every workspace under a two-layer path-traversal guard, updates the project's data record, and emits an `unlink-repository` audit entry, before best-effort regenerating every workspace's artefact set so the removed repository disappears from each generated index (see **Artefact reconciliation** below). 404 for an unknown project or a repository not listed on the project (checked before the orchestrator is called, no mutation in either case); 500 if the orchestrator's path guard rejects a clone path. |
| `GET` | `/api/projects/:id/custom-files` | 200 | 404 | List the project's custom files (array of `CustomFile`, PascalCase; empty when none). |
| `POST` | `/api/projects/:id/custom-files` | 201 | 400, 404 | Create a custom file. Body (camelCase): `{ label, fileName, content, directory?, description?, listInAgents? }`. Returns the created `CustomFile`. |
| `PUT` | `/api/projects/:id/custom-files/:fileId` | 200 | 400, 404 | Replace a custom file's editable fields (same body as `POST`). If `directory` or `fileName` changed, the old on-disk copies are removed from every workspace first. |
| `DELETE` | `/api/projects/:id/custom-files/:fileId` | 204 | 404 | Delete the definition and its copies in every workspace (empty directories are pruned). |
| `GET` | `/api/projects/:id/directives` | 200 | 404 | List the project-wide agent directives (array of stored directive records, PascalCase; empty when none). |
| `POST` | `/api/projects/:id/directives` | 201 | 400, 404 | Add a project-wide directive. Body (camelCase): `{ text }`. Returns the created directive. Best-effort `refreshProjectIndexes(projectId)`. |
| `PUT` | `/api/projects/:id/directives/:directiveId` | 200 | 400, 404 | Replace a directive's text. Body: `{ text }`. Returns the updated directive. Best-effort `refreshProjectIndexes(projectId)`. |
| `DELETE` | `/api/projects/:id/directives/:directiveId` | 204 | 400, 404 | Delete a directive. 404 for an unknown project or directive. Best-effort `refreshProjectIndexes(projectId)` after a successful delete only. |
| `PUT` | `/api/projects/:id/repositories/:repoId/role` | 200 | 400, 404 | Set or clear the repository's "Role / relations" text for this project. Body: `{ role }` (empty string clears). Response: `{ role }` (the stored text, empty when cleared). 404 for an unknown project or a repository not listed on it. Best-effort `refreshProjectIndexes(projectId)`. |

**Directives and roles (validation and regeneration):** directive routes call `ProjectManager` with project scope (`{ kind: 'project' }`); validation is the manager's (single paragraph, length and count limits, case-insensitive uniqueness, no generated-marker text — see `constraints.md`), so a violation is a 400, and a `NotFoundError` is a 404. A missing or non-string `text`/`role` field is a 400. Project-scope mutations refresh every workspace's index files via `refreshProjectIndexes()` (index-only; no `.code-workspace`, custom files or repository-info sync) because project directives and roles appear in every workspace's `AGENTS.md`/`README.md`. The refresh is best-effort: a failure is logged as a `warning` (Source: `'workspace-index'`) and never changes the response. `GET /api/projects/:id` returns `Directives` and `RepositoryRoles` as part of `ProjectData` (absent on legacy records).

**Custom-file validation (400):** `label` and `fileName` required; `fileName` has no path separators; `directory` is relative to the workspace root (no leading `/`, drive letter, `.`/`..`/empty segments, characters `< > : " | ? *`, Windows-reserved names); the path must not be `README.md`/`AGENTS.md`/`CLAUDE.md` at the root, must not sit in a repository folder, and must be unique (case-insensitive) among the project's custom files; content is UTF-8 text without NUL, max 256 KB. Every mutation then syncs all workspaces through the artefact choke-point (best-effort: a failure is logged as a `warning` and does not change the response).

### Repository Unlink Delegation (`DELETE /api/projects/:id/repositories/:repoId`)

Unlike the other lifecycle routes in this table, this route does not call `WorkspaceArtifactsOrchestrator` directly — it delegates the entire mutation to `RepositoryOrchestrator.removeRepositoryFromProject()` (see `api-surface.md`), which performs the clone-folder deletion, data-record update, and audit-entry emission itself, then calls `WorkspaceArtifactsOrchestrator.regenerateProject()` internally as its own best-effort step. The route only checks project existence and repository-project association before delegating (returning 404 without ever calling the orchestrator when either fails), and maps any other orchestrator throw (e.g. a path-guard rejection) to a generic 500. This closes the audit-trail/clone-deletion gap that previously existed on this path — see `data-flows.md`'s **Global Repository Deletion Cascade** for the shared `removeRepositoryFromProject()` behavior, which now also backs the global `DELETE /api/repositories/:id` cascade.

### Artefact Reconciliation (Lifecycle & Metadata-Edit Routes)

The project/workspace lifecycle routes above (rename/delete a project, link a repository, and the workspace rename/delete routes below), the three metadata-edit `PUT` routes (`PUT /api/repositories/:id`, `PUT /api/projects/:id`, `PUT /api/projects/:id/workspaces/:wid`), and `PUT /api/repositories/:id`'s repository-level fan-out each call the `WorkspaceArtifactsOrchestrator` choke-point (see `api-surface.md`) once their primary data-layer mutation succeeds, so the `.code-workspace` file and the three generated index files stay consistent with what the API just did — an edited description or note is reflected without a manual regenerate step. This call is **best-effort and never changes the route's response**: on failure it appends an `ErrorLogManager` entry with `Severity: 'warning'`, `Source: 'workspace-index'`, and the handler still returns its normal success status/body. None of these routes gain clone-folder deletion, on-disk folder renaming, or cloning — only `.code-workspace`/index-file reconciliation. (The repository-unlink route above is the one exception: it delegates to `RepositoryOrchestrator`, which does perform clone-folder deletion — see **Repository Unlink Delegation** above.) A stale or missing artefact left behind by a failed reconciliation call surfaces later as a `workspace-file-missing`/`workspace-index-missing` health issue (see **Health Issue Types** below), fixable via `POST .../regenerate-workspace-file`.

**Sibling Refresh:** the workspace create, rename and delete routes additionally call `WorkspaceArtifactsOrchestrator.refreshProjectIndexes(projectId)` once, after their artefact calls (even if those threw) and before responding, so the `## Workspaces` table in every sibling's `AGENTS.md` stays current. Like reconciliation it is best-effort and never changes the 201/200/204 response: a thrown error or a `failed` entry is appended to `ErrorLogManager` as a `warning` with `Source: 'workspace-index'` and `Operation: 'refresh-siblings'`. See `data-flows.md` §5.

---

## Workspaces

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/projects/:id/workspaces` | 200 | 404 | List workspaces in a project. Response includes `Initialized` boolean and `FolderPath` string. |
| `GET` | `/api/projects/:id/workspaces/:wid` | 200 | 404 | Get a single workspace. Response includes `Initialized` boolean and `FolderPath` string. |
| `POST` | `/api/projects/:id/workspaces` | 201 | 400, 404 | Create workspace. Body: `{ workspaceId, description? }`. After the record is created, best-effort refreshes the sibling workspaces' index files (see **Sibling Refresh** below). |
| `PUT` | `/api/projects/:id/workspaces/:wid` | 200 | 400, 404 | Update workspace description and/or notes. Body: `{ description?, notes? }` — at least one field required. 400 if neither field is present or body is not a valid JSON object. Response includes a `Notes` field on the returned `WorkspaceInfo`. Best-effort regenerates the workspace's artefact set (see **Artefact Reconciliation** above). |
| `PUT` | `/api/projects/:id/workspaces/:wid/rename` | 200 | 400, 404 | Rename workspace. Body: `{ newId }`. Regenerates the artefact set under the new workspace ID and removes it under the old one (best-effort — see **Artefact Reconciliation** above), then best-effort refreshes the other workspaces' index files so their sibling tables list the new ID and not the old (see **Sibling Refresh** below). |
| `DELETE` | `/api/projects/:id/workspaces/:wid` | 204 | 400, 404 | Delete workspace. 400 when attempting to delete the STABLE workspace (checked before any artefact reconciliation runs). 404 when the project or workspace is not found. Best-effort removes the workspace's `.code-workspace`/index-file artefact set (see **Artefact Reconciliation** above); does not remove clone directories. After a successful removal, best-effort refreshes the remaining workspaces' index files (see **Sibling Refresh** below); a 404 triggers no refresh. |
| `GET` | `/api/projects/:id/workspaces/:wid/directives` | 200 | 400, 404 | List the directives of this workspace only (array, PascalCase; empty when none). |
| `POST` | `/api/projects/:id/workspaces/:wid/directives` | 201 | 400, 404 | Add a workspace directive. Body: `{ text }`. Returns the created directive. Best-effort `regenerateWorkspace(projectId, wid)`. |
| `PUT` | `/api/projects/:id/workspaces/:wid/directives/:directiveId` | 200 | 400, 404 | Replace a workspace directive's text. Body: `{ text }`. Best-effort `regenerateWorkspace(projectId, wid)`. |
| `DELETE` | `/api/projects/:id/workspaces/:wid/directives/:directiveId` | 204 | 400, 404 | Delete a workspace directive. Best-effort `regenerateWorkspace(projectId, wid)` after a successful delete only. |
| `POST` | `/api/projects/:id/workspaces/:wid/setup` | 200 | 404, 500 | Initialize workspace on disk (clone repos, generate .code-workspace file). 404 when the project or workspace is not found. 500 on orchestrator failure. |
| `POST` | `/api/projects/:id/workspaces/:wid/regenerate-workspace-file` | 200 | 400, 404, 500 | Regenerate the workspace's full artefact set — the `.code-workspace` file and the three generated index files (`README.md`, `AGENTS.md`, `CLAUDE.md`) — from the current repository list, without cloning. Calls `WorkspaceArtifactsOrchestrator.regenerateWorkspace()` (see `api-surface.md`). Workspace folder must already exist on disk (400 if absent). Body: none. Response: `{ success: true }`. The path is unchanged from its original `.code-workspace`-only behaviour, to preserve the existing `api.js` client method and health `fixAction` contract. |
| `GET` | `/api/projects/:id/workspaces/:wid/health` | 200 | 404 | Fetch the health report for a workspace. Returns `{ healthy: boolean, issues: Array<{ type: string, severity: string, message: string, fixAction: string, repositoryId?: string }> }`. Uninitialized workspaces return `{ healthy: true, issues: [] }`. 404 if project or workspace ID is unknown. See **Health Issue Types** below. |

**Workspace directives:** the manager is called with workspace scope carrying the route's `:wid` (`{ kind: 'workspace', workspaceId }`), and an unknown workspace is a 404. Unlike project directives, a mutation regenerates only that workspace (`regenerateWorkspace()`), since the rules render only in its own `AGENTS.md`. Regeneration is best-effort (logged `warning`, Source `'workspace-index'`; never changes the response).

### Health Issue Types

The `GET .../health` endpoint returns an `issues` array where each element has:

| Field | Type | Description |
|---|---|---|
| `type` | `string` | Issue type identifier. |
| `severity` | `'error' \| 'warning'` | Severity level. |
| `message` | `string` | Human-readable description. |
| `fixAction` | `string` | Suggested fix action identifier (used by the GUI to render a fix button). |
| `repositoryId` | `string` *(optional)* | Present when the issue is scoped to a specific repository. |

Known issue types:

| `type` | `fixAction` | Description |
|---|---|---|
| `workspace-file-missing` | `regenerate-workspace-file` | The `.code-workspace` file for the workspace is absent on disk. |
| `repository-not-cloned` | `setup-workspace` | A repository directory has no `.git` entry (not yet cloned). Includes `repositoryId`. |
| `workspace-index-missing` | `regenerate-workspace-file` | One or more of the three generated index files (`README.md`, `AGENTS.md`, `CLAUDE.md`) is absent on disk. Reported only when the workspace folder exists; message lists the missing file names. |
| `workspace-index-unmanaged` | `none` | One or more generated index files exist but are hand-authored (no generated-marker fence found), so the tool will never overwrite them. No automated fix is offered — the GUI renders this as a message with no fix button. Message lists the unmanaged file names. |
| `credential-missing` | `configure-credential` | The most recent setup run for this workspace failed because no credential is configured for the repository's host. Includes `repositoryId`. The error is sourced from error log entries with `Source: 'credentials'` scoped to this workspace. |

---

### `PUT /api/projects/:id/workspaces/:wid` — Request Body

At least one field is required. Both fields may be sent together.

| Field | Type | Required | Description |
|---|---|---|---|
| `description` | `string` | No | Human-readable description for the workspace. |
| `notes` | `string` | No | Free-text notes for the workspace. |

**400 cases:**
- Body is not a valid JSON object.
- Body contains neither a `description` nor a `notes` field (or both values are non-string types).

**200 Response:** the full updated `WorkspaceInfo` object, including the `Notes` field (always present as a string; empty string `""` when no notes have been set).

---

## Launch

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `POST` | `/api/projects/:id/workspaces/:wid/launch/vscode` | 200 | 400, 404, 500 | Open the workspace's `.code-workspace` file in VS Code. 404 if the workspace is unknown. 400 with `"Workspace file does not exist. Run setup first."` if the file is missing from disk. 500 + error log entry (Source: `'app-launcher'`, Operation: `'launch-vscode'`) if the OS-level spawn fails. Response: `{ success: true }`. |
| `POST` | `/api/projects/:id/workspaces/:wid/launch/github-desktop/:rid` | 200 | 400, 404, 500 | Open a repository directory in GitHub Desktop. 404 if the workspace, project, or repository is unknown. 400 with `"Repository directory does not exist. Run setup first."` if the repo directory is missing from disk. 500 + error log entry (Source: `'app-launcher'`, Operation: `'launch-github-desktop'`) if the OS-level spawn fails. Response: `{ success: true }`. |
| `POST` | `/api/projects/:id/workspaces/:wid/launch/terminal` | 200 | 400, 404, 500 | Open the workspace's root folder in a native terminal window. 404 if the workspace or its parent project is unknown. 400 with `"Workspace directory does not exist. Run setup first."` if the workspace's on-disk root folder is missing. 500 + error log entry (Source: `'app-launcher'`, Operation: `'launch-terminal'`) if the OS-level spawn fails (e.g. the platform's terminal command is not installed). Response: `{ success: true }`. |

---

## Branches

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/projects/:id/workspaces/:wid/branches` | 200 | 404, 500 | Get all branches per repository + suggestion list. |
| `POST` | `/api/projects/:id/workspaces/:wid/branches/switch` | 200 | 400, 404, 500 | Switch branches. Body: `{ assignments: { [repoId]: branchName } }`. |

### `GET .../branches` Response Shape

```json
{
    "branches": {
        "repo-id": [
            { "name": "main", "isCurrent": true, "isRemote": false, "upstream": "origin/main" }
        ]
    },
    "suggestions": ["main", "develop", "feature/xyz"]
}
```

### `POST .../branches/switch` Response Shape

```json
{
    "results": {
        "repo-id": { "success": true, "conflict": false },
        "other-repo": { "success": false, "conflict": true, "error": "merge conflict..." }
    }
}
```

---

## Status

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/projects/:id/workspaces/:wid/status` | 200 | 404 | Get cached git status for all repos in workspace. |
| `POST` | `/api/projects/:id/workspaces/:wid/status/refresh` | 200 | 404, 500 | Force-refresh git status (fetch + poll). |

### `GET .../status` Response Shape

```json
{
    "repo-id": {
        "currentBranch": "main",
        "localCommits": 0,
        "unfetchedCommits": 2,
        "modifiedFiles": 3,
        "lastActivity": "2026-04-08T12:00:00Z",
        "hasConflicts": false
    }
}
```

---

## Error Log

Four endpoints for reading and managing the runtime error log. The log is backed by `{storageFolder}/error-log.json` and capped at `AppConfig.maxErrorLogEntries` entries (default: 500, FIFO eviction).

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/error-log` | 200 | — | List error log entries, newest first. Supports filtering and pagination via query params. |
| `GET` | `/api/error-log/sources` | 200 | — | Return sorted distinct `Source` values in the store. |
| `GET` | `/api/error-log/:id` | 200 | 400, 404 | Get a single entry by numeric ID. |
| `DELETE` | `/api/error-log` | 204 | — | Clear all entries. |

> **Route ordering note:** `/api/error-log/sources` is registered **before** `/api/error-log/:id` so the literal segment `"sources"` is not captured as an `:id` parameter.

### `GET /api/error-log` — Query Parameters

| Parameter | Type | Default | Description |
|---|---|---|---|
| `severity` | `"error" \| "warning" \| "audit" \| "info"` | — | Filter by severity. Any other value is silently treated as no filter. |
| `source` | `string` | — | Exact-match filter on the `Source` field. No length cap or allowlist — treat as internal-use only. |
| `limit` | `integer ≥ 0` | `100` | Maximum entries to return. `limit=0` returns an empty `entries` array but `total` is still populated. Negative values are passed directly to `Array.slice(0, limit)` — a negative `limit` of −N returns all entries except the last N (e.g. `limit=-1` on 50 entries returns 49). Treat negative values as unsupported; use `limit=0` for count-only queries. |
| `offset` | `integer ≥ 0` | `0` | Zero-based offset into the filtered result set. Negative values are treated as 0. |

> **Note on `limit=0`:** Passing `limit=0` returns `{ entries: [], total: N }`. This is intentional — it is useful for polling the current count without fetching entries. It does **not** mean "return all entries"; omit the parameter entirely to get the default 100.

### `GET /api/error-log` Response Shape

```json
{
    "entries": [
        {
            "Id": 42,
            "Timestamp": "2026-04-11T09:00:00.000Z",
            "Severity": "error",
            "Source": "clone",
            "Operation": "cloneRepository",
            "Context": { "RepositoryId": "my-repo" },
            "Message": "git clone failed",
            "Details": "fatal: repository not found"
        }
    ],
    "total": 1
}
```

`total` is the post-filter, pre-pagination count (i.e. how many entries match the filters before `limit`/`offset` are applied).

### `GET /api/error-log/:id` — ID Validation

The `:id` segment must be a **positive integer** (digits only). The following return `400`:

| Input | Reason |
|---|---|
| `abc` | Non-numeric |
| `12abc` | Mixed alphanumeric |
| `1.5` | Float |
| `0` | ID 0 is invalid; IDs start at 1 |

### `DELETE /api/error-log` — Security Note

> ⚠️ **No authentication or authorisation guard.** Any caller that can reach the HTTP server can permanently clear all diagnostic data.
>
> This is acceptable because the server is scoped to `localhost` only. **Do not expose this server beyond localhost without adding an authentication layer** (e.g. a reverse-proxy ACL or an API-key header guard) in front of the DELETE endpoint.

---

## Credentials (`/api/config/credentials`)

Manage named git credential entries stored in the `gitCredentials` array within `config.json`. Each entry has a unique `id`, a human-readable `label`, a `host`, and a `token`. Changes take effect immediately (no server restart required) and are persisted to disk.

**Token masking:** tokens are never returned in full. The response always shows `****` followed by the last 4 characters (e.g. `****abc1`). Tokens shorter than 4 characters are fully masked as `****`.

**Audit logging:** when the server is started with an `ErrorLogManager` (always the case in production), every credential mutation is recorded as an `audit`-severity audit log entry with `Source: 'credential-audit'`. The entry includes the credential `id`, `label`, and `host`, but never the token. See [Audit log entries for credential mutations](#audit-log-entries-for-credential-mutations) below.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/config/credentials` | 200 | — | List all configured credentials with masked tokens. |
| `PUT` | `/api/config/credentials` | 200 | 400 | Add or update a single credential entry. Body: `{ id?, label, host?, token? }`. |
| `DELETE` | `/api/config/credentials/:id` | 200 | 404 | Remove a single entry by its `id`. |

### `PUT /api/config/credentials` — Request Body

| Field | Type | Required | Description |
|---|---|---|
| `id` | `string` | No | Unique identifier for the entry. When omitted, an ID is auto-generated from `label` as a kebab-case string (e.g. `"My Token"` → `"my-token"`). When the generated ID is already in use, a numeric suffix is appended (`-2`, `-3`, …). When provided and it matches an existing entry, that entry is **updated in-place** (upsert) — on this update path `host` and `token` are optional and default to the existing stored values. When provided and no existing entry matches, a new entry is created with that ID (create-with-explicit-id path — `host` and `token` are required). |
| `label` | `string` | **Yes** | Human-readable display name (e.g. `"GitHub personal account"`). Must be a non-empty string. |
| `host` | `string` | **Yes (create)** / No (update) | Hostname this credential applies to (e.g. `"github.com"`). Must be a non-empty string. Must not contain `/`, `\`, null bytes, or whitespace — these characters are rejected with HTTP 400. Omitting `host` on the update path retains the existing value. See [constraints § Hostname Format](constraints.md#hostname-format-host-field). |
| `token` | `string` | **Yes (create)** / No (update) | Personal Access Token or other credential string. Must be a non-empty string. Omitting `token` on the update path retains the existing value. |

**400 cases:** missing or invalid `label`; missing `host` or `token` on the create path; `host` contains `/`, `\`, null bytes, or whitespace; `id` present but empty or not a string.

### `GET /api/config/credentials` Response

Returns a `GitCredentialEntry[]` array with tokens masked. An empty array `[]` is returned when no credentials are configured.

```json
[
    { "id": "github-personal", "label": "GitHub personal account", "host": "github.com", "token": "****abc1" },
    { "id": "gitlab-work",     "label": "GitLab work account",     "host": "gitlab.com", "token": "****xyz9" }
]
```

### `PUT /api/config/credentials` Request / Response

**Request body (create — no `id`, auto-generates ID from label; `host` and `token` required):**
```json
{ "label": "GitHub personal account", "host": "github.com", "token": "ghp_fulltoken" }
```

**Request body (upsert — explicit `id` updates the matching entry in-place; `host` and `token` optional):**
```json
{ "id": "github-personal", "label": "GitHub personal account", "host": "github.com", "token": "ghp_newtoken" }
```

**Request body (label-only update — retain existing host and token):**
```json
{ "id": "github-personal", "label": "My Renamed Token" }
```

**Response** (full masked array after update):
```json
[
    { "id": "github-personal", "label": "GitHub personal account", "host": "github.com", "token": "****oken" }
]
```

### `DELETE /api/config/credentials/:id` Response

**Response** (full masked array after deletion — empty array `[]` when the last entry is removed):
```json
[]
```

**404** is returned when no entry with the given `id` exists.

### Audit log entries for credential mutations

When `ErrorLogManager` is present (always in production), each mutation emits an audit entry with the following shape:

| Field | Value |
|---|---|
| `Severity` | `"audit"` |
| `Source` | `"credential-audit"` |
| `Operation` | `"create-credential"`, `"update-credential"`, or `"delete-credential"` |
| `Context` | `{}` (empty — credential mutations are not scoped to a project or workspace) |
| `Message` | Human-readable summary including `id`, `label`, and `host` — **never the token** |

> **Filtering in the error log GUI:** audit entries use `Severity: 'audit'`. To isolate audit events, filter by `Source: 'credential-audit'` via `GET /api/error-log?source=credential-audit`, or filter by `?severity=audit` to retrieve all audit-severity entries across all sources.

---

## Polling (`/api/config/polling`)

Read and update the git polling interval at runtime, without a server restart. Changes take effect immediately (the polling manager is restarted with the new interval) and are persisted to `config.json`.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/config/polling` | 200 | — | Return the current polling interval. |
| `PUT` | `/api/config/polling` | 200 | 400 | Update the polling interval. Body: `{ seconds }`. |

### Validation (PUT)

- `seconds`: must be a finite integer **≥ 10**. Fractional values, strings, `null`, `Infinity`, and `NaN` all return `400`.

### `GET /api/config/polling` Response

```json
{ "gitPollingIntervalSeconds": 30 }
```

### `PUT /api/config/polling` Request / Response

**Request body:**
```json
{ "seconds": 60 }
```

**Response** (updated value):
```json
{ "gitPollingIntervalSeconds": 60 }
```

> **Upper bound:** `seconds` must also be ≤ 86,400 (24 hours = `MAX_POLLING_INTERVAL_SECONDS`). Values above this limit are rejected with HTTP 400.

---

## Webserver URL (`/api/config/webserver-url`)

Read and update the base URL of the local webserver that serves workspace repositories. When set, the workspace-detail view shows a "Browse" button for each repository row, opening `{webserverUrl}/{projectId}/{workspaceId}/{repoId}/` in a new browser tab. Changes are persisted to `config.json` and take effect immediately.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/config/webserver-url` | 200 | — | Return the current webserver URL (or `null` when not configured). |
| `PUT` | `/api/config/webserver-url` | 200 | 400 | Update the webserver URL. Body: `{ url }`. Empty string clears the setting. |

### Validation (PUT)

- `url`: must be a string. Non-string values return `400`.
- Dangerous schemes (`javascript:`, `data:`, `vbscript:`) are rejected with `400` (defence-in-depth — `window.open('javascript:...')` can execute code in some browsers).
- An empty string (or whitespace-only string) clears the setting (`webserverUrl` is removed from `config.json`; the Browse button is hidden).
- Trailing slashes are stripped before persisting to prevent double-slash in constructed URLs.

### `GET /api/config/webserver-url` Response

```json
{ "webserverUrl": "http://localhost:8080" }
```

Returns `null` when not configured:
```json
{ "webserverUrl": null }
```

### `PUT /api/config/webserver-url` Request / Response

**Request body (set):**
```json
{ "url": "http://localhost:8080" }
```

**Response:**
```json
{ "webserverUrl": "http://localhost:8080" }
```

**Request body (clear):**
```json
{ "url": "" }
```

**Response:**
```json
{ "webserverUrl": null }
```

---

## Notes Display (`/api/config/notes-display`)

Read and update the notes view display settings at runtime, without a server restart. Changes take effect immediately (in-memory `appConfig` is mutated) and are persisted to `config.json` via `saveConfigField()`.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/config/notes-display` | 200 | — | Return the current notes display settings. |
| `PUT` | `/api/config/notes-display` | 200 | 400 | Update notes display settings. Body: `{ notesCardHeight?, notesColumns? }` — all fields optional (partial update). |

### Validation (PUT)

All fields are optional. Omitting a field leaves the current value unchanged.

| Field | Type | Range | Description |
|---|---|---|---|
| `notesCardHeight` | integer | `[120, 800]` | Height of each note card in pixels. |
| `notesColumns` | integer | `[1, 6]` | Number of columns in the notes view grid. |

**400 cases (per field, when provided):**
- Value is not a number → `'Field "notesCardHeight" must be a number.'`
- Value is not a finite integer (e.g. float, `NaN`, `Infinity`) → `'Field "notesCardHeight" must be a finite integer.'`
- Value below minimum → `'Field "notesCardHeight" must be at least 120. Received: N.'`
- Value above maximum → `'Field "notesCardHeight" must be at most 800. Received: N.'`
- Body is not a valid JSON object → `'Request body must be a JSON object.'`

Same error patterns apply to `notesColumns` (range `[1, 6]`).

### `GET /api/config/notes-display` Response

```json
{ "notesCardHeight": 220, "notesColumns": 2 }
```

### `PUT /api/config/notes-display` Request / Response

**Full update:**
```json
{ "notesCardHeight": 300, "notesColumns": 3 }
```

**Partial update (height only):**
```json
{ "notesCardHeight": 400 }
```

**Response** (always returns the full current settings after applying changes):
```json
{ "notesCardHeight": 400, "notesColumns": 2 }
```

> **Partial update semantics:** Fields absent from the request body are left unchanged. An empty body `{}` is valid — it returns the current settings with no modifications.

---

## Notes

Aggregate endpoint that returns the `Notes` field for every workspace across all projects in a single request. Intended for use by the GUI to display workspace notes without fetching individual workspace records.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/notes` | 200 | 500 | Return all workspace notes grouped by project. |

**Behaviour:**
- All projects and all their workspaces are always included unconditionally — there is no filtering by project or workspace.
- Workspaces with no notes stored have `Notes: ""` in the response.
- Returns `{ Projects: [] }` when no projects exist.
- Returns `500` if reading from storage fails (file I/O error, JSON parse failure, etc.).

### `GET /api/notes` Response Shape

```json
{
    "Projects": [
        {
            "ProjectId": "my-project",
            "ProjectName": "My Project",
            "Workspaces": [
                { "WorkspaceId": "STABLE", "Notes": "" },
                { "WorkspaceId": "DEV",    "Notes": "some notes" }
            ]
        }
    ]
}
```

---

## Version (`/api/version`)

Returns the running application version strings.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/version` | 200 | — | Return the application and GUI version strings. |

### `GET /api/version` Response Shape

```json
{
    "appVersion": "1.0.0",
    "guiVersion": "1.0.0"
}
```

Both fields are read from `package.json` at server startup. `guiVersion` is read from `gui/package.json`.

```
###  Path: `/docs/agents/project-manifest/tech-stack.md`

```md
# Tech Stack & Patterns

## Runtime & Language

| Item | Value |
|---|---|
| Runtime | Node.js >= 18 |
| Language | TypeScript 5.4+ (strict mode) |
| Target | ES2022 |
| Module system | Node16 (emits CommonJS; `.js` extensions in relative imports) |
| Module resolution | Node16 |

## Dependencies

### Production

| Package | Version | Purpose |
|---|---|---|
| `picocolors` | ^1.x | Terminal color output for the CLI menu and setup wizard. Zero transitive dependencies. |

> Runtime dependencies are permitted when vetted for size, security, and zero transitive dependencies.

### Dev Dependencies

| Package | Purpose |
|---|---|
| `typescript` ^5.4.0 | TypeScript compiler |
| `@types/node` ^25.5.1 | Node.js type definitions |
| `@picocss/pico` ^2.1.1 | Classless CSS framework — base styling layer for the GUI |
| `jsdom` ^29.0.2 | DOM simulation for GUI component tests |

## External Tools

| Tool | Min Version | Purpose |
|---|---|---|
| Git | >= 2.28 | All repository operations — spawned via `child_process.spawn()` with `shell: false` |
| npm | >= 9 | Package management |

> **Repository info sync's managed main folder** uses partial clone (`--filter=blob:none`) and cone-mode sparse checkout (`sparse-checkout set --cone`) — both need git >= 2.25, already covered by the >= 2.28 minimum above. No new runtime npm dependency was added for this feature (`node:crypto`, used for the info-file hash, is built in).

## GUI Browser Requirements

The web GUI uses `color-mix()` (CSS Color Level 5) in `gui/public/css/styles.css` for focus-state background blending. The following minimum browser versions are required:

| Browser | Minimum version |
|---|---|
| Chromium / Chrome / Edge | 111 |
| Firefox | 113 |
| Safari | 16.2 |

> The tool targets single-developer local use; no legacy browser support is intended.

## Architectural Patterns

### Layered Architecture

The backend follows a strict layered architecture, bottom to top:

1. **Storage** (`src/storage/`) — JSON file I/O primitives.
2. **Models** (`src/models/`) — Stateless CRUD managers (Repository, Project, Workspace). Each re-reads from disk on every call. Project store backends live in `src/models/store/` (store registry, default and folder backends, marker/project-file parser, local state).
3. **Error Log** (`src/error-log/`) — Stateless, bounded error log manager (`ErrorLogManager`). Persists runtime faults and warnings to `error-log.json` with FIFO eviction at 500 entries.
4. **Git** (`src/git/`) — Stateless functions wrapping Git CLI subprocess calls.
5. **Orchestration** (`src/orchestration/`) — Composes models + git for high-level multi-step operations (clone, branch switch, workspace creation).
6. **Server** (`src/server/`) — HTTP server with a custom `Router`, REST API route handlers, static file serving, and a `PollingManager` for periodic git status polling.
7. **CLI** (`src/index.ts`, `src/cli/`) — Interactive menu plus non-interactive command groups (`custom-files`, `help`). The `custom-files`, `directives`, `repo-files`, `repo-roles`, `regenerate` and `storage` groups all run through one module-private `runCommandGroup({ help, createDeps, run, emptyArgsShowsHelp })` helper in `src/index.ts`, which owns the help-flag, empty-args, config-failure (two stderr lines, exit 1) and `process.exitCode` handling (never `process.exit()`); `regenerate` sets `emptyArgsShowsHelp` off because empty args mean "regenerate everything".

### Stateless Managers

All managers (`RepositoryManager`, `ProjectManager`, `WorkspaceManager`, `ErrorLogManager`) are **stateless** — they re-read their backing JSON files from disk on every public method call. This ensures concurrent writes from other processes are always reflected.

### Dependency Injection

Orchestrators and managers receive their dependencies via constructor injection. No service locator or DI container is used.

### GUI — Vanilla SPA

The frontend is a **vanilla JavaScript SPA** (no framework) using:
- Hash-based routing (`#/path`)
- ES modules loaded natively by the browser
- A custom `Router` class with parameter extraction
- Dependency injection of the router into views via `setRouter()` to avoid circular imports

## Build & Scripts

| Script | Command | Description |
|---|---|---|
| `build` | `tsc` | One-shot TypeScript compilation to `dist/` |
| `dev` | `tsc --watch` | Watch mode — recompile on save |
| `start` | `node dist/index.js` | Run compiled CLI |
| `test` | `tsc && node --test dist/tests/*.test.js dist/server/__tests__/*.test.js dist/server/__tests__/**/*.test.js` | Compile then run all tests with Node.js built-in test runner |
| `test:gui` | `node --test 'gui/public/js/**/*.test.mjs'` | Run all GUI frontend unit tests (auto-discovers all `.test.mjs` files under `gui/public/js/`) |
| `copy-vendor` | `mkdir -p gui/public/css/vendor && cp ...pico.classless.min.css gui/public/css/vendor/` | Copy Pico CSS from node_modules to gui vendor directory |
| `postinstall` | `npm run copy-vendor` | Auto-runs `copy-vendor` after `npm install` |

## Test Framework

Node.js built-in test runner (`node --test`). No external test framework.

## CLI Distribution

### Binary

The `paralizer` binary is declared in `package.json` `"bin"` and can be installed globally via `npm link` or `npm install -g`.

### Launcher Scripts

Two convenience launcher scripts are provided for running the CLI menu without `npm link`:

| File | Platform | Invocation |
|---|---|---|
| `menu.sh` | Unix / macOS | `./menu.sh [command] [options]` |
| `menu.cmd` | Windows | `menu.cmd [command] [options]` |

Both scripts `cd` to their own directory before invoking `node dist/index.js menu "$@"` / `node dist\index.js menu %*`, ensuring the tool resolves paths correctly regardless of the caller's working directory.

> **Note:** `menu.sh` uses `dirname "$0"` (not `realpath`) — if the script is symlinked, the `cd` will target the symlink's location, not the real file's location.

### npm Package Distribution

`package.json` is configured for `npm publish` with the following fields:

| Field | Value | Purpose |
|---|---|---|
| `main` | `dist/index.js` | Entry point for `require('repo-parallelizer')` |
| `files` | Curated per-subdirectory list: `dist/cli/`, `dist/config/`, `dist/git/`, `dist/models/`, `dist/orchestration/`, `dist/server/*.js[.map]`, `dist/server/routes/`, `dist/storage/`, `dist/utils/`, `dist/errors.js[.map]`, `dist/index.js[.map]`, `gui/public/`, `config.dist.json`, `menu.sh`, `menu.cmd` | Controls what's included in the published tarball. Compiled test artefacts (`dist/tests/`, `dist/server/__tests__/`) are excluded by this curated list and by `.npmignore`. |
| `keywords` | `git`, `repository`, `workspace`, `vscode`, `parallel`, `clone`, `branch`, `cli` | npm search discoverability |
| `repository` | `{ type: "git", url: "..." }` | Source repository link on npmjs.com |

`package.json`, `README.md`, and `LICENSE` are always included by npm automatically regardless of the `files` field.

> **Pre-publish checklist:**
> 1. Replace the placeholder `repository.url` with the actual repository URL.
> 2. Add `menu.sh text eol=lf` to `.gitattributes` to prevent CRLF conversion on Windows checkouts.

```
---
**File Statistics**
- **Size**: 538.85 KB
- **Lines**: 5324
File: `project-manifest.md`
