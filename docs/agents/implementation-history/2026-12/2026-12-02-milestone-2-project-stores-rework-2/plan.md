
# Plan — Milestone 2 Project Stores: Rework 2

## Plan Audit Cycles
- Audits: 1 (Sonnet 5.5 ×1) — Plan Auditor v1.15.0
- Architectural Reviews: 1 (Sonnet 5.5 ×1) — Plan Architect Reviewer v2.7.0

## Prior Project Context

- **Rework 1** (`docs/agents/implementation-history/2026-11-27-milestone-2-project-stores-rework-1/`) completed 16/16 work packages with no failed pipeline. Its synthesis is the input of this plan. It left only low-priority items: small tests, tidy-ups, two terminal-safety gaps, one GUI style gap, doc cross-references, and two open security decisions (the per-session token and the L-6 race).
- **Owner decision (2026-12-01): no built-in git sync for stores.** The M2 plan named "git-backed stores" as a Milestone 3 scope cut, and both syntheses recommended planning it. The owner has confirmed that how a store folder is kept (git, a sync tool, or a plain local folder) is the user's choice, which was the original agreement. Milestone 3 is therefore not planned. Code and docs that exist only for it (`STORE_TRACKED_PATHSPEC`, the opaque `git` registration object, "M3 seam" notes, the L-6 revisit trigger) are retired or reworded here.
- **Patterns kept from rework 1:** sanitise CLI output once at the sink (insight e30cb04e); typed orchestrator errors translated by REST and CLI (insight e82f2caa); request-guard behaviour tested on a live server (insight 9cd88827); `UNAVAILABLE_STORE_STATUSES` as the single unavailability definition.
- **Still valid without M3:** the stateless `StoreRegistry` re-read. It makes a CLI `storage` edit visible to a running server and a hand-synced change visible immediately. It stays as it is.

## Knowledge Base Reconciliation

| Insight ID | Title | What the plan overtakes | Executed by |
|------------|-------|-------------------------|-------------|
| e82f2caa-c69c-4a24-ac5b-8a787aeba185 | Store trust/unavailable refusals: throw typed orchestrator errors, let REST and CLI translate | The "Known leftover: moveToStore still hand-resolves locate plus the unavailable throw" sentence. Step 4 routes `moveToStore` through `requireLocatedBackend`, so the leftover no longer exists. | Ledger Knowledge Curator v1.4.2 (Targeted Reconciliation) |
| e30cb04e-acf1-4842-8c07-8c58fc30dc20 | CLI terminal safety: sanitise at the output sink (runStorageCommand), not per call site; known gaps remain | The "known gaps remain" claims: `custom-files show` and `repo-files show` printing raw, and U+2028/U+2029/bidi being undecided. Steps 1–3 close both. The sink moves from `runStorageCommand` to the shared `src/cli/terminal-safe-io.ts`, used by every deps-based CLI group, and raw content keeps byte-exact output when redirected. | Ledger Knowledge Curator v1.4.2 (Targeted Reconciliation) |
| 18d6e176-e110-40f6-9d06-af20adf2bb02 | CHANGELOG keeps a single bare "Unreleased" heading; package.json version does not track it | Still describes a retired practice. Step 11 again adds entries under `## v1.7.0 - **WIP; UNRELEASED**` with `package.json` at 1.7.0. M2 and rework 1 both reported this, and the entry is still unchanged. | Ledger Knowledge Curator v1.4.2 (Targeted Reconciliation) |

## Summary

This plan addresses the actionable items of the Milestone 2 Rework 1 synthesis (`docs/agents/implementation-history/2026-11-27-milestone-2-project-stores-rework-1/synthesis.md`). It is a small hardening pass:

- **Terminal safety everywhere.** Every CLI group that prints store-sourced text (`custom-files`, `repo-files`, `directives`, `repo-roles`, `regenerate`) gets the same sanitising sink as `storage`, through one shared helper. `toTerminalSafe` additionally escapes Unicode line separators and bidi controls. Raw file content from `show` stays byte-exact when redirected and is escaped only on a terminal.
- **Tidy-ups in the store layer.** `moveToStore` uses `requireLocatedBackend`, `too-many-projects` fires only for a real 1001st project and names it, the marker reader moves out of the pure marker module, a misnamed helper is renamed, `WorkspaceManager` checks that a description is a string before applying the length rule, and the SCP URL branch reuses `startsWithDash`.
- **Retire Milestone 3 leftovers.** `STORE_TRACKED_PATHSPEC` and the unused `git` registration object are removed, and every "M3" note is reworded. The README states that syncing a store is up to the user.
- **Close the two open security decisions.** The per-session API token is declined, with the reasons recorded as the local API trust model. L-6 stays an accepted risk with a new revisit trigger.
- **Test and doc gaps.** Request-guard edge cases, the exact same-origin status, the invalid-marker 409 route, the `handleEdit` rethrow, the symlinked re-point, a compile-time check that `locations` is required, auto-runs badge CSS, and client-side kebab-case checks. Documentation cross-references are added and stale "not yet" notes are verified.

## Architectural Context

The layering is Storage → Models → Error Log → Git → Orchestration → Server → CLI (`AGENTS.md` §5).

- **CLI** (`src/cli/`). Each command group exports `run*Command(args, deps)` plus a `createDefault*Deps()` factory built on `createCoreServices()`/`createStoreServices()` (`src/cli/store-services.ts`). Only `runStorageCommand` (`src/cli/storage.ts` L126–L134) wraps its writers with `toTerminalSafe`/`toJsonTerminalSafe` from `src/utils/terminal-text.ts`. The interactive TUI (`menu.ts`, `setup.ts`, `terminal-ui.ts`) writes to the console directly.
- **Store models** (`src/models/store/`). `store-marker.ts` holds the marker format and, since rework 1, the filesystem reader `readStoreMarkerAt`. `folder-project-store.ts` is the folder backend and the write funnel. `store-registry.ts` rebuilds backends on every call. `repository-reference.ts` validates store repository URLs.
- **`ProjectManager`** (`src/models/project/project.manager.ts`) resolves owning backends through the private `requireLocatedBackend`, except in `moveToStore`.
- **Store orchestrators** (`src/orchestration/store-orchestrator.ts`, `store-materialize-orchestrator.ts`).
- **Config** (`src/config/config.types.ts`, `config.ts`). `StoreRegistrationConfig { id; path; description?; git? }`. `parseStores()` copies only known fields.
- **Server.** `checkLocalRequest` (`src/server/request-guard.ts`) runs before routing. The server listens on `127.0.0.1` only (`src/server/index.ts` L268).
- **GUI.** Vanilla ES modules. Store dialogs live in `gui/public/js/components/store-*.js`, shared constants in `gui/public/js/utils/constants.js`, styles in `gui/public/css/styles.css`.

## Approach / Architecture

1. **Unicode escapes in `toTerminalSafe` and `toJsonTerminalSafe`.** Both functions also escape U+2028, U+2029, U+202A–U+202E and U+2066–U+2069 as `\uNNNN`. These are the line separators plus the bidi embedding, override and isolate controls used for "Trojan Source" spoofing. The weak directional marks (U+200E, U+200F, U+061C) stay unchanged, because legitimate right-to-left text uses them and they cannot reorder text on their own. `toJsonTerminalSafe` escapes the same set with JSON escapes, so `JSON.parse` still yields the identical value.

2. **One shared CLI sink: `src/cli/terminal-safe-io.ts` (new).**
   - `CliWriters { out(text): void; err(text): void }` is the shape every deps object already has.
   - `terminalSafeWriters(raw: CliWriters, options?: { stdoutIsTerminal?: boolean }): SafeCliWriters` returns:
     - `out` and `err`, both wrapped with `toTerminalSafe`;
     - `writeJson(value)`, which pretty-prints with `toJsonTerminalSafe`;
     - `writeContent(text)`, which writes **verbatim** when `stdoutIsTerminal === false` and escapes through `toTerminalSafe` otherwise. Absent means terminal, so the safe default is to escape.
   - `runStorageCommand` drops its private `StorageIo` closures and uses the helper. Its behaviour is unchanged, and its existing tests are the oracle.
   - `custom-files`, `repo-files`, `directives`, `repo-roles` and `regenerate` wrap their deps in their `run*Command` entries. `show` sends raw content through `writeContent` and `--json` through `writeJson`.
   - `CustomFilesCliDeps` and `RepoFilesCliDeps` gain a **required** `stdoutIsTerminal: boolean`, which the default factories set to `process.stdout.isTTY === true`. A required field makes missing wiring a compile error (the M2 S6 rule). The other three groups print no raw content, so they need no flag.

3. **`ProjectManager` and the workspace description guard.**
   - `moveToStore` resolves the source through `requireLocatedBackend(projectId, 'Cannot move: project with ID "…" does not exist.')`. The message text stays the same.
   - `update()` merges its two `changes.Name` blocks.
   - `WorkspaceManager` gets a module-level `assertWorkspaceDescription(description: unknown): void`, the same shape as `assertProjectDescription` in `project.manager.ts` (L40–L45). It throws `Workspace description must be a string.` for a non-string, then calls the unchanged `assertMaxLength(description, MAX_WORKSPACE_DESCRIPTION_LENGTH, 'Workspace description')`. `create()` and `update()` call it in place of their direct `assertMaxLength` calls.
   - `assertMaxLength(value: string, …)` keeps its signature. It stays a pure length rule; type validation of untyped input stays in each entity's own `unknown` validator, as `normalizeDescription`, `assertProjectName` and `assertProjectDescription` already do.

4. **Store model tidy-ups.**
   - `readStoreMarkerAt` and `StoreMarkerReadResult` move to `src/models/store/store-marker-reader.ts` (new). `store-marker.ts` becomes pure again (no `node:fs` import), matching the pure `store-project-file.ts`.
   - The one-caller `readMarkerAt` wrapper in `store-orchestrator.ts` is inlined into `previewStore`. The two stage-specific messages stay.
   - `requireReadableFolderBackend` is renamed to `requireReadableBackend`.
   - `FolderProjectStore.list()` checks the cap only after a project has loaded successfully. When the limit is reached, it reports one `too-many-projects` problem whose `projectId` is the first ignored valid project and stops. This matches how `computeContentFingerprint()` counts.
   - The SCP branch of `isSafeStoreRepositoryUrl` uses `startsWithDash` for user and host. This is stricter: a percent-encoded `%2D` is refused as well.

5. **Retire the Milestone 3 leftovers.**
   - Remove `STORE_TRACKED_PATHSPEC` and its test.
   - Remove `StoreRegistrationConfig.git`, the `git` branch of `parseStores()` and the `git` key in `StoreRegistry.updateRegistration`.
   - A `git` key in an existing `config.json` is then ignored like any other unknown key, and it is dropped on the next `stores` write. No Paralizer path ever wrote it.
   - Reword the comments that point to a "later milestone".

6. **Security decisions as documentation.** A new "Local API trust model" subsection in `constraints.md` records why there is no per-session token:
   - The server binds to `127.0.0.1`.
   - Browser-borne requests are already blocked by the Host, Origin and Content-Type guard.
   - A same-user process could read any token Paralizer stores, so a token would only defend against other OS users on a shared machine, which is not a supported deployment.
   - The CLI does not use HTTP.

   The constraint names the revisit trigger: binding to a non-loopback interface, or supporting multi-user machines. L-6 keeps its accepted-risk status. Its trigger changes from "when M3 builds on the write funnel" to "when Node offers a portable no-follow open, or a second writer of the store tree is added outside `FolderProjectStore`".

7. **Tests close the listed gaps** (see the Test Plan).

8. **GUI.**
   - The auto-runs badge gets the warning style (`--badge-modified`), and the preview list marker gets a left border in the warning colour.
   - `store-form-dialog.js` (create mode) and `repository-modal.js` (a non-empty ID) check `KEBAB_CASE_PATTERN` before submitting and show an inline message. The server stays authoritative.

## Rationale

- **Shared sink, not five copies.** Rework 1 proved that sanitising at the sink works (insight e30cb04e). Copying the `StorageIo` closures into five more files would recreate the duplication that rework 1 removed elsewhere. One helper also keeps the next CLI group from forgetting it.
- **TTY-aware content.** `show` is documented as a byte-exact export (`> /tmp/deploy.sh`). Escaping TAB and CR in a redirected file would corrupt scripts. Leaving terminal output raw would keep the injection the synthesis flagged. Only the terminal case is dangerous, so only that case is escaped.
- **Escape the strong bidi controls, keep the weak marks.** The override and isolate controls can visually reorder a line (Trojan Source). LRM, RLM and ALM are in normal right-to-left text and cannot reorder on their own.
- **Guard the type per entity, keep the length rule pure.** The gap exists only where untyped REST input reaches a manager whose parameter is typed `string`. Typed callers cannot pass a non-string to `assertMaxLength(value: string)` at compile time, and widening it to `unknown` would remove that compile-time contract and fuse two concerns in one function. `project.manager.ts` already shows the established shape: a per-entity `unknown` validator with its own message in front of the pure rule. `WorkspaceManager` adopts the same shape, so both managers read alike (design review 1, Decision 4).
- **Remove the speculative structure.** `STORE_TRACKED_PATHSPEC` and `git` no longer have a consumer or a planned trajectory. Keeping them invites someone to "finish" a feature the owner has declined, and the docs would keep promising it.
- **Decline the token, but write the decision down.** The threat it addresses is narrow (other OS users on the same machine). Its cost is not: bootstrap injection into the SPA, a token store, and test plumbing for every route test. The CHANGELOG currently calls it "deferred", which suggests a fix is coming. A recorded decision with a revisit trigger is the honest state.
- **Split the marker reader.** The pure-parser rule is the M2 design's main defence for untrusted content: parsers have no I/O and can be tested over in-memory sources. One small new module restores it at negligible cost.

## Considered Alternatives

| Decision | Chosen Shape | Alternatives Considered | Trade-Off Summary |
|----------|--------------|-------------------------|-------------------|
| Terminal safety for the other CLI groups | Shared `terminalSafeWriters()` in new `src/cli/terminal-safe-io.ts`, used by all six deps-based groups | (a) Copy `StorageIo` into each group; (b) sanitise once in `src/index.ts` around `process.stdout.write` | (a) duplicates five times. (b) would also escape raw `show` content that is piped, and would bypass the injectable deps the tests use. |
| `show` content output | Verbatim when stdout is not a TTY, escaped on a TTY | Always escape; never escape; a `--raw` flag | Always escaping breaks the documented export. Never escaping keeps the flagged gap. A flag makes the safe behaviour opt-in for the dangerous case. |
| Unicode set in `toTerminalSafe` | U+2028, U+2029, U+202A–U+202E, U+2066–U+2069 | Also U+200E/U+200F/U+061C; all `Cf` characters | The weak marks appear in legitimate right-to-left text. Escaping all `Cf` characters would mangle emoji ZWJ sequences and soft hyphens. |
| `WorkspaceManager` type guard | Module-level `assertWorkspaceDescription(unknown)` in `workspace.manager.ts`, in front of the unchanged `assertMaxLength(string)` | (a) Widen `assertMaxLength` to `value: unknown` with `asserts value is string`; (b) validate at the REST boundary in the route handlers | (a) weakens the compile-time contract for typed callers and mixes type and length validation, departing from the `assertProjectDescription` shape. (b) is the right layer for untyped input but spreads over route files this plan does not touch. The per-entity validator matches `project.manager.ts` and fixes the only open caller. |
| `git` registration object | Remove it from type, parser and registry | Keep it as an opaque pass-through; reject the key on load | Keeping it is structure with no consumer. Rejecting the key would turn a harmless leftover into a config load failure. |
| Per-session API token | Decline; document the trust model and a revisit trigger | Implement a token (SPA bootstrap plus header check) | The guard covers browser attacks, and same-user processes can read any token. The remaining shared-machine case is unsupported. The cost touches every route test. |
| Marker reader location | New `store-marker-reader.ts` | Keep it in `store-marker.ts`; put it in `store-path.ts` | Keeping it leaves the format module impure. `store-path.ts` is a path guard, not a marker module. |
| `StoreRegistry` backend rebuild | Keep it stateless, no cache, no factory seam | Per-call memo; an injectable backend factory | The stateless re-read is what makes CLI edits and hand-synced changes visible. Only one test patches a prototype, which does not justify a new seam. |

## Pattern Alignment

- **Follows:** the sink-level sanitising pattern of `src/cli/storage.ts` L126–L134, extracted rather than copied.
- **Follows:** deps-object CLI groups with `createDefault*Deps()` and required fields for wiring (`src/cli/regenerate.ts`, M2 design review 2 Decision 10).
- **Follows:** pure parsers with I/O kept out (`src/models/store/store-project-file.ts`). Step 6 restores it for the marker.
- **Follows:** shared length rule in `src/utils/description.ts` (rework 1), with per-entity `unknown` validators in front of it (`assertProjectName`/`assertProjectDescription` in `src/models/project/project.manager.ts` L32–L45). Step 5 adds the matching `assertWorkspaceDescription`.
- **Follows:** client-side ID check with the server authoritative (`gui/public/js/components/store-materialize-dialog.js` L98–L101).
- **Follows:** live-server request-guard tests (insight 9cd88827, `src/server/__tests__/index.test.ts` T-30).
- **Departs:** `src/cli/` gains a non-command helper module (`terminal-safe-io.ts`). `file-command-helpers.ts` already sets the precedent for shared CLI helpers, but it is scoped to file commands and is the wrong home for a helper that `storage`, `directives`, `repo-roles` and `regenerate` also use.

## Structural Improvements

| Structure | Observation | Decision | Reason |
|-----------|-------------|----------|--------|
| `src/cli/storage.ts` private `StorageIo` closures | The only sanitising sink; five groups need the same | Promoted to step 2 | Extract before the next five consumers (insight e30cb04e) |
| `src/cli/custom-files.ts`, `repo-files.ts` `handleShow` | Raw content to the terminal | Promoted to step 3 | Synthesis deferred item (WP-011) |
| `src/cli/directives.ts`, `repo-roles.ts`, `regenerate.ts` writers | Print store-sourced text unwrapped | Promoted to step 3 | Same gap class; the synthesis recommends extending the sink to all remaining groups |
| `src/models/store/store-marker.ts` `readStoreMarkerAt` | I/O inside the pure marker module | Promoted to step 6 | Restores the pure-parser rule at the cost of one small module |
| `src/orchestration/store-orchestrator.ts` `readMarkerAt` | One-caller wrapper | Promoted to step 6 | Removes an indirection; the messages stay |
| `src/orchestration/store-materialize-orchestrator.ts` `requireReadableFolderBackend` | Misnamed (accepts the default store) | Promoted to step 6 | Name matches behaviour |
| `src/models/store/folder-project-store.ts` `list()` cap | Fires on any trailing directory; no `projectId` | Promoted to step 6 | Synthesis WP-004 |
| `src/models/store/repository-reference.ts` SCP branch | Plain `startsWith('-')` unlike the ssh:// branch | Promoted to step 6 | Symmetry, and stricter |
| `src/models/project/project.manager.ts` `moveToStore`, `update` | Hand-resolved lookup; split `Name` blocks | Promoted to step 4 | Synthesis WP-003 / WP-004 |
| `src/models/workspace/workspace.manager.ts` description checks | Calls `assertMaxLength` directly with no `typeof` check, unlike `ProjectManager` | Promoted to step 5 | Same per-entity validator shape as `assertProjectDescription`; `assertMaxLength` stays a pure `string` rule (design review 1, Decision 4) |
| `src/models/store/store.types.ts` `STORE_TRACKED_PATHSPEC` | No consumer since Milestone 3 is cancelled | Promoted to step 7 | Speculative structure |
| `src/config/config.types.ts` `StoreRegistrationConfig.git` (+ parser, registry) | No consumer since Milestone 3 is cancelled | Promoted to step 7 | Speculative structure |
| `src/models/store/store-registry.ts` per-call backend rebuild | Tests patch a prototype once | Rejected | The stateless re-read is required, and one test site does not justify a cache or a factory seam |
| `src/server/routes/*.ts` `body as { … }` casts after `readObjectBody` | Redundant casts (body is already `Record<string, unknown>`) | Rejected | No type-safety or behaviour change. The edits would spread over six route files (including `config.ts`, `branches.ts`, `repositories.ts`) this plan does not otherwise touch. Drop them when each route is next edited. |
| `gui/public/js/components/form-helpers.js` `WORKSPACE_ID_PATTERN` vs `utils/constants.js` `KEBAB_CASE_PATTERN` | Two homes for ID patterns | Rejected | Moving `WORKSPACE_ID_PATTERN` touches every workspace view, which is outside this plan; the two patterns validate different ID kinds |

## Detailed Steps

1. **Unicode escapes** (no dependencies). In `src/utils/terminal-text.ts`, extend `toTerminalSafe` to escape U+2028, U+2029, U+202A–U+202E and U+2066–U+2069 as `\uNNNN` (four upper-case hex digits; the existing `\xNN` form stays for ≤ U+00FF). Extend `toJsonTerminalSafe` with the same set as `\uNNNN` JSON escapes. Update both JSDoc blocks to name the set and the intentionally untouched weak marks (U+200E, U+200F, U+061C).

2. **Shared CLI sink** (depends on 1). Add **new** `src/cli/terminal-safe-io.ts` exporting:
   - the `CliWriters` and `SafeCliWriters` interfaces;
   - `terminalSafeWriters(raw, options?)` as described in Approach 2.

   Refactor `src/cli/storage.ts`: remove the `StorageIo` closures and build the writers with the helper. Keep `StorageIo` as a type only if handlers still need it, otherwise use `SafeCliWriters` directly. Behaviour must not change.

3. **Adopt the sink in the other groups** (depends on 2).
   - `src/cli/custom-files.ts` and `src/cli/repo-files.ts`: `run*Command` wraps the deps. `handleShow` writes `file.Content` through `writeContent` and the `--json` form through `writeJson`. `list --json` goes through `writeJson`.
   - Add a **required** `stdoutIsTerminal: boolean` to `CustomFilesCliDeps` and `RepoFilesCliDeps`. Set it to `process.stdout.isTTY === true` in `createDefaultCustomFilesDeps()` and `createDefaultRepoFilesDeps()`, and update every test deps literal.
   - Add one line to both help texts: "On a terminal, control characters in the content are shown as escapes; redirected output is byte-exact."
   - `src/cli/directives.ts`, `src/cli/repo-roles.ts`, `src/cli/regenerate.ts`: `run*Command` wraps the deps; `--json` outputs use `writeJson`.

4. **`ProjectManager`** (no dependencies). In `src/models/project/project.manager.ts`:
   - `moveToStore` uses `this.requireLocatedBackend(projectId, \`Cannot move: project with ID "${projectId}" does not exist.\`)` in place of the hand-resolved `locate` + unavailable throw.
   - Merge the two `changes.Name` blocks in `update()` (validate, then assign, in one block).

5. **Workspace description type guard** (no dependencies). In `src/models/workspace/workspace.manager.ts`, add a module-level, non-exported `assertWorkspaceDescription(description: unknown): void` above the class, modelled on `assertProjectDescription` in `src/models/project/project.manager.ts` (L40–L45): it throws `'Workspace description must be a string.'` for a non-string, then calls `assertMaxLength(description, MAX_WORKSPACE_DESCRIPTION_LENGTH, 'Workspace description')`. Replace the direct `assertMaxLength` calls in `create()` (L115–L117) and `update()` (L159–L161) with it, keeping the `!== undefined` conditions. Add `@throws` lines for the new message to both JSDoc blocks. Do not change `src/utils/description.ts`: `assertMaxLength` keeps `value: string`.

6. **Store model tidy-ups** (no dependencies).
   - Add **new** `src/models/store/store-marker-reader.ts`, then move `readStoreMarkerAt` and `StoreMarkerReadResult` into it. Remove the `node:fs` and `store-path.js` imports from `store-marker.ts`, and update the imports in `folder-project-store.ts`, `store-orchestrator.ts` and the tests.
   - Inline the `readMarkerAt` helper into `StoreOrchestrator.previewStore`. Both stage messages stay byte-identical.
   - Rename `requireReadableFolderBackend` to `requireReadableBackend` in `src/orchestration/store-materialize-orchestrator.ts` and update its JSDoc.
   - In `FolderProjectStore.list()`, apply the cap only after a successful load. When `entries.length` is already `STORE_MAX_PROJECTS`, push one `too-many-projects` problem with `projectId` set to the ignored project and break. The message names the cap.
   - In `isSafeStoreRepositoryUrl`, the SCP branch rejects when `startsWithDash(user)` or `startsWithDash(host)`.

7. **Retire the Milestone 3 leftovers** (depends on 6 for the `folder-project-store.ts` edit order).
   - Remove `STORE_TRACKED_PATHSPEC` from `src/models/store/store.types.ts` and its test in `src/tests/store-folder-name.test.ts`. Delete the file if no other test remains in it.
   - Remove `git?` from `StoreRegistrationConfig` (`src/config/config.types.ts`), the `git` branch of `parseStores()` (`src/config/config.ts` L387–L393) and `'git'` from the key list in `StoreRegistry.updateRegistration`, along with its JSDoc (`src/models/store/store-registry.ts` L176–L189).
   - Rework the `git` cases in `src/tests/config.test.ts` (L1015) and `src/tests/store-registry.test.ts` (L200) into tests that a legacy `git` key is ignored on load and dropped on the next write.
   - Reword the "so a later milestone can observe or wrap" sentence in `folder-project-store.ts` (L19–L22) so it states that the funnel is the single place where store-tree writes happen.

8. **Server tests** (no dependencies).
   - In `src/server/__tests__/request-guard.test.ts`, add cases for:
     - an upper-case Host value;
     - an upper-case Origin value;
     - `Application/JSON; charset=utf-8`;
     - a duplicate Origin header value (array form: the first element decides);
     - the 415 path on PUT, DELETE and PATCH.
   - In `src/server/__tests__/index.test.ts`:
     - merge `httpJson` and `rawStatus` into one helper with caller-controlled headers that returns `{ status, json }`;
     - in T-30, assert the exact status of the same-origin JSON POST to `/api/stores/connect` with `{}` (the handler's validation answer);
     - add a live-server case with two `Origin` headers, one same-origin and one foreign, and assert 403.
   - In `src/server/__tests__/routes/stores.test.ts`, add a T-17 sibling: a registered store whose `store.json` is invalid answers 409 on materialize preview, materialize apply and regenerate.

9. **Store and CLI tests** (depends on 6).
   - `src/tests/cli-storage.test.ts`: `storage edit` rethrows non-trust errors. A stubbed `editStore` throwing a plain `Error` prints `Error: …` and exits 1, with no trust preview printed.
   - `src/tests/store-orchestrator.test.ts`: `editStore` with a `path` that is a symlink to the current store folder is treated as a re-point. Without `trustAcknowledged` it throws `StoreTrustRequiredError` and writes nothing. Skip the test where symlink creation is not permitted, as existing symlink tests do.
   - In `src/tests/folder-project-store.test.ts` (compiled by `tsc`), construct `new FolderProjectStore(...)` without `locations` under `// @ts-expect-error`. This proves at compile time that `locations` is required.

10. **GUI** (no dependencies).
    - In `gui/public/css/styles.css`, add `.store-status-badge--auto-runs` to the warning group (`--badge-modified`), and add `.store-preview-auto-runs` with a left border in `var(--color-warning)`.
    - `gui/public/js/components/store-form-dialog.js`, create mode: after `validateRequired`, a non-kebab-case ID shows an inline message and does not submit. Import `KEBAB_CASE_PATTERN` from `../utils/constants.js`, and update the header comment, which says IDs are not checked client-side.
    - `gui/public/js/components/repository-modal.js`: a non-empty ID that fails `KEBAB_CASE_PATTERN` shows an inline message and does not submit. An empty ID is still inferred from the URL.

11. **Documentation** (depends on 1–10). See Documentation Updates. This includes the per-session token decision, the L-6 trigger, the removal of M3 references and the `ctx generate` re-run.

## Dependencies

- Step 2 depends on 1, and step 3 on 2.
- Step 7 follows 6 (both edit `folder-project-store.ts`).
- Step 9 follows 6 (it imports the moved reader in tests).
- Step 11 follows all code steps.
- Steps 1, 4, 5, 6, 8 and 10 are independent of each other.

## Required Components

- **New:** `src/cli/terminal-safe-io.ts`
- **New:** `src/models/store/store-marker-reader.ts`
- `src/utils/terminal-text.ts`
- `src/models/workspace/workspace.manager.ts`
- `src/cli/storage.ts`, `custom-files.ts`, `repo-files.ts`, `directives.ts`, `repo-roles.ts`, `regenerate.ts`
- `src/models/project/project.manager.ts`
- `src/models/store/store-marker.ts`, `folder-project-store.ts`, `repository-reference.ts`, `store.types.ts`, `store-registry.ts`
- `src/orchestration/store-orchestrator.ts`, `store-materialize-orchestrator.ts`
- `src/config/config.types.ts`, `src/config/config.ts`
- `gui/public/css/styles.css`, `gui/public/js/components/store-form-dialog.js`, `gui/public/js/components/repository-modal.js`
- Tests under `src/tests/`, `src/server/__tests__/`, `gui/public/js/components/*.test.mjs`

## Assumptions

- No `config.json` in use carries a meaningful `stores[].git` object, because no Paralizer path ever wrote one.
- `process.stdout.isTTY` reliably distinguishes a terminal from a pipe or file on the supported platforms (Node ≥ 18).
- Paralizer is a single-user developer tool. Shared multi-user machines are not a supported deployment (basis of the token decision).

## Constraints

- No change to the default store's byte layout. `project-store.default-baseline.test.ts` and `workspace-index.golden.test.ts` must pass unmodified.
- `storage` CLI output must stay identical after the refactor in step 2 (its existing tests are the oracle), except for the newly escaped Unicode characters from step 1.
- All relative imports keep `.js` extensions. Temp-file tests register `process.on('exit')` cleanup.
- Version stays at WIP 1.7.0. No release, tag or publish.

## Out of Scope

- Built-in git sync for stores (clone, commit, push, pull preview), per the owner decision. The orphaned M2 deferred item "tombstones for deleted projects" goes with it, because deletes propagate through whatever sync the user chose.
- Removing the redundant `body as { … }` casts in route files (rejected in Structural Improvements).
- The interactive TUI (`src/cli/menu.ts`, `setup.ts`), which does not use the deps writers.
- Real-browser rendering checks for GUI dialogs (see Deferred Items).

## Human Actions

| # | Action | When | Why an agent cannot do it |
|---|--------|------|---------------------------|
| 1 | Review the v1.7.0 WIP changelog and decide when to tag and release | After the run | Releasing is the owner's decision; no agent publishes or tags |

## Acceptance Criteria

- AC-01: `toTerminalSafe` escapes U+2028, U+2029, U+202A–U+202E and U+2066–U+2069 as `\uNNNN` and leaves U+200E, U+200F, U+061C, LF and other printable Unicode unchanged. `toJsonTerminalSafe` escapes the same set, and its output still `JSON.parse`s to the identical value.
- AC-02: `src/cli/terminal-safe-io.ts` provides `terminalSafeWriters()`, and `runStorageCommand` uses it with unchanged output.
- AC-03: `custom-files`, `repo-files`, `directives`, `repo-roles` and `regenerate` escape control characters in all human-readable output and print `--json` output through `toJsonTerminalSafe`.
- AC-04: `custom-files show` and `repo-files show` write the content byte-exact when `stdoutIsTerminal` is false and escaped when it is true. Both deps interfaces declare `stdoutIsTerminal` as required.
- AC-05: `ProjectManager.moveToStore` resolves its source through `requireLocatedBackend`, with unchanged errors and messages. `update()` has a single `Name` block.
- AC-06: `WorkspaceManager.create/update` reject a non-string description with `"Workspace description must be a string."` instead of a `TypeError`, through a module-level `assertWorkspaceDescription(unknown)`. `assertMaxLength` keeps its `value: string` signature and its behaviour.
- AC-07: `store-marker.ts` has no filesystem import. `readStoreMarkerAt` lives in `store-marker-reader.ts`, and the `readMarkerAt` wrapper is gone, with the preview messages unchanged.
- AC-08: `requireReadableFolderBackend` no longer exists; `requireReadableBackend` replaces it.
- AC-09: `FolderProjectStore.list()` reports `too-many-projects` only when a further valid project exists beyond `STORE_MAX_PROJECTS`, and the problem names that project in `projectId`.
- AC-10: The SCP-form URL check rejects a user or host whose raw or percent-decoded form starts with `-`.
- AC-11: `STORE_TRACKED_PATHSPEC` and `StoreRegistrationConfig.git` no longer exist. A `config.json` with a legacy `stores[].git` object loads without error, and the key is absent after the next `stores` write.
- AC-12: The request guard is covered for upper-case Host and Origin values, a parameterised mixed-case Content-Type, duplicate Origin headers (unit and live server) and the 415 path on PUT, DELETE and PATCH. T-30 asserts the exact same-origin status, and `index.test.ts` has one HTTP helper.
- AC-13: Materialize preview, materialize apply and regenerate answer 409 for a registered store with an invalid marker.
- AC-14: `storage edit` rethrows non-trust errors (tested). A symlinked spelling of the current store folder requires a trust acknowledgement (tested). Omitting `FolderProjectStore` `locations` fails `tsc` (tested with `@ts-expect-error`).
- AC-15: The auto-runs badge and the preview list have CSS rules in the warning style, and the "Known gap" note is gone from `gui-frontend.md`.
- AC-16: The store create form and the repository modal reject a non-empty, non-kebab-case ID client-side with an inline message and send no request.
- AC-17: `constraints.md` documents the local API trust model (no per-session token, with a revisit trigger) and the L-6 risk with its new trigger. No manifest document, module README or source comment refers to Milestone 3 or "M3" any more. The CHANGELOG no longer calls the token "deferred".
- AC-18: `npm test` and `npm run test:gui` pass. The default-store baseline and workspace-index golden tests pass unmodified.

## Testing Strategy

Unit tests at each changed function, with the existing `storage` CLI tests as the oracle for the sink refactor. Live-server tests cover the request guard (insight 9cd88827). jsdom tests cover the GUI forms. A compile-time `@ts-expect-error` check covers the required `locations` argument. The golden and baseline tests guard the default store and generated files. The exit gate is a full `npm test` plus `npm run test:gui`.

## Test Plan

- `src/tests/terminal-text.test.ts` — new cases. Each of U+2028, U+2029, U+202A–U+202E and U+2066–U+2069 becomes `\uNNNN`. U+200E, U+200F, U+061C and Arabic/Hebrew letters are unchanged. `toJsonTerminalSafe` output containing the set round-trips through `JSON.parse` and contains none of the raw characters — AC-01
- **New** `src/tests/cli-terminal-safe-io.test.ts` — `out`/`err` escape ESC and U+202E; `writeJson` escapes C1 and U+2028 and parses back identically; `writeContent` is verbatim (TAB, CR, ESC kept) with `stdoutIsTerminal: false` and escaped with `true` or absent — AC-02, AC-04
- `src/tests/cli-storage.test.ts` (existing tests) — pass unchanged after the refactor — AC-02
- `src/tests/cli-custom-files.test.ts` — `show` with `stdoutIsTerminal: false` emits content containing `\t`, `\r` and `\x1b` byte-exact; with `true` emits escapes; `list` escapes a label containing ESC; `show --json` escapes C1 — AC-03, AC-04
- `src/tests/cli-repo-files.test.ts` — the same three assertions for `repo-files` — AC-03, AC-04
- `src/tests/cli-directives.test.ts`, `src/tests/cli-repo-roles.test.ts`, `src/tests/cli-regenerate.test.ts` — one case each: store-sourced text containing ESC is printed escaped — AC-03
- `src/tests/project.manager.test.ts` — `moveToStore` on an unknown project throws `NotFoundError` with the unchanged message, and on a project in an unavailable store throws `StoreUnavailableError`; `update` with a Name still validates and assigns — AC-05
- `src/tests/workspace.manager.test.ts` — `create`/`update` with a numeric `Description` (passed through an `unknown` cast, as REST input would arrive) throw "Workspace description must be a string." and persist nothing; an over-length string still throws the length message — AC-06
- `src/tests/description.test.ts` (existing tests) — pass unchanged, confirming `assertMaxLength` behaviour is untouched — AC-06
- `src/tests/store-marker.test.ts` — still passes for the pure functions. **New** or moved reader tests target `store-marker-reader.ts`. A source check asserts that `store-marker.ts` does not import `node:fs` — AC-07
- `src/tests/store-orchestrator.test.ts` — `previewStore` on a missing marker and on an unparsable marker gives the two unchanged messages — AC-07
- `src/tests/store-materialize-orchestrator.test.ts` — existing unavailable-store tests pass after the rename — AC-08
- `src/tests/folder-project-store.test.ts` — 1000 valid projects plus one trailing invalid directory gives no `too-many-projects` problem; 1001 valid projects gives exactly one, with `projectId` set to the 1001st ID — AC-09
- `src/tests/repository-reference.test.ts` — `git@-x:org/repo.git`, `%2Dgit@host:org/repo.git` and `git@%2Dhost:org/repo.git` are rejected, and `git@github.com:org/repo.git` is accepted — AC-10
- `src/tests/config.test.ts` — a `stores` entry with a `git` object loads, and the parsed registration has no `git` key — AC-11
- `src/tests/store-registry.test.ts` — after `registerStore`/`updateRegistration` on a config whose entry had `git`, the persisted `config.json` has no `git` key — AC-11
- `src/server/__tests__/request-guard.test.ts` — upper-case Host passes; upper-case same-origin Origin passes; `Application/JSON; charset=utf-8` passes; array-form duplicate Origin with a foreign first element gives 403; PUT, DELETE and PATCH with `text/plain` give 415 — AC-12
- `src/server/__tests__/index.test.ts` — the unified helper is used throughout. T-30 asserts the exact status. A new live case sends two `Origin` headers (same-origin plus foreign) and gets 403 — AC-12
- `src/server/__tests__/routes/stores.test.ts` — an invalid-marker store answers 409 on the three routes — AC-13
- `src/tests/cli-storage.test.ts` — non-trust `Error` from `editStore` prints `Error: …`, exits 1 and prints no preview — AC-14
- `src/tests/store-orchestrator.test.ts` — symlinked current path without `trustAcknowledged` throws `StoreTrustRequiredError` and leaves the registration unchanged — AC-14
- `src/tests/folder-project-store.test.ts` — `@ts-expect-error` construction without `locations` (verified by `tsc` in `npm test`) — AC-14
- `gui/public/js/components/store-connect-dialog.test.mjs` — the auto-runs badge keeps its classes. A stylesheet check (read `styles.css` in the test) asserts that rules exist for `.store-status-badge--auto-runs` and `.store-preview-auto-runs` — AC-15
- `gui/public/js/components/store-form-dialog.test.mjs` — create with ID `Team_A` shows the inline message and does not call `api.stores.create`; `team-a` submits — AC-16
- `gui/public/js/components/repository-modal.test.mjs` — ID `My Repo` blocks the submit with the message; an empty ID and `my-repo` submit — AC-16
- Full suites `npm test` and `npm run test:gui`, with `project-store.default-baseline.test.ts` and `workspace-index.golden.test.ts` unmodified — AC-17 (doc review at code review), AC-18

## Documentation Updates

- `docs/agents/project-manifest/constraints.md`:
  - New "Local API trust model" subsection: why there is no per-session token, with the revisit trigger (Approach 6).
  - L-6 paragraph: new revisit trigger.
  - "Folder Store Write Funnel": drop "(M3 seam)".
  - "Store Registrations": remove the opaque `git` sentence, and state that unknown keys are ignored and dropped on write.
  - CLI terminal-safety rule: every deps-based CLI group writes through `terminalSafeWriters()`; raw content goes through `writeContent`; the escaped Unicode set and the intentionally untouched weak marks.
- `docs/agents/project-manifest/api-surface.md`:
  - Add `src/cli/terminal-safe-io.ts` exports.
  - Add the `store-marker-reader.ts` module and remove `readStoreMarkerAt` from the `store-marker.ts` entry.
  - `assertMaxLength` note (L1737): state that `WorkspaceManager` checks the type first (non-string: `Workspace description must be a string.`), as `ProjectManager` does; the signature is unchanged.
  - Add `stdoutIsTerminal` to `CustomFilesCliDeps`/`RepoFilesCliDeps`.
  - Remove `STORE_TRACKED_PATHSPEC` (L1176) and `git?` (L50).
  - L556: refer `listUnavailableStores()` to `UNAVAILABLE_STORE_STATUSES` instead of hand-listing.
  - L1181: drop "M3 pull".
  - Rename to `requireReadableBackend` where it is mentioned.
  - Verify the "not yet" notes at L1166 and L2255, and correct or remove each one according to the code.
- `docs/agents/project-manifest/data-flows.md` — verify the "not yet enforced" note at L144 and correct it according to the code; update any store flow that names the marker reader's module.
- `docs/agents/project-manifest/rest-api.md` — `PUT /api/stores/:id` and the trust gate paragraph link to `data-flows.md` "11b-bis. Store Re-point Trust Flow".
- `docs/agents/project-manifest/gui-frontend.md` — remove the auto-runs "Known gap" (L176); note the client-side kebab-case check in the store form dialog and the repository modal.
- `docs/agents/project-manifest/curation-log.md` — standing decisions: no built-in store sync (owner decision 2026-12-01); per-session token declined; L-6 trigger.
- `README.md` "Project stores" — one sentence: Paralizer does not sync stores; keep a store folder under git, a sync tool, or local only, as you prefer.
- `src/config/README.md` (L11) — remove the `git` field from the `stores` description.
- `src/models/README.md` — add `store-marker-reader.ts`.
- `src/utils/README.md` — `terminal-text.ts` Unicode set.
- `src/orchestration/README.md` — renamed helper, if it is mentioned.
- `src/tests/README.md` — the new test files.
- `CHANGELOG.md` under `## v1.7.0 - **WIP; UNRELEASED**`, in house style:
  - replace the "Known items, deferred to a follow-up" line with a line stating the token decision and the accepted L-6 risk;
  - `Security: All CLI command groups now escape terminal control characters, Unicode line separators and bidi controls in store-sourced text; redirected file content stays byte-exact.`;
  - `Stores: The too-many-projects problem now names the first ignored project.`;
  - `Stores: The unused git setting in store registrations was removed; Paralizer leaves syncing a store folder to the user.`;
  - `GUI: Store and repository IDs are checked for kebab-case before submitting; auto-running files are highlighted in the store preview.`
- Re-run `ctx generate` (new source files, AGENTS.md §2).

## Deferred Items

| # | Deferred Item | Origin | Reason Deferred | Notes |
|---|---------------|--------|-----------------|-------|
| 1 | Real-browser rendering check of the store dialogs | Rework 1 synthesis, QA WP-014 | No browser test harness exists; adding one is a separate tooling decision | Reconsider if a browser harness (for example Playwright) is introduced |
| 2 | Recording a baseline worktree run for the exit gate | Rework 1 synthesis, QA WP-016 | A process step for the QA agent, not code; rework 1 justified skipping it by zero failures | Apply when an exit gate shows a failure whose origin is unclear |
| 3 | Cache or injectable factory for `StoreRegistry` backends | Rework 1 synthesis, WP-006 | Rejected: the stateless re-read is required and only one test patches a prototype | Reconsider if profiling shows registry rebuilds as a hotspot |
| 4 | Removing redundant `body as { … }` casts in route files | Rework 1 synthesis, Developer WP-008 | Rejected: cosmetic, no behaviour or type-safety change, spread over route files this plan does not touch | Drop each cast when its route is next edited |

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| **Escaping changes output a script relies on** (for example `list` output) | Only control, line-separator and bidi characters change, and these never occur in well-formed IDs or labels. `show` content stays byte-exact when piped. `--json` keeps exact values. |
| **`show` on a terminal looks noisy** (TAB shown as `\x09` in a script) | Accepted and cosmetic (design review 1, Decision 2): the terminal case is the injection case. The help line from step 3 tells the user that redirected output is byte-exact. |
| **`isTTY` misdetection** (an IDE terminal reported as non-TTY) | It fails open to verbatim output only for content the user explicitly asked to print. Labels, IDs and messages are always escaped. |
| **Removing `git` drops a hand-written value** | No Paralizer path writes it. The key is ignored rather than rejected, so the config still loads. The CHANGELOG states the removal. |
| **Declining the token is the wrong call** | The decision and its revisit trigger are recorded in `constraints.md`. Reversing it later is additive (guard plus SPA bootstrap) and does not conflict with anything in this plan. |
| **Moving `readStoreMarkerAt` breaks imports** | `tsc` in `npm test` catches every missed import. The marker messages are pinned by tests (AC-07). |
| **Refactoring the `storage` sink changes its output** | The existing storage CLI tests are the oracle (AC-02). They run before the other groups adopt the helper. |

## Recommended Workflow
- **Workflow:** ledger
- **Rationale:** About ten independent steps across CLI, models, config, server tests, GUI and docs, plus two security decisions and a removal of config surface, benefit from formal QA, security audit and review stages.
