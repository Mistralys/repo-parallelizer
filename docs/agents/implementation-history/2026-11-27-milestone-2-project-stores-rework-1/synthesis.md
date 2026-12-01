# Synthesis: Milestone 2 Project Stores - Rework 1

### Outcome Summary

The rework closed the actionable items from the Milestone 2 project stores synthesis across all 16 work packages. Unavailable stores now return 409 from materialize and regenerate on REST and the CLI, and all CLI groups share one config-path-aware service graph. Security findings L-1 to L-5 were fixed, the duplicated store primitives were consolidated, and GUI and documentation gaps were closed. The L-6 check-to-use race and the per-session token remain as accepted or deferred risks.

### Metrics

- Work packages: 16 of 16 COMPLETE; every active pipeline stage passed (no FAIL pipelines, no rework cycles).
- Final exit gate (WP-016 QA): `npm test` 2159 tests, 2157 pass, 0 fail, 2 skipped; `npm run test:gui` 666 pass, 0 fail.
- Test growth during the run: 2108 (WP-001) to 2159 server tests; GUI 660 to 666.
- Security audits: 14 audits, 0 security issues, no Critical/High/Medium findings.
- Code reviews: 0 blocking and 0 fix-forward issues across all reviewed WPs.
- Version: stays at WIP v1.7.0 (last tag 1.6.0); no breaking change, no migration guide.
- Golden files: `project-store.default-baseline.test.ts` and `workspace-index.golden.test.ts` pass unmodified.

#### Failed metrics, blockers, security concerns

None. No pipeline failed. Open low-priority items are listed under Deferred & Follow-Up Items.

### Strategic Recommendations

- Shared primitives pay off early: `guardedStorePath`, `pathsOverlap` and `readStoreMarkerAt` now have one strict implementation. M3 (pull/write funnel) should build on them rather than add new path logic.
- Typed orchestrator errors (`StoreTrustRequiredError`, `StoreUnavailableError`) let REST and CLI translate refusals without pre-checks. Keep this pattern for future gates, because only the orchestrator knows whether a path is a real re-point.
- Sink-level sanitising (`toTerminalSafe` wrapped once in `runStorageCommand`) beats per-call-site escaping. Extend it to the remaining CLI groups.
- `UNAVAILABLE_STORE_STATUSES` is the single named set for unavailability; every new store-aware caller should use `isUnavailableStoreStatus`.
- New REST routes must use `readObjectBody` (convention recorded in `constraints.md`).
- Making `FolderProjectStore` `locations` required removed a fail-open overlap check; prefer required deps over optional ones for safety checks.
- The baseline fixture key `DEV2` was never a valid workspace id (invalid under `isValidWorkspaceId`), so it was renamed to `DEVB` in the default-store scenario and baseline. This was the only byte change in the baseline.

### Code Insights

#### Developer
- WP-001: `readStoreMarkerAt` gained a `stage` ('read'|'parse') field so the orchestrator keeps two distinct error texts; a thin private `readMarkerAt` wrapper remains in `store-orchestrator.ts` and could be inlined. `store-marker.ts` is no longer pure (consider a separate file-reading module).
- WP-003: `moveToStore` still hand-resolves locate plus the unavailable throw; it could use `requireLocatedBackend`.
- WP-004: `list()` reports `too-many-projects` when any directory follows the 1000th valid entry, and the problem carries no `projectId`. `ProjectManager.update` has two consecutive `changes.Name` blocks that could merge.
- WP-006: `requireReadableFolderBackend` returns the generic backend and is misnamed (suggest `requireReadableBackend`). `store-registry` `getBackend`/`entryOf` rebuilds backends on every call, forcing prototype patching in tests.
- WP-007: AC text said `preview.rootPath` but `StorePreview` exposes `path`; the `move-project` audit is keyed to the target store with the source in details.
- WP-008: remaining `body as {...}` casts in routes could become typed field readers.
- WP-011: `custom-files show` and `repo-files show` still print file content raw.
- WP-013: `KEBAB_CASE_PATTERN` had no GUI consumer at export time (later used by the materialize dialog in WP-014).
- WP-014: the auto-runs badge classes `store-status-badge--auto-runs` and `store-preview-auto-runs` have no CSS.
- WP-016: `index.test.ts` has two HTTP helpers (`httpJson`, `rawStatus`) that could be unified.

#### QA
- WP-002: no compile-time negative test proves omitting `locations` fails `tsc`.
- WP-007: `editStore` re-point equality uses `path.resolve` only, so a symlinked spelling is treated as a re-point (safe direction, untested).
- WP-009: no route-level test for the invalid-marker 409 (only the removed-folder case).
- WP-011: `toTerminalSafe` leaves U+2028/U+2029 and bidi overrides (U+202E) unescaped; no test pins the intent.
- WP-012: no test asserts that non-trust errors from `handleEdit` are rethrown.
- WP-014: no real-browser rendering check of the dialog.
- WP-016: the same-origin JSON POST test only asserts "not 403/415"; the exit gate baseline worktree run was skipped (justified by zero failures).

#### Security Auditor
- WP-001: low TOCTOU hardening observation on `readStoreMarkerAt` (lstat then read).
- WP-004: `WorkspaceManager` lacks a string type guard before `assertMaxLength`.
- WP-016: additional guard test cases suggested for duplicate headers, case-insensitivity and the PUT/DELETE/PATCH 415 path.

#### Reviewer
- WP-005: the scp-form branch could reuse `startsWithDash` for symmetry.
- WP-013: `KEBAB_CASE_PATTERN` exported but initially unused.
- WP-014: auto-runs badge CSS missing.

#### Documentation
- WP-002: `constraints.md` carried a second copy of the fail-open claim (fixed).
- WP-003: the `api-surface.md` `listUnavailableStores()` comment hand-lists the status pair; it could reference `UNAVAILABLE_STORE_STATUSES`.
- WP-011: U+2028/U+2029 and bidi limits are not documented in `constraints.md`.
- WP-012: `rest-api.md` Edit trust gate should cross-link `data-flows.md` 11b-bis.
- WP-015: other "not yet" notes in `api-surface.md` (such as `workspaceArtifactsOrchestrator` injected but not consulted) were not verified.

### Deferred & Follow-Up Items

**Deferred**
- Project-level / WP-015 (Release Engineer): per-session token remains deferred in the CHANGELOG `Security:` line.
- WP-009 (QA, Reviewer, Release Engineer): add a route-level invalid-marker 409 test for GUI/REST materialize and regenerate. Low priority.
- WP-011 (Developer): apply the terminal-safe sink to `custom-files show` and `repo-files show`. Low.
- WP-011 (QA, Documentation): decide whether U+2028/U+2029 and bidi overrides should be escaped; add a pinning test and document the limit. Low.
- WP-014 (Developer, QA, Reviewer): add CSS (warning style) for the auto-runs badge; it is recorded as a Known gap in `gui-frontend.md`. Low.
- WP-016 (QA, Reviewer): tighten the same-origin JSON POST assertion to the exact handler status; record a baseline worktree run for the exit gate. Low.
- WP-016 (Security Auditor): extra request-guard tests for duplicate headers, header case and the PUT/DELETE/PATCH 415 path. Low.
- WP-012 (QA): test that `handleEdit` rethrows non-trust errors. Low.
- WP-007 (QA): test that a symlinked spelling of the current folder demands acknowledgement. Low.
- WP-004 (Developer, QA): `too-many-projects` problem carries no `projectId`; fires on any trailing directory. Low.
- WP-003 (Developer, QA): route `moveToStore` through `requireLocatedBackend`. Low.
- WP-006 (Developer, Reviewer): rename `requireReadableFolderBackend` to `requireReadableBackend`; cache backends in `store-registry` for testability. Low.
- WP-001 (Developer, QA, Reviewer): inline the thin `readMarkerAt` wrapper or drop the `stage` field if messages are unified; consider a separate file-reading marker module. Low.
- WP-004 (Security Auditor): add a string type guard in `WorkspaceManager` before `assertMaxLength`. Low.
- WP-013 (Developer, Reviewer): adopt `KEBAB_CASE_PATTERN` in other client-side ID validation (store form, project and repo creation). Low.
- WP-015 (Documentation): verify remaining "not yet" notes in `api-surface.md`. Low.
- WP-003 (Documentation), WP-012 (Documentation): small doc cross-reference tidy-ups (`UNAVAILABLE_STORE_STATUSES` reference, `rest-api.md` link to `data-flows.md` 11b-bis). Low.

**Accepted risk**
- WP-015: L-6 check-to-use race on store paths, recorded in `constraints.md`. Revisit with M3's write funnel.

**Out-of-scope**
- None were explicitly marked.

### Next Steps

- Plan Milestone 3 (pull/write funnel) on top of the shared store primitives, and revisit the L-6 accepted risk there.
- Decide the per-session token approach, the last open item in the CHANGELOG `Security:` line.
- Bundle the low-priority test and tidy-up items above into one small hardening plan.
- Human action: review the WIP v1.7.0 changelog and decide when to tag and release; the release decision was left to the user.
