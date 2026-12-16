
# Plan — Milestone 2 Project Stores: Rework 1

## Plan Audit Cycles
- Audits: 1 (Sonnet 5.5 ×1) — Plan Auditor v1.15.0
- Architectural Reviews: 1 (Sonnet 5.5 ×1) — Plan Architect Reviewer v2.7.0

## Prior Project Context

- **Milestone 2** (`docs/agents/implementation-history/2026-11-25-milestone-2-project-stores/`) completed 23/23 work packages. Its synthesis is the input of this plan. Its strategic recommendations are followed here: errors map to HTTP status by `instanceof ConflictError`, so the new 409s need no helper change; one deps object per orchestrator; alias translation stays at the `FolderProjectStore` boundary; the trust gate is enforced by request content in the orchestrator; and the `parseProject`/`StoreFileSource` seam and the `FolderProjectStore` write funnel are kept intact for Milestone 3.
- **No Milestone 3 plan exists yet.** The synthesis suggested seeding M3 with deferred items 1 and 3. No M3 plan or stub exists, so all of them are handled here. That gives M3 a clean base: an unavailable store answers 409 everywhere, every CLI group reads the same registry, and `guardedStorePath` plus the marker reader are shared for M3's git working-tree writes.
- **Lost artefact.** The M2 `security-review.md` was never committed. The low findings L-1..L-6 are reconstructed from the CHANGELOG `Security:` line and the WP-019/020/023 audit comments (see `research-brief.md`).
- **Insights applied:** d20f3cea (state the equality contract of every reused path-guard function), f368f6d7 (guards that assume an existing root), cdcc6460 (extract shared primitives before their next consumer), 406d0a37 (test-helper JSDoc), c95184f8 (route ordering).

## Knowledge Base Reconciliation

| Insight ID | Title | What the plan overtakes | Executed by |
|------------|-------|-------------------------|-------------|
| 18d6e176-e110-40f6-9d06-af20adf2bb02 | CHANGELOG keeps a single bare "Unreleased" heading; package.json version does not track it | The insight says entries go under a bare "Unreleased" heading and that `package.json` never tracks the changelog. Step 14 again adds entries under `## v1.7.0 - **WIP; UNRELEASED**`, with `package.json` at 1.7.0, as M1 and M2 did. The insight describes a retired practice. M2 already reported it, and it is still unchanged. | Ledger Knowledge Curator v1.4.2 (Targeted Reconciliation) |

## Summary

This plan addresses the actionable items of the Milestone 2 synthesis (`docs/agents/implementation-history/2026-11-25-milestone-2-project-stores/synthesis.md`):

- **Correctness gaps.** Materialize and regenerate for an unavailable store return an empty 200 today; they will return 409 `StoreUnavailableError`. The four older CLI groups will use the shared, `PARALIZER_CONFIG_PATH`-aware store services.
- **Low security findings.** The plan closes L-1 to L-5: an `ssh://` user starting with `-`; auto-executing config paths not flagged in the trust preview; store move and regenerate not audit-logged; re-pointing a store without a trust acknowledgement; and no store-wide or Name/Description caps. It also strips terminal control characters from CLI previews and validates materialize `resolutions` at the route. L-6 (a check-to-use race open to local attackers) is documented as an accepted risk.
- **Consolidation.** The plan dedupes the store path guard, overlap check and marker reader into shared modules, makes `FolderProjectStore` `locations` required, removes duplicated location resolution in `ProjectManager`, and moves request-body parsing into one shared helper.
- **Cleanup, tests and docs.** It fixes the GUI items (shared `DEFAULT_STORE_ID`, no module-level store state, materialize dialog validation and busy state, alias form that keeps its input), closes the listed test gaps, and brings the docs up to date.

Release decisions (items 12 and 13) stay with the owner (see Human Actions).

## Architectural Context

The layering is Storage → Models → Error Log → Git → Orchestration → Server → CLI (`AGENTS.md` §5).

- **Store models** (`src/models/store/`). `StoreRegistry` rebuilds every backend on each call: `DefaultProjectStore` first, then one `FolderProjectStore` per registration. Reading is stateless on purpose; M3 relies on it. `FolderProjectStore` reads through the private `guardedStorePath`. Parsing is pure: `parseProject` over `StoreFileSource`, in `store-project-file.ts`.
- **`ProjectManager`** (`src/models/project/project.manager.ts`) resolves a project's owning store through `registry.locate()`, throws `StoreUnavailableError`/`StoreReadOnlyError`, and writes through `withSnapshot`.
- **Store orchestrators** (`src/orchestration/store-orchestrator.ts`, `store-materialize-orchestrator.ts`) own connect, edit, disconnect, alias, preview, materialize and regenerate. They write `store-audit` entries through private helpers.
- **REST.** `src/server/routes/stores.ts` and `projects.ts` are thin adapters. They map errors with `errorStatus` from `src/server/requestUtils.ts`. `checkLocalRequest` (`src/server/request-guard.ts`) runs before routing.
- **CLI.** `src/cli/store-services.ts` `createStoreServices()` wires the registry with `getConfigPath()` for `storage` and `regenerate`. The other four groups build their own graph.
- **GUI.** Vanilla ES modules: Settings › Storage tab (`views/settings-storage.js`), dashboard store select and badge (`views/dashboard.js`), project Storage section, and the `components/store-*.js` dialogs. Shared constants live in `gui/public/js/utils/constants.js`.

## Approach / Architecture

1. **Shared store primitives.**
   - `pathsOverlap(a, b)` moves to `src/utils/path-guard.ts`. It is a generic primitive, and equality counts as overlap.
   - `guardedStorePath` and `StorePathError` move to a new `src/models/store/store-path.ts`. They encode the store contract: `/`-separated, store-relative paths with no symlink component.
   - A new `readStoreMarkerAt(root)` in `src/models/store/store-marker.ts` returns a result union. Both `FolderProjectStore.computeStatus()` and `StoreOrchestrator.previewStore()` use it, so the preview inherits the stricter symlink refusal.
   - `FolderProjectStore`'s `locations` becomes required (fail-closed).
2. **One unavailable-status classification.** `UNAVAILABLE_STORE_STATUSES` (new, in `store.types.ts`) plus `isUnavailableStoreStatus()` replace the hand-listed pair in `ProjectManager`. The materialize orchestrator gains `requireReadableFolderBackend(storeId)`, which throws `StoreUnavailableError`. Preview, apply and regenerate all call it before reading.
3. **`ProjectManager` resolution helper.** A private `requireLocatedBackend(id, notFoundMessage)` returns the available backend. `loadProject`, `assertWritable`, `remove` and `rename` use it; `rename` makes a single lookup. `renameWorkspace` validates `newId` with `isValidWorkspaceId`.
4. **Caps (L-5) at every write entry and at store read.**
   - New constants: `MAX_PROJECT_NAME_LENGTH`, `MAX_PROJECT_DESCRIPTION_LENGTH` and `MAX_WORKSPACE_DESCRIPTION_LENGTH` in `src/config/config.constants.ts`, and `STORE_MAX_PROJECTS` in `store-project-file.ts`.
   - The store parser reports over-cap values as problems.
   - `serialiseProject` throws on over-cap values, so a move into a store fails cleanly.
   - `ProjectManager.create/update` and `WorkspaceManager` create/update reject over-cap input.
   - The throwing sites share one length rule, a new `assertMaxLength(value, max, label)` in `src/utils/description.ts`, which `normalizeDescription` also adopts. The rule checks length only and does not trim, so persisted values are unchanged.
   - `FolderProjectStore.list()` stops at `STORE_MAX_PROJECTS` and reports one problem.
   - Default-store reads are not re-validated, so existing data and the byte oracle are unaffected.
   - The marker `Name` must be non-blank after trimming.
5. **Trust and audit (L-2, L-3, L-4).**
   - **L-2.** `StorePreviewCustomFile` gains `autoExecuting: boolean`, computed by a new `isAutoExecutingConfigPath(relativePath)` in `src/models/store/store-trust.ts`, beside `STORE_TRUST_WARNING`. Which paths run code when opened is a trust classification, and `src/models/file-definition.ts` describes itself as scope-neutral path rules, so the list belongs with the trust texts. It checks a documented constant list: editor tasks and settings, workspace files, Claude/MCP/agent settings, direnv, devcontainer, and hook folders. Its JSDoc states that the list is a heuristic aid, not a gate: the trust warning stays the real gate. The CLI and GUI previews mark these files.
   - **L-4.** `editStore` with a path change requires `trustAcknowledged === true` (a new `EditStoreInput.trustAcknowledged`). The orchestrator alone decides what counts as a re-point (the resolved path differs). Without the acknowledgement it throws a new typed `StoreTrustRequiredError` (in `store-orchestrator.ts`, beside `StorePreview`), which carries `warning` (`STORE_TRUST_WARNING`) and the `preview` of the new folder that `editStore` has already computed. After the re-point it calls `registry.acknowledge(id)`. REST `PUT /api/stores/:id` catches the error and answers 400 with `{ error, trustWarning, preview }`, the same shape as connect. CLI `storage edit --path` catches it, prints the warning and preview, and exits 1; `--trust` passes the acknowledgement. Neither surface pre-checks, so a `path` equal to the current one needs no acknowledgement on any surface.
   - **L-3.** `StoreOrchestrator.moveProject` audits `move-project`. `regenerateStore` audits `regenerate-store` with counts. REST `PUT /api/projects/:id/store` goes through `StoreOrchestrator.moveProject`.
   - **L-1.** `isSafeStoreRepositoryUrl` rejects an `ssh://` username starting with `-`.
6. **Terminal-safe CLI output, sanitised at the sink.** A new `src/utils/terminal-text.ts` exports two functions:
   - `toTerminalSafe(text)` replaces every C0 control character except LF (so TAB, CR, ESC and NUL), DEL and every C1 control character with visible `\xNN` escapes. LF is kept because the sink receives joined multi-line text, and escaping it would flatten every output.
   - `toJsonTerminalSafe(json)` replaces raw DEL and C1 characters in serialised JSON with `\u00NN` escapes. `JSON.stringify` already escapes C0 inside strings but emits DEL and C1 raw. The `\u00NN` form is valid JSON and parses back to the identical value, so it is lossless.

   `runStorageCommand` wraps the injected writers once, before dispatch: `out` and `err` pass through `toTerminalSafe`, and a new internal `writeJson(value)` channel writes `toJsonTerminalSafe(JSON.stringify(value, null, 2))` through the raw `out`. Every handler writes through the wrapped writers, and the three `--json` sites use `writeJson`. The formatters stay pure string builders. A line added later is safe by default, and the thrown-error path (`err`), which carries problem messages and paths, is covered as well. LF inside a store-sourced field is not escaped. It can split a line but cannot move the cursor, recolour or overwrite output, because CR and ESC are escaped. This is recorded as an accepted limit in `constraints.md`.
7. **Shared request-body helper.** `readObjectBody(req, res)` moves into `src/server/requestUtils.ts`. `readStringField` is built on it, and every route that parses an object body uses it: projects, workspaces, repositories, config, branches, repository-files, repository-info-sync and stores. The `resolutions` elements of the materialize route are validated with a new exported `parseMaterializeResolutions(value)` beside `MaterializeResolution`. The unused `_errorLogManager` parameter of `registerStoreRoutes` and the double `errorStatus` call are removed.
8. **One layered CLI service graph.** `src/cli/store-services.ts` gains a new `createCoreServices()` returning `CoreServices`: `config`, `repositoryManager`, `repositoryFileManager`, the `configPath`-aware `registry`, `projectManager`, `errorLogManager`, `repositoryInfoSync` and `artifacts`. `createStoreServices()` composes on top of it and adds the two store orchestrators. The four older `createDefault*Deps()` factories take only the core, while `storage` and `regenerate` keep the full set. All CLI groups therefore share the `configPath` registry and the error log, and none builds services it does not use. The store layer is the place for M3's git services. All constructors are side-effect free (see the research brief), so the split is about clear ownership, not startup cost.
9. **GUI cleanup.**
   - `DEFAULT_STORE_ID` and `KEBAB_CASE_PATTERN` go into `utils/constants.js`.
   - `renderProjectGrid` receives `stores` as a parameter, and the module-level `_stores` is removed.
   - The materialize dialog validates each local ID against `KEBAB_CASE_PATTERN` before Apply.
   - The Materialize button shows a busy state while the dialog loads.
   - The alias add form keeps its typed values on re-render and clears only after a successful add.
   - The preview renderer shows the auto-executing marker.

## Rationale

- **Fix the contract, not the docs.** The materialize orchestrator's JSDoc already promises `StoreUnavailableError`. Making the code honour it removes the `rest-api.md` "Known gap" and needs no new error type.
- **Classification in one place.** The unavailable statuses are currently hand-listed twice and forgotten once. A named set prevents the next store-aware caller from missing them. Consumers: `ProjectManager` (2 sites) and the materialize orchestrator; M3 pull will be a fourth.
- **Primitives before the next consumer.** M3 writes into the store as a git working tree and previews pulls. Extracting `guardedStorePath` and `readStoreMarkerAt` now follows insight cdcc6460 and removes the weaker duplicate reader today.
- **Fail-closed locations.** Both production callers already pass `locations`. Making it required turns a forgotten argument into a compile error, matching the deps-object principle of the M2 synthesis.
- **Caps on write and read.** A cap enforced only on read would let a user create a project that disappears once moved into a store. Enforcing at write entries plus `serialiseProject` keeps both directions consistent. Default-store data is not re-validated on read, so no existing install changes.
- **Re-point = connect.** Pointing an existing registration at another folder brings in content just as connecting does. The same gate and response shape keep the clients simple. The GUI has no path edit, so only REST and the CLI change.
- **The orchestrator decides what a re-point is.** Only `editStore` resolves both paths, so only it knows whether a `path` really changes the folder. A typed `StoreTrustRequiredError` carrying the warning and preview lets REST and the CLI translate the refusal without re-deriving it. A route pre-check would also fire for a `path` equal to the current one, where the orchestrator lets the edit through.
- **Sanitise at the sink.** A per-call-site escape cannot guarantee AC-09: the `storage` handlers already print store IDs, alias IDs, paths and problem messages outside the formatters. One wrap of the injected writers covers every present and future line, including the thrown-error path.
- **Layered CLI graph.** Sharing one graph fixes the `PARALIZER_CONFIG_PATH` divergence. Splitting it into a core layer and a store layer keeps the four older groups from building store orchestrators they never call, and gives M3 a layer to extend.
- **Audit at the orchestrator.** The REST move route bypassed the orchestrator. Routing it through `StoreOrchestrator.moveProject` gives one audited path for the CLI and REST.
- **`StoreRegistry` memo rejected.** There is no measured slowness, and a cache would break the stateless re-read M3 depends on (Structural Improvements).
- **New abstractions and their consumers:**
  - `store-path.ts`: `FolderProjectStore` now, the M3 write funnel next.
  - `readStoreMarkerAt`: `FolderProjectStore` and `StoreOrchestrator`.
  - `pathsOverlap`: `FolderProjectStore` (status, `writeMarker`) and `StoreOrchestrator.createStore`.
  - `isAutoExecutingConfigPath`: store preview now; M3's pull preview next (it previews incoming store content the same way).
  - `StoreTrustRequiredError`: the REST edit route and CLI `storage edit` now; M3's pull gate next.
  - `toTerminalSafe` / `toJsonTerminalSafe`: the `storage` output sink now; any CLI group that echoes store or teammate text later.
  - `createCoreServices()`: the four older CLI groups and `createStoreServices()`.
  - `assertMaxLength`: `serialiseProject`, `ProjectManager` create/update, `WorkspaceManager` create/update and `normalizeDescription`.
  - `readObjectBody`: about 18 route sites.
  - `parseMaterializeResolutions`: the route now and the CLI `buildResolutions` cross-check.
  - `UNAVAILABLE_STORE_STATUSES`: 3 sites.

  None is speculative.

## Considered Alternatives

| Decision | Chosen Shape | Alternatives Considered | Trade-Off Summary |
|----------|--------------|-------------------------|-------------------|
| Unavailable store in materialize/regenerate | Orchestrator throws `StoreUnavailableError` (409) | (a) Route checks `registry.describe()` before calling; (b) return `{ unavailable: true }` in a 200 body | The orchestrator is shared by the CLI and REST, so (a) leaves the CLI wrong. (b) keeps clients unable to tell the cases apart by status, and contradicts the JSDoc. |
| Home of `guardedStorePath` | New `src/models/store/store-path.ts` | (a) `src/utils/path-guard.ts`; (b) export from `folder-project-store.ts` | Its contract (store-relative `/` paths, no symlink component) is store-specific, while path-guard holds generic primitives. (b) would make M3 depend on the backend module just for a guard. |
| Marker reader | `readStoreMarkerAt(root)` result union in `store-marker.ts` | Keep two readers; make the orchestrator construct a `FolderProjectStore` just to read the marker | One reader with the strict symlink policy; the union lets each caller keep its own message wording and status codes. |
| Trust on re-point (L-4) | Same `trustAcknowledged` gate and 400 shape as connect, then `acknowledge()` | (a) Separate `/repoint` endpoint; (b) forbid re-point entirely (disconnect + connect) | (a) duplicates the edit validation. (b) loses the M2 feature of keeping local notes and aliases on a moved folder. |
| Re-point refusal signal | Typed `StoreTrustRequiredError` (carries `warning`, `preview`) thrown by `editStore`; REST and CLI catch it | (a) Plain `Error` plus a re-point pre-check in the route and the CLI; (b) place the class in `src/errors.ts` and map it in `errorStatus` | (a) makes two layers decide "is this a re-point" and they disagree on an unchanged `path`. (b) would make the cross-layer `errors.ts` depend on the orchestration `StorePreview` type; orchestration-local error classes are the established home (`repository-info-sync.ts`, `repository-main-folder.ts`), and the route needs the extra body fields, so the status mapping stays in the route catch. |
| Caps (L-5) | Caps at write entries + `serialiseProject` + store parser; no re-validation of default-store reads; one shared `assertMaxLength` | (a) Parser-only caps; (b) route every write through `normalizeDescription` | (a) lets a local project become unreadable after a move into a store. (b) trims stored values and would change persisted bytes; only the length rule is shared. |
| Auto-executing paths (L-2) | Flag in preview (`autoExecuting`), keep allowed | Reject such paths in store files | Teams legitimately share `.vscode/settings.json` and similar files. The trust decision needs visibility, not a ban. |
| Home of the auto-executing list | `src/models/store/store-trust.ts` beside `STORE_TRUST_WARNING` | `src/models/file-definition.ts` beside `isExecutableFile` | `file-definition.ts` is documented as scope-neutral path rules; "runs on open" is a trust classification and moves with the trust texts. |
| CLI output sanitising | Mode-aware sink: `runStorageCommand` wraps `out`/`err` with `toTerminalSafe` (LF kept) and routes JSON through `writeJson` (`toJsonTerminalSafe`) | (a) Escape per line in each formatter and handler; (b) sanitise at parse time in the store parser; (c) escape LF too, per field at each interpolation | (a) already misses lines outside the formatters, and every new line must remember the call. (b) would alter stored data and fingerprints. (c) needs per-field call sites again; an unescaped LF can only split a line, since CR and ESC are escaped. |
| CLI services | Layered: `createCoreServices()` for every group, `createStoreServices()` composed on top for `storage`/`regenerate` | (a) Grow `createStoreServices()` and use it everywhere; (b) pass a `configPath` registry into each factory separately | (a) makes every group build store orchestrators it never uses and turns the factory into a catch-all. (b) leaves four copies that drift. The layering shares one graph and wires the error log the older groups lacked (M2 Deferred Item 8). |
| `StoreRegistry` rebuild cost | Keep stateless; no memo | Per-call or TTL memo | No measured cost, and a cache breaks M3's "pull is visible immediately" seam. |
| Per-session token header on store routes | Deferred | Implement now | The request guard already blocks cross-site writes and DNS rebinding. A token needs GUI bootstrap changes for marginal gain against local same-user attackers, who already own the config. |

## Pattern Alignment

- **Follows** the typed-error → status mapping (`src/server/requestUtils.ts` `errorStatus`); no new mapping code.
- **Follows** one deps object per orchestrator (`StoreOrchestratorDeps`, `StoreMaterializeOrchestratorDeps`); no new constructor parameters.
- **Follows** the private `audit()`/`log()` helpers with `STORE_AUDIT_SOURCE` for the new `move-project` and `regenerate-store` entries (`src/orchestration/store-orchestrator.ts`, `store-materialize-orchestrator.ts`).
- **Follows** `STORE_MAX_*` constants beside the parser (`src/models/store/store-project-file.ts`) and description limits in `src/config/config.constants.ts` (`MAX_STORE_DESCRIPTION_LENGTH`).
- **Follows** generic path primitives in `src/utils/path-guard.ts`, each documented with its equality contract (insight d20f3cea).
- **Follows** shared GUI values in `gui/public/js/utils/constants.js`.
- **Follows** the connect trust-gate response shape (`src/server/routes/stores.ts` connect handler) for the re-point gate.
- **Follows** orchestration-local typed errors (`SyncPreconditionError` and siblings in `src/orchestration/repository-info-sync.ts`, `MainFolderPreconditionError` in `src/orchestration/repository-main-folder.ts`) for `StoreTrustRequiredError`.
- **Follows** the deps-injected `out`/`err` writers of the CLI groups (`src/cli/storage.ts` `StorageCliDeps`): the sink wraps the injected writers, so tests keep injecting plain capture functions.
- **Follows** trust texts living in `src/models/store/store-trust.ts` for the auto-executing path list.
- **Follows** the shared description rule in `src/utils/description.ts` for `assertMaxLength`.
- **Departs** from "route files own their body parsing": `readObjectBody` becomes shared in `requestUtils.ts`. Justified by two private copies plus about 17 inline copies of the same 10 lines.
- **Departs** from adding positional parameters to `registerProjectRoutes`: it gains one more (`storeOrchestrator`), which keeps the existing signature style. Converting it to an options object is rejected in Structural Improvements.

## Structural Improvements

| Structure | Observation | Decision | Reason |
|-----------|-------------|----------|--------|
| `src/models/store/folder-project-store.ts` `overlaps()` / `src/orchestration/store-orchestrator.ts` `overlaps()` | Identical private copies | Promoted to step 1 | Shared `pathsOverlap` in `path-guard.ts` |
| `src/orchestration/store-orchestrator.ts` `readMarkerAt()` | Weaker duplicate of `FolderProjectStore` marker read | Promoted to step 1 | One strict reader before M3 adds a third caller |
| `src/models/store/folder-project-store.ts` private `guardedStorePath` | Needed by M3 write paths | Promoted to step 1 | M2 handoff seam 7; insight cdcc6460 |
| `FolderProjectStore` optional `locations` | Overlap check fails open | Promoted to step 2 | Both production callers pass it; compile-time safety |
| `src/models/project/project.manager.ts` location resolution | Repeated in `loadProject`/`assertWritable`/`remove`; double lookup in `rename` | Promoted to step 3 | Same file is edited for caps and `renameWorkspace` |
| Hand-listed `'unavailable' \|\| 'invalid-marker'` | Two sites, one missing site | Promoted to step 3 | Named set used by three callers |
| `src/models/store/store-registry.ts` backend rebuild per call | Several rebuilds per mutator | Rejected | No measured cost; statelessness is the M3 seam. Reconsider if polling profiles show it (Deferred Items). |
| `ProjectManager.now()` `new Date()` | An injectable clock would simplify tests | Rejected | Tests already work with the Date-subclass clock; an injectable clock changes the constructor for every consumer with no defect behind it. |
| `src/server/routes/*.ts` inline body parsing and two private `readObjectBody` | About 18 copies | Promoted to step 7 | Synthesis item 14; mechanical, test-covered |
| `registerStoreRoutes` `_errorLogManager` | Unused parameter | Promoted to step 7 | Same file edited for `resolutions` validation |
| `registerProjectRoutes` positional parameters | Growing to six | Rejected (convert to options object) | Touches every route test's construction for no behavioural gain; revisit when a seventh parameter is needed |
| `src/cli/{custom-files,directives,repo-files,repo-roles}.ts` factories | Duplicated graph without registry/error log | Promoted to step 9 | Synthesis item 3; M2 Deferred Item 8 |
| `src/cli/store-services.ts` single eager factory | Would become the graph for every group, including the store orchestrators they never use | Promoted to step 9 (split into `createCoreServices()` + `createStoreServices()`) | Design review Decision 3; gives M3 a layer to extend |
| `src/cli/storage.ts` output writes | About 20 `deps.out`/`deps.err` sites interpolate store-sourced text, many outside the formatters | Promoted to step 10 (one sink in `runStorageCommand`) | Design review Decision 1; per-site escaping cannot satisfy AC-09 |
| `src/server/routes/stores.ts` connect route pre-check of `trustAcknowledged` | Route decides the gate itself and `connectStore` throws a plain `Error` | Rejected | Connect always requires trust, so route and orchestrator cannot disagree; converting it to `StoreTrustRequiredError` changes a working route for no behavioural gain |
| `src/utils/description.ts` `normalizeDescription` | Length rule would be re-written at four new throwing sites | Promoted to step 4 (`assertMaxLength` extracted and reused) | Design review Decision 8; one wording, no trimming change |
| `gui/public/js/views/*.js` `DEFAULT_STORE_ID` ×3, `dashboard.js` `_stores` | Duplicated constant; module state | Promoted to step 12 | Synthesis item 8 |
| `gui/public/js/components/store-trust-warning.js` duplicated notice texts | Drift-tested duplicate of server texts | Rejected | GUI/server boundary without a build step; the drift test already guards it (Reviewer WP-022 accepted this) |

## Detailed Steps

### Phase A — Shared primitives and model hardening

1. **Shared path and marker primitives** (synthesis item 6).
   - Add `pathsOverlap(a: string, b: string): boolean` to `src/utils/path-guard.ts`. Move the body of the private `overlaps()`, and document that equality counts as overlap.
   - Create the new module `src/models/store/store-path.ts` exporting `StorePathError` and `guardedStorePath(root, relativePath)`, moved verbatim from `folder-project-store.ts`.
   - Add `readStoreMarkerAt(root: string): { ok: true; marker: StoreMarker } | { ok: false; code: StoreStatusCode | typeof STORE_PATH_REFUSED; message: string }` to `src/models/store/store-marker.ts`. It reads through `guardedStorePath`, requires an lstat regular file of at most `MAX_MARKER_BYTES`, and parses with `parseStoreMarker`. `MAX_MARKER_BYTES` (64 KiB) is currently declared privately in both `folder-project-store.ts` (L82) and `store-orchestrator.ts` (L64); export it once from `store-marker.ts` and delete both copies. Move `STORE_PATH_REFUSED` from `folder-project-store.ts` (L85) to `src/models/store/store.types.ts`, next to `StoreStatusCode` (L57), and re-export it from `folder-project-store.ts` so existing importers keep working. The move is required, not optional: `folder-project-store.ts` already imports `store-marker.ts` (L57), so `store-marker.ts` importing the constant from the backend would create an import cycle.
   - Replace both `overlaps()` copies with `pathsOverlap`. Replace the marker read in `FolderProjectStore.computeStatus()` and `readMarkerAt()` in `store-orchestrator.ts` with `readStoreMarkerAt`; the orchestrator keeps its existing thrown message texts.
2. **Required `locations`** (synthesis item 6).
   - Make the `FolderProjectStore` constructor's `locations: FolderStoreLocations` required, and remove the `?.` and `!== undefined` branches.
   - Update `src/models/store/store-registry.ts` (already passes it), `src/orchestration/store-orchestrator.ts` `openFolder` (already passes it), `src/tests/fixtures/folder-store-fixture.ts` and the three direct constructions in `src/tests/folder-project-store.test.ts`. Pass real temp `storageFolder`/`projectsFolder` values, not ones that overlap the store root.
3. **Unavailable classification and `ProjectManager` dedupe** (synthesis items 7, 1; Security WP-002).
   - Add `UNAVAILABLE_STORE_STATUSES: ReadonlySet<StoreStatusCode>` (`unavailable`, `invalid-marker`) and `isUnavailableStoreStatus(status)` to `src/models/store/store.types.ts`.
   - Use them in `ProjectManager.requireWritableStore` and `listUnavailableStores`.
   - Add a private `requireLocatedBackend(id, notFoundMessage)` and use it in `loadProject` (which keeps returning `undefined` when absent), `assertWritable`, `remove` and `rename`. `rename` uses one lookup for both data and backend.
   - In `renameWorkspace`, reject a `newId` that fails `isValidWorkspaceId` (from `src/utils/slug.ts`) with an `Error`, before loading.
4. **Caps and marker Name** (L-5; QA WP-006).
   - Add `MAX_PROJECT_NAME_LENGTH = 200`, `MAX_PROJECT_DESCRIPTION_LENGTH = 2000` and `MAX_WORKSPACE_DESCRIPTION_LENGTH = 2000` to `src/config/config.constants.ts`, and `STORE_MAX_PROJECTS = 1000` to `src/models/store/store-project-file.ts`.
   - Store parser (`parseProject`, `parseWorkspaces`): an over-cap project Name, project Description or workspace Description is a problem.
   - Add `assertMaxLength(value: string, maxLength: number, label: string): void` to `src/utils/description.ts`. It throws `Error` with the existing `"{label} exceeds the maximum length of {max} characters."` wording style and does not trim or otherwise change the value. `normalizeDescription` calls it for its own length check, keeping its message text unchanged.
   - `serialiseProject`: throw an `Error` naming the field when a value is over cap (through `assertMaxLength`).
   - `ProjectManager.create`/`update` and `src/models/workspace/workspace.manager.ts` create/update description paths: reject over-cap input through `assertMaxLength`. Values are stored exactly as given, as today. The project Name must also be non-blank after trimming, where not already enforced.
   - `FolderProjectStore.list()`: after `STORE_MAX_PROJECTS` valid entries, stop and add one problem with code `too-many-projects`. Use the same limit in `computeContentFingerprint`.
   - `parseStoreMarker`: reject a `Name` whose trimmed length is 0.
   - Existing default-store data is not re-validated on read.
5. **Safe ssh user** (L-1). In `src/models/store/repository-reference.ts` `isSafeStoreRepositoryUrl`, reject `ssh://` URLs whose `parsed.username` starts with `-`, alongside the existing hostname check.

### Phase B — Orchestrators

6. **Materialize orchestrator** (synthesis items 1, 4/L-3).
   - Add a private `requireReadableFolderBackend(storeId)` to `src/orchestration/store-materialize-orchestrator.ts`. An unknown store throws `NotFoundError`. A store whose `registry.describe(storeId).status` is in `UNAVAILABLE_STORE_STATUSES` throws `StoreUnavailableError` with a message naming the store, path and status.
   - Call it at the start of `readReferences` (so `previewMaterialize` and `applyMaterialize` are covered) and of `regenerateStore`. The default store keeps returning empty materialize rows.
   - `applyMaterialize`'s best-effort regenerate keeps reporting `regenerateError`.
   - `regenerateStore` writes one `audit` entry, `regenerate-store`, with `StoreId`, project count, refreshed count and failed count.
7. **Store orchestrator** (L-2, L-3, L-4).
   - Add `isAutoExecutingConfigPath(relativePath: string): boolean` and the exported constant `AUTO_EXECUTING_CONFIG_PATHS` to `src/models/store/store-trust.ts`, beside `STORE_TRUST_WARNING`. The JSDoc states that the list is a heuristic aid that makes the preview easier to review, and that `STORE_TRUST_WARNING` and the acknowledgement remain the actual gate. Matching is case-insensitive on the `/`-joined `Path/FileName`. The list covers:
     - `.vscode/tasks.json`, `.vscode/settings.json`, `.vscode/launch.json` and any `*.code-workspace`;
     - `.claude/settings.json`, `.claude/settings.local.json`, anything under `.claude/hooks/`, and `.mcp.json`;
     - `.envrc`, anything under `.devcontainer/`, `.githooks/` and `.husky/`;
     - anything under `.idea/runConfigurations/`.

     Document each entry with why it can run code.
   - `StorePreviewCustomFile` gains `autoExecuting: boolean`, set in `previewStore`.
   - Add and export `class StoreTrustRequiredError extends Error` in `src/orchestration/store-orchestrator.ts`, with `readonly warning: string` (always `STORE_TRUST_WARNING`) and `readonly preview: StorePreview`. Its message is `Re-pointing store "{id}" requires an explicit trust acknowledgement. {STORE_TRUST_WARNING}`. It is not a `ConflictError`: the surfaces translate it explicitly.
   - `EditStoreInput` gains `trustAcknowledged?: boolean`. When `editStore` would re-point (resolved path differs), it throws `StoreTrustRequiredError` with the preview it already computed, unless `trustAcknowledged === true`. The check comes after the preview, marker-ID, connectable-status and conflict checks and before any write (`writeMarker`, `updateRegistration`), so the error path never writes. A `path` that resolves to the current folder is not a re-point and needs no acknowledgement. After a successful re-point it calls `registry.acknowledge(storeId)` before `refreshSnapshot`, and the `edit-store` audit includes `TrustAcknowledged: true`. Update the `@throws` list of `editStore`.
   - `moveProject` audits `move-project` with `ProjectId`, source `StoreId` (read before the move) and `TargetStoreId`.

### Phase C — Surfaces

8. **REST** (synthesis items 2, 14, L-3, L-4; Reviewer WP-019).
   - Add `readObjectBody(req, res): Promise<Record<string, unknown> | undefined>` to `src/server/requestUtils.ts`, moved from `routes/stores.ts`. Rebuild `readStringField` on it.
   - Replace the private copies in `routes/stores.ts` and `routes/repository-info-sync.ts`, and every inline `parseJsonBody` + `isPlainObject` block in `routes/projects.ts`, `workspaces.ts`, `repositories.ts`, `config.ts`, `branches.ts` and `repository-files.ts`. Keep each route's existing 400 messages where they differ, by checking fields after the helper.
   - Add `parseMaterializeResolutions(value: unknown): { ok: true; resolutions: MaterializeResolution[] } | { ok: false; message: string }` to `store-materialize-orchestrator.ts`. Each element must be a plain object with a string `storeRepositoryId`, an `action` in the allowed set, and a string `localId`. `POST /api/stores/:id/materialize` answers 400 with the message on failure.
   - Remove the `_errorLogManager` parameter from `registerStoreRoutes` and its call in `src/server/index.ts`.
   - In `PUT /api/stores/:id`, accept an optional boolean `trustAcknowledged` and pass it to `editStore` unchanged. The route does not pre-check. It catches `StoreTrustRequiredError` and answers 400 `{ error: err.message, trustWarning: err.warning, preview: err.preview }`, the same shape as connect. Every other error keeps its current `errorStatus` mapping.
   - `DELETE /api/projects/:id`: compute `errorStatus` once.
   - `registerProjectRoutes` gains a `storeOrchestrator: StoreOrchestrator` parameter (wired in `src/server/index.ts`). `PUT /api/projects/:id/store` calls `storeOrchestrator.moveProject`.
9. **CLI services** (synthesis item 3; M2 Deferred Item 8).
   - In `src/cli/store-services.ts`, add the exported `CoreServices` interface and `createCoreServices(): CoreServices`. It loads the config once and builds `config`, `repositoryManager`, `repositoryFileManager`, `registry` (`StoreRegistry` with `configPath: getConfigPath()` and `repositories`), `projectManager` (with that registry), `errorLogManager`, `repositoryInfoSync` (with the error log) and `artifacts` (with the error log and `repositoryFileManager`), wired exactly as `createStoreServices()` wires them today.
   - Make `StoreServices` extend `CoreServices` with `storeOrchestrator` and `materializeOrchestrator`. `createStoreServices()` calls `createCoreServices()` and adds the two orchestrators. Its existing fields keep their names, so `createDefaultStorageDeps()` and the `regenerate` factory need no change.
   - Rewrite `createDefaultCustomFilesDeps`, `createDefaultDirectivesDeps`, `createDefaultRepoFilesDeps` and `createDefaultRepoRolesDeps` to take their collaborators from `createCoreServices()`, keeping their returned shapes. Remove their now-unused imports. Update the module JSDoc of `store-services.ts`: it serves every CLI group, the core layer for all of them and the store layer for `storage` and `regenerate`, and all constructors in it must stay side-effect free.
10. **CLI storage output and re-point gate** (synthesis item 5, L-2, L-4).
    - Create the new module `src/utils/terminal-text.ts` exporting:
      - `toTerminalSafe(text: string): string`, which replaces U+0000–U+0009, U+000B–U+001F (so TAB, CR, ESC and NUL, but not LF), U+007F and U+0080–U+009F with `\xNN` escapes and leaves everything else, LF included, unchanged. The JSDoc states that it is a sink-level sanitiser for joined multi-line text and that LF is kept on purpose.
      - `toJsonTerminalSafe(json: string): string`, which replaces raw U+007F and U+0080–U+009F in serialised JSON with `\u00NN` escapes. The result parses to the identical value.
    - In `src/cli/storage.ts`, `runStorageCommand` builds a wrapped deps object once, before the `switch`: `out: (t) => deps.out(toTerminalSafe(t))`, `err: (t) => deps.err(toTerminalSafe(t))`, and an internal `writeJson: (value) => deps.out(\`${toJsonTerminalSafe(JSON.stringify(value, null, 2))}\n\`)`. Its `catch` writes through the wrapped `err`. Every handler receives the wrapped object, typed as an internal `StorageIo` (`StorageCliDeps` plus `writeJson`); the exported `StorageCliDeps` is unchanged. The three JSON sites (`list --json`, `materialize` preview and `--apply` with `--json`) call `writeJson`. The formatters stay pure string builders and contain no escaping.
    - `formatPreview` appends ` [AUTO-RUN CONFIG]` for `autoExecuting` files.
    - `handleEdit` passes `trustAcknowledged: values.trust === true` to `editStore` and does not pre-check. It catches `StoreTrustRequiredError`, writes `err.message` to `err`, writes `formatPreview(err.preview)` to `out`, writes `Nothing was changed. Review the preview, then re-run with --trust.` to `err`, and returns `EXIT_ERROR`. Other errors propagate to the shared `catch`.
    - Update the `edit` help line in `STORAGE_HELP`.
11. **GUI API client.** `gui/public/js/api.js` `stores.update(id, data)` already forwards its `data` object unchanged, so `trustAcknowledged` passes through without a code change. No GUI form sends it, because the GUI has no path edit. Lock both facts with tests (T-28), and update the `update` JSDoc to name the optional field.
12. **GUI cleanup** (synthesis items 8, 10).
    - Add `DEFAULT_STORE_ID` and `KEBAB_CASE_PATTERN` (the same rule as `isValidKebabCase` in `src/utils/slug.ts`) to `gui/public/js/utils/constants.js`. Import `DEFAULT_STORE_ID` in `views/dashboard.js`, `views/settings-storage.js` and `views/project-storage-section.js`, removing the local copies.
    - `dashboard.js`: `renderProjectGrid(listContainer, filtered, hasAnyProjects, stores)`. Remove the module-level `_stores` and thread the loaded list through the callers.
    - `components/store-materialize-dialog.js`: validate each non-empty `localId` against `KEBAB_CASE_PATTERN` before Apply, show an inline error and keep Apply disabled while any value is invalid.
    - `views/settings-storage.js`: wrap the Materialize button in the existing busy-state helper (`runAction` pattern), and keep the alias add form's typed source and target across `render()`, clearing them only after a successful add.
    - `components/store-connect-dialog.js` `renderStorePreview`: show an "auto-runs" badge on `autoExecuting` custom files, as a text node.
    - Check that a 409 from materialize preview/apply and regenerate (new in step 6) reaches the user as an error message in the materialize dialog and through `runAction`, not as an empty result.

### Phase D — Tests and documentation

13. **Test-gap closure** (synthesis item 9). Write the tests listed in the Test Plan; the step owns T-30 to T-34. Every temp folder registers a `process.on('exit')` cleanup.
14. **Documentation and changelog.** Apply every row of Documentation Updates. Add house-style entries to `CHANGELOG.md` under the existing `## v1.7.0 - **WIP; UNRELEASED**`, and remove the L-1..L-5 part of the `Security:` "deferred" line, replacing it with entries for the fixes. Re-run `ctx generate` for the two new source files.

## Dependencies

- Step 1 before steps 2, 4 and 7 (they edit the same code that uses the new primitives).
- Step 3 before step 6 (`UNAVAILABLE_STORE_STATUSES`).
- Step 6 before step 8 (`parseMaterializeResolutions` lives in the orchestrator; the 409 behaviour is tested through the route).
- Step 7 before steps 8, 10, 11 and 12 (`autoExecuting`, `trustAcknowledged` and move audit).
- Step 9 is independent of steps 1–8.
- Step 10 needs step 7.
- Step 13 after steps 1–12. Step 14 last.

## Required Components

- `src/utils/path-guard.ts` (modified)
- `src/models/store/store-path.ts` (**new**)
- `src/models/store/store-marker.ts`, `store.types.ts`, `folder-project-store.ts`, `store-project-file.ts`, `repository-reference.ts`, `store-trust.ts` (modified)
- `src/utils/description.ts` (modified)
- `src/config/config.constants.ts` (modified)
- `src/models/project/project.manager.ts`, `src/models/workspace/workspace.manager.ts` (modified)
- `src/orchestration/store-orchestrator.ts`, `store-materialize-orchestrator.ts` (modified)
- `src/server/requestUtils.ts`, `src/server/index.ts`, `src/server/routes/{stores,projects,workspaces,repositories,config,branches,repository-files,repository-info-sync}.ts` (modified)
- `src/utils/terminal-text.ts` (**new**)
- `src/cli/store-services.ts`, `src/cli/{custom-files,directives,repo-files,repo-roles,storage}.ts` (modified)
- `gui/public/js/utils/constants.js`, `gui/public/js/api.js`, `gui/public/js/views/{dashboard,settings-storage,project-storage-section}.js`, `gui/public/js/components/{store-materialize-dialog,store-connect-dialog}.js` (modified)
- Tests: see Test Plan (new files `src/tests/terminal-text.test.ts`, `src/tests/store-path.test.ts`, `src/tests/store-trust.test.ts`, `src/tests/store-services.test.ts`)

## Assumptions

- The M2 code is merged on the working branch as committed in `3675e64` and `48b6116` (version 1.7.0 WIP, last tag 1.6.0).
- The CHANGELOG `Security:` line is an adequate record of L-1..L-6, because `security-review.md` is not available. Should the owner hold a copy, any finding it adds beyond that line is out of scope for this run.
- The cap values (Name 200, descriptions 2000, 1000 projects per store) are generous enough that no existing user data exceeds them. Default-store data is not re-validated on read in any case.
- `isValidWorkspaceId` is the rule `WorkspaceManager` already enforces before calling `renameWorkspace`, so adding it in `ProjectManager` changes no successful path.

## Constraints

- Default-store persistence bytes must not change. `src/tests/project-store.default-baseline.test.ts` must stay green unmodified.
- Renderer golden tests (`workspace-index.golden.test.ts`) must stay green unmodified.
- No new runtime dependencies. Relative imports carry `.js` extensions.
- Store reads stay stateless (no cache in `StoreRegistry`).
- Every state-changing test request against a real server sends `Content-Type: application/json`.

## Out of Scope

- Git-backed stores (Milestone 3) and every M2 Deferred Item not named here.
- Per-session token header on store routes (Deferred Items).
- A real-browser layout check of the Storage tab (Human Actions).
- Sanitising `custom-files show` and `repo-files show` output, which print raw content by design for piping.
- L-6 code change: the check-to-use race is documented as an accepted risk (step 14, `constraints.md`).
- Converting `registerProjectRoutes` to an options object; an injectable clock for `ProjectManager`.
- Release, tag, publish and version decision.

## Human Actions

| # | Action | When | Why an agent cannot do it |
|---|--------|------|---------------------------|
| 1 | Decide the release version (keep 1.7.0 WIP vs the 1.9.0 M2 planned), finalise the WIP marker, tag and publish | After the run | Release management belongs to the owner (synthesis item 12) |
| 2 | Dispatch the `manifest-curator` with the M2 plan's Standing Decisions, and complete M2 Human Actions 2 (approve `STORE_TRUST_WARNING` wording and security findings) and 3 (release, update STABLE) | After the run | Owner decisions and an owner-started agent session (synthesis item 13) |
| 3 | Open Settings › Storage in a real browser and check the layout, the materialize dialog's inline validation and the auto-runs badge | After the run | Needs an interactive browser; the test suite is jsdom-only |
| 4 | Ask the Ledger Knowledge Curator to reconcile insight 18d6e176 (see Knowledge Base Reconciliation) | After the run | Insight mutation is owned by the curator role |

## Acceptance Criteria

- AC-01: `GET`/`POST /api/stores/:id/materialize` and `POST /api/stores/:id/regenerate` answer 409 for a registered store whose status is `unavailable` or `invalid-marker`, and the CLI `storage materialize` / `regenerate --store` exit non-zero with the same message. The `rest-api.md` "Known gap" note is gone.
- AC-02: `POST /api/stores/:id/materialize` answers 400 when any `resolutions` element is not an object with string `storeRepositoryId`, allowed `action` and string `localId`.
- AC-03: `custom-files`, `directives`, `repo-files` and `repo-roles` build their collaborators from `createCoreServices()`, and a project in a folder store registered only in a `PARALIZER_CONFIG_PATH` config is visible to each. `createStoreServices()` is composed from `createCoreServices()`, and none of the four factories constructs a store orchestrator.
- AC-04: An `ssh://` reference URL whose user starts with `-` is not safe (`isSafeStoreRepositoryUrl` false).
- AC-05: `AUTO_EXECUTING_CONFIG_PATHS` and `isAutoExecutingConfigPath` live in `src/models/store/store-trust.ts`. The store preview flags every custom file matching the list with `autoExecuting: true`. The CLI preview prints `[AUTO-RUN CONFIG]` and the GUI preview shows a badge.
- AC-06: Moving a project between stores (REST and CLI) writes one `store-audit` `move-project` entry, and `regenerateStore` writes one `regenerate-store` audit entry.
- AC-07: Re-pointing a store path through `editStore` without `trustAcknowledged: true` throws `StoreTrustRequiredError` (carrying the warning and the new folder's preview) and changes nothing. REST answers 400 with `{ error, trustWarning, preview }`. CLI `edit --path` without `--trust` exits 1 after printing the warning and preview. A `path` that resolves to the current folder succeeds without acknowledgement on the orchestrator, REST and CLI alike. With acknowledgement, the store is re-pointed and marked reviewed.
- AC-08: Over-cap project Name/Description, workspace Description and more than `STORE_MAX_PROJECTS` projects are reported as store problems on read, rejected by `serialiseProject`, and rejected on local create/update through the shared `assertMaxLength`. Accepted values are stored untrimmed, as today. A whitespace-only marker `Name` is invalid.
- AC-09: Everything the `storage` command writes to stdout or stderr outside `--json` mode, including handler lines outside the formatters and the thrown-error path, contains no raw C0 control character other than LF, and no raw DEL or C1 character. `--json` output contains no raw DEL or C1 character and parses to a value identical to the one serialised. All writes go through the single sink built in `runStorageCommand`.
- AC-10: `guardedStorePath`/`StorePathError` live in `src/models/store/store-path.ts`, `pathsOverlap` in `src/utils/path-guard.ts` and `readStoreMarkerAt` in `store-marker.ts`. No private `overlaps`/`readMarkerAt` remains, and `FolderProjectStore`'s `locations` parameter is required.
- AC-11: `ProjectManager` resolves a project's located backend through one private helper; `rename()` performs one owner lookup; `renameWorkspace` rejects an invalid `newId`.
- AC-12: Every route that parses a JSON object body uses `readObjectBody` from `requestUtils.ts`. `registerStoreRoutes` has no `_errorLogManager` parameter, and `DELETE /api/projects/:id` calls `errorStatus` once.
- AC-13: `DEFAULT_STORE_ID` is declared only in `gui/public/js/utils/constants.js` among GUI files, and `dashboard.js` has no module-level `_stores`.
- AC-14: The materialize dialog blocks Apply on a non-kebab-case local ID, the Materialize button shows a busy state while opening, and the alias add form keeps typed values across a failed add.
- AC-15: The request guard is verified end to end on a live server (foreign Host 403, `text/plain` POST to `/api/stores/connect` 415, `Origin: null` 403), and unit-tested for `[::1]` Host (403) and `Origin: null` (403).
- AC-16: `npm test` and `npm run test:gui` pass with zero failures. The default-store byte oracle and the renderer goldens pass unmodified.
- AC-17: The documentation updates listed below are applied, and the CHANGELOG lists the fixes under v1.7.0 WIP.

## Testing Strategy

Unit tests at the model and utility layer (caps, URL, path primitives, terminal text). Orchestrator tests with real temp store folders for the 409, trust, audit and preview behaviours. Route tests through the existing route harness, plus live-server tests in `src/server/__tests__/index.test.ts` for the guard. CLI tests with injected deps, plus one `PARALIZER_CONFIG_PATH` test per CLI group factory. jsdom GUI tests for the dialog, settings tab and dashboard. The default-store byte oracle and goldens act as regression fences.

## Test Plan

- T-01 `src/tests/path-guard.test.ts` — `pathsOverlap`: equal, nested both ways, siblings, overlap through a symlinked parent — AC-10
- T-02 `src/tests/store-path.test.ts` (new) — `guardedStorePath` rejects `..`, empty segments, backslash, symlink component, root itself; accepts a not-yet-existing path — AC-10
- T-03 `src/tests/store-marker.test.ts` — `readStoreMarkerAt`: missing, symlinked `.workspace`, symlinked marker, oversized, invalid JSON, valid; whitespace-only `Name` invalid — AC-08, AC-10
- T-04 `src/tests/store-orchestrator.test.ts` — `previewStore` on a store whose `.workspace` is a symlink is refused (stricter shared reader) — AC-10
- T-05 `src/tests/folder-project-store.test.ts` — a store constructed with `locations` whose root overlaps `projectsFolder` reports `path-conflict` (that `locations` is mandatory is enforced by the compiler, not asserted at runtime); `list()` stops at `STORE_MAX_PROJECTS` with one `too-many-projects` problem (use a lowered cap via many tiny projects or by testing the boundary helper) — AC-08, AC-10
- T-06 `src/tests/store-project-file.test.ts` — Name/Description/workspace Description at cap pass, cap+1 is a problem; `serialiseProject` throws above cap; 51-directive boundary and 500-file / 16 MiB custom-file cap boundaries (exact limit passes, limit+1 fails) — AC-08 (and synthesis item 9)
- T-07 `src/tests/repository-reference.test.ts` — `ssh://-oProxyCommand@host/x` and `ssh://-u@host/x` unsafe; `ssh://git@host/x` safe — AC-04
- T-08 `src/tests/project.manager.stores.test.ts` — `getById`, `assertWritable`, `remove` and `rename` on an unavailable store throw `StoreUnavailableError` (unchanged behaviour after the dedupe); `rename` calls `registry.locate` once (spy) — AC-11
- T-09 `src/tests/project.manager.test.ts` — `renameWorkspace` with invalid `newId` throws and writes nothing; over-cap Name/Description on create/update rejected — AC-08, AC-11
- T-10 `src/tests/workspace.manager.test.ts` — over-cap workspace description rejected on create/update — AC-08
- T-11 `src/tests/store-materialize-orchestrator.test.ts` — preview, apply and `regenerateStore` throw `StoreUnavailableError` for a store whose folder is removed and for an invalid marker; default store still yields empty rows; `regenerate-store` audit entry written with counts — AC-01, AC-06
- T-12 `src/tests/store-materialize-orchestrator.test.ts` — `parseMaterializeResolutions`: null, number, missing fields, unknown action rejected; valid list accepted — AC-02
- T-13 `src/tests/store-materialize-orchestrator.test.ts` — apply with a store reference whose URL is unsafe is rejected for `create`; `notSetUp` lists a workspace missing a clone; `alias-url-differs` warning emitted once — synthesis item 9
- T-14 `src/tests/store-trust.test.ts` (new) — `isAutoExecutingConfigPath` table (each listed path true, case-insensitive; `docs/tasks.json` false); `src/tests/store-orchestrator.test.ts` — `previewStore` sets `autoExecuting` — AC-05
- T-15 `src/tests/store-orchestrator.test.ts` — `editStore` re-point without ack throws `StoreTrustRequiredError` whose `warning` is `STORE_TRUST_WARNING` and whose `preview.rootPath` is the new folder, and leaves registration, marker and review state unchanged; with ack re-points and `contentChangedSinceReview` is false; a `path` resolving to the current folder (including a non-normalised spelling such as a trailing `/.`) needs no ack; name-only edit needs no ack — AC-07
- T-16 `src/tests/store-orchestrator.test.ts` — `moveProject` writes one `move-project` audit entry with source and target — AC-06
- T-17 `src/server/__tests__/routes/stores.test.ts` — materialize GET/POST and regenerate return 409 for an unavailable store; malformed `resolutions` elements return 400; `PUT /api/stores/:id` with a new `path` and no ack returns 400 with `trustWarning` and a non-null `preview`, with ack returns 200; with the current `path` and no ack returns 200 — AC-01, AC-02, AC-07
- T-18 `src/server/__tests__/routes/projects.test.ts` — `PUT /api/projects/:id/store` writes a `move-project` audit entry; DELETE 409 message path unchanged — AC-06, AC-12
- T-19 `src/server/__tests__/requestUtils.test.ts` — `readObjectBody`: invalid JSON 400, array 400, object returned; `readStringField` behaviour unchanged — AC-12
- T-20 existing route suites (`projects`, `workspaces`, `repositories`, `config`, `branches`, `repository-files`, `repository-info-sync`, `stores`) pass unchanged after adopting `readObjectBody` — AC-12
- T-21 `src/tests/terminal-text.test.ts` (new) — `toTerminalSafe`: ESC, CR, TAB, NUL, DEL, U+009B escaped; LF kept; printable Unicode unchanged. `toJsonTerminalSafe`: a serialised value containing U+007F and U+009B has no raw DEL/C1 afterwards and `JSON.parse` returns a value deep-equal to the original — AC-09
- T-22 `src/tests/cli-storage.test.ts` — preview of a store whose project name and file path contain `\x1b[31m` and `\r` prints escaped text; `show` and `alias list` for a store whose root path, alias source ID and problem message carry `\x1b` print escaped text (lines outside the formatters); an orchestrator error whose message carries `\x1b` reaches `err` escaped; multi-line output keeps its line breaks; `list --json` and `materialize --json` output parses to the orchestrator's value and contains no raw DEL/C1; `[AUTO-RUN CONFIG]` printed; `edit --path` with a stub `editStore` throwing `StoreTrustRequiredError` exits 1 printing warning and preview, `--trust` passes `trustAcknowledged: true`; materialize/regenerate on an unavailable store exits non-zero — AC-01, AC-05, AC-07, AC-09
- T-23 `src/tests/cli-custom-files.test.ts`, `cli-directives.test.ts`, `cli-repo-files.test.ts`, `cli-repo-roles.test.ts` — each `createDefault*Deps()` under a temp `PARALIZER_CONFIG_PATH` whose config registers a folder store sees that store's project — AC-03
- T-23a `src/tests/store-services.test.ts` (new) — under a temp `PARALIZER_CONFIG_PATH`, `createCoreServices()` returns a registry that lists the registered folder store and has no store orchestrator fields; `createStoreServices()` returns every core field plus both orchestrators — AC-03
- T-23b `src/tests/description.test.ts` — `assertMaxLength`: value at the limit passes, limit+1 throws with the label in the message, the value is not trimmed; `normalizeDescription` messages unchanged — AC-08
- T-24 `gui/public/js/components/store-materialize-dialog.test.mjs` — invalid local ID shows error and keeps Apply disabled; valid ID enables it; a 409 response from the preview or apply request shows the server's error message in the dialog instead of an empty result — AC-01, AC-14
- T-25 `gui/public/js/views/settings-storage.test.mjs` — Materialize button disabled while the dialog opens; alias add form keeps values after a rejected add and clears after success; a 409 response to the Regenerate button (`runAction`) shows the server's error message instead of an empty result — AC-01, AC-14
- T-26 `gui/public/js/views/dashboard.test.mjs` — store badge still renders from the passed `stores`; a test with only non-ready folder stores (no store select) — AC-13
- T-27 `gui/public/js/components/store-connect-dialog.test.mjs` — `autoExecuting` file shows the badge — AC-05
- T-28 `gui/public/js/api.stores.test.mjs` — `update` forwards `trustAcknowledged`; `store-form-dialog.test.mjs` edit mode never sends `path` — AC-07
- T-29 static check in an existing GUI test (or new `gui/public/js/utils/constants.test.mjs`) — `DEFAULT_STORE_ID` exported once; the three views import it — AC-13
- T-30 `src/server/__tests__/index.test.ts` — live server: foreign `Host` 403; `text/plain` POST `/api/stores/connect` 415; `Origin: null` POST 403; same-origin JSON POST passes the guard — AC-15
- T-31 `src/server/__tests__/request-guard.test.ts` — `Host: [::1]:{port}` 403; `Origin: null` 403 — AC-15
- T-32 `src/tests/store-marker.test.ts` — whitespace-only `Name` (covered with T-03, listed for the synthesis gap) — AC-08
- T-33 full `npm test` and `npm run test:gui` with zero failures; `project-store.default-baseline.test.ts` and `workspace-index.golden.test.ts` untouched — AC-16
- T-34 documentation check by the reviewer against the Documentation Updates list — AC-17

## Documentation Updates

- `docs/agents/project-manifest/api-surface.md` — add `pathsOverlap`, `store-path.ts` (`guardedStorePath`, `StorePathError`), `readStoreMarkerAt`, `STORE_PATH_REFUSED` (now declared in `store.types.ts`, re-exported from `folder-project-store.ts`), `UNAVAILABLE_STORE_STATUSES`/`isUnavailableStoreStatus`, `STORE_MAX_PROJECTS`, the new `MAX_*_LENGTH` constants, `assertMaxLength`, `isAutoExecutingConfigPath`/`AUTO_EXECUTING_CONFIG_PATHS` (in `store-trust.ts`), `StorePreviewCustomFile.autoExecuting`, `EditStoreInput.trustAcknowledged`, `StoreTrustRequiredError`, `parseMaterializeResolutions`, `readObjectBody`, `toTerminalSafe`/`toJsonTerminalSafe`, `CoreServices`/`createCoreServices()` and the reshaped `StoreServices`, the changed `FolderProjectStore` constructor, `registerStoreRoutes` and `registerProjectRoutes` signatures
- `docs/agents/project-manifest/rest-api.md` — remove the "Known gap" note; 409 for unavailable stores on materialize/regenerate; `resolutions` element validation (400); `PUT /api/stores/:id` `trustAcknowledged` and its 400 shape; `autoExecuting` in the preview response; mention the request guard's 403/415 responses
- `docs/agents/project-manifest/data-flows.md` — section 11c: 409 on unavailable; the L252 CLI-groups gap paragraph replaced by "all CLI groups build on `createCoreServices()`; `storage` and `regenerate` use `createStoreServices()` on top of it"; move and regenerate audit entries; re-point trust flow (`editStore` throws `StoreTrustRequiredError`, REST and CLI translate it)
- `docs/agents/project-manifest/constraints.md` — L70–L72 "CLI Store Registries" rewritten (no known gap; every CLI group builds on `createCoreServices()`, whose constructors must stay side-effect free; `storage` output is sanitised once at the sink in `runStorageCommand`, so new lines must write through the wrapped writers and JSON through `writeJson`; LF inside a store-sourced field is kept as an accepted limit); re-point refusals are signalled by `StoreTrustRequiredError` and translated by the surfaces, never pre-checked; new caps; re-point requires trust; auto-executing paths are flagged, not rejected; L-6 check-to-use race recorded as an accepted risk with its reasoning (a local attacker with write access to the store folder already controls its content); `readObjectBody` convention for new routes
- `docs/agents/project-manifest/tech-stack.md` — Models layer line names the store backends (`src/models/store/`: registry, default and folder backends, parser, local state)
- `docs/agents/project-manifest/gui-frontend.md` — `DEFAULT_STORE_ID`/`KEBAB_CASE_PATTERN` in `utils/constants.js`; materialize dialog validation; auto-runs badge
- `gui/README.md` — Key Concepts: store views and dialogs; Folder Structure: list the store-related views and components
- `src/cli/storage.ts` `STORAGE_HELP` — `edit --path` needs `--trust`
- `README.md` — Project stores section: re-pointing needs trust acknowledgement; preview flags auto-running config files
- `CHANGELOG.md` — entries under `## v1.7.0 - **WIP; UNRELEASED**`; the `Security:` deferred line reduced to the remaining items (per-session token, L-6 accepted risk)
- `.context/` — re-run `ctx generate` for `src/models/store/store-path.ts` and `src/utils/terminal-text.ts`

## Deferred Items

| # | Deferred Item | Origin | Reason Deferred | Notes |
|---|---------------|--------|-----------------|-------|
| 1 | Per-session token header on store routes | Synthesis item 4 (WP-023 audit) | The request guard already blocks cross-site writes and DNS rebinding; a token needs GUI bootstrap changes for little gain against same-user local attackers | Reconsider if the server ever binds beyond loopback or gains multi-user use |
| 2 | L-6 check-to-use race (fd-relative, no-follow I/O) | Synthesis item 4 | Node has no portable `openat`/`O_NOFOLLOW` per path component; the attacker must already have write access to the store folder | Documented as an accepted risk in `constraints.md`; revisit with M3's write funnel |
| 3 | `StoreRegistry` per-call memo | Synthesis item 7 (WP-013) | No measured cost; statelessness is the M3 seam | Reconsider if polling profiles show registry rebuilds as a hotspot |
| 4 | Injectable clock for `ProjectManager.now()` | Synthesis Code Insights WP-001 | No defect; constructor change for every consumer | Pair with the next `ProjectManager` constructor change |
| 5 | Convert `registerProjectRoutes` to an options object | Structural Improvements | No behavioural gain; touches every route test | Do when a seventh parameter is needed |
| 6 | Release version decision, tag and publish | Synthesis item 12 | Owner action | Human Action 1 |
| 7 | `manifest-curator` dispatch and M2 Human Actions 2–3 | Synthesis item 13 | Owner action | Human Action 2 |

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| **Shared marker reader changes a status or message clients rely on** | The union keeps codes; the orchestrator keeps its thrown texts; T-03/T-04 plus the existing store-orchestrator suite guard both callers |
| **New caps reject existing user data** | Generous limits; default-store reads are not re-validated; only writes and folder-store reads check; the CHANGELOG names the limits |
| **409 on unavailable breaks a GUI flow that expected an empty 200** | Step 12 checks that the Materialize dialog and the Regenerate button in `settings-storage.js` (`runAction`) show the error message instead of an empty result, and adds a jsdom case to T-24/T-25 for a 409 response |
| **`readObjectBody` adoption changes a route's 400 message** | Field checks stay after the helper; T-20 runs every route suite unchanged |
| **Wiring the error log into the four CLI groups surfaces new log entries** | Intended (they were silently dropped before); CHANGELOG notes it |
| **Re-point gate breaks scripted `storage edit --path`** | Documented in help, README and CHANGELOG; `--trust` restores the old behaviour explicitly |
| **Auto-executing path list is incomplete** | It is a named, documented constant with a test table; extending it is a one-line change; its JSDoc states that the trust warning, not the list, is the gate |
| **A future `storage` handler writes JSON through the text sink, corrupting DEL/C1 escapes** | `writeJson` is the documented JSON channel (`constraints.md`); T-22 parses the `--json` outputs; DEL/C1 in JSON only occur in store-sourced strings, so a mistake shows up as visible `\xNN` text, not a terminal escape |
| **Existing `cli-storage` tests assert exact raw text that the sink now changes** | The sink alters only control characters; test fixtures with plain text are unaffected, and any fixture with control characters is updated to the escaped form as part of T-22 |
| **Byte oracle drift from model edits** | `project-store.default-baseline.test.ts` must pass unmodified (AC-16) |

## Recommended Workflow
- **Workflow:** ledger
- **Rationale:** The work spans models, orchestrators, REST, CLI and GUI, and includes security fixes (trust gate, audit, URL and output hardening) that benefit from formal QA, security audit and review stages.
