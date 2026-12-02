# Synthesis: Milestone 2 Project Stores - Rework 2

### Outcome Summary

Rework 2 closed the actionable items from the Rework 1 synthesis across 13 work packages, all of which passed every active pipeline stage. Every deps-based CLI group now writes through a shared terminal-safe sink, the escaped Unicode set was extended, and the store layer was tidied (typed resolver, workspace description guard, pure marker parser, valid-only project cap, stricter SCP URL check). The dead Milestone 3 git-sync structures were removed, the regression tests were filled in, and the no-sync, token and L-6 decisions were recorded. The exit gate passed with 0 failures; real-browser rendering of the new warning styles was not checked.

### Metrics

| Item | Result |
|---|---|
| Work packages | 13 of 13 COMPLETE, 13 of 13 with all active stages PASS |
| Final `npm test` (tsc, then `node --test`) | 2195 tests, 2193 pass, 0 fail, 2 skipped (WP-012 QA) |
| Final `npm run test:gui` | 669 pass, 0 fail (WP-012 QA) |
| Baseline | Same commands at plan start commit fcc4f48 in a temp worktree: 0 failures |
| Security audits | 7 audits (WP-001, 002, 003, 004, 006, 007, 008), 0 issues, all PASS |
| Code review | 0 Blocking and 0 Fix-Forward across all WPs |
| Rework cycles | None |
| Golden and default-baseline tests | `project-store.default-baseline.test.ts` and `workspace-index.golden.test.ts` unmodified |
| Coverage percentage | Not reported by any pipeline |

**Failed metrics / blockers:** None. No pipeline FAILed and no security issue was found.

### Strategic Recommendations

- **Sanitise at the sink, with one shared helper.** `terminalSafeWriters()` (`src/cli/terminal-safe-io.ts`) is now the required entry point for every deps-based CLI group. `writeContent` is verbatim only when `stdoutIsTerminal === false`, so an absent flag means escaped. Any new CLI group must wrap its deps at the `run*Command` entry.
- **Required field over optional.** Making `stdoutIsTerminal` required on the two deps interfaces turns missing wiring into a compile error. The same idea was used for `locations` on `FolderProjectStore`, pinned by a `@ts-expect-error` test that `tsc` enforces.
- **Keep parser modules pure.** Moving `readStoreMarkerAt` into `store-marker-reader.ts`, with a source-check test, restores the no-I/O rule for the format module.
- **Unknown config keys are ignored, not rejected.** The legacy `git` registration key loads cleanly and is dropped on the next write. Use this pattern when retiring other config fields.
- **Tests that contain bidi or separator characters must use `\u` escapes.** A raw U+2028 in a regex literal is a syntax error, and tooling inadvertently wrote raw U+2028/U+202E into a test file in WP-002.
- **Recorded decisions replace "deferred" wording.** The per-session API token is declined, with a revisit trigger (non-loopback binding or multi-user machines), and the L-6 risk is accepted with its own trigger.

### Code Insights

**Developer**
- WP-001: `toJsonTerminalSafe` now emits upper-case hex for all escapes, including DEL/C1 (previously lower-case). It is JSON.parse-equivalent.
- WP-004 and WP-003: each CLI group repeats the same `SafeDeps` alias and wrap line. A shared `WithSafeWriters<T>` type could remove the repetition. The custom-files and repo-files groups also still duplicate near-identical list/show/report handlers.
- WP-005: `update()` now validates Description before Name, so when both are invalid the Description error wins. Store-folder fixture setup is duplicated between `project.manager.test.ts` and `project.manager.stores.test.ts`.
- WP-006: `assertWorkspaceDescription` mirrors `assertProjectDescription`. A shared validator could serve both if a third entity needs one.
- WP-007: `MAX_MARKER_BYTES` moved to the reader module (not named in the WP).
- WP-008: `list()` loads the 1001st valid project before tripping the cap, at a bounded cost of one extra load.
- WP-010: Node joins duplicate `Origin` headers with ", " on a live server, whereas the unit tests cover the array-form first-element rule. The guard could reject any multi-valued Origin explicitly.
- WP-012: `showFieldError` and `clearFieldError` were exported from `form-helpers.js` (outside the listed scope). The kebab-case message is duplicated across three dialogs.

**QA**
- WP-001: No test pins boundary neighbours (U+2027, U+202F, U+2065, U+206A) or emoji ZWJ and soft hyphen staying untouched.
- WP-002: `writeJson(undefined)` throws a `TypeError`. It is unreachable with current callers.
- WP-003: No test checks that error and warning paths (`deps.err`) escape store-sourced text.
- WP-005: The Description-before-Name ordering is unpinned.
- WP-006: Only numeric non-strings are tested. null, object and array Descriptions are not pinned.
- WP-007: The `previewStore` tests assert only the message prefix.
- WP-012: Whitespace-padded valid IDs rely on trim and are untested.

**Security Auditor**
- No finding of any severity. WP-001 recorded one low hardening observation: a shared set constant would prevent regex drift.

**Reviewer**
- WP-001: Optional boundary and ZWJ assertions, and a shared set constant.
- WP-010 and WP-012: Reject multi-valued Origin explicitly, and share the kebab-case message next to `KEBAB_CASE_PATTERN`.

**Documentation**
- WP-001: `src/utils/README.md` did not mention `terminal-text.ts` (resolved in WP-013).
- WP-009: The `parseStores()` JSDoc near `config.ts` L326 may still describe the removed `git` pass-through. `src/models/README.md` store row may still say the registry is "not yet consumed by managers".
- WP-013: The `curation-log.md` header says only the curator and reviewer edit it, but the plan assigned the standing decisions to the documentation stage.

**Release Engineer**
- WP-013: No version bump. WIP v1.7.0 was joined and `package.json` stays at 1.7.0. The GUI changelog bullet partly overlaps the auto-runs badge bullet.

### Deferred & Follow-Up Items

| Source | Agent | Item | Type / Priority |
|---|---|---|---|
| WP-012 | QA, Planner | Real-browser rendering check of the new warning styles | **Deferred**, low |
| WP-013 | Documentation | Per-session API token declined, recorded with revisit trigger (non-loopback binding or multi-user machines) | **Out-of-scope** by owner decision |
| WP-013 | Documentation | L-6 symlink-race risk accepted. Revisit when Node offers a portable no-follow open, or a second writer of the store tree appears outside `FolderProjectStore` | **Deferred**, trigger-based |
| WP-013 | Documentation | No built-in store sync (owner decision 2026-12-01) | **Out-of-scope** |
| WP-009 | Documentation | Verify and reword the `parseStores()` JSDoc (`src/config/config.ts` near L326) and the `src/models/README.md` store row ("not yet consumed by managers") | **Deferred**, low (needs a Developer pass) |
| WP-013 | Documentation | `curation-log.md` header contradicts how decisions were added. Relax the header or route through the curator | **Deferred**, low |
| WP-010, WP-012 | Developer, Reviewer | Reject multi-valued `Origin` explicitly in `request-guard.ts` | **Deferred**, low |
| WP-012 | Developer, Reviewer, Documentation | Shared kebab-case message constant in `gui/public/js/utils/constants.js` | **Deferred**, low |
| WP-004, WP-003 | Developer, Reviewer | `WithSafeWriters<T>` shared type, and a shared list/show/report handler for the two file groups | **Deferred**, low |
| WP-005, WP-006 | Developer, Reviewer | Shared fixture helper in `test-helpers.ts`, and a shared description validator if a third entity needs one | **Deferred**, low |
| WP-001, WP-005, WP-006, WP-007, WP-003 | QA, Reviewer | Optional extra tests: bidi boundary neighbours and ZWJ/soft hyphen, null/object/array descriptions, validation ordering, full `previewStore` message text, escaping on `deps.err` paths | **Deferred**, low |
| WP-001 | Security Auditor, Reviewer | Shared constant for the escaped Unicode set to prevent regex drift | **Deferred**, low |
| WP-004 | Planner | `src/cli/docs.ts` and the interactive TUI (`menu.ts`, `setup.ts`, `terminal-ui.ts`) use no deps-based writers | **Out-of-scope** |
| WP-002 | QA | `writeJson(undefined)` throws | **Deferred**, low (unreachable today) |

### Next Steps

- The Planner should consider a small follow-up cleanup plan that bundles the low-priority items above: explicit multi-valued Origin rejection, the shared kebab-case message, the `WithSafeWriters<T>` type, and the optional edge-case tests.
- Run a quick Developer or documentation pass on the two stale-wording candidates from WP-009 (`config.ts` JSDoc, `src/models/README.md`).
- Decide on the `curation-log.md` header policy.
- Do a manual real-browser check of the warning styles before releasing v1.7.0. Tagging and publishing remain human actions.
- Revisit the token and L-6 decisions only if their triggers occur.
