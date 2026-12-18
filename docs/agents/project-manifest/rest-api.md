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

## Error Response Shape

Error bodies are JSON `{ error }`. Routes that answer through `sendErrorFrom()` (`src/server/requestUtils.ts`) use the extended shape `{ error, code?, issues? }`:

| Field | Present when | Description |
|---|---|---|
| `error` | always | Human-readable message (the error's own message). |
| `code` | the error is a `CodedError` | Stable machine-readable code; clients match on it, never on message text. |
| `issues` | the error is a `VariableIssueError` | Array of `VariableIssue` (`{ kind: 'syntax' \| 'undefined-variable' \| 'too-large', message, line?, column?, variable? }`). |

Codes: `variable-usage` (`VariableIssueError`, carries `issues`) and `risk-acknowledgement-required` (`RiskAcknowledgementRequiredError`). The custom-file, template and from-template routes (project and workspace level, and the per-store template routes) answer through it, keeping their existing fallback statuses: a usage failure on save is 400 `{ error, code: 'variable-usage', issues }`, and the from-template risk gate is 400 with code `risk-acknowledgement-required`. Directive, repository-role and project routes still use inline `sendError(errorStatus(...))`. The status comes from `errorStatus()` (`NotFoundError` 404, any `ConflictError` 409) or the route's fallback status. `sendError()` is unchanged and still answers `{ error }` only.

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
| `GET` | `/api/repositories/:id/credential-options` | 200 | 404 | List credentials compatible with the repository's host and transport, with tokens masked; each entry includes `kind`. |
| `POST` | `/api/repositories/:id/refresh-timestamp` | 200 | 404 | Persist the repository's manual refresh timestamp to the current UTC time and return the updated `Repository` object. Used by the repository-detail view's Refresh button. |
| `GET` | `/api/repositories/credential-options` | 200 | 400 | List credentials compatible with an arbitrary URL's host and transport (no existing repository required), with tokens masked; each entry includes `kind`. Query: `?url=`. |
| `GET` | `/api/repositories/:id/remotes` | 200 | 404, 409, 502 | List the repository's clones and their `origin` state. Response: `{ clones, skippedStores }`. |
| `POST` | `/api/repositories/:id/repoint` | 200 | 400, 404, 409, 502 | Re-point clone `origin` remotes to the registered URL. Body: `{ target?, verify? }`. With `target` (`{ kind: "main" }` or `{ kind: "workspace", projectId, workspaceId }`) re-points that one clone and returns a `CloneRepointResult`; without it re-points every clone and returns a `RepointResult` (`verify: true` adds a connection probe). |
| `POST` | `/api/repositories/:id/switch-credential` | 200 | 400, 404, 409, 502 | Switch the repository's credential and URL in one call, rewriting the registry and every local clone. Body: `{ credentialId, url }`. Response: `{ repository, clones, skippedStores }`. 400 (registry and clones untouched) for an unknown credential, unsafe URL, credential/URL mismatch or duplicate URL; per-clone failures are reported in `clones`. |
| `POST` | `/api/repositories/credential-switch/preview` | 200 | 400, 404 | Dry-run of a credential switch for several repositories. Body: `{ repositoryIds, credentialId, pathRewrite? }` (`pathRewrite` is `{ from, to }`). Response: `{ rows }` from `planCredentialSwitch()` (the plan also echoes `credentialId`). |
| `POST` | `/api/repositories/connection-test` | 200 | 400, 404 | Probe a remote with `git ls-remote` (20 s timeout, `CONNECTION_TEST_TIMEOUT_MS`). Body: `{ url, credentialId? }` or `{ repositoryId }`. Response: `{ ok, category?, hint?, message }`; a failed probe is a normal 200 with `ok: false`, and messages are credential-stripped. 400 for a missing/disallowed URL (only `isAllowedCloneUrl()` schemes, no embedded credentials) or unknown credential. |

> **Route order:** the two static POST routes (`/credential-switch/preview`, `/connection-test`) are registered before every same-segment-count `:id` route; a regression test uses decoy repository IDs `credential-switch` and `connection-test`.
>
> **Error mapping (orchestrator-backed routes):** `NotFoundError` 404, `ConflictError` 409, `RemoteOperationError` 502, other errors 400 for `switch-credential` (rejected input) and 500 elsewhere. Unknown credential IDs are pre-checked as 400. All responses are credential-stripped.
>
> **Registry-only:** `PUT /:id` and `PUT /:id/credential` keep their request/response shapes and never touch clones; clone updates go through `/repoint` and `/switch-credential`.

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

> **Host-incoherence auto-clear:** when `url` is provided and changes the repository's host (as computed by `extractHost()`), any existing `CredentialId` that no longer matches the new host is automatically cleared — the response reflects the repository with `CredentialId` removed. An audit log entry is appended with `Source: 'credential-audit'` and `Operation: 'clear-credential'` (same shape as `PUT /:id/credential`'s clear operation). The check is transport-aware (host plus transport): an SSH URL clears a token credential, and an HTTPS URL clears an ssh-kind credential. It is skipped when the URL edit keeps a coherent host and transport.

### `PUT /api/repositories/:id/credential` — Assign or Clear a Credential

Associates a configured git credential with a repository, or clears any existing association.

**Request body:**

| Field | Type | Required | Description |
|---|---|---|---|
| `credentialId` | `string \| null` | **Yes** | ID of the credential to assign. Pass `null` to clear the current association. Must reference an entry in `appConfig.gitCredentials` when a string. |

**400 cases:**
- `credentialId` is not a string and not `null` (e.g. missing field, number, boolean, object).
- `credentialId` is a string that does not match any configured credential ID.
- `credentialId` references a credential whose `host` or transport (`kind`) does not match the repository URL (host/transport coherence guard). Example error: `Credential "my-cred" is configured for host "gitlab.com" but repository URL resolves to "github.com".`

**404:** repository not found.

**200 Response:** the full updated `Repository` object.

> **Null-clear semantics:** when `credentialId` is `null`, the `CredentialId` field is **removed** from the persisted repository record entirely — it is not stored as `null`. A repository with no credential has no `CredentialId` key in its JSON.

> **Host-coherence guard:** when assigning a credential, the API verifies that `credential.host` matches the hostname extracted from the repository URL. The check covers both host and transport (a token credential for an SSH URL, or an ssh credential for an HTTPS URL, is rejected) and is skipped when `credentialId` is `null` (clearing the association is always allowed). This prevents misrouted credential injection where a token for one host would be injected into git operations targeting a different host.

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

Returns the subset of configured git credentials whose `host` and transport match the repository's remote URL. Tokens are always masked before being sent to the client.

**404:** repository not found.

**200 Response shape:**

```json
{
    "credentials": [
        { "id": "github-personal", "label": "GitHub personal account", "host": "github.com", "kind": "token", "token": "***" }
    ],
    "autoSelected": "github-personal"
}
```

| Field | Type | Description |
|---|---|---|
| `credentials` | `GitCredentialEntry[]` | Credentials whose `host` matches the repository URL's hostname. Tokens are replaced with `"***"`; ssh-kind entries carry no `token` field. Each entry includes `kind`. Empty array `[]` when no credentials match the URL's host and transport. |
| `autoSelected` | `string` *(optional)* | ID of the sole matching credential. **Present only when `credentials` contains exactly one entry.** Omitted when zero or two-or-more credentials match. |

> **Transport filtering:** an HTTPS URL lists token credentials for its host; an SSH URL (e.g. `git@gitlab.example.com:org/repo.git`) lists ssh-kind credentials for its host.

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

> **Transport filtering:** as with the by-ID variant, matching uses host plus transport; a `url` from which no host can be resolved returns `{ "credentials": [] }`.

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
| `POST` | `/api/stores/:id/regenerate` | 200 | 404, 409 | Regenerate workspace artefacts of every project in the store. Response: `{ projects: [{ projectId, refreshed, failed, renderFailures }] }`; `renderFailures` is always present (empty when none) and lists `{ workspaceId, path, message }` for custom files whose variable commands failed to render. Such a workspace still counts as `refreshed`. The `regenerate` part of a materialize apply carries the same shape. |

**Trust gate:** the server has no authentication and binds to `127.0.0.1`, so `POST /api/stores/connect` enforces trust from request content. Without `trustAcknowledged: true` it answers 400 with `{ error, trustWarning, preview }` (`trustWarning` is `STORE_TRUST_WARNING`; `preview` is `null` when the folder cannot be previewed) and registers nothing. **Edit trust gate** (flow: [data-flows.md, 11b-bis. Store Re-point Trust Flow](data-flows.md#11b-bis-store-re-point-trust-flow-editstore)): `PUT /api/stores/:id` passes `trustAcknowledged` unchanged to `editStore` with no route pre-check. When the orchestrator throws `StoreTrustRequiredError` (a `path` that resolves to a different folder without `trustAcknowledged: true`), the route answers 400 with the same `{ error, trustWarning, preview }` shape as connect, where `preview` describes the new folder and is non-null; a `path` equal to the current one, or an edit of name/description only, needs no acknowledgement. Every other error keeps its `errorStatus` mapping. Success statuses: create and connect 201, everything else 200.

> Materialize preview/apply and regenerate answer 409 (`StoreUnavailableError`) for an unavailable store (folder removed, invalid marker) and 404 for an unknown one, so a client can tell "nothing to do" from "store missing". The default store still answers empty rows. Malformed `resolutions` elements answer 400. The store preview (`POST /api/stores/preview`, and the `preview` in a trust-gate 400) lists custom files with an `autoExecuting` flag marking paths that can run code when a folder is opened (advisory, never a gate). Like every state-changing API route, these answer 403 for a foreign `Host` or `Origin` and 415 without `Content-Type: application/json` (see the request guard at the top of this document).

## File Templates (`/api/templates`, `/api/stores/:storeId/templates`)

A template is a reusable file definition kept in a store (default or folder). Request bodies are camelCase (`directory`, `fileName`, `label`, `description`, `content`, `listInAgents`, `lineEnding`, the same reader as custom files); responses carry templates as stored (PascalCase: `Id`, `Directory`, `FileName`, `Label`, `Description`, `Content`, `ListInAgents`, `LineEnding`, `DateModified`; `LineEnding` is absent when never set).

| Method | Path | Success | Failure | Description |
|---|---|---|---|---|
| `GET` | `/api/templates` | 200 | — | Merged list over all available stores, **without `Content`**. Response `{ templates, unavailableStores: [{ id, name }] }`; each template adds `StoreId`, `StoreName`, `Executable`, `AutoExecuting`. Unavailable stores are skipped and named in `unavailableStores`. |
| `GET` | `/api/stores/:storeId/templates` | 200 | 404, 409 | Templates of one store (no `Content`, same entry shape as the merged list). |
| `POST` | `/api/stores/:storeId/templates` | 201 | 400, 404, 409 | Create a template. Body: `{ fileName, label, content, directory?, description?, listInAgents?, lineEnding? }`. Invalid input answers 400 and writes nothing. |
| `POST` | `/api/stores/:storeId/templates/from-custom-file` | 201 | 400, 404, 409 | Save a custom file as a new template (fresh ID, no back-reference). Body: `{ projectId, workspaceId?, fileId }`; without `workspaceId` the file is project-level. Registered before the `:templateId` routes, so a template whose ID is `from-custom-file` cannot shadow it. |
| `GET` | `/api/stores/:storeId/templates/:templateId` | 200 | 404, 409 | Read one template including `Content`. |
| `PUT` | `/api/stores/:storeId/templates/:templateId` | 200 | 400, 404, 409 | Replace the editable fields (same body as create). ID and store are kept. |
| `DELETE` | `/api/stores/:storeId/templates/:templateId` | 200 | 404, 409 | Delete; answers the removed template. |
| `POST` | `/api/stores/:storeId/templates/:templateId/resolve` | 200 | 400, 404, 409 | Read-only preview of a copy. Body: `{ projectId, directory?, fileName? }`; the target store is the project's store. Answers `{ directory, fileName, notices: { executable, autoExecuting, crossStore }, riskAcknowledgementRequired }`, never the content, and writes nothing. 400 for a bad body, a policy rejection or an invalid final path; 404 for an unknown project or template; 409 for an unavailable store. **Advisory only:** the from-template routes re-resolve on submit and remain the only risk gate. |

An unavailable store answers 409 on every per-store route (a read-only store also answers 409 on writes); an unknown store or template answers 404.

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
| `POST` | `/api/projects/:id/custom-files` | 201 | 400, 404 | Create a custom file. Body (camelCase): `{ label, fileName, content, directory?, description?, listInAgents?, lineEnding? }`. Returns the created `CustomFile`. |
| `POST` | `/api/projects/:id/custom-files/preview` | 200 | 400, 404 | Render **unsaved** content for one workspace; writes nothing. Body (camelCase): `{ workspaceId, fileName, content, directory?, lineEnding? }` (no label/description; content and location follow the save rules, reserved-name and collision checks are skipped). Answers 200 `{ ok: true, content, executable, lineEnding }` (`lineEnding` is `null` when absent, i.e. the legacy policy) or 200 `{ ok: false, issues }` for render problems (variable issues). Unknown project or `workspaceId` is 404. The rendering goes through `renderCustomFileForWorkspace` only (the function the write path uses), so the preview equals what `writeCustomFiles` writes. Registered before the `:fileId` routes; only registered when `registerProjectRoutes` receives `appConfig`. |
| `POST` | `/api/projects/:id/custom-files/from-template` | 201 | 400, 404, 409 | Copy a template into this project as an independent custom file (fresh `Id`, no provenance, verbatim content). Body: `{ templateStoreId, templateId, directory?, fileName?, acknowledgeRisk? }` (no `mode`). Answers 201 with the created `CustomFile` plus `notices: { executable, autoExecuting, crossStore }`. The handler resolves the template once (`resolveForUse`); the risk gate, `notices` and the copy all use that one result. **Risk gate (D3):** a flagged (executable or auto-executing, evaluated on the final path) template from a folder store is refused with 400 unless `acknowledgeRisk: true`; shebang content flags a file as executable on any path, so a path override cannot lift the requirement; default-store or unflagged templates need none. Collisions, reserved names and limits answer 400 as for add; unknown project/workspace/template/store 404; unavailable store 409. The project's workspaces are re-synced best-effort; a failure is logged as a warning and does not change the response. Registered before the `:fileId` routes. |
| `PUT` | `/api/projects/:id/custom-files/:fileId` | 200 | 400, 404 | Replace a custom file's editable fields (same body as `POST`). If `directory` or `fileName` changed, the old on-disk copies are removed from every workspace first. |
| `DELETE` | `/api/projects/:id/custom-files/:fileId` | 204 | 404 | Delete the definition and its copies in every workspace (empty directories are pruned). |
| `POST` | `/api/projects/:id/custom-files/:fileId/transfer` | 201 | 400, 404 | Copy or move the file to another project. Body (camelCase): `{ mode: 'copy'\|'move', targetProjectId, directory?, fileName? }` (`directory`/`fileName` override the path in the target). Returns the created `CustomFile` (new `Id`). A copy may target the same project with a different path; a move to the same project is a 400. The target is validated like `POST` (path collision, reserved names, limits). A move removes the source project's on-disk copies; both projects are re-synced (best-effort, logged `warning`). |
| `GET` | `/api/projects/:id/directives` | 200 | 404 | List the project-wide agent directives (array of stored directive records, PascalCase; empty when none). |
| `POST` | `/api/projects/:id/directives` | 201 | 400, 404 | Add a project-wide directive. Body (camelCase): `{ text }`. Returns the created directive. Best-effort `refreshProjectIndexes(projectId)`. |
| `PUT` | `/api/projects/:id/directives/:directiveId` | 200 | 400, 404 | Replace a directive's text. Body: `{ text }`. Returns the updated directive. Best-effort `refreshProjectIndexes(projectId)`. |
| `DELETE` | `/api/projects/:id/directives/:directiveId` | 204 | 400, 404 | Delete a directive. 404 for an unknown project or directive. Best-effort `refreshProjectIndexes(projectId)` after a successful delete only. |
| `PUT` | `/api/projects/:id/repositories/:repoId/role` | 200 | 400, 404 | Set or clear the repository's "Role / relations" text for this project. Body: `{ role }` (empty string clears). Response: `{ role }` (the stored text, empty when cleared). 404 for an unknown project or a repository not listed on it. Best-effort `refreshProjectIndexes(projectId)`. |

**Directives and roles (validation and regeneration):** directive routes call `ProjectManager` with project scope (`{ kind: 'project' }`); validation is the manager's (single paragraph, length and count limits, case-insensitive uniqueness, no generated-marker text — see `constraints.md`), so a violation is a 400, and a `NotFoundError` is a 404. A missing or non-string `text`/`role` field is a 400. Project-scope mutations refresh every workspace's index files via `refreshProjectIndexes()` (index-only; no `.code-workspace`, custom files or repository-info sync) because project directives and roles appear in every workspace's `AGENTS.md`/`README.md`. The refresh is best-effort: a failure is logged as a `warning` (Source: `'workspace-index'`) and never changes the response. `GET /api/projects/:id` returns `Directives` and `RepositoryRoles` as part of `ProjectData` (absent on legacy records).

**Custom-file `lineEnding`:** optional `'lf'` or `'crlf'` on create/update bodies (custom files and templates); any other value is a 400. It is stored as `LineEnding` and returned as stored (absent when not set). Stored content is never rewritten; the setting applies only when the file is written into a workspace.

**Preview body (`readCustomFilePreviewBody`):** the body reader for the rendered-preview routes: `{ content, fileName, directory?, lineEnding?, workspaceId? }`. `content` and `fileName` are required strings; `workspaceId` is required only on the project-level route; there is no label or description. 400 for a missing/non-string field, an invalid `lineEnding`, content over 256 KB or containing NUL, a file name with a separator or `..`, or an invalid/absolute directory. Reserved-name and path-collision checks are skipped.

**Custom-file validation (400):** `label` and `fileName` required; `fileName` has no path separators; `directory` is relative to the workspace root (no leading `/`, drive letter, `.`/`..`/empty segments, characters `< > : " | ? *`, Windows-reserved names); the path must not be `README.md`/`AGENTS.md`/`CLAUDE.md` at the root, may point into a repository folder (only files Paralizer created are overwritten; a pre-existing file is never touched), and must be unique (case-insensitive) among the project's custom files; content is UTF-8 text without NUL, max 256 KB. Every mutation then syncs all workspaces through the artefact choke-point (best-effort: a failure is logged as a `warning` and does not change the response).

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
| `GET` | `/api/projects/:id/workspaces/:wid/custom-files` | 200 | 404 | List the custom files of this workspace only (array of `CustomFile`, PascalCase; empty when none). |
| `POST` | `/api/projects/:id/workspaces/:wid/custom-files` | 201 | 400, 404 | Create a workspace custom file. Body (camelCase, same as the project route): `{ label, fileName, content, directory?, description?, listInAgents?, lineEnding? }`. Returns the created `CustomFile`. |
| `POST` | `/api/projects/:id/workspaces/:wid/custom-files/preview` | 200 | 400, 404 | Same as the project preview route, for the workspace in the path (body has no `workspaceId`: `{ fileName, content, directory?, lineEnding? }`). Unknown project or workspace is 404. Registered before the `:fileId` routes. |
| `POST` | `/api/projects/:id/workspaces/:wid/custom-files/from-template` | 201 | 400, 404, 409 | Copy a template into this workspace as an independent custom file (fresh `Id`, no provenance, verbatim content). Body: `{ templateStoreId, templateId, directory?, fileName?, acknowledgeRisk? }` (no `mode`). Answers 201 with the created `CustomFile` plus `notices: { executable, autoExecuting, crossStore }`. The handler resolves the template once (`resolveForUse`); the risk gate, `notices` and the copy all use that one result. **Risk gate (D3):** a flagged (executable or auto-executing, evaluated on the final path) template from a folder store is refused with 400 unless `acknowledgeRisk: true`; shebang content flags a file as executable on any path, so a path override cannot lift the requirement; default-store or unflagged templates need none. Collisions, reserved names and limits answer 400 as for add; unknown project/workspace/template/store 404; unavailable store 409. Only this workspace is regenerated, best-effort; a failure is logged as a warning and does not change the response. Registered before the `:fileId` routes. |
| `PUT` | `/api/projects/:id/workspaces/:wid/custom-files/:fileId` | 200 | 400, 404 | Replace a workspace custom file's editable fields. If `directory` or `fileName` changed, the old copy is removed from this workspace first. |
| `DELETE` | `/api/projects/:id/workspaces/:wid/custom-files/:fileId` | 204 | 404 | Delete the definition and its copy in this workspace (empty directories are pruned). |
| `POST` | `/api/projects/:id/workspaces/:wid/custom-files/:fileId/transfer` | 201 | 400, 404 | Copy or move the file to another workspace **of the same project**. Body: `{ mode: 'copy'\|'move', targetWorkspaceId, directory?, fileName? }`. Returns the created `CustomFile`. Same rules as the project route (same-workspace copy needs a different path; same-workspace move is a 400). A move removes the source workspace's copy; both workspaces are regenerated. |
| `POST` | `/api/projects/:id/workspaces/:wid/setup` | 200 | 404, 500 | Initialize workspace on disk (clone repos, generate .code-workspace file). 404 when the project or workspace is not found. 500 on orchestrator failure. |
| `POST` | `/api/projects/:id/workspaces/:wid/regenerate-workspace-file` | 200 | 400, 404, 500 | Regenerate the workspace's full artefact set — the `.code-workspace` file and the three generated index files (`README.md`, `AGENTS.md`, `CLAUDE.md`) — from the current repository list, without cloning. Calls `WorkspaceArtifactsOrchestrator.regenerateWorkspace()` (see `api-surface.md`). Workspace folder must already exist on disk (400 if absent). Body: none. Response: `{ success: true }`. The path is unchanged from its original `.code-workspace`-only behaviour, to preserve the existing `api.js` client method and health `fixAction` contract. |
| `GET` | `/api/projects/:id/workspaces/:wid/health` | 200 | 404 | Fetch the health report for a workspace. Returns `{ healthy: boolean, issues: Array<{ type: string, severity: string, message: string, fixAction: string, repositoryId?: string }> }`. Uninitialized workspaces return `{ healthy: true, issues: [] }`. 404 if project or workspace ID is unknown. See **Health Issue Types** below. |

**Workspace custom files:** the file is written into the route's workspace only; every mutation then calls `regenerateWorkspace(projectId, wid)` (best-effort, logged `warning`, Source `'workspace-index'`, never changes the response), after `removeWorkspaceCustomFileCopy()` for a moved/renamed/deleted file. Body validation is shared with the project route (`src/server/custom-file-body.ts`) and the field rules are the project **Custom-file validation** below, plus: the path must differ (case-insensitively) from every project custom file and from the workspace's other files (400). An unknown project, workspace or file is a 404. Project-level `POST`/`PUT` likewise reject a path already used by any workspace file.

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

Manage named git credential entries stored in the `gitCredentials` array within `config.json`. Each entry has a unique `id`, a human-readable `label`, a `host`, and a `kind` (`token` or `ssh`). A `token` entry also carries a `token`; an `ssh` entry carries an optional `sshUser` and `sshPort` and no secret. Changes take effect immediately (no server restart required) and are persisted to disk.

**Public shape:** every response is built with `credentialToPublic()` (via `buildMaskedCredentials()`): `{ id, label, host, kind, token? (masked), sshUser?, sshPort? }`. `ssh` entries expose no secret.

**Token masking:** tokens are never returned in full. The response always shows `****` followed by the last 4 characters (e.g. `****abc1`). Tokens shorter than 4 characters are fully masked as `****`.

**Audit logging:** when the server is started with an `ErrorLogManager` (always the case in production), every credential mutation is recorded as an `audit`-severity audit log entry with `Source: 'credential-audit'`. The entry includes the credential `id`, `label`, and `host`, but never the token. See [Audit log entries for credential mutations](#audit-log-entries-for-credential-mutations) below.

| Method | Path | Success | Error Codes | Description |
|---|---|---|---|---|
| `GET` | `/api/config/credentials` | 200 | — | List all configured credentials with masked tokens. |
| `PUT` | `/api/config/credentials` | 200 | 400 | Add or update a single credential entry. Body: `{ id?, kind?, label, host?, token?, sshUser?, sshPort? }`. |
| `DELETE` | `/api/config/credentials/:id` | 200 | 404 | Remove a single entry by its `id`. |

### `PUT /api/config/credentials` — Request Body

| Field | Type | Required | Description |
|---|---|---|
| `id` | `string` | No | Unique identifier for the entry. When omitted, an ID is auto-generated from `label` as a kebab-case string (e.g. `"My Token"` → `"my-token"`). When the generated ID is already in use, a numeric suffix is appended (`-2`, `-3`, …). When provided and it matches an existing entry, that entry is **updated in-place** (upsert) — on this update path `host` and `token` are optional and default to the existing stored values. When provided and no existing entry matches, a new entry is created with that ID (create-with-explicit-id path — `host` and `token` are required). |
| `label` | `string` | **Yes** | Human-readable display name (e.g. `"GitHub personal account"`). Must be a non-empty string. |
| `host` | `string` | **Yes (create)** / No (update) | Hostname this credential applies to (e.g. `"github.com"`). Must be a non-empty string. Must not contain `/`, `\`, null bytes, or whitespace — these characters are rejected with HTTP 400. Omitting `host` on the update path retains the existing value. See [constraints § Hostname Format](constraints.md#hostname-format-host-field). |
| `kind` | `'token' \| 'ssh'` | No | Credential kind. Defaults to `token` on create and to the existing entry's kind on update. An update that supplies a different `kind` than the stored one is rejected with 400 (kind is immutable). |
| `token` | `string` | **Yes (create, `token` kind)** / No (update) | Personal Access Token or other credential string. Must be a non-empty string. Omitting `token` on the update path retains the existing value. Not valid for `ssh` entries. |
| `sshUser` | `string` | No (`ssh` kind only) | SSH login user. Must match `^[A-Za-z_][A-Za-z0-9_.-]*$` (no leading dash) and be within the length limit. Omitting it on update retains the stored value; `null` clears it. |
| `sshPort` | `number` | No (`ssh` kind only) | SSH port, an integer from 1 to 65535. Omitting it on update retains the stored value; `null` clears it. |

Kind-specific fields are validated by the kind's `parseFields()` (`src/config/credential-kinds.ts`); failures are returned as field-specific 400 messages of the form `Invalid field "<name>": ...`.

**400 cases:** missing or invalid `label`; unknown `kind`; `kind` differing from an existing entry's kind; invalid `sshUser`/`sshPort` or a field that does not belong to the entry's kind; missing `host` or (for `token` kind) `token` on the create path; `host` contains `/`, `\`, null bytes, or whitespace; `id` present but empty or not a string.

### `GET /api/config/credentials` Response

Returns a `GitCredentialEntry[]` array with tokens masked. An empty array `[]` is returned when no credentials are configured.

```json
[
    { "id": "github-personal", "label": "GitHub personal account", "host": "github.com", "kind": "token", "token": "****abc1" },
    { "id": "gitlab-work",     "label": "GitLab work account",     "host": "gitlab.com", "kind": "token", "token": "****xyz9" },
    { "id": "gitlab-ssh",      "label": "Internal GitLab (SSH)",   "host": "git.example.com", "kind": "ssh", "sshUser": "git", "sshPort": 22 }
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

**Request body (create an `ssh` credential — no secret):**
```json
{ "kind": "ssh", "label": "Internal GitLab (SSH)", "host": "git.example.com", "sshUser": "git", "sshPort": 22 }
```

**Request body (label-only update — retain existing host and token):**
```json
{ "id": "github-personal", "label": "My Renamed Token" }
```

**Response** (full masked array after update):
```json
[
    { "id": "github-personal", "label": "GitHub personal account", "host": "github.com", "kind": "token", "token": "****oken" }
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
| `Message` | Human-readable summary including `id`, `kind`, `label`, and `host` — **never the token** |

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

## Variables (`/api/variables`)

| Method | Path | Success | Failure | Description |
|---|---|---|---|---|
| `GET` | `/api/variables/builtins` | 200 | — | Help data for custom-file variable commands. Answers `{ variables: [{ name, description, safety }], commands: [{ name, usage }] }`; variable names are given without the `$`, `commands` lists the variable commands (e.g. `showvar`) with their usage. Projected from the built-in variable registry and the command registry. |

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
