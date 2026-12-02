# Models - Overview
```
// Structure of documents
└── src/
    └── models/
        └── README.md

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
---
**File Statistics**
- **Size**: 6.94 KB
- **Lines**: 48
File: `modules/models/overview.md`
