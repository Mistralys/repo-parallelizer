# Synthesis: File Templates MS03 - Custom File Variables

### Outcome Summary

Custom files gained declarative variable commands (`{showvar: $WORKSPACE.ID}` and four other built-ins) that are rendered per workspace inside `writeCustomFiles`, while stored content is never rewritten and files without a known command stay byte-identical. The milestone added a pure variable engine, save-time validation in both managers, a per-file line-ending setting, coded REST errors, rendered preview in REST, CLI and GUI, a `variables builtins` CLI group, and render-failure reporting in `regenerate`. All 18 work packages passed every active stage; user-defined (`CUSTOM_`) variables are deliberately left to MS04.

### Metrics

- Work packages: 18 of 18 COMPLETE, all active pipeline stages passed (no missing stages).
- Final exit gate (WP-018 QA, after deleting stale `dist`): `npm run build` OK; `npm test` 2630 run, 2628 pass, 0 fail, 2 skipped (same skips as baseline); `npm run test:gui` 850/850 pass. Baseline at commit 58e37c0 had 0 failures, so no new failures.
- Test growth: 2482 (WP-001) to 2630 backend tests; GUI suite 814 to 850.
- Coverage percentages were not recorded by any pipeline.
- Security audits: 9 WPs audited (WP-004, 005, 006, 007, 009, 010, 013, 015, 018); 1 finding in total (WP-005, Medium, CWE-1333), remediated and re-audited clean. Final open security issues: 0.
- Code review: 17 WPs reviewed, 0 blocking, 0 fix-forward findings.
- Rework: only WP-005 (2 implementation rework cycles, 1 QA fail, 1 security fail).
- Browser check (WP-018): editor controls checked at 375 px and 320 px (about 200 % zoom) with ai-insights-browser; no horizontal overflow.

### Failures and Blockers

Resolved during the cycle (none remain open):

- **WP-005 security-audit FAIL (Medium, CWE-1333):** the command-open regex backtracked quadratically over backslash runs (about 24 s extrapolated for 256 KB). Replaced by a linear `indexOf`-based finder and an incremental line tracker.
- **WP-005 QA FAIL (High):** a second quadratic path, repeated unterminated escaped openers (about 8.8 s for 220 KB). Fixed with a no-close line-end cache and end-of-line consumption of broken live commands. Both re-audited and verified; linear-time perf tests were added.

### Strategic Recommendations

- A pure, I/O-free engine with a lookup function (`VariableLookup`) is the smallest seam for MS04's layer chain; `VARIABLE_COMMANDS` carries `checkArgs/variables/render`, so new commands are additive.
- Make cross-cutting dependencies required parameters (`writeCustomFiles(..., lookup)`) so the compiler enforces rendering at every call site.
- Derive CLI, REST and GUI help from the registries (`BUILTIN_VARIABLES`, `VARIABLE_COMMANDS`) to prevent documentation drift.
- Route both preview and write through `renderCustomFileForWorkspace` so they cannot disagree; the GUI never contains its own renderer.
- Keep variable validation in manager save paths, never in `validateCustomFileInput`, because the store parser calls the latter and would silently drop stored files.
- Apply the line-ending preset on create only, with private `*With(applyLineEndingDefault)` variants so copies and transfers preserve an absent value.
- Parser-style code over untrusted content needs adversarial linear-time tests as a standing gate (two quadratic paths slipped past the first implementation).

### Code Insights

**Developer**
- WP-004: `ProblemCollector` is hardwired to code `invalid-project` and `projectId`; MS04's third store format may need a generic subject field.
- WP-008: `default-project-store.loadTemplates` casts `rec.LineEnding` unchecked and relies on `validateCustomFileInput`; an `isLineEndingSetting` guard would be clearer.
- WP-013: directive, repository and project routes in `projects.ts`/`workspaces.ts` still use inline `sendError(errorStatus(...))`.
- WP-015: `registerProjectRoutes` takes an optional trailing `appConfig`; omitting it silently drops the project preview route.
- WP-017: `defaultLineEndingFor` is mirrored client-side (cannot import from `src`); drift risk with `src/models/file-definition.ts`.
- WP-012: a shared `StoreRegenerateProjectResult` fixture builder would avoid churn across literal fixtures.

**QA**
- Gaps flagged: no committed seeded property test for byte-identical no-command rendering (WP-005); WP-001 "nine kinds" test checks key counts rather than named kinds; no test for the throwing-action path of `runOwnWrite`; no end-to-end CLI preview run with real `builtinLookup`; no client-side drift test for `defaultLineEndingFor`; real-browser 375 px layout verified by inspection only in WP-017.

**Security Auditor**
- WP-013: `sendErrorFrom` echoes any `Error.message` for fallback statuses; ensure non-coded internal errors (for example fs errors with absolute paths) cannot reach it. Acceptable for a local-only app.
- WP-007: upstream ID validation is an unstated dependency of the registry's safety class.

**Reviewer**
- Gold nuggets: required `lookup` parameter; `*With(applyLineEndingDefault)` variants; registry-derived CLI output; single `renderFailureMessage()`; single `previewCustomFile` helper.
- Maintainability: `runOwnWrite` does not refresh the snapshot if the action throws (consider `try/finally`); `templates.js` still imports `formatCustomFilePath` from `project-custom-files.js`; issue-list formatting duplicated in `showPreviewResult` and `showVariableUsageIssues`.

**Documentation**
- `curation-log.md` (V1-V11, MS03/MS04 split, run order MS01, MS03, MS04, MS02) was not written because the file is restricted to the manifest curator/reviewer.
- `rest-api.md` per-section error notes may still say `{ error }` on routes not yet migrated to `sendErrorFrom`.
- `docs/cli-reference.md` has no templates group section and its `regenerate` usage line omits `--store`.
- `gui-frontend.md` API tables omit the new preview methods (documented in the editor section).

### Deferred & Follow-Up Items

| # | Type | Source | Agent | Description | Priority / rationale |
|---|---|---|---|---|---|
| 1 | Deferred | WP-010 | Developer/QA | Duplicate error-log entries on repeated render failures | Low; deferred by the plan |
| 2 | Deferred | WP-013 | Planner/Developer | Per-store template route fallback statuses (400) vs merged list (500) not unified | Low; client-visible change, no gain |
| 3 | Deferred | WP-013, WP-015 | Developer/Reviewer | Migrate remaining inline `sendError(errorStatus(...))` routes to `sendErrorFrom`; make `appConfig` required in `registerProjectRoutes` | Low; later cleanup |
| 4 | Deferred | WP-003 | QA/Reviewer | `runOwnWrite` snapshot refresh on a throwing action (`try/finally`) plus test | Low |
| 5 | Deferred | WP-005 | Planner | `CUSTOM_` user-defined variables, `chainLookups`, `listVariableReferences`, layer subcommands | MS04 scope; save paths currently reject `CUSTOM_` names |
| 6 | Follow-up | WP-005, WP-009 | Documentation | Record V1-V11 and the MS03/MS04 split in `curation-log.md` (manifest curator/reviewer only) | Medium |
| 7 | Follow-up | WP-005 | QA | Commit a seeded random property test for byte-identical no-command rendering | Low |
| 8 | Follow-up | WP-005 | QA/Developer | V4 behaviour for escaped-but-unterminated and multi-line commands, and `{showvar: $X\}`, is unspecified; confirm with owner | Low |
| 9 | Follow-up | WP-017 | Developer/QA | Guard against drift of client-side `defaultLineEndingFor`; the Templates editor's AGENTS.md switch hint still says "Custom Files" | Low |
| 10 | Follow-up | WP-014 | Documentation | Add a templates group section and the `--store` usage to `docs/cli-reference.md`; list `variables` and `templates` in its help sentence | Low |
| 11 | Follow-up | WP-018 | Documentation | List the preview methods in the `gui-frontend.md` API tables | Low |
| 12 | Follow-up | WP-018 | Reviewer | Extract the shared issue-list formatting helper in `file-definition-editor.js` | Low |
| 13 | Follow-up | WP-014 | Release Engineer | Changelog prose summary only mentions credentials; add a sentence on custom-file variables, line endings and preview when the v1.8.0 entry is finalised | Low |
| 14 | Follow-up | WP-004 | Developer | Generalise `ProblemCollector` before MS04's third store format; consider the other `errorMessage` duplicates in `default-project-store.ts` and `folder-project-store.ts` | Low |
| 15 | Follow-up | Plan (WP-018) | Planner | Human Action 1: real-browser check by a person (automated 375 px / 200 % check done) | Per plan |

### Next Steps

- Plan MS04 (user-defined `CUSTOM_` variables, layer chain, object variables), reusing the engine's `VariableLookup`, command registry and the shared `assertVariableUsage`/`isBuiltinVariableName` seams.
- Have the manifest curator record V1-V11 and the MS03/MS04 split in `curation-log.md`.
- Finalise the v1.8.0 changelog entry (prose summary) and perform the human real-browser check.
- Bundle the low-priority cleanups (items 3, 4, 9, 10-12) into a small hygiene work package.
