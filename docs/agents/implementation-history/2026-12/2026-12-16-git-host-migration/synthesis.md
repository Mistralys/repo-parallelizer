# Synthesis: Git Host Migration

### Outcome Summary

Paralizer now lets the credential decide how a repository is reached: credentials are either token (HTTPS) or ssh (keys from the user's ssh setup), and changing a credential rewrites the registered URL and every local clone's origin in one server call, with per-repository progress and per-clone results. The work shipped across 15 work packages as a shared URL parser, credential kind registry, non-interactive SSH handling, transport-aware access resolution, re-point and switch services, REST endpoints, a two-stage GUI wizard, a `paralizer remotes` CLI group and in-app docs. All 15 WPs passed every stage; four WPs needed one rework round each, and the known limitations (token left in main-folder origin after refresh/push, an unvalidated ssh -T builder in the remotes section, stale dist test failures) are listed as follow-ups.

### Metrics

- Work packages: 15 of 15 COMPLETE; all active pipeline stages PASS (0 missing stages).
- Rework: WP-001 (code-review: URIError on malformed percent-escape), WP-007 (code-review: custom sshUser dead end), WP-012 (security-audit: unvalidated ssh -T command, Medium) each needed one implementation rework. All were closed on re-verification.
- Final security audits: 0 open Critical/High/Medium findings on any WP. WP-013 and WP-015 had no security-audit stage by design.
- Tests (latest QA per WP): backend full suite 2362 pass / 0 fail once the orphaned stale dist test is excluded (7 failures in `dist/tests/custom-file-transfer.test.js` before that, pre-existing and unrelated); GUI suite 740/740 pass (WP-013 run); wizard suite 16/16, components 209/209.
- Coverage percentage and clean-code scores were not recorded in the ledger.
- Release: WIP v1.8.0 opened (last tag 1.7.0); package.json and package-lock.json at 1.8.0; no breaking changes, no migration guide. Tagging/publishing left to the user.

### Strategic Recommendations

- One resolver, one apply primitive: `resolveRemoteAccess()` / `applyRemoteAccess()` is the single place auth behaviour lives. A future key-path SSH credential kind should plug in via the `CREDENTIAL_KINDS` registry and the documented extension-point JSDoc instead of new call-site logic.
- Credential-kind registry (`parseFields()`, `toPublic()`) removed duplicated validation between config and the REST route; keep new kinds going through it.
- A server call per repository (not jobs/SSE) kept the wizard simple because a re-point is a local `git remote set-url`. Retain this design unless re-points become slow.
- Reject-at-the-source beats downstream trust: three reworks were all input-validation or contract issues (parser null contract, URL allowlist vs proposal, shell-pasteable command). Prefer whitelisting (e.g. `buildSshTestCommand`) over quoting.
- Fix the build hygiene issue: a stale `dist/tests/custom-file-transfer.test.js` with no source keeps `npm test` red and was reported in nearly every pipeline. Clean `dist/` or add a clean step to the test script.

### Deferred & Follow-Up Items

**Deferred (intentionally postponed by the plan)**
- Plan Deferred Item 1: key-path SSH credential kind (extension point documented on `resolveRemoteAccess()` / `applyRemoteAccess()`). Source: WP-005 / Planner.
- Plan Deferred Item 2: GUI path-prefix rewrite helper; the CLI (`--path-from/--path-to`) covers bulk rewrites. Source: WP-012 / Planner.

**Follow-up (flagged by agents, not done)**
- Security hardening, medium: refresh and commit-and-push leave a token-injected origin in the main folder's `.git/config` (pre-existing; docs in `src/git/README.md` say callers restore it). Reconcile code or docs. Source: WP-005, Security Auditor / Developer / Documentation.
- Security hardening, low: `repository-remotes-section.js` L305 builds `ssh -T` from an unvalidated host; reuse `buildSshTestCommand`. Source: WP-012, Security Auditor / QA / Reviewer.
- Low: `ssh://` userinfo with a leading `-` is still accepted by `parseRemoteUrl`; spawn sites should pass `--`. Source: WP-001, Security Auditor / QA.
- Low: `listClones()` has no per-clone try/catch around `getRemoteUrl`, so one corrupt clone can fail the listing. Source: WP-006, QA / Reviewer.
- Low: `planCredentialSwitch` duplicate detection uses `remoteUrlsMatch` while `RepositoryManager.updateRemote` uses strict `===`; add/update/updateRemote triplicate the trim/strip/duplicate sequence. Source: WP-007, Reviewer / QA.
- Low: `classifyRemoteProbeFailure` "not-found" regex includes a bare "not found"; probe timeout test takes ~5 s (shorten fake sleep). Source: WP-004, QA.
- Low: GUI nits: Retry re-render drops focus, unused `resultsTable` variable, individual clone retries do not refresh the wizard's per-repository summary, `createFormField` lacks an `attrs` option for the Port input, inputs re-enabled after the apply loop with Test left disabled. Source: WP-010, WP-011, WP-012.
- Coverage gaps: no SSH case in `repository-info-sync.test.ts` (fetch/push env verified by reading only); no tests for `skippedStores` populated or repoint on a sync-disabled main folder; probe timeout test asserts only the constant; CSS rules verified by inspection only. Source: WP-005, WP-006, WP-009, WP-011.
- Documentation gaps: `constraints.md` has fused bullets (lines ~26 and in Git Subprocess Security) and "future WPs" wording; `rest-api.md` credential-options sections still reference token-only/no `kind`; `src/config/README.md` and the constraints credential-trimming section still describe token-only entries; `data-flows.md` lacks the credential-switch flow; `api-surface.md` mutate() list omits `updateRemote()` and `createCoreServices()` comment is outdated; `gui-frontend.md` omits the `#/docs/git-tokens` route and still cites "(WP-012)"; the `#/repositories` manifest row is very long. Source: Documentation agent, WP-002, 003, 004, 007, 008, 009, 010, 013, 014, 015.
- Release: regenerate `.context/` with `ctx generate` if not already done; CHANGELOG may need an archive pass (more than 10 releases, unverified); `docs/cli-reference.md` help sentence reads awkwardly. Source: Release Engineer.
- Human Action 5: layout, zoom and screen-reader verification of the GUI (wizard, Clones & remotes) was not performed by agents. Source: WP-011 / WP-013 QA (no browser UI check run).

**Out-of-scope**
- Stale `dist/` cleanup and the 7 failing `custom-file-transfer` tests (pre-existing, unrelated to this plan).
- No eslint configuration exists in the repo; only `tsc` was used for static analysis.

### Next Steps

- Clean `dist/` (or make the test script clear stale output) so `npm test` is green, then run the full backend and GUI suites once together.
- Decide on the token-in-origin behaviour in the main folder (restore the plain origin after refresh/push, or update the docs), and add SSH `envFile` assertions for info-sync fetch/push.
- Do a quick hardening pass: reuse `buildSshTestCommand` in `repository-remotes-section.js`, make `listClones()` resilient to a corrupt clone, and align duplicate detection between plan and `updateRemote`.
- Perform the manual GUI verification (Human Action 5) and a real-host SSH smoke test against the internal GitLab, then tag and publish 1.8.0.
- Seed the next plan with the deferred key-path credential kind and the documentation cleanups above.
