# Synthesis: Milestone 2 - Project Stores

### Outcome Summary

Milestone 2 delivered project stores: a built-in default store (byte-identical to the pre-existing persistence, no migration) plus connectable folder stores that hold shareable project definitions, with global project IDs, repository aliasing and materialize, machine-local Notes, a server-enforced trust gate on connect, and management through a Settings > Storage tab, REST routes and a `paralizer storage` CLI group. All 23 work packages passed every active pipeline stage; the one security finding (no cross-site protection on the local API) was fixed and re-audited. The release version was kept at the existing WIP 1.7.0 rather than the planned 1.9.0, and several low-priority hardening and cleanup items were deferred.

### Metrics

- Work packages: 23 of 23 COMPLETE; 0 missing pipeline stages.
- Final verification (WP-023 QA, after the security rework): `npm test` 2085 tests, 2083 pass, 0 fail, 2 skipped; `npm run test:gui` 654 pass, 0 fail; `paralizer help` lists `storage`.
- Test growth over the run: 1805 (WP-001) to 2083 passing server/CLI tests.
- Coverage (only measured on WP-016): 89% line / 76% branch for `store-materialize-orchestrator.js`.
- Byte oracle: the WP-001 default-store baseline replayed byte-for-byte at WP-002 and WP-013 closing checks.
- Security: 1 Medium (F1) found at WP-023 and fixed; all other audits passed with 0 verdict-affecting findings; `npm audit` 0 vulnerabilities, no new dependencies.
- Rework: WP-023 had one implementation, QA and security-audit rework loop. No other WP failed a stage.

#### Failed metrics and blockers

- WP-023 security-audit FAIL (first pass): F1, Medium (A04/A01). The local API validated no Host, Origin or Content-Type, so a visited web page could POST `trustAcknowledged:true` to `/api/stores/connect`. Fixed by `src/server/request-guard.ts` (`checkLocalRequest`: Host allowlist 403, foreign/null Origin on state-changing methods 403, non-JSON Content-Type 415); re-audit PASS.
- No open blockers at close.

### Strategic Recommendations

- Extracting persistence into `DefaultProjectStore` and proving it with a captured byte oracle (WP-001) made "zero migration" literally verifiable. Reuse the pattern for any future persistence refactor.
- `errorStatus` maps by `instanceof ConflictError` instead of an enumerated list, so new conflict errors (including M3's) map to 409 with no helper edit.
- Enforce trust in the server by request content, and treat the local API as a hostile-web surface: the F1 finding showed a server-side gate is only as strong as the transport protecting it. The request guard now covers the whole server, not only the store routes.
- One deps object per orchestrator (`StoreOrchestratorDeps`, `StoreMaterializeOrchestratorDeps`) turns a missing dependency into a compile error; both gained a required `locations` field beyond the plan.
- Alias translation lives at one boundary (`FolderProjectStore`), so store files keep the owner's IDs and teammates' machines are unaffected.
- The pure, source-abstracted `parseProject` over `StoreFileSource` is the seam M3 can reuse to preview a pull from git blobs.
- Version bookkeeping: the plan's v1.9.0 was a placeholder; the WIP-version rule (last tag 1.6.0 plus a minor bump) gave 1.7.0. Plans should state versions as "next minor over last tag" to avoid this mismatch.

### Code Insights

#### Developer
- WP-001: `ProjectManager.now()` uses `new Date()` directly, which makes the Date-subclass scripted clock work; an injectable clock would simplify it.
- WP-008: parser caps (project.json 1 MiB, 500 custom files, 16 MiB total, 200 repos/workspaces) were the developer's choice; the security audit accepted them. `serialiseProject` throws if a repository ID has no reference.
- WP-011: `has()` is true for any project directory even with an invalid `project.json`, so IDs stay reserved. The optional `locations` constructor argument makes the overlap check fail open if omitted.
- WP-013 (debt): `StoreRegistry` rebuilds all backends on every call, so each `ProjectManager` mutator triggers several rebuilds; consider a per-call memo.
- WP-015 (debt): `overlaps()` and `readMarkerAt()` in `store-orchestrator.ts` duplicate logic in `folder-project-store.ts`.
- WP-020: `cli/custom-files.ts`, `directives.ts`, `repo-files.ts` and `repo-roles.ts` still build `ProjectManager` without the shared `configPath` registry.
- WP-023: `DEFAULT_STORE_ID` is duplicated in three GUI views; `dashboard.js` keeps the store list in module-level `_stores`.

#### QA
- WP-001: the oracle covers one project and no failure paths; multi-project index ordering is not covered.
- WP-006: a whitespace-only marker `Name` passes validation.
- WP-008: the 51-directive and 500-file / 16 MiB cap boundaries lack explicit tests.
- WP-016: untested branches include unsafe-URL rejection, `alias-url-differs` warnings and the `notSetUp` listing.
- WP-019 (medium): materialize and regenerate for an unavailable store return an empty 200 instead of 409.
- WP-022: Storage tab verified in jsdom only; no real-browser layout check.
- WP-023: the guard wiring is not tested end to end on a live server; no tests for IPv6 `[::1]` Host or Origin `null`.

#### Security Auditor
- WP-002: `renameWorkspace` `newId` is unvalidated at the manager layer (unreachable today).
- WP-006: untrusted marker `Name` and `Description` must be sanitised by later rendering code.
- WP-020: terminal control characters from an untrusted store can reach CLI preview output.
- WP-023: low findings L-1..L-6 are listed in the CHANGELOG Security notes; full record in `security-review.md`.

#### Reviewer
- WP-003 (gold nugget): base-class `instanceof` mapping in `errorStatus`.
- WP-013: duplicated location/unavailable resolution in `loadProject`, `assertWritable` and `remove`, and a redundant second owner lookup in `rename()`.
- WP-019: unused `_errorLogManager` parameter of `registerStoreRoutes`; double `errorStatus` call in `DELETE /api/projects/:id`.

#### Documentation
- WP-006: `tech-stack.md` and the folder-structure listing may not mention `src/models/store/`.
- WP-022: `gui/README.md` Key Concepts and Folder Structure lag newer views.

### Deferred & Follow-Up Items

| # | Type | Source | Agent | Description | Priority |
|---|---|---|---|---|---|
| 1 | deferred | WP-019 / project | QA, Reviewer | Unavailable-store materialize and regenerate should throw `StoreUnavailableError` (409) instead of returning an empty 200; remove the "known gap" note in `rest-api.md` afterwards. | Medium |
| 2 | deferred | WP-019 | Reviewer, Security | Route-level validation of materialize `resolutions` element shapes, plus a malformed-entry route test. | Low |
| 3 | deferred | WP-020 | Developer, QA | Move the other CLI groups (custom-files, directives, repo-files, repo-roles) onto the shared `configPath` registry; add a test that they honour `PARALIZER_CONFIG_PATH`. | Medium |
| 4 | deferred | WP-023 | Security Auditor | Low findings L-1..L-6 (see CHANGELOG Security notes and `security-review.md`), including optional per-session token header on store routes. | Low |
| 5 | deferred | WP-020 | Security Auditor | Strip terminal control characters from untrusted-store text in CLI previews. | Low |
| 6 | deferred | WP-011 / WP-015 | Reviewer | Make the `FolderProjectStore` `locations` argument required; dedupe `overlaps()`/`readMarkerAt()` by exporting from the model layer or `path-guard`; promote `guardedStorePath` for M3. | Low |
| 7 | deferred | WP-013 | Developer, Reviewer | Per-call memo for `StoreRegistry` backend rebuilds if polling paths slow; tidy duplicated resolution logic in `ProjectManager`. | Low |
| 8 | deferred | WP-023 | Developer, Reviewer | Move `DEFAULT_STORE_ID` to a shared GUI constants module; pass the store list to `renderProjectGrid` instead of module-level `_stores`. | Low |
| 9 | deferred | WP-006 / WP-008 / WP-016 | QA | Test gaps: whitespace-only marker `Name`, directive/file cap boundaries, materialize unsafe-URL and `notSetUp` paths, guard end-to-end on a live server, IPv6 Host and Origin `null`. | Low |
| 10 | deferred | WP-022 | QA, Reviewer | Real-browser check of the Storage tab; client-side local-ID validation in the materialize dialog; busy state on the Materialize button; alias add-form reset on re-render. | Low |
| 11 | deferred | WP-006 / WP-022 | Documentation | `tech-stack.md`/folder-structure mention of `src/models/store/`; `gui/README.md` views table; confirm `data-flows.md` 11c "not yet routed" wording is gone. | Low |
| 12 | out-of-scope | WP-023 | Release Engineer | Version decision: kept 1.7.0 WIP (last tag 1.6.0) instead of the planned 1.9.0; the user must confirm, finalise the WIP marker, tag and publish. | Medium |
| 13 | out-of-scope | WP-023 | Planner | Human Actions rows 2 and 3 follow the run; the `manifest-curator` dispatch with the plan's Standing Decisions is a project-manager step, not a WP. | Medium |
| 14 | out-of-scope | WP-003 | Developer, Reviewer | Other inline `parseJsonBody`/`isPlainObject` blocks in `workspaces.ts` and `projects.ts` could adopt the shared helpers. | Low |

### Next Steps

- Confirm the release version (1.7.0 WIP vs planned 1.9.0), then finalise the WIP marker, tag and publish.
- Dispatch the `manifest-curator` with the plan's Standing Decisions and complete Human Actions rows 2 and 3.
- Seed the next plan (Milestone 3: git sync and pull preview) with deferred items 1 and 3 first; item 1 is a user-visible API gap, and item 3 closes the last config-path inconsistency.
- Reuse the `parseProject`/`StoreFileSource` seam and the `FolderProjectStore` write funnel (`write/remove/rename/writeMarker`) for M3 sync flows.
- Batch the low-priority hardening items (4, 5, 9) into one security and test-hardening WP.
