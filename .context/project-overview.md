# Project - Overview
```
// Structure of documents
└── README.md
└── docs/
    ├── agents/
    │   └── implementation-history/
    │       ├── README.md
    │   └── project-manifest/
    │       └── README.md
└── gui/
    ├── README.md
└── src/
    └── config/
        ├── README.md
    └── error-log/
        ├── README.md
    └── git/
        ├── README.md
    └── models/
        ├── README.md
    └── orchestration/
        ├── README.md
    └── server/
        ├── README.md
    └── storage/
        ├── README.md
    └── tests/
        ├── README.md
    └── utils/
        └── README.md

```
###  Path: `README.md`

```md
# Repository Parallelizer

Manage multiple related git repositories as a single project, with parallel workspaces and a web-based GUI.

## What Is This?

When a project spans several git repositories, keeping them in sync is tedious: cloning each one, switching branches across all of them, remembering which repos belong together. **Repository Parallelizer** treats a group of repos as one project and lets you create isolated **workspaces**, each with its own branch configuration, cloned copies, and a ready-to-open VS Code `.code-workspace` file.

Set up a project once, then spin up parallel workspaces for the main branch, a feature, or a hotfix without stepping on your own toes.

## Features

- **Group repositories into projects** — register repositories once, then combine them into projects.
- **Parallel workspaces** — create multiple independent workspaces per project, each with its own branch assignments and cloned copies.
- **Coordinated branch switching** — switch branches across the repos in a workspace in one operation, with conflict detection.
- **Open in VS Code** — generated `.code-workspace` files let you open a workspace right away.
- **Workspace index files** — each workspace gets a generated `README.md`, `AGENTS.md`, and `CLAUDE.md` listing its repositories, directives, and an optional role per repository; content you add by hand outside the generated block is preserved.
- **Project custom files** — define scripts, notes, or config once on a project and have them written into its workspaces.
- **Git status overview** — see current branches, uncommitted changes, and unfetched commits in the GUI.
- **Workspace health checks** — detect and fix drift such as missing repos, stale workspace files, and credential errors.
- **Share repository info through git** — opt in per repository to sync its name, description, and custom files.
- **Private repository support** — per-host credential management for cloning private repositories.
- **Agent directives and repository roles** — define durable rules and per-repository roles once, and have them rendered into the generated workspace files.
- **Project stores** — keep project definitions in the built-in store or in shared folder stores (for example a git checkout).
- **Web GUI and command line** — manage everything in the browser, or use the interactive terminal menu.

## Project stores

A **project store** holds project definitions: name, description, repositories, directives, repository roles and custom files. The built-in **default store** lives in Paralizer's own storage and always exists. You can add **folder stores**: ordinary folders (often a git checkout) whose project definitions others can share.

- **Create or connect** a folder store in **Settings > Storage**, or with `paralizer storage create` / `paralizer storage connect`.
- **Trust:** connecting a store that others wrote is trust-gated. Its content ends up in generated workspace files read by agents, so review the preview and acknowledge it before connecting; a changed store asks for a new review. Re-pointing a store to a different folder (`paralizer storage edit --path`) needs the same trust acknowledgement (`--trust`), and the preview flags custom files that auto-run (`[AUTO-RUN CONFIG]`).
- **Materialize and aliases:** repositories in a store are referenced by URL. Materialize registers the store's repositories locally; an alias maps a store repository to one you already have registered under another ID.
- **Move** a project between stores from its **Storage** section, or with `paralizer storage move`.
- **Disconnect and reconnect** a store at any time. Disconnecting only unregisters the folder; its content is never deleted, and project IDs stay unique across all connected stores.
- **No built-in sync:** Paralizer does not sync stores. Keep a store folder under git, in a sync tool of your choice, or local only.
- **Notes stay local:** workspace and repository notes are machine-local and never written into a store.

```bash
paralizer storage list
paralizer storage connect ../team-store
paralizer repo-roles set my-project my-repo --text "Backend API"
```

## Requirements

- **Node.js** >= 18
- **npm** >= 9
- **git** >= 2.28

## Quick Start

```bash
git clone https://github.com/Mistralys/repo-parallelizer.git
cd repo-parallelizer
npm install
npm run build
npm link
paralizer setup
paralizer serve
```

The setup wizard creates a `config.json` with your projects folder and storage location. Once the server is running, open `http://localhost:4200` in your browser (the default port).

## Learn More

| Resource | Description |
|----------|-------------|
| [CLI Reference](docs/cli-reference.md) | All `paralizer` commands and options |
| [Worktrees Comparison](docs/worktrees-comparison.md) | When to use this tool instead of Git worktrees |
| [Start with Windows](docs/start-with-windows.md) | Launch the GUI server at Windows login |
| [Contributing](CONTRIBUTING.md) | Development setup, build commands, and test instructions |
| [Changelog](CHANGELOG.md) | Release history |
| [Project Manifest](docs/agents/project-manifest/README.md) | Architecture, REST API, and technical reference |

## License

[ISC](LICENSE)

```
###  Path: `/docs/agents/implementation-history/README.md`

```md
# Implementation Archive

This folder contains an archive of implementation plans for the project.

**DEPRECATION WARNING:** These are historical documents, and very likely
do not reflect the current state of the application.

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
###  Path: `/gui/README.md`

```md
# GUI Frontend

Vanilla JavaScript single-page application for managing repositories, projects, and workspaces. No build step, no framework — served directly by the built-in HTTP server.

## Key Concepts

- **Hash-based routing**: Navigation uses URL hash fragments (`#/path`). The router extracts parameters and dispatches to view functions.
- **ES modules**: All JavaScript files use native ES module imports.
- **Dependency injection**: The router is injected into views via `setRouter()` to avoid circular imports.
- **API client**: The `api.js` module provides a namespaced client (`repositories`, `projects`, `workspaces`, `branches`, `status`) matching the REST API, including `api.repositories.infoSync.*` for the opt-in `.workspace/info.json` repository sync and `api.repositories.files.*` (Milestone 2) for repository-scoped custom files, alongside `api.projects.customFiles.*` for the project-scoped equivalent.
- **Shared file editor/table component**: `components/file-definition-editor.js` (Milestone 2) factors the project Custom Files tab's table/form markup, Tab-key handling, and dirty-change tracking out into `buildFileDefinitionTable()`/`buildFileDefinitionEditor()`, reused by both `views/project-custom-files.js` and `views/repository-files-section.js` so the two near-identical file-management UIs (project-scoped vs. repository-scoped) do not diverge.
- **Settings tab shell**: `views/settings.js` wraps the existing sections in a General tab and lazily builds the Storage tab from `views/settings-storage.js` (project stores, aliases, and the `components/store-*.js` dialogs); `#/settings/:tab` deep-links to a tab. See `docs/agents/project-manifest/gui-frontend.md`.
- **Store dialogs**: `store-materialize-dialog.js` blocks Apply while any local ID is not kebab-case (inline error); 409 responses for an unavailable store surface as error messages in the dialog and through `runAction`; the connect preview shows an `auto-runs` badge on files that execute automatically (styled as a warning); the store form dialog and repository modal also check kebab-case IDs client-side before submitting.
- **Project store integration**: `views/project-storage-section.js` is a thin Storage section on the project page (current store, move select, link to `#/settings/storage`); `views/dashboard.js` adds a create-form store select and a store badge when folder stores exist. See `docs/agents/project-manifest/gui-frontend.md`.
- **Static stylesheet test**: `public/js/__tests__/styles.info-sync.test.mjs` reads `public/css/styles.css` as plain text and asserts a handful of string-level accessibility/responsive rules for the info-sync CSS — the first GUI test to inspect the stylesheet rather than rendered DOM, since the jsdom test runner has no CSS engine. See `docs/agents/project-manifest/constraints.md`/`gui-frontend.md` for the pattern.
- **Shared partial-clone fallback notice**: `views/repository-info-sync-section.js`'s module-private `notifyFilterFallback(result, transfer)` shows the "a full {clone|fetch} was used" info toast whenever an action's response carries `filterFallback: true`, called after Save (on enable), Refresh, recreate-main-folder, and Commit & Push — one shared helper instead of each call site re-implementing the same text and condition.

## Folder Structure

| Directory/File | Responsibility |
|---|---|
| `public/index.html` | HTML shell with `#app` container |
| `public/css/styles.css` | Full stylesheet with CSS custom properties |
| `public/js/app.js` | Application bootstrap and route registration |
| `public/js/router.js` | Hash-based SPA router with parameter extraction |
| `public/js/api.js` | REST API client with namespaced methods |
| `public/js/views/` | Page-level view functions (dashboard, project detail, etc.) |
| `public/js/components/` | Reusable UI components (dialogs, toasts, badges) |
| `public/js/utils/` | Utility functions (JSON key normalisation) |
| `public/js/views/settings-storage.js` | Settings Storage tab: project stores, alias panel (add form keeps typed values until a successful add), Materialize and Regenerate buttons (run through `runAction` busy state) |
| `public/js/views/project-storage-section.js` | Storage section on the project page (current store, move select) |
| `public/js/components/store-connect-dialog.js` | Connect dialog and `renderStorePreview()`; flags auto-executing custom files with an `auto-runs` badge |
| `public/js/components/store-form-dialog.js` | Create/edit store dialog |
| `public/js/components/store-materialize-dialog.js` | Materialize dialog; validates local IDs against `KEBAB_CASE_PATTERN` before Apply |
| `public/js/components/store-trust-warning.js` | Shared store trust warning text |

## Integration Points

- **Dependencies**: Server REST API (all data access via HTTP).
- **Served by**: `src/server/staticServer.ts`.

```
###  Path: `/src/config/README.md`

```md
# Configuration Module

Loads and validates the application configuration from a `config.json` file on disk.

## Key Concepts

- **AppConfig**: The central configuration interface that all other modules depend on. Contains paths for project storage, clone depth, server port, polling interval, and optional git credentials.
- **Config file**: A `config.json` file at the tool root, created from `config.dist.json`. Not committed to version control. On POSIX systems, `saveConfigField()` automatically applies `chmod 600` to `config.json` after every write to restrict read/write access to the file owner. On Windows no equivalent permission restriction is applied — ensure the file is stored in a location not accessible to other users.
- **Defaults**: Missing optional fields are filled with sensible defaults (clone depth: 50, server port: 4200, polling interval: 30s).
- **gitCredentials**: Optional `GitCredentialEntry[]` array. Each entry carries `id` (unique kebab-case identifier), `label` (display name), `host` (hostname), and `token` (PAT or password). Absent, `null`, or the legacy empty object `{}` → treated as no credentials (public-repo-only mode). An explicit empty array `[]` → credentials explicitly set to empty (same runtime effect, but the field is considered *present*). Validated on load — see [Parsing and migration](#parsing-and-migration).
- **stores**: Optional `StoreRegistrationConfig[]` (machine-local registrations of folder project stores). Each entry carries `id` (kebab-case, unique, `default` is reserved for the built-in store), `path` (non-empty; must be unique after `path.resolve()`), optional `description` (trimmed, max `MAX_STORE_DESCRIPTION_LENGTH` = 500, empty means absent, validated by the shared `normalizeDescription()` in `src/utils/description.ts`) (a legacy `git` key is ignored on load and dropped on the next write). Duplicate descriptions/names are allowed. Absent or `null` → `undefined`. Validated on load by the exported `parseStores()`; failures throw `Configuration error: ...`. Write via `saveConfigField('stores', ...)`.
- **saveConfigField caller guard**: `saveConfigField(field, value)` does not validate the `field` parameter. Any HTTP route handler or external caller that passes user-supplied input for `field` **must** guard it against an explicit allowlist before calling the function.
- **_defaultsCoverageGuard**: A compile-time completeness guard defined immediately after the `DEFAULTS` constant (lines 37–42). It constructs a full `AppConfig` value from `DEFAULTS` plus the two required fields. The `satisfies AppConfig` clause causes TypeScript to emit a type error at that exact line if a new required-or-defaulted `AppConfig` field is added without a corresponding entry in `DEFAULTS`. This catches silent runtime omissions at compile time — do not remove it.

## Parsing and migration

`parseGitCredentials()` is the internal parser for the `gitCredentials` config field. It handles three distinct cases:

| Input | Result |
|---|---|
| `undefined` / `null` / absent | `undefined` — no credentials configured |
| Legacy object `{}` (empty) | `undefined` — treated identically to absent |
| Legacy object `{ "github.com": "token" }` | Auto-migrated to `GitCredentialEntry[]` — hostname becomes `label` and `host`; `id` is derived from the hostname in kebab-case |
| Array `[]` (empty) | `[]` — credentials explicitly set to an empty list |
| Array `[{ id, label, host, token }]` | Validated and returned as-is |

**The `{}` vs `[]` distinction:** An absent field and the legacy empty object both produce `undefined`. An explicit empty array `[]` produces `[]`. Consumers that check `config.gitCredentials !== undefined` will see different results: the empty-array case passes the check while the absent/`{}`  case does not. This asymmetry is intentional — `{}` represents the old "no credentials" state from before the array format was introduced, while `[]` explicitly declares that credentials are managed but currently empty.

**Collision handling:** When two legacy hostnames produce the same kebab-case ID (e.g. `github.com` and `github-com` both → `github-com`), a numeric suffix is appended to disambiguate: `github-com`, `github-com-2`, `github-com-3`, …

**Migration is idempotent:** Re-parsing an already-migrated `GitCredentialEntry[]` returns the same array unchanged.

**Validation errors in legacy format entries** report a 1-based positional index rather than the hostname — for example: `Configuration error: gitCredentials entry #1 (legacy format) must have a string value, got number.` This avoids exposing infrastructure hostnames in error messages or logs.

## Integration Points

- **Consumed by**: Models (RepositoryManager, ProjectManager), Orchestrators, Server — all receive `AppConfig` via constructor injection.
- **Load point**: Called once at startup from the CLI entry point (`src/index.ts`) or server bootstrap.

```
###  Path: `/src/error-log/README.md`

```md
# Error Log Module

Persistent, bounded error log for recording runtime faults and warnings to a JSON file on disk.

## Key Concepts

- **Stateless manager**: `ErrorLogManager` re-reads `error-log.json` from disk on every public method call — no in-memory cache. Concurrent writes from other processes are always reflected.
- **FIFO eviction**: The store is capped at `AppConfig.maxErrorLogEntries` (default: `DEFAULT_MAX_ERROR_LOG_ENTRIES` = 500). When the limit is exceeded, the oldest entries (at the front of the array) are removed so the file stays within bounds.
- **Auto-increment IDs**: `append()` assigns `Id = maxExistingId + 1` (or `1` for the first entry). IDs are unique but not guaranteed to be contiguous after eviction.
- **ISO 8601 timestamps**: `append()` stamps each entry with `new Date().toISOString()` (UTC).
- **Graceful cold start**: If `error-log.json` does not exist yet, `read()` catches `FileNotFoundError` and returns a fresh empty store — consistent with the `FileNotFoundError` handling pattern in `json-storage.ts`.

## Public API

| Method | Description |
|---|---|
| `append(entry)` | Append a new entry; returns the fully constructed `ErrorLogEntry` (with `Id` and `Timestamp` filled in). Trims oldest entries when over the cap (`AppConfig.maxErrorLogEntries`, default 500). |
| `list(options?)` | Return entries newest-first with optional `severity` / `source` filtering and `limit` / `offset` pagination. Returns `{ entries, total }` where `total` is the post-filter, pre-pagination count. See boundary behaviour note below. |
| `getById(id)` | Return the entry with the given numeric ID, or `undefined` if not found. |
| `sources()` | Return a sorted array of distinct `Source` values currently in the store. Useful for populating filter dropdowns dynamically. |
| `clear()` | Empty the `Entries` array while preserving `SchemaVersion` on the store. |

### `list()` boundary behaviour

| Scenario | `entries` result | `total` result |
|---|---|---|
| `limit: 0` | Empty array | Full filtered count |
| Negative `limit` | Empty array (treated as `0` by `slice`) | Full filtered count |
| `offset` ≥ filtered count | Empty array | Full filtered count |
| Negative `offset` | Same as `offset: 0` (treated as `0` by `slice`) | Full filtered count |

`total` always reflects the number of entries that match the filter criteria, regardless of pagination parameters.

## Persistence

The log is stored at `{storageFolder}/error-log.json` as defined by `AppConfig.storageFolder`. The file is created on first `append()` or `clear()` call if it does not already exist.

## No Barrel Index

There is no `index.ts` barrel for this module. Downstream consumers must import directly from the source files:

```typescript
import type { ErrorLogEntry, ErrorSeverity } from './error-log/error-log.types.js';
import { ErrorLogManager } from './error-log/error-log.manager.js';
```

If future work packages add more exports to this module, a barrel index should be introduced at that point.

## Integration Points

- **Dependencies**: `config` (`AppConfig` for storage paths), `storage` (`readJsonFile`, `writeJsonFile`, `FileNotFoundError`).
- **Consumed by**: Server route handlers (`src/server/routes/error-log.ts`) and orchestration layer.

## REST API

`ErrorLogManager` is surfaced over HTTP via `registerErrorLogRoutes()` in `src/server/routes/error-log.ts`. The four endpoints are:

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/error-log` | List entries (newest first) with optional `severity`, `source`, `limit`, `offset` query params. |
| `GET` | `/api/error-log/sources` | Return sorted distinct `Source` values in the store (`{ sources: string[] }`). |
| `GET` | `/api/error-log/:id` | Get a single entry by numeric ID. Returns 400 for non-positive-integer IDs. |
| `DELETE` | `/api/error-log` | Clear all entries. No auth guard — localhost-only scope assumed. |

See `docs/agents/project-manifest/rest-api.md` for full parameter documentation, response shapes, and security notes.

```
###  Path: `/src/git/README.md`

```md
# Git Layer

Stateless functions wrapping Git CLI subprocess calls. All operations spawn `git` with `shell: false` for security.

## Key Concepts

- **Stateless**: Every function takes a repository path as argument. No cached state.
- **GitResult**: Unified return type with exit code, stdout, and stderr.
- **Timeout support**: Clone, fetch, and push operations accept timeout values to prevent hanging on unreachable remotes.
- **Branch operations**: Listing, creating, switching, checking existence — all work with both local and remote branches.
- **Non-interactive auth suppression**: `runGit()` always sets `GIT_TERMINAL_PROMPT=0` and `GIT_ASKPASS=echo` in the subprocess environment. This is intentional — `GIT_TERMINAL_PROMPT=0` suppresses TTY prompts, and `GIT_ASKPASS=echo` bypasses all credential helpers (including macOS osxkeychain and Linux libsecret) by substituting a no-op askpass binary that returns empty credentials immediately, causing git to fail fast on unauthenticated requests. Do **not** remove `GIT_ASKPASS=echo` — `GIT_TERMINAL_PROMPT=0` alone does not prevent osxkeychain from blocking indefinitely on macOS.
- **Pre-flight argument validation:** branch/ref names, commit identity fields, and sparse-checkout paths are validated before a `GitResult`-returning function ever invokes git — an invalid value resolves immediately with `exitCode: 128` and a `fatal: ...` message in the same shape git itself would produce, rather than being passed through. Each of `git-remote.ts` and `git-commit.ts` defines its own narrowly-scoped guard (`isValidRefName()`, `isValidIdentityValue()`); see those files' module-level comments for the exact character classes rejected. Two `git-commit.ts` functions (`getIndexModes()`, `getStagedPaths()`) have no `GitResult` to report a rejection through, so they fail quiet instead — an empty `Map`/array — for a rejected `-`-prefixed pathspec or a failing git call, mirroring `getPathStatus()`'s existing "empty on failure" convention.
- **Pathspec/flag-injection guard:** every function that accepts a path or ref derived from caller/config input (fetch/push refspecs, `getPathStatus()`/`stagePaths()`/`commitPaths()`/`getIndexModes()`/`setIndexExecutable()` pathspecs/paths) passes it after a literal `--` separator or as part of a pre-validated refspec string, never as a bare trailing argument — this prevents a value starting with `-` from being interpreted as a git flag.

## Files

| File | Responsibility |
|---|---|
| `git.types.ts` | Type definitions: GitResult, GitStatusInfo, BranchInfo, CloneOptions, PathStatusEntry |
| `git-cli.ts` | Low-level `runGit()` and `runGitOrThrow()` subprocess execution; `runGitOrThrow()` strips embedded credential tokens from `stderr` (via `stripEmbeddedCredentials()`) before building its thrown error message |
| `git-credentials.ts` | URL credential utilities: `resolveCredential()`, `injectCredentialToken()`, `extractHost()`, `hasEmbeddedCredentials()`, `stripEmbeddedCredentials()`. |
| `git-clone.ts` | `isAllowedCloneUrl()` (exported clone-URL allowlist), `cloneRepository()` with depth, timeout, partial-clone (`filter: 'blob:none'`), and `noCheckout` options; `FILTER_UNSUPPORTED_WARNING`; `setSparseCheckout()` |
| `git-remote.ts` | Remote URL read/set (`getRemoteUrl()`, `setRemoteUrl()`), branch-scoped fetch/push (`fetchBranch()`, `pushHead()`), fast-forward merge (`mergeFastForward()`), ahead/behind counting (`countAheadBehind()`), changed-path diffing (`changedPathsBetween()`), and URL equivalence comparison (`remoteUrlsMatch()`) |
| `git-commit.ts` | Pathspec-scoped status/staging/commit: `getPathStatus()`, `stagePaths()`, `commitPaths()` (with a one-off `CommitIdentity`, never touching the repo's persisted `user.name`/`user.email`); plus (Milestone 2) `getIndexModes()`, `setIndexExecutable()`, `getStagedPaths()`, and the pathspec-free `commitStaged()` — used together to commit the executable bit reliably by fixing up and committing the staged index directly instead of a pathspec |
| `git-branch.ts` | Branch listing, creation, switching, existence checks |
| `git-status.ts` | Repository status: current branch, uncommitted changes, conflicts |

## Remote URL Lifecycle (`git-remote.ts`)

`setRemoteUrl()` can be used to temporarily point `origin` at a credential-embedded URL (produced by `injectCredentialToken()`) for a single `fetchBranch()`/`pushHead()` call. **The embedded token is written to the repository's `.git/config` on disk for as long as that URL remains configured** — a caller that does this must restore the plain URL via a second `setRemoteUrl()` call immediately afterward, rather than leaving the authenticated URL configured. This mirrors the non-persistence contract on `resolveRemoteAuth()`'s `url` (see `src/orchestration/remote-auth.ts`), extended to cover on-disk git config as well as in-memory/log/API exposure.

`fetchBranch()`/`pushHead()`/`mergeFastForward()`/`countAheadBehind()`/`changedPathsBetween()` all operate against an explicit branch/ref name (validated via the shared refname guard) rather than git's default "whatever is configured" behavior — this is a deliberate departure from `fetchRemote()`/the branch-wide operations in `git-branch.ts`, chosen so the managed-clone sync flow only ever touches the one branch it is responsible for.

`remoteUrlsMatch()` normalises both URLs (strip embedded credentials, lowercase host, drop a trailing `/` or `.git`) before comparing, so a worktree's locally configured `origin` URL can be compared against the project's stored `Repository.Url` without false mismatches from cosmetic formatting differences — including SCP-style SSH URLs (`git@host:org/repo.git`), which are handled via a separate non-WHATWG-URL code path.

## Pathspec-Scoped Operations (`git-commit.ts`)

`getPathStatus()`, `stagePaths()`, `commitPaths()`, and `getIndexModes()` restrict their effect to a single pathspec (e.g. the `.workspace/info.json` sync artifact), unlike `getGitStatus()` in `git-status.ts` which reports the whole working tree. This lets a caller manage one narrow set of files without being influenced by, or accidentally touching, unrelated uncommitted changes elsewhere in the repository.

**Committing the executable bit (Milestone 2):** `update-index --chmod=(+|-)x` (`setIndexExecutable()`) is the only cross-platform way to set the POSIX executable bit on a staged file, since it is an index-only change independent of the working tree's actual file mode or `core.filemode`. However, `commitPaths()`'s pathspec commit rebuilds the listed entries from the working tree and so discards that index-only change under `core.filemode=false` (verified empirically against git 2.56.0: the pathspec-commit sequence records `100644`, committing the staged index directly records `100755`). `commitStaged()` is `commitPaths()`'s pathspec-free twin for this reason — same identity/message validation and rejection shape, but it commits whatever is already staged, preserving any `setIndexExecutable()` fix-up applied beforehand. `getStagedPaths()` lets a caller sanity-check what is about to be committed this way before doing so, since committing the whole staged index (rather than a pathspec) means anything else staged in the repository would be swept in too.

## Credential Pipeline

`git-credentials.ts` implements a two-step pipeline for injecting HTTPS credentials into clone URLs:

1. **`resolveCredential(url, credentials, credentialId?)`** — selects the correct `GitCredentialEntry` from the configured credential array. When `credentialId` is supplied it performs an exact ID lookup; otherwise it auto-selects the single credential whose `host` matches the URL's hostname (returns `null` if zero or multiple matches are found).
2. **`injectCredentialToken(url, token)`** — embeds the resolved token into the URL as the WHATWG URL username (`https://<token>@<host>/...`). Token characters are automatically percent-encoded; no string concatenation is used.

SSH URLs (`git@…`, `ssh://…`) return `null` from `extractHost()` and are bypassed by both steps — authentication is delegated to the SSH agent.

**Security note:** When `credentialId` is explicit, `resolveCredential()` does not cross-validate the credential's `host` against the URL's hostname. Callers (i.e. the orchestrators) are responsible for ensuring coherence — see the `@remarks` block in `resolveCredential()`.

## Integration Points

- **Consumed by**: Orchestration layer (WorkspaceOrchestrator, BranchOrchestrator).
- **Dependencies**: None (uses Node.js `child_process` only).

```
###  Path: `/src/models/README.md`

```md
# Models Layer

Stateless CRUD managers backed by JSON files on disk. Each manager re-reads its backing store on every public method call, ensuring concurrent writes from other processes are always visible.

## Key Concepts

- **Stateless managers**: No in-memory caching. Every call reads fresh data from disk.
- **Repository**: A named Git remote URL. Global across all projects. Optionally carries `InfoSync` (`RepositoryInfoSyncSettings`) when the opt-in `.workspace/info.json` sync (see `src/orchestration/repository-info-sync.ts`) is enabled — `Enabled`, plus a `LastWrittenHash`/`LastSyncedAt` baseline used to detect sync direction. An optional-field addition; no `SCHEMA_VERSION` bump.
- **Project**: A named collection of repositories with one or more workspaces.
- **Workspace**: A named parallel working copy within a project. Each workspace has its own cloned copies of the project's repositories.
- **STABLE workspace**: Every project has a default `STABLE` workspace that cannot be renamed or deleted.
- **`mutate()` consolidation (`RepositoryManager`)**: single-record mutators (`update()`, `updateCredential()`, `touchRefreshTimestamp()`, `setInfoSyncSettings()`, `recordInfoSyncWrite()`) share one private `mutate(id, operationLabel, fn)` helper for the `load → findIndex → NotFoundError → produce replacement → save` sequence, instead of each repeating it inline. See `constraints.md`'s "Single-record mutator consolidation" note for when to reach for this pattern elsewhere.
- **Custom files**: small, user-managed files (mainly wrapper scripts) written into workspace folders by the orchestration layer. `CustomFile` (`project/custom-file.ts`) lives inline in a project's `CustomFiles` list — scoped to every workspace of that project. `RepositoryFile` (`repository/repository-file.ts`, Milestone 2) is the repository-scoped counterpart, stored in its own per-repository document (`repository-files/{repoId}.json`, via `RepositoryFileManager`) and delivered only through git (Commit & Push, then a pull in each workspace) rather than written directly into workspace folders. Both reuse the scope-neutral rules in `file-definition.ts` (segment validation, `Directory` normalisation, the executable/line-ending heuristics) rather than duplicating them.
- **`validateRepositoryFileSet()` — the set-level choke point**: `repository-file.ts` also exports `validateRepositoryFileSet(files)`, which folds the single-file `validateRepositoryFileInput()` over an entire candidate file list (each file validated against the already-normalised files preceding it), so the count cap, case-insensitive path uniqueness, and every per-file rule apply identically whether one file is being added/updated or the whole set is being replaced in bulk. `RepositoryFileManager.replaceAll()` — the only bulk mutator, used by the import flow — validates every incoming set through it before writing, so it is the guaranteed choke point for any present or future caller rather than a "caller must pre-validate" contract. `repositoryFileMetadataProblem()` offers the same `Label`/`Description` checks as a non-throwing probe, for callers (e.g. a diff preview) that want to report a problem without raising.

## Folder Structure

| Directory | Contents |
|---|---|
| `project/` | ProjectManager, ProjectData and ProjectWorkspace types, project index, `CustomFile` (project-scoped custom files) |
| `repository/` | RepositoryManager, Repository type, repository store, `RepositoryFile`/`RepositoryFileManager` (Milestone 2 — repository-scoped custom files, `repository-files/{repoId}.json`) |
| `workspace/` | WorkspaceManager, WorkspaceInfo type, STABLE_WORKSPACE_ID constant |
| `store/` | Milestone 2 project-store layer (`ProjectManager` reads and writes through the registry): `store.types.ts` (types and constants: `StoreKind`, `StoreStatusCode`, `BackendStatus`, `StoreSummary`, `StoreMarker`, `ProjectLocalState`/`ProjectLocalStatePatch` with documented merge semantics, `DEFAULT_STORE_ID`, `STORE_FOLDER_NAME`, ...), `store-marker.ts` (pure: `parseStoreMarker()`/`serialiseStoreMarker()`, `STORE_MIGRATIONS`), `store-marker-reader.ts` (`readStoreMarkerAt()`, the filesystem half, `MAX_MARKER_BYTES`), `store-trust.ts` (`STORE_TRUST_WARNING`, `STORE_DISCONNECT_NOTICE`). `store-local-state.ts` (`StoreLocalState` — atomic, quarantine-protected machine-local overlay per folder store at `stores-state/{storeId}.json`), `store-project-file.ts` (pure, source-abstracted `serialiseProject()`/`parseProject()`/`computeProjectFingerprint()` — the only module that knows the store project file layout and re-validates all untrusted content). Also pure helpers for folder stores: `repository-reference.ts` (`buildReferences()`, `isSafeStoreRepositoryUrl()`, `planRepositoryResolution()`) and `repository-alias.ts` (`RepositoryAliasMap`, the machine-local store-ID to local-ID translation) — neither touches the filesystem. `project-store-backend.ts` defines the `ProjectStoreBackend` persistence contract and `default-project-store.ts` implements it for the built-in storage folder (the original `ProjectManager` persistence, extracted with byte-identical output; `ProjectManager` reaches it through `StoreRegistry`). `folder-project-store.ts` (`FolderProjectStore`) implements it for a registered folder store: `.workspace/projects/{id}/project.json` + `custom-files/`, guarded paths (symlinks refused), atomic ordered writes, machine-local state composed from `StoreLocalState`, repository alias translation at the read/write boundary, and `writeMarker()` as the sole `store.json` writer; its optional `locations` constructor argument enables the `path-conflict` check and must always be supplied by the registry. Problem codes: `path-refused`, `alias-collision`, `dangling-alias`. `store-registry.ts` (`StoreRegistry`, Milestone 2) sits above the backends: it builds them per call (default store first, then `config.stores` order), merges projects shadow-aware, computes store summaries, reserves IDs of unavailable stores from the last-known snapshot, re-reads `stores` from `config.json` on every call and persists registrations only with an explicit `configPath`; reads never write `stores-state/`. Must import only storage, other models, `src/utils` and `src/git` — never orchestration; `STORE_FOLDER_NAME` is therefore duplicated from `REPOSITORY_INFO_FOLDER_NAME` and guarded by an equality test. |
| `file-definition.ts` | Scope-neutral file-definition rules (`Directory` normalisation, segment validation, `isExecutableFile()`, `applyLineEndingPolicy()`) shared by `CustomFile` and `RepositoryFile` — no filesystem access, pure functions only. |

## Integration Points

- **Dependencies**: `config` (AppConfig for storage paths), `storage` (JSON read/write primitives).
- **Consumed by**: Orchestration layer, Server route handlers.

```
###  Path: `/src/orchestration/README.md`

```md
# Orchestration Layer

High-level composite operations that coordinate models and Git commands to implement multi-step workflows. Each orchestrator handles a specific domain: projects, repositories, workspaces, or branches.

## Key Concepts

- **Orchestrator pattern**: Each orchestrator receives its dependencies via constructor injection and composes lower-layer calls into transactional-style operations.
- **OrchestrationResult**: Standardized result type reporting per-repository success/failure.
- **VS Code workspace files**: The `vscode-workspace.ts` module generates `.code-workspace` files so users can open parallel workspaces directly in VS Code.

## Files

| File | Responsibility |
|---|---|
| `orchestration.types.ts` | Shared result types and timeout constants |
| `health.types.ts` | Generic `HealthIssue`/`HealthReport` shape shared across health-check producers in this layer |
| `remote-auth.ts` | `resolveRemoteAuth()` — shared credential resolve/inject/explain helper for turning a repository's configured URL into a git-ready remote URL |
| `repository-info.ts` | Pure, filesystem-only module for the per-repository `.workspace/info.json` sync file and its companion `README.md`: render/parse/hash/diff and sync-state evaluation. Mirrors `workspace-index.ts`'s pure-module pattern — no manager or git access |
| `repository-main-folder.ts` | Resolves and git-inspects the Paralizer-managed main folder clone (`{storageFolder}/repositories/{repoId}/`) — the only location Paralizer ever reads or writes `.workspace/` from — and creates/removes that partial/sparse clone. `createManagedClone()` and `removeManagedClone()` share one private destination guard (`guardedManagedFolderDestination()` — strict-descendant lexical check, then a realpath symlink-escape check) so a planted symlink or a traversal-shaped `repoId` can redirect neither a clone destination nor a deletion target outside the managed root; `createManagedClone()` throws `MainFolderPreconditionError` on refusal, `removeManagedClone()` keeps its `false`-on-refusal contract. |
| `repository-info-sync.ts` | `RepositoryInfoSyncOrchestrator` — ties `repository-info.ts`, `repository-main-folder.ts`, and (Milestone 2) `repository-files.ts`/`RepositoryFileManager` together: a synchronous, filesystem-only `syncRepository()` for the artefact choke-point, plus async `getStatus`/`saveSettings`/`refresh`/`getImportPreview`/`applyImport`/`commitAndPush`/`recreateManagedClone`, each serialised per repository via a private mutex. `repositoryFileManager` is a required constructor parameter — the orchestrator cannot compute the files-folder write/delete pass without it. `saveSettings()` (on enable), `refresh()` and `recreateManagedClone()` return `RepositoryInfoSyncRemoteStatus` (`RepositoryInfoSyncStatus` plus an optional `filterFallback`), surfacing the partial-clone filter fallback each already detects internally to log its existing warning — mirrors the `CommitPushResult.filterFallback` precedent. `getStatus()`/`applyImport()` keep returning the plain `RepositoryInfoSyncStatus`, since neither performs a clone or fetch of its own. **Atomicity (WP-004):** `applyImport()` computes `filesMutated` (an `add`/`overwrite`/`delete` resolved action) and gates both `validateRepositoryFileSet()` and `RepositoryFileManager.replaceAll()` on it, running that validation before the `Name`/`Description` field update — a rejected resulting file set leaves fields, the file store, the managed clone and the recorded hash all untouched, and a field-only import never validates or rewrites the file store at all. The private `logFilesWriteOutcome(repositoryId, result, operation)` logs a `writeRepositoryFiles()` result's non-empty `skipped`/`removed` lists (`warning`/`info` respectively) from both `syncRepository()` (`operation: 'sync-files'`) and `applyImport()` (`operation: 'import'`); it is a no-op when both lists are empty or no `errorLogManager` was injected. |
| `store-materialize-orchestrator.ts` | `StoreMaterializeOrchestrator` (Milestone 2) — built from one required `StoreMaterializeOrchestratorDeps` object (`registry`, `projectManager`, `repositoryManager`, `workspaceArtifacts`, `errorLogManager`, `locations: { projectsFolder }`): `previewMaterialize` (read-only classification with warnings and the SCP-versus-https help text), `applyMaterialize` (registers `create` rows, applies validated `alias`/`create-as` resolutions, then regenerates best-effort and lists workspaces not yet set up), and `regenerateStore` (`regenerateWorkspace` per workspace with per-workspace failure isolation; a whole-project failure uses `workspaceId: '*'`). Warning entries use `Source: 'store-regenerate'`. |
| `store-orchestrator.ts` | `StoreOrchestrator` (Milestone 2) — project store lifecycle, built from one required `StoreOrchestratorDeps` object (`registry`, `projectManager`, `repositories`, `errorLogManager`, `locations`): `previewStore` (read-only), `createStore`, trust-gated `connectStore` (`trustAcknowledged === true`), `editStore`, registration-only `disconnectStore`, `listAliases`/`setAlias`/`removeAlias`, `refreshStore`, `acknowledgeStore`, `moveProject`. Every mutation appends an audit entry (`Source: 'store-audit'`, operations `create-store`, `connect-store`, `edit-store`, `disconnect-store`, `set-alias`, `remove-alias`, `acknowledge-store`); audit failures never undo the action. |
| `repository-files.ts` | Pure, filesystem-only module (Milestone 2) that reads and writes the managed main folder's `.workspace/files/` tree — the committed-to-git counterpart of `RepositoryFileManager`'s data layer. Write-only-if-changed; deletes by set difference against the data set; never touches a symlink or other non-regular entry. Each `RepositoryFolderFile` carries a `contentKind: 'text' \| 'raw' \| 'unreadable'` recording how `content` was decoded, independent of `problem` — `canonicalFilesForHash()` branches on `contentKind`, not on `problem`, so a `'text'` file that also fails a metadata or case-collision check (the reader's two extra problem sources, beyond path/size/binary/unreadable) still hashes identically to the same file without that problem. `writeRepositoryFiles()`'s `skipped` list is de-duplicated. |
| `custom-files.ts` | Writer/remover for a project's custom files inside one workspace folder — the workspace-folder counterpart of `repository-files.ts`, sharing the same guard chain (`path-guard.ts`) but rooted at the workspace folder rather than the managed main folder. |
| `project-orchestrator.ts` | Create, delete, rename projects (clones repos into STABLE workspace) |
| `repository-orchestrator.ts` | Add/remove repos from projects, delete repos globally (including, since Milestone 2, best-effort removal of a repository's file store via `RepositoryFileManager.removeStore()`) |
| `workspace-orchestrator.ts` | Create, delete, rename workspaces (clones repos into new workspace) |
| `workspace-index.ts` | Pure renderer for the generated `README.md`/`AGENTS.md`/`CLAUDE.md` index files and their shared write-guard chain (lexical containment → realpath symlink-escape → directory-shape); `AGENTS.md`'s "Repository Files" table (Milestone 2) is built from `RepositoryFileManager.list()` data only, with no filesystem check against the workspace clone. |
| `workspace-artifacts.ts` | `WorkspaceArtifactsOrchestrator` — the single choke-point every mutating route calls to keep `.code-workspace` and the three generated index files in sync (`regenerateWorkspace()`/`regenerateProject()`/`regenerateForRepository()`); takes an optional trailing `repositoryFileManager` (Milestone 2) so `regenerateForRepository()`'s callers can also drive the repository-files sync/AGENTS.md listing. |
| `branch-orchestrator.ts` | Multi-repo branch switching with conflict detection |
| `vscode-workspace.ts` | Generate `.code-workspace` files for VS Code |
| `workspace-health.ts` | Side-effect-free health checks for workspaces (missing files, uncloned repos, credential errors) |

## Credential Resolution

Both `WorkspaceOrchestrator.createWorkspace()` and `RepositoryOrchestrator.addRepositoryToProject()` resolve the git-ready remote URL for a repository through the shared `resolveRemoteAuth()` helper in `remote-auth.ts`, rather than duplicating the resolve/inject/explain sequence. The returned `url` may carry an embedded credential token and must be consumed immediately by the git call it was resolved for — never persisted, logged, or returned across an API boundary. See the `RemoteAuthResolution` JSDoc in `remote-auth.ts` for the full contract.

## Credential Success Logging

After a successful credential-based clone, both `WorkspaceOrchestrator.createWorkspace()` and `RepositoryOrchestrator.addRepositoryToProject()` write a `Source: 'credentials'`, `Severity: 'info'` entry to the error log. This entry is used by `checkWorkspaceHealth()` to suppress stale credential-missing health badges without deleting history.

- **`workspace-setup` operation** — written by `WorkspaceOrchestrator.createWorkspace()`.
- **`add-repository` operation** — written by `RepositoryOrchestrator.addRepositoryToProject()`.
- **SSH clones** (`credential === null`) do not produce a credentials log entry.

`checkWorkspaceHealth()` inspects the most recent `Source: 'credentials'` entry per repository: a `Severity: 'info'` entry suppresses the badge; a `Severity: 'error'` entry surfaces it. See `workspace-health.ts` `@remarks` for the full stale-badge resolution description.

## Integration Points

- **Dependencies**: `config`, `models` (ProjectManager, RepositoryManager, WorkspaceManager), `git` (clone, branch, status), `error-log` (ErrorLogManager — optional, for credential health checks).
- **Consumed by**: Server route handlers, CLI.

```
###  Path: `/src/server/README.md`

```md
# HTTP Server

Built-in HTTP server providing a REST API and static file serving for the GUI. Uses only Node.js built-in `http` module — no Express or other framework.

## Key Concepts

- **Custom Router**: Method-based route registration with path parameter extraction (`:param` syntax).
- **Static file server**: Serves the `gui/public/` directory for the frontend SPA.
- **Polling Manager**: Periodically fetches git status for active workspaces, caching results for the GUI.
- **REST API**: Full CRUD for repositories, projects, workspaces, plus branch operations, status polling, and error log access.
- **Error Log**: `startServer()` creates a single `ErrorLogManager` instance and shares it across all subsystems (WorkspaceOrchestrator, BranchOrchestrator, PollingManager, Router, and credential route handlers). The credential route handlers (`config.ts`, `repositories.ts`) emit `Severity: 'audit'` entries with `Source: 'credential-audit'` on every successful credential mutation. No external reference to the manager is returned; the instance is internal to the server lifecycle.

## Folder Structure

| Directory/File | Responsibility |
|---|---|
| `index.ts` | Server start/stop lifecycle |
| `app-launcher.ts` | Fire-and-forget external application launcher (internal — not re-exported from `index.ts`) |
| `router.ts` | HTTP request router with parameter extraction |
| `staticServer.ts` | Static file serving for GUI assets |
| `pollingManager.ts` | Periodic git status polling and caching |
| `request-guard.ts` | `checkLocalRequest()` — Host/Origin/Content-Type cross-site protection applied before routing |
| `requestUtils.ts` | JSON body parsing, response helpers |
| `routes/` | REST API endpoint handlers (one file per resource domain) |
| `routes/error-log.ts` | `GET /api/error-log`, `GET /api/error-log/:id`, `DELETE /api/error-log` |
| `routes/repository-info-sync.ts` | `registerRepositoryInfoSyncRoutes()` — status/settings/refresh/recreate-main-folder/import/commit-push under `/api/repositories/:id/info-sync*`; kept separate from `routes/repositories.ts` so that file stays focused. See `api-surface.md`/`rest-api.md`. |
| `routes/repository-files.ts` | `registerRepositoryFilesRoutes()` (Milestone 2) — CRUD for repository-scoped custom files under `/api/repositories/:id/files*`, the repository-scoped counterpart of `routes/projects.ts`'s custom-files routes. Every mutation is gated on info sync being enabled for the repository and runs behind the same per-repository lock as `routes/repository-info-sync.ts`. See `api-surface.md`/`rest-api.md`. |
| `__tests__/` | Server-specific unit tests |

## Internal Modules

### `app-launcher.ts` — Application Launcher

Exports `launchApplication(command, args)` as a **module-internal utility** — it is **not** re-exported from `src/server/index.ts` and is not part of the public server barrel. Files that need it import it directly:

```typescript
import { launchApplication } from './app-launcher.js';
```

This is intentional. `launchApplication` is a low-level process-spawning primitive specific to the menu's "open browser" use case; exposing it on the server barrel would imply it is part of the server's REST API surface, which it is not. Future contributors should import it directly rather than adding it to the barrel export.

## Integration Points

- **Dependencies**: `config`, `models` (all managers), `orchestration` (all orchestrators), `error-log` (`ErrorLogManager`).
- **Consumed by**: CLI entry point (server start), GUI (REST API).
- **Serves**: `gui/public/` as static files.

```
###  Path: `/src/storage/README.md`

```md
# Storage Layer

Low-level JSON file persistence primitives. Provides typed read/write operations and storage directory initialization.

## Key Concepts

- **BaseStore**: Every JSON store has a `SchemaVersion` field for future migration support.
- **Plain writes**: `writeJsonFile()` serializes objects to JSON with consistent formatting; it is not atomic.
- **Atomic writes**: `writeFileAtomic()` / `writeJsonFileAtomic()` write a temp file in the same directory and `rename` it over the target (temp removed on failure). Used for folder stores, which sync tools may observe concurrently.
- **Initialization**: `initializeStorage()` creates the storage directory structure and seed files on first run.

## Integration Points

- **Dependencies**: None (uses Node.js `fs` only).
- **Consumed by**: Models layer (RepositoryManager, ProjectManager).

```
###  Path: `/src/tests/README.md`

```md
# Tests

Shared test utilities and all unit test suites for the `src/` server layer.

## Key Concepts

- **Test isolation via temp directories** — every test that touches the filesystem creates its own temp tree under `os.tmpdir()` and registers a `process.on('exit')` cleanup handler so directories are removed even on crash or `SIGINT`.
- **Fake git binary** — tests that exercise git-invocation paths use `setupFakeGit` to intercept subprocess calls without touching a real repository.
- **Minimal config fixture** — `makeTestConfig` produces a complete `AppConfig` rooted at a caller-supplied temp directory, avoiding repetition of the full config literal across test files.

## Folder Structure

Files live flat in this directory, plus a `fixtures/` subfolder. `test-helpers.ts` and `fixtures/` hold the non-test modules; every `*.test.ts` file is a self-contained test suite.

Suites added with the store hardening: `cli-terminal-safe-io.test.ts` (the shared CLI sink wrapper) and `store-marker-reader.test.ts` (the filesystem marker reader); the per-group `cli-*.test.ts` suites also assert terminal-safe output.

`fixtures/` holds the workspace-index golden-baseline material (compiled to `dist/tests/fixtures/`, not matched by the `npm test` globs):

- `workspace-index-contexts.ts` — fixed `WorkspaceIndexContext` fixtures A (minimal), B (custom/repository files, descriptions) and C (hostile strings).
- `workspace-index-baseline.ts` — generated `BASELINE_README_A/B/C` constants (the README.md output must stay byte-identical; the AGENTS.md baseline was retired because its text now changes deliberately). Do not edit by hand.
- `workspace-index-postB.ts` — generated post-Phase-B regression snapshot: `POSTB_AGENTS_*` and `POSTB_README_*` for contexts A, B, C and their two-workspace variants (`A_TWO`, `B_TWO`, `C_TWO`). Captured from reviewed output; a regression snapshot, not a correctness oracle. `POSTB_README_A/B/C` equal `BASELINE_README_A/B/C`. Do not edit by hand.
- `capture-golden.ts` — the capture script. Invocation: `npm run build && node dist/tests/fixtures/capture-golden.js <target> [--check]`. Target `baseline` rewrites the baseline file; target `postB` rewrites the post-B snapshot; `--check` writes nothing and exits non-zero, printing the first differing line, when the renderer output differs from the committed baseline.

## Integration Points

- **Inbound:** All `*.test.ts` suites in this directory import from `test-helpers.ts`. Server-layer tests in `src/server/__tests__/` also import `makeTestConfig` from here (using the relative path `../../tests/test-helpers.js`). No production module imports from `src/tests/`.
- **Outbound:** `test-helpers.ts` imports `AppConfig` from `src/config/config.types.ts` to type the config fixture. Test suites import from the module they exercise (e.g. `src/git/`, `src/storage/`, `src/orchestration/`).

```
###  Path: `/src/utils/README.md`

```md
# Utilities

Shared helper functions used across all layers.

## Files

| File | Responsibility |
|---|---|
| `paths.ts` | Path resolution: tool root, config path, project/workspace folder computation |
| `description.ts` | `normalizeDescription(value, maxLength, label)` — the shared description rule (trim, inclusive length cap, empty means absent, non-string rejected) used by `RepositoryManager` and `parseStores()`. |
| `slug.ts` | Slug generation and validation: `toKebabCase()`, `isValidKebabCase()`, `inferSlugFromUrl()`, `isValidWorkspaceId()` |
| `path-guard.ts` | Shared filesystem path-containment and symlink-escape guards (lexical containment → realpath symlink-escape → directory-shape), extracted from `workspace-index.ts`'s original write-guard chain so every writer that targets a bounded root — generated index files, `custom-files.ts`'s workspace-folder writer, `repository-files.ts`'s managed-main-folder writer (Milestone 2), and `repository-orchestrator.ts`'s clone-folder delete guard — shares one hardened implementation instead of re-deriving it. Also exposes the composite `guardedFileTarget()`/`pruneEmptyParents()` helpers used by the two file writers above. |
| `own-property.ts` | `hasOwnKey(record, key)` and `getOwn<T>(record, key)`: own-property-only lookups for records keyed by untrusted strings (e.g. workspace IDs), so `__proto__`, `constructor` and `toString` never resolve. Work on prototype-free objects. |
| `single-paragraph-text.ts` | Shared generated-marker safety and single-line helpers: `GENERATED_MARKER_TOKEN`, `containsGeneratedMarker()`, `neutraliseGeneratedMarkers()`, `collapseToSingleLine()`. Importable by models and orchestration alike; changes output only for marker-containing input (and line breaks, for `collapseToSingleLine`). Line breaks are CR, LF, CRLF and the Unicode separators U+2028, U+2029 and U+0085, each collapsed to a single space. |
| `terminal-text.ts` | CLI sink sanitisers for store-sourced text: `toTerminalSafe()` escapes C0 controls except LF, DEL and C1 as `\xNN`, and the Unicode line/paragraph separators U+2028/U+2029 and the strong bidi controls U+202A-202E and U+2066-2069 as `\uNNNN`; LRM/RLM/ALM and other weak marks are left untouched. `toJsonTerminalSafe()` does the same for serialised JSON (lossless: `JSON.parse` of the result equals the original). Applied once at the writer through `terminalSafeWriters()` in `src/cli/terminal-safe-io.ts`. |
| `version.ts` | `getToolVersion()` — reads the tool's own `version` field from its `package.json` via `getToolRoot()`; returns `'unknown'` rather than throwing when the file is missing/unreadable/malformed. |

## Integration Points

- **Consumed by**: Models, Orchestration, Git, Server layers.

```
---
**File Statistics**
- **Size**: 55.02 KB
- **Lines**: 585
File: `project-overview.md`
