# Synthesis: File Templates

### Outcome Summary

Paralizer gained a file templates feature: reusable file definitions saved in a default or folder store, copied as independent custom files at project and workspace level through the GUI, REST API and a new `paralizer templates` CLI group, with a server-side risk gate for executable and auto-running templates from folder stores. The three pulled-in follow-ups also shipped: workspace-level `custom-files add/update/delete`, route tests for the existing transfer routes, and a narrow-viewport header nav wrap. All 19 work packages passed every active stage. The 375 px browser check of the dialogs and row-action menu was not run and remains an open human action.

### Metrics

- Work packages: 19 of 19 COMPLETE; 19 of 19 with all active stages PASS; 0 missing stages.
- Security audits: 15 WPs audited, 0 security issues; every audit passed with no Critical, High or Medium finding.
- Code review: 0 Blocking and 0 Fix-Forward findings in every review. Documentation-Forward items were all resolved in the documentation stage.
- Final exit gate (WP-019 QA): `npm test` 2472 pass, 0 fail, 2 skipped; `npm run test:gui` 814 pass, 0 fail. Both suites ran in full with zero failures, so no baseline worktree was built (nothing could be a new failure).
- Test growth over the run: 2398 (WP-001) to 2472 backend tests; 759 (WP-016) to 814 GUI tests.
- Coverage percentages were not recorded by any pipeline. No ESLint config exists in the repository; `tsc` was the only static analysis.
- `tech-stack.md` needed no change (confirmed by WP-019).

### Failed Metrics and Blockers

No failing pipelines, blocking findings or security issues were recorded. The only unverified item is listed under Deferred & Follow-Up Items (375 px browser check).

### Strategic Recommendations

- **Single classifier, single gate definition.** `classifyTemplateFile` (model layer) feeds the preview, `resolveForUse` and the risk gate. `riskAcknowledgementRequired` is the sole definition of the gate. Keep any new template surface on these and do not add a client-side classifier.
- **Resolve once, copy a value.** Routes and the CLI call `resolveForUse` once, gate on it and pass the resolved template to `ProjectManager.createCustomFileFromTemplate`. `ProjectManager` never reads templates. This prevents a gate/copy content mismatch and should hold for the planned link mode (MS02).
- **Pure policy function with a test seam.** `assertTemplateUsable` (D1) carries a defaulted `copyRule` argument so the same-store flip and the future link branch stay local and tested.
- **Fingerprint oracle pattern.** Pinning the no-templates fingerprint as a committed constant (WP-001) before touching `computeContentFingerprint()` let WP-006 prove that upgrades never flag existing stores as changed. Reuse this for any future change to a persisted-content hash.
- **Reusable GUI patterns.** The accessible disclosure row menu (WP-016), the owner-agnostic dialogs that take resolve/load/submit callbacks with sequence counters against stale responses (WP-017, WP-018), and the shared `appendRiskLists` renderer are good precedents for future dialogs. Reusing `.modal--wide` and `.modal--form` avoided a third narrow-viewport case.
- **Extract-then-extend refactor.** WP-002's owner-dispatch helpers (`listFilesOf`, `addFileTo`, `removeFileFrom`) gave transfer and template creation one add path, so validation, collisions and limits stay identical.

### Code Insights

**Developer**
- `src/models/store/store-template-file.ts`: `ProblemCollector`, `readString` and `isRecord` are re-implemented in smaller form; private in `store-project-file.ts`. Consolidate at a third store format (WP-004).
- `src/models/store/folder-project-store.ts`: `removeOrphans` prunes only under `templates/{id}/content/`; stray files beside `template.json` survive a rewrite. Harmless, documented in `data-flows.md` (WP-005).
- `src/models/template/template.manager.ts`: `StoreRegistry.listStores()/getBackend()` rebuild all backends per call, so manager calls cost O(stores) rebuilds (WP-007).
- `src/server/routes/workspaces.ts`: `registerWorkspaceRoutes` takes test-only launch overrides before the new optional parameter, forcing `undefined` placeholders; an options object would be cleaner (WP-011).
- `src/cli/custom-files.ts`: `handleTransfer` duplicates the owner-aware sync now in `syncOwner` (WP-013).
- `src/cli/templates.ts`: `joinPath` is duplicated in the manager and a route; dry-run notice wording lives only in the CLI (WP-012).
- `gui/public/js/components/file-definition-editor.js`: hard-coded "custom file" wording in discard and save-failure fallback text, shown in the Templates view; `templates.js` inserts its store field at `editor.children[1]` (WP-015, documented).
- `gui/public/js/views/project-custom-files.js`: static import cycle with `templates.js`; `templateContextLabel` uses the project ID rather than the name; the review checkbox is revealed by matching `/acknowledg/i` in the 400 message (WP-017).
- `gui/public/js/views/project-custom-files.js` and `views/templates.js`: store-select filtering (`ready && writable !== false`) is duplicated (WP-018).
- `gui/public/css/styles.css`: several separate `max-width: 768px` blocks exist; consolidating would simplify ownership comments (WP-019).

**QA**
- Thin classifier tests: add backslash-path and extensionless-shebang cases (WP-003).
- Fixture covers one project only; a multi-project fixture would pin aggregation order (WP-001).
- No tests for: an unparseable template not affecting the fingerprint (WP-006); 409 on from-template routes and per-store routes (WP-010, WP-011); the auto-executing path gate in route tests (WP-011); the stray-file orphan case (WP-005); malformed JSON body on `from-custom-file` (WP-010).
- Dialog edge cases: a non-409 resolve error clears `ackRequired`, and a later successful resolve resets `conflict`, re-enabling Create (the server still refuses) (WP-017).
- View-level glue for `openSaveAsTemplateDialog` (store-list failure toast, filtering) is tested only indirectly (WP-018).

**Security Auditor**
- `removeTemplate` uses recursive `rmSync` after the path guard; a TOCTOU symlink swap is theoretically possible but needs local write access to the store (WP-005).
- `FileName` is validated after the stat probe in `store-template-file.ts` (Low, WP-004).
- Keep rendering preview templates from untrusted stores via `textContent` only (WP-018).

**Reviewer**
- Per-store routes fall back to 400 for unmapped errors while the merged list uses 500; consider unifying (WP-010).
- `report()` in `custom-files.ts` prints "All workspaces are in sync" even for workspace-scoped mutations (WP-013).

### Deferred & Follow-Up Items

1. **Human action, open: 375 px browser verification (WP-019).** Source: Project Manager decision (Ledger Doctor repair), after QA, code review and documentation all recommended it. Priority: medium. Verify in a real browser at 375 px: the from-template dialog and credential switch wizard (`.modal--wide`), the store materialize dialog (`.modal--form modal--wide`), the save-as-template, transfer and store connect dialogs (`.modal--form`), the Templates delete confirmation, and the row-action menu unclipped. Nothing on this check was verified in a browser. QA's real-browser check at 375 px and 640 px covered only the header nav. The 200% zoom part of the nav check was inferred from the 640 px check, not tested separately. The criterion was removed from WP-019 so the ledger does not claim verification. **Deferred.**
2. **Manual end-to-end run, not performed.** WP-019 planned a manual end-to-end run to be recorded in this synthesis. No pipeline had browser tooling and none ran it. Coverage is by automated tests only. **Deferred**, to be done with item 1.
3. **Own-write protocol for template mutations** (WP-009; Developer, QA and Reviewer, medium). Template mutations skip `fingerprintOf`/`refreshSnapshot`, so a user's own template edit in a folder store will flag `contentChangedSinceReview`. The note asked the REST/CLI WPs to handle it, but no WP record shows it was handled and no test pins the behaviour. **Deferred**; verify and fix first.
4. **CLI `use` and REST from-template parity re-check** (WP-012; Developer and QA, medium). WP-012 shipped before the from-template routes existed (WP-011 landed later). Re-check parity. Also list `save`/`use` flags in `api-surface.md` (Documentation). **Deferred.**
5. **Machine-readable error code for the missing-acknowledgement 400** (WP-017; Developer and Reviewer, low) so the dialog stops matching `/acknowledg/i`. **Deferred.**
6. **Move `normaliseTemplate`/`storeLabel` to a utils module** to remove the `project-custom-files.js` and `templates.js` import cycle (WP-017; Reviewer, low). **Deferred.**
7. **Add a noun option to `file-definition-editor.js`** for the hard-coded "custom file" fallback wording in the Templates view (WP-015; Developer and QA, low). **Deferred.**
8. **Shared helpers** (low, all **deferred**): the store-select filter (WP-018); `joinPath` (WP-012); `handleTransfer` sync and the workspace-scoped sync message (WP-013); `isRecord`/`readString` at a third store format (WP-004); a shared custom-file mock for route tests (WP-014); a shared `StorePreview` builder for CLI tests, since hand-cast fixtures silently break on new required fields (WP-009).
9. **Test additions** (low, **deferred**): the gaps listed under Code Insights, QA.
10. **Consolidate the separate `max-width: 768px` blocks in `styles.css`** (WP-019; Developer and QA, low). **Deferred.**
11. **Pass the project name to `templateContextLabel`** (WP-017; low). **Deferred.**
12. **Out-of-scope for this plan:** link mode (MS02) and user-defined template variables (MS03). The plan rejected adding a `mode` field now and a provenance field on copies. The `EXECUTABLE_EXTENSIONS` structural-improvement row was rejected; no work was created from it.

### Next Steps

- Run the open human action (items 1 and 2) in a real browser against a running backend with data, then record the result against the project.
- Settle item 3 (own-write protocol) and item 4 (parity re-check), then add the corresponding tests. These are the only items that could affect behaviour.
- Seed the next plan from the Deferred list. Likely themes: MS02 link mode (the policy function and resolve-once design are ready for it) and MS03 template variables (the Templates view is shareable).
- Pending manual Knowledge Archiver re-run: the archiver ran but committed 0 insights because repository "dev" is not registered in any knowledge store. One candidate (template mutations skip the own-write protocol, see Deferred item 3) is waiting. Register the repository (or supply the registered name) and re-run with `cwd_path` /Users/smordziol/Webserver/Workspaces/repo-parallelizer/DEV and `project_storage_path` /Users/smordziol/Webserver/Workspaces/repo-parallelizer/DEV/paralizer/docs/agents/plans/2026-12-17-file-templates.
- Optional hygiene batch: the shared-helper and import-cycle refactors (items 5 to 8, 10, 11).
