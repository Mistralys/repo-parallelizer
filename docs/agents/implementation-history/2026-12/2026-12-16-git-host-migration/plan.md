
# Plan

## Plan Audit Cycles
- Audits: 2 (Sonnet 5.5 ×2) — Plan Auditor v1.15.0
- Architectural Reviews: 1 (Sonnet 5.5 ×1) — Plan Architect Reviewer v2.7.0

## Prior Project Context
- The multi-credential model (`2026-06-26-multi-credential-support` and its reworks) and the shared repository modal with credential options (`2026-09-08-repository-modal-form`) are the foundations this plan extends: host lowercasing with `hostsEqual()`, masked responses, `Source: 'credential-audit'` audit entries, and the host-coherence and auto-clear guards.
- Insights applied: c95184f8 (register static routes before same-segment-count `:id` routes), cdcc6460 (build a shared primitive before its second consumer), dab7e8f5 (guard debounced fetches with a request token), 84a8f451 (new CLI groups wrap deps with `terminalSafeWriters()`), 18d6e176 (CHANGELOG keeps one bare "Unreleased" heading), 2cd87f16 (fake-git testing).
- No strategic vision is recorded for the repository.

## Summary
The company is moving from GitHub to an internally hosted GitLab that accepts SSH remotes only. HTTPS with personal access tokens must stay fully supported. This plan makes **the credential the thing that decides how a repository is reached**.

The user's workflow:
1. Add the new credential.
2. Open a repository (or select several).
3. Change the credential in a wizard.
4. Paralizer rewrites the registered URL to match the credential and updates every local clone, showing progress per repository and a result per clone.

This works in all directions: HTTPS → SSH, SSH → HTTPS, host A → host B, and token rotation on the same host.

The plan adds:
- an **"SSH (system keys)" credential type**: host, optional SSH user and port, no secret. Git keeps using the user's `~/.ssh` keys and ssh-agent.
- a shared remote URL parser and formatter;
- a non-interactive SSH safeguard (`BatchMode=yes`) for every Paralizer-run git operation that reaches a remote, status-polling fetches included;
- a connection test with readable failure categories;
- a **clone re-point service**;
- a **credential switch** service, with a GUI wizard for one or many repositories and a `paralizer remotes` CLI group.

The design was revised after an architectural review (`design-review.md`): a credential switch is one server call per repository that also updates its clones, the wizard has two stages, and the repository edit modal points to "Clones & remotes" instead of running its own clone update.

Per-repository SSH key files are deferred. The new `ssh` credential type is exactly where a key path would be added later (Deferred Items).

## Architectural Context
- **Config layer** (`src/config/`): `GitCredentialEntry` (`config.types.ts`) is a flat `{ id, label, host, token }`. `parseGitCredentials()` (`config.ts` L193–L311) validates it and migrates the legacy host→token map. Its field validation is duplicated in `PUT /api/config/credentials` (`src/server/routes/config.ts` L212–L343).
- **Git layer** (`src/git/`):
  - `runGit()` (`git-cli.ts`) spawns git with `shell: false`, inherits `process.env` (including `SSH_AUTH_SOCK`), and forces `GIT_TERMINAL_PROMPT=0` / `GIT_ASKPASS=echo`. It has no caller env option.
  - `git-credentials.ts` holds the HTTPS-only `extractHost()`, the host-only `resolveCredential()`, `injectCredentialToken()` and the stripping helpers.
  - `git-remote.ts` holds `getRemoteUrl()`, `setRemoteUrl()`, `fetchBranch()`, `pushHead()` and `remoteUrlsMatch()` (with a private SCP regex).
  - `git-clone.ts` holds `cloneRepository()` and `isAllowedCloneUrl()`.
- **Orchestration** (`src/orchestration/`): `remote-auth.ts` `resolveRemoteAuth()` is the single resolver. It is used by `WorkspaceOrchestrator.createWorkspace()`, `RepositoryOrchestrator.addRepositoryToProject()`, `createManagedClone()` (`repository-main-folder.ts`) and `RepositoryInfoSyncOrchestrator` (health, enable, refresh, commit & push, rebuild). Workspace clones live at `{projectsFolder}/{projectId}/{workspaceId}/{repoId}`. HTTPS clones keep the token-injected URL as `origin` (`constraints.md` "token-at-rest").
- **Models**: `RepositoryManager.update()` / `updateCredential()` (`repository.manager.ts`). Store references are rebuilt from local repositories on each folder-store write (`buildReferences()`, `repository-reference.ts` L68).
- **Server**: `src/server/routes/config.ts` (credential CRUD, `maskToken()`, `buildMaskedCredentials()`) and `src/server/routes/repositories.ts` (repository CRUD, `PUT /:id/credential` with host-coherence guard, `credential-options` endpoints, URL-edit auto-clear). All host checks use `extractHost()` and therefore skip SSH.
- **GUI**: `views/settings.js` (credentials table and form), `views/repository-detail.js` (Credential section with a `<select>` calling `PUT /:id/credential`), `views/repositories.js` (table, "+ Add Repository"), `components/repository-modal.js` on `components/modal-shell.js`, `views/docs-git-tokens.js`, and `api.js`.
- **CLI**: deps-based groups (`src/cli/repo-roles.ts` pattern), wired in `src/index.ts`, with services from `createCoreServices()` (`src/cli/store-services.ts`) and output through `terminalSafeWriters()`.
- **Existing gap**: assigning a different credential (`PUT /:id/credential`) or editing the URL (`PUT /:id`) changes only the registry. Clones keep their old `origin`, including an old embedded token.

## Approach / Architecture

### 1. One remote URL parser and formatter
A new `src/git/remote-url.ts` exports:
- `parseRemoteUrl(url): ParsedRemoteUrl | null`, returning `{ transport: 'https' | 'http' | 'ssh' | 'git' | 'file' | 'local'; style: 'url' | 'scp'; user?: string; host: string /* lowercased */; port?: number; path: string /* no leading slash, suffix kept as given */ }`;
- `formatRemoteUrl(parsed)`;
- `extractRemoteHost(url)`, which returns the host for HTTPS and SSH alike.

`normalizeRemoteUrl()` (`git-remote.ts`) and the SCP branch of `isSafeStoreRepositoryUrl()` (`repository-reference.ts`) are refactored onto it. `extractHost()` keeps its HTTPS-only contract, because token injection relies on it.

### 2. Credential kinds: `token` and `ssh`
`GitCredentialEntry` becomes a discriminated union:

```ts
type GitCredentialKind = 'token' | 'ssh';
interface CredentialBase { id: string; label: string; host: string; kind: GitCredentialKind }
interface TokenCredentialEntry extends CredentialBase { kind: 'token'; token: string }
interface SshCredentialEntry extends CredentialBase {
  kind: 'ssh';
  sshUser?: string;  // default 'git'
  sshPort?: number;  // default: none (22)
  // future: keyPath — see Deferred Items
}
type GitCredentialEntry = TokenCredentialEntry | SshCredentialEntry;
```

A new `src/config/credential-kinds.ts` holds `CREDENTIAL_KINDS: Record<GitCredentialKind, CredentialKindDescriptor>` with:
- `transport` (`'https'` / `'ssh'`);
- `parseFields(raw)`, the single field validation shared by `parseGitCredentials()` and the REST upsert;
- `toPublic(entry)`, used for masking: tokens are masked and SSH entries carry no secret.

Entries without `kind` parse as `token`, so existing `config.json` files keep working, and saving writes `kind` explicitly.

### 3. Remote access: transport-aware, and an object rather than a URL
- `RunGitOptions`, `CloneOptions`, `fetchBranch()` and `pushHead()` gain `env?: Record<string, string>`. The two forced prompt-suppression variables are applied last.
- **Non-interactive SSH, one rule for every remote-reaching call.** A new git-layer module `src/git/git-ssh.ts` owns the `BatchMode` rule:
  - `SSH_BATCH_MODE_COMMAND = 'ssh -o BatchMode=yes'`;
  - `resolveSshBatchEnv(url, { repoPath? })` returns `{ GIT_SSH_COMMAND: SSH_BATCH_MODE_COMMAND }` when `url` parses as `ssh`, `process.env.GIT_SSH_COMMAND` is unset and no effective `core.sshCommand` exists; otherwise `{}`. The effective value is read with `git config --get core.sshCommand` inside `repoPath` (all scopes), or with `--global` when there is no repository yet (before a clone). Respecting the global scope matters: a Paralizer-set env would override a user's global `core.sshCommand`.
  - `resolveRepoSshBatchEnv(repoPath, remote)` does the same for an existing clone in a single `git config --get-regexp` call that reads both `remote.<remote>.url` and `core.sshcommand`.
  - `fetchRemote()` (`src/git/git-branch.ts`) calls `resolveRepoSshBatchEnv()` itself and passes the result to `runGit()`. Its signature does not change, so its two callers — status polling (`fetchAndGetStatus()`, `src/git/git-status.ts`) and `BranchOrchestrator.getAvailableBranches()` — are covered without resolving credentials per poll. The cost is one local `git config` call per fetch.
  - With this, every network-reaching git call (clone, `fetchBranch()`, `pushHead()`, `fetchRemote()`, the probe) runs with the safeguard, and no call sets it over a user's own ssh command.
- `resolveCredential()` becomes transport-aware.
  - Auto-selection considers only credentials whose host matches **and** whose kind's transport matches the URL's transport.
  - An explicit `CredentialId` whose host or transport does not match the URL resolves to a typed mismatch, not to the credential.
- `remote-auth.ts` becomes `async resolveRemoteAccess(repo, credentials, { repoPath? })`. It returns `{ ok: true; access: GitRemoteAccess; credential } | { ok: false; host; message }`, where `GitRemoteAccess = { url: string; env: Record<string, string> }`:
  - **HTTPS + token**: token-injected URL, empty env (today's behaviour). HTTPS without a resolvable token fails as today.
  - **SSH, with or without an `ssh` credential**: plain URL, plus the env from `resolveSshBatchEnv()` (below). Paralizer operations fail fast instead of waiting on `/dev/tty`. Keys, `~/.ssh/config` and the agent are used as today.
  - **Credential/URL mismatch**: fails with a message naming both, e.g. "Credential 'GitLab SSH' reaches gitlab.company over SSH, but the repository URL is https://github.com/…; use Change credential to switch."
- A new `src/orchestration/remote-access.ts` `applyRemoteAccess(repoPath, access)` sets `origin` to `access.url`. It replaces the duplicated info-sync re-auth blocks and is the single primitive behind re-pointing.
- A new `probeRemote(url, { env, timeoutMs })` (`git ls-remote --heads`) and the pure `classifyRemoteProbeFailure(stderr)` map failures to `host-key-unknown | host-key-changed | permission-denied | not-found | unreachable | timeout | other`, each with a hint.

### 4. Re-pointing clones
A new `src/orchestration/remote-repoint.ts` `RemoteRepointOrchestrator` provides:
- `listClones(repositoryId)`: every workspace clone (projects referencing the repository × their workspaces, `.git` present; unavailable stores reported as skipped, following `deleteRepositoryGlobally()`'s enumeration) plus the managed main folder when info sync is enabled. Each entry is `CloneRemoteState { target: CloneTarget; currentUrl (credential-stripped); matches }`, where `CloneTarget = { kind: 'workspace'; projectId; workspaceId } | { kind: 'main-folder' }`. Targets are addressed by ID, never by path.
- `repointClone(repositoryId, target)`: resolves access and runs `applyRemoteAccess()`. The main folder is handled inside `RepositoryInfoSyncOrchestrator.runLocked()`. It returns `CloneRepointResult { target, status: 'updated' | 'unchanged' | 'failed', error? }`.
- `repointRepository(repositoryId, { verify? })`: all clones sequentially, continuing past failures, plus one optional probe. It returns `RepointResult { clones: CloneRepointResult[]; skippedStores: string[]; probe? }`. This is the single re-point flow: the credential switch, the REST endpoint, the "Update clones" button and the CLI all call it. Re-pointing is a local `git remote set-url` per clone, so a call for all clones of a repository finishes in well under a second; the main folder's `runLocked()` wait is the only possible delay.

Only `remote.origin.url` changes. Working trees, branches and stashes are never touched. Switching an HTTPS clone to SSH removes the old token from disk, and switching to a new token rewrites it. Each `updated` clone writes one entry with `Severity: 'audit'` and `Source: 'remote-migration'` (alongside the existing `credential-audit` convention of `src/server/routes/config.ts`), naming the repository, the clone location and the old and new URLs, both credential-stripped. Each `failed` clone writes one `Severity: 'error'` entry with the same source and a credential-stripped message. `unchanged` clones write nothing.

### 5. Credential switch
A new `src/orchestration/credential-switch.ts` provides:
- **Pure `proposeUrlForCredential(currentUrl, credential, pathRewrite?)`.** It keeps the repository path, optionally replacing a leading path prefix (`{ from, to }`, for GitHub org → GitLab group; driven by the CLI's `--path-from`/`--path-to`), and formats the result for the credential's kind:
  - `token`: `https://{host}/{path}`;
  - `ssh` with no port: `{sshUser ?? 'git'}@{host}:{path}`;
  - `ssh` with a port: `ssh://{user}@{host}:{port}/{path}`.
- **Pure `planCredentialSwitch(repositories, credential, pathRewrite?)`.** One row per repository: `{ repositoryId, currentUrl, proposedUrl, urlChanges, status: 'ready' | 'unchanged' | 'conflict' | 'invalid', reason? }`, where `urlChanges: Array<'transport' | 'user' | 'host' | 'port' | 'path'>` names the URL parts that differ (empty when the URL is unchanged), so the GUI can state the change in text. `unchanged` means the same credential and URL, so only a re-point is offered. `conflict` means the proposed URL duplicates another repository. `invalid` means the URL fails `isSafeStoreRepositoryUrl()`.
- **`CredentialSwitchOrchestrator.switchCredential(repositoryId, { credentialId, url })`.** It applies the registry change and then updates the clones, in one call:
  - It validates the URL for safety and for host and transport coherence with the credential.
  - It updates `Url` and `CredentialId` through a new single `RepositoryManager.updateRemote(id, { url, credentialId })` mutator built on the existing private `mutate()` helper (`constraints.md` L98), with a duplicate-URL check inside the same transaction.
  - It writes a `credential-audit` entry and regenerates the workspace artefacts for that repository.
  - It then calls `RemoteRepointOrchestrator.repointRepository()` (injected through the constructor), so the switch and the clone updates are one flow, not two orchestrators the caller has to sequence.
  - It returns `CredentialSwitchResult { repository, clones: CloneRepointResult[], skippedStores }`. A validation or registry failure throws before any clone is touched; clone failures are reported in `clones` and never roll back the registry change.

  One server call per repository serves the GUI wizard, the CLI and any later caller with the same code path. The GUI shows progress per repository ("Repository 3 of 12") and the per-clone result rows each call returns.

### 6. User-facing surfaces
**Terminology.** User-facing copy says "Change credential" and "Update clones". "Re-point" is an internal term (module and endpoint names) and never appears in the GUI.

**Accessibility contract (applies to every surface below).** Status is always conveyed by text, never by colour alone. Each multi-request flow has exactly one `role="status"` (`aria-live="polite"`) region for transitions and summaries, and failures are announced through one `role="alert"` region; individual table rows carry plain status text with no `aria-live` of their own. This follows the existing precedent in `gui/public/js/views/repository-info-sync-section.js` (L335–L336, L348). Any spinner respects `prefers-reduced-motion` by joining the existing block in `gui/public/css/styles.css` (L921); a static "Updating…" label is the reduced-motion fallback. Copyable shell commands use a new shared copy button (`components/copy-button.js`).

- **Settings → Git Credentials**: a type selector, **Token** or **SSH (uses your ~/.ssh keys)**. SSH fields are host, optional user and optional port, with helper text "No secret is stored. Git uses your ~/.ssh keys and ssh-agent." Only the visible type's fields are submitted, so a token typed before switching to SSH is never sent. In edit mode the type is shown as text, not as a disabled select.
- **Change credential wizard** (`components/credential-switch-wizard.js`, on `modal-shell.js` with `.modal--wide`), for one or many repositories, in two stages. The dialog title stays "Change credential" throughout. Each stage starts with its own visible heading ("Step 1 of 2: Choose a credential", "Step 2 of 2: Review and apply") carrying `tabindex="-1"`; on a stage change focus moves to that heading and the stage name is announced through the wizard's status region.
  1. **Credential.** A radio group (`fieldset`/`legend`) per host, listing every configured credential of either type. Each option shows its label, its type as text and the resulting URL form (`git@{host}:…`, `ssh://{user}@{host}:{port}/…` or `https://{host}/…`). When the chosen credential's host differs from the repositories' current host, a visible text note says so ("Repositories on github.com will be moved to gitlab.company"). With no credentials configured, the stage shows "No credentials configured" and a link to Settings; following it closes the wizard first, which the link text states.
  2. **Review and apply.** One table, used first for review and then for results:
     - **Review.** One row per repository: repository label, current URL, an editable proposed URL (`aria-label` "Proposed URL for {repository}"), a text description of what changes (from `urlChanges`, e.g. "Changes: transport, host") and a status label as text (**Ready**, **No change — refresh clones only**, **Conflict**, **Invalid**). URLs render in monospace with `overflow-wrap: anywhere`. Blocked rows (`conflict`, `invalid`) have a disabled input and their reason text linked with `aria-describedby`. A summary line above the table names the source hosts and transports of the selection ("7 repositories on 2 hosts: github.com (5, HTTPS), gitlab.old (2, SSH)").
     - **Test connection.** One button above the table probes the first ready row's proposed URL with the chosen credential. That is enough to catch an unknown host key, a missing agent or a wrong user before applying, because all rows share the credential. It shows "Testing…" with `aria-busy` and the button disabled while pending; the result names the tested URL, gives the category plus hint, and is announced through the status region. For `host-key-unknown` and `permission-denied` the hint includes the `ssh -T git@{host}` command with a copy button. Results are request-token guarded (insight dab7e8f5). Per-repository testing stays in "Clones & remotes".
     - **Apply** proceeds with the ready and unchanged rows only: its label states the count and any skipped rows ("Apply to 5 repositories (2 skipped)"); with no applicable rows it is `aria-disabled` with visible reason text ("All selected repositories are blocked").
     - **Results.** Apply posts `switch-credential` once per repository, in order. The status region carries "Updating repository 3 of 12…". Each repository row's status becomes text (Pending / Updating… / "Done: 3 of 4 clones updated, 1 failed" / "Failed: {message}"), and the per-clone results it returned render below it through the shared clone results table. The shell is busy, with Close `aria-disabled` and the explanation "You can close this once all updates have finished", for the duration of the loop. When it ends, a summary is announced and Close is enabled. A failed repository offers **Retry**, which re-posts `switch-credential` if the switch failed, or posts `repoint` for the repository if only clones failed. A failed clone offers **Retry** for that clone alone.
- **Shared clone results table** (`components/clone-results-table.js`): renders `CloneRepointResult[]` as rows with location and status text, plus a per-row Retry for failed clones. It is used by the wizard and by "Clones & remotes".
- **Entry points**:
  - The repository detail Credential section, where the dropdown is replaced by the current credential (label, type, host as text) plus a "Change credential…" button whose accessible name includes the repository ("Change credential for {repository}"). After the wizard closes, the section and the "Clones & remotes" section update in place without replacing the trigger button, so the shell's focus restoration lands on it.
  - The Repositories list gains a leading checkbox column and a toolbar button "Change credential… ({count})". Details are in step 10.
- **Repository detail "Clones & remotes" section**: a table of clones with location ("{project} / {workspace}" or "Main folder"), credential-stripped current URL and match state as text ("Matches" / "Differs"), a summary line ("12 clones · 10 match · 2 differ") and a bounded-height scroll container for long lists. Unavailable stores are shown as text ("2 stores unavailable — their clones aren't listed"), never omitted silently. "Update clones" posts `repoint` for the repository once, shows "Updating clones…" while pending, then renders the returned results with the clone results table and refreshes the match states; it is `aria-disabled` with the note "All clones already match" when nothing differs. "Test connection" uses the same pending, result and copy-command behaviour as the wizard.
- **Repository edit modal**: no clone update of its own. In edit mode, once the URL or credential differs from the original, a static note appears below the fields: "Existing clones keep their current remote. Use Update clones on the repository page after saving." "Clones & remotes" is the one place that detects and fixes drift, and the Change credential wizard is the main way to change how a repository is reached.
- **CLI `paralizer remotes`**:
  - `list <repoId>`
  - `repoint <repoId> [--verify]`
  - `test <repoId|url> [--credential <id>]`
  - `switch-credential <repoId…|--all-on-host <host>> --credential <id> [--path-from <p> --path-to <p>] [--url <repoId>=<url>…] [--apply]` — previews by default; when applying, prints one line per repository and one line per clone result.

## Rationale
- **The credential decides the transport.** It matches the user's mental model, so changing how a repository is reached is a single choice. It also lets HTTPS/PAT and SSH coexist per host or per repository.
- **An `ssh` credential without a secret.** It gives SSH a selectable identity (host, user, port) while git keeps using the user's own key setup. No key material, no shell-quoted paths and no new security surface. The kind is the natural extension point for a key path later.
- **A kind registry.** Two kinds exist now, and a key-path variant is a named trajectory. The registry also removes the existing validation duplication between `config.ts` and the REST route.
- **One server call per repository: switch, then clones.** A re-point is a local `git remote set-url`, so a call covering all clones of one repository returns almost immediately. Progress per repository plus a per-clone result table gives the visible progress the user asked for, with plain request/response, one code path shared by GUI and CLI, and no client-side orchestration, job framework or reload guard. A reload mid-run leaves a consistent state, because each call is idempotent and "Clones & remotes" shows any leftover drift.
- **One wizard for single and bulk use, sized to the migration.** The real migration is one credential applied to N repositories on one host. Two stages (choose a credential; review and apply) cover it. Path differences are handled by editing the proposed URL, or in bulk by the CLI's `--path-from`/`--path-to`; a GUI prefix helper is deferred until paths are known to change (Deferred Items #2).
- **No clone follow-up in the edit modal.** "Clones & remotes" already detects and fixes drift. A second entry point with its own progress modal would add a focus chain across two views for a path (hand-editing the URL) that the credential-driven model discourages.
- **BatchMode on every remote-reaching call.** Status polling runs most often, so leaving its fetch unprotected would keep the very hang the rule exists to prevent. A git-layer helper lets `fetchRemote()` apply it without resolving credentials per poll.

## Considered Alternatives

| Decision | Chosen Shape | Alternatives Considered | Trade-Off Summary |
|----------|--------------|-------------------------|-------------------|
| Who drives the switch | Credential choice derives the URL (editable) | URL edit derives credential; host-rule migration tool | The user thinks in credentials. Deriving the URL from the credential keeps them coherent by construction, and the editable URL covers path differences. |
| SSH representation | `ssh` credential kind without a secret | No SSH credential (SSH is implicit); SSH credential with key path | Implicit SSH gives nothing to select in the wizard. A key path adds shell-quoting risk and duplicates `~/.ssh` for a one-key setup. Deferred with a ready extension point. |
| Progress mechanism | One `switch-credential` call per repository that switches the registry and re-points all its clones, returning per-clone results; the client loops over repositories | Client-driven sequence of per-clone requests; server-side job with polling; server-sent events | Re-pointing is a local config write, so per-repository calls return almost instantly and per-repository progress is enough. Per-clone requests would move orchestration into the browser and need busy choreography and a reload guard; jobs or SSE need new server state. (Revised after design review, Decision 1.) |
| Bulk migration | Same wizard with multi-select; paths edited per row, or in bulk via the CLI's `--path-from`/`--path-to` | Separate rule-based "Migrate host" dialog; a GUI path-prefix helper | One concept and one component. The GUI prefix helper is deferred until path changes are known to be needed (Deferred Items #2); the CLI already offers it. |
| Non-interactive SSH | `GIT_SSH_COMMAND='ssh -o BatchMode=yes'` from a git-layer helper, applied on every remote-reaching call (resolved access, and `fetchRemote()` itself), unless the user set an ssh command at any scope | Resolved-access paths only; global env in `runGit()`; do nothing | Resolved-access paths only would leave status polling able to hang on `/dev/tty`. A global env would override `core.sshCommand`. Doing nothing hangs until timeout on prompts. (Revised after design review, Decision 5.) |
| Clone drift detection | "Clones & remotes" section per repository | `remote-url-mismatch` in `checkWorkspaceHealth()` | Workspace health is synchronous, fs-only and runs every poll. The per-repository view covers the same need where the fix lives. |
| Apply with blocked rows | Proceed with ready and unchanged rows, state the skipped count; disable Apply only when no row is applicable | Disable Apply until every blocked row is resolved or deselected | A bulk migration of dozens of repositories should not stall on one conflict. The skipped rows stay visible and can be handled in a second run. |
| Target-URL table below 768px | Table kept inside its own horizontally scrolling, focusable region (`role="region"`, labelled) | Stacked cards per row | The scroll region keeps real table semantics (header associations) with no duplicated per-cell labels. Long URLs already wrap, so the remaining overflow is small. |
| Wizard shape | Two stages (credential; review and apply) in one dialog with a constant title; each stage has a focused, announced heading | Three stages with a `setTitle()` step indicator and per-row Test; a separate dialog per stage | The migration is one credential for N repositories on one host, which two stages cover. A constant title needs no new shell API; one dialog keeps one focus trap. (Revised after design review, Decision 6.) |
| Connection test in the wizard | One Test for the first ready row's proposed URL | A Test button on every row | All rows share the chosen credential, so one probe catches host-key, agent and user problems; per-repository testing already lives in "Clones & remotes". |
| Leaving a running apply | Shell busy and Close `aria-disabled` with an explanation while the per-repository loop runs | Add a `beforeunload` guard; allow closing and continue in the background | Each per-repository call is short and idempotent, so a reload leaves a consistent, recoverable state ("Clones & remotes" shows drift); a reload guard is not worth its cost. |
| Clone follow-up after a URL or credential edit in the edit modal | A static note pointing to "Update clones" in "Clones & remotes" | Checkbox plus a chained progress modal (`repointClones` on `PUT /:id` and `PUT /:id/credential`); open the wizard on a transport change | Drift detection and the fix already live in "Clones & remotes". The chained modal needed a focus chain across two views and response changes to two endpoints. (Revised after design review, Decision 7.) |

## Pattern Alignment
- Follows the single-resolver pattern of `src/orchestration/remote-auth.ts`.
- Follows the `shell: false` argument-array rule (`src/git/git-cli.ts`). The only `GIT_SSH_COMMAND` Paralizer sets is a constant with no user input.
- Follows `buildMaskedCredentials()` masking, delegated per kind via `toPublic()` (`src/server/routes/config.ts`).
- Follows the `RepositoryManager.mutate()` consolidation pattern for the new `updateRemote()` mutator (`src/models/repository/repository.manager.ts`, `constraints.md` L98).
- Follows static-before-`:id` route ordering (`src/server/routes/repositories.ts`, insight c95184f8).
- Follows `modal-shell.js` for the wizard (`gui/public/js/components/modal-shell.js`). The wizard is a shared component with two entry points, built before its second consumer (insight cdcc6460).
- Follows the deps-based CLI group pattern with `terminalSafeWriters()` (`src/cli/repo-roles.ts`).
- Follows the enumeration in `RepositoryOrchestrator.deleteRepositoryGlobally()` for "every project referencing a repository".
- Follows the live-region precedent of `gui/public/js/views/repository-info-sync-section.js` (`role="status"` + `aria-live="polite"` for state, inline `role="alert"` for failures).
- Follows the project's mobile breakpoint `@media (max-width: 768px)` and its 16px form-control font-size floor (`gui/public/css/styles.css` L1141, L1164–L1168), and joins the existing `prefers-reduced-motion` block (L921).
- **Departure:** the repository detail Credential `<select>` (immediate `PUT /:id/credential`) is replaced by a button opening the wizard. A credential change now has clone side effects that need confirmation and progress, which a bare select cannot show.

## Structural Improvements

| Structure | Observation | Decision | Reason |
|-----------|-------------|----------|--------|
| `src/git/git-remote.ts` `normalizeRemoteUrl()`, `src/models/store/repository-reference.ts` `isSafeStoreRepositoryUrl()` | Three ad-hoc SCP-URL regexes; no SSH host extraction; no URL formatter | Promoted to step 1 | URL proposal and SSH host matching need a parser and formatter. Consolidating prevents a fourth regex. |
| `src/utils/slug.ts` `inferSlugFromUrl()` | Splits on `/` and `:` instead of parsing | Rejected | Output is already correct for both forms, and `src/utils` must not import from `src/git`. Changing it risks altering inferred IDs. |
| `src/config/config.ts` `parseGitCredentials()` vs `src/server/routes/config.ts` PUT handler | Field validation duplicated | Promoted to step 2 | A second kind would duplicate it again. The kind descriptor's `parseFields()` becomes the single implementation. |
| `src/config/config.types.ts` `GitCredentialEntry` | Flat, token-only | Promoted to step 2 (discriminated union) | The `ssh` kind needs it. A flat interface with optional fields would let invalid combinations type-check. |
| `src/git/git-cli.ts` `runGit()` / `git.types.ts` | No per-invocation env seam | Promoted to step 3 | Needed for `BatchMode` now and for key paths later. |
| `src/git/git-branch.ts` `fetchRemote()` | Status polling and branch listing fetch with no non-interactive SSH safeguard; an SSH prompt can block until timeout on the most frequent git call | Promoted to step 3 (`resolveRepoSshBatchEnv()` inside `fetchRemote()`) | The `BatchMode` rule must hold on every remote-reaching call, and polling is where a hang costs most. Doing it inside `fetchRemote()` keeps its signature and both callers unchanged. |
| `src/git/git-credentials.ts` `resolveCredential()` | Host-only, HTTPS-only matching; explicit IDs skip coherence | Promoted to step 4 | SSH credentials and HTTPS↔SSH switches require transport-aware matching. |
| `src/orchestration/remote-auth.ts` `RemoteAuthResolution` | Returns a bare URL | Promoted to step 4 (`GitRemoteAccess`) | A URL-only result cannot carry env. |
| `src/orchestration/repository-info-sync.ts` re-auth blocks (refresh, commit & push) | `setRemoteUrl` + error handling duplicated | Promoted to step 4 (`applyRemoteAccess()`) | Re-pointing needs the same primitive. |
| `src/server/routes/repositories.ts` host-coherence guard, auto-clear, `credential-options` | Use `extractHost()` and silently skip SSH | Promoted to step 7 | SSH credentials must be checked and offered like token credentials. |
| `src/server/routes/repositories.ts` `PUT /:id/credential` and `PUT /:id` | Change only the registry; clones keep the old `origin` and token | Promoted to step 6 (`switchCredential()` re-points the clones), step 9 ("Clones & remotes" with "Update clones") and step 10 (wizard replaces the select; edit-modal note) | This is the exact gap the user's workflow closes. The two existing endpoints stay registry-only; clone updates go through the single re-point flow instead of a `repointClones` flag on each. |
| `src/orchestration/workspace-health.ts` `checkWorkspaceHealth()` | No remote drift check | Rejected | It would become async with per-poll git calls. The "Clones & remotes" section (step 9) covers it. |
| `gui/public/js/views/docs-git-tokens.js` | Token-only documentation | Promoted to step 12 | Users need SSH credential, known-hosts and switch guidance. |
| `gui/public/js/components/modal-shell.js` | The title element is private; a multi-stage dialog cannot update its accessible name | Rejected (no `setTitle()`) | The two-stage wizard keeps the constant title "Change credential" and states the stage in an in-content heading, so no consumer needs a title setter. Step 9 only documents and tests the existing Tab-trap re-query, which the stage swap relies on. |
| `gui/public/css/styles.css` `.modal--wide` | `min-width: 720px` overflows narrow viewports and 200% zoom | Promoted to step 9 (reset at the 768px breakpoint) | The wizard is the widest dialog so far and must work at narrow widths. The reset benefits existing `.modal--wide` users too. |
| `src/tests/test-helpers.ts` `setupFakeGit()` | The fake fails every subcommand with 128 and no output, so it cannot answer the `git config` lookup the new SSH helper runs first, simulate success, or record env | Promoted to step 3 (new `setupConfigurableFakeGit()`) | Without it, the env-propagation obligations of AC-03, AC-04 and AC-06 cannot be tested. A separate function keeps the existing helper's return type and every current caller unchanged. |
| Inline success-clone scripts in `src/tests/workspace-orchestrator.test.ts` (L562, L604) and `src/tests/repository-orchestrator.test.ts` (L1152) | Duplicate shell scripts that the new helper's `createGitDir` could replace | Rejected | The existing tests pin today's clone and credential-log behaviour while this plan rewires the clone call sites; rewriting them in the same run would weaken that regression net. New tests use the helper. |
| `gui/public/js/views/settings.js` help link "How to set up tokens →" | Names tokens only, while the page now covers SSH as well | Promoted to step 12 ("How to set up Git credentials →") | One-line text change in a file the plan already modifies. |

## Detailed Steps

1. **Remote URL parser and formatter** (new `src/git/remote-url.ts`).
   - Implement `parseRemoteUrl()`, `formatRemoteUrl()` and `extractRemoteHost()` per Approach §1.
   - Forms handled: `https://[user@]host[:port]/path`, `ssh://[user@]host[:port]/path`, SCP `user@host:path` (IPv6 brackets rejected for SCP), and `file://` / absolute paths (`transport: 'file' | 'local'`, `host: ''`). Anything else yields `null`.
   - Refactor `normalizeRemoteUrl()` (`src/git/git-remote.ts`) and the SCP branch of `isSafeStoreRepositoryUrl()` (`src/models/store/repository-reference.ts`) onto it, without behaviour change. Their existing tests must pass unchanged.
   - Reimplement `extractHost()` (`src/git/git-credentials.ts`) via the parser, HTTPS-only.

2. **Credential kinds** (modify `src/config/config.types.ts`, `src/config/config.ts`, `src/config/config.constants.ts`; new `src/config/credential-kinds.ts`).
   - Introduce the union of Approach §2.
   - Add `MAX_CREDENTIAL_SSH_USER_LENGTH` (64).
   - Implement `CREDENTIAL_KINDS` with `transport`, `parseFields()` and `toPublic()`:
     - token: today's rules; `maskToken` moves here from `routes/config.ts`.
     - ssh: `sshUser` optional, trimmed, matching `/^[A-Za-z_][A-Za-z0-9_.-]*$/` (so no leading `-`), at most 64 characters; `sshPort` optional, an integer 1–65535. A `token` field on an ssh entry is rejected.
   - Rewrite `parseGitCredentials()` to dispatch on `kind` (missing → `token`), reject unknown kinds, and keep the duplicate-ID, host-lowercasing, trimming and legacy-map behaviour.

3. **Git invocation seam, non-interactive SSH helper and remote probe** (modify `src/git/git-cli.ts`, `src/git/git.types.ts`, `src/git/git-clone.ts`, `src/git/git-remote.ts`, `src/git/git-branch.ts`; new `src/git/git-ssh.ts`).
   - `RunGitOptions.env` is merged as `{ ...process.env, ...options.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' }`.
   - `CloneOptions.env` is passed through.
   - `fetchBranch()` gains `options.env`. `pushHead()` gains an options object `{ timeoutMs?, env? }`; update its callers.
   - New `src/git/git-ssh.ts` per Approach §3: `SSH_BATCH_MODE_COMMAND`, `resolveSshBatchEnv(url, { repoPath? })` (effective `core.sshCommand` via `git config --get` inside `repoPath`, or `--global` without one) and `resolveRepoSshBatchEnv(repoPath, remote)` (one `git config --get-regexp` call reading `remote.<remote>.url` and `core.sshcommand`; the remote name is regex-escaped). Both return `{}` when the URL is not `ssh` or when `process.env.GIT_SSH_COMMAND` is set. Exit code 1 with no output means "not set": for `resolveSshBatchEnv()` an unset `core.sshCommand` yields the `BatchMode` env; for `resolveRepoSshBatchEnv()` a missing `remote.<remote>.url` yields `{}`. Any other failing `git config` call (no repository, unreadable config) yields `{}`, never an error, so Paralizer never sets an ssh command it could not check.
   - `fetchRemote()` (`src/git/git-branch.ts`) resolves `resolveRepoSshBatchEnv(repoPath, remote ?? 'origin')` and passes it as `env`. Its signature and its callers (`src/git/git-status.ts` L81, `src/orchestration/branch-orchestrator.ts` L72) stay unchanged.
   - Add `probeRemote(url, { env, timeoutMs })`, which runs `git ls-remote --heads -- <url>` after `isAllowedCloneUrl()`.
   - Add the pure `classifyRemoteProbeFailure(stderr): { category, hint }`.
   - **Test infrastructure** (modify `src/tests/test-helpers.ts`): add a new exported `setupConfigurableFakeGit(dir, { commands? }): { argsFile, envFile }`, leaving `setupFakeGit()` and its callers unchanged. `commands` maps a git subcommand (`config`, `clone`, `fetch`, `ls-remote`, …) to `{ stdout?, stderr?, exitCode?, sleepSeconds?, createGitDir? }`; unlisted subcommands keep today's behaviour (exit 128, no output). `createGitDir` creates `.git` under the **last argument** of the `clone` invocation and exits 0. The existing inline scripts use `mkdir -p "$2/.git"`, which only works when `clone` has no options. `cloneRepository()` builds `clone [--depth N] [--branch B] [--bare] [--filter=…] [--no-checkout] <url> <dest>` (`src/git/git-clone.ts` L76–L100), the managed clone passes `--filter=blob:none --no-checkout` (`src/orchestration/repository-main-folder.ts` L402–L406), and the workspace and repository orchestrators add `--depth N` when `cloneDepth > 0`. Every invocation appends its arguments to `argsFile` and one line `<subcommand> GIT_SSH_COMMAND=<value or empty>` to `envFile`. Answers are written into the script with single-quote escaping, so fixtures never reach a shell unquoted. The tests of steps 3, 4 and 7 use it to answer the `git config` lookups and to observe the env per subcommand.

4. **Transport-aware access resolution and call-site wiring** (modify `src/git/git-credentials.ts`; rewrite `src/orchestration/remote-auth.ts`; new `src/orchestration/remote-access.ts`; modify `workspace-orchestrator.ts`, `repository-orchestrator.ts`, `repository-main-folder.ts`, `repository-info-sync.ts`).
   - `resolveCredential(url, credentials, credentialId?)` returns `{ credential } | { mismatch: { credential, reason: 'host' | 'transport' } } | null`. Auto-selection is per host plus transport via `extractRemoteHost()`, `parseRemoteUrl()` and `CREDENTIAL_KINDS[kind].transport`, comparing hosts with `hostsEqual()`.
   - Implement `async resolveRemoteAccess()` per Approach §3, including the mismatch message. Its SSH env comes from `resolveSshBatchEnv(url, { repoPath })` (step 3); the resolver holds no `BatchMode` logic of its own. Export `GitRemoteAccess` and `RemoteAccessResolution`. The success value carries the do-not-persist contract, extended to `env`.
   - Implement `applyRemoteAccess(repoPath, access): Promise<GitResult>` (`setRemoteUrl()`, credential-stripped failure).
   - Clone sites call `cloneRepository(access.url, dest, { …, env: access.env })`.
   - `createManagedClone(config, repo, access: GitRemoteAccess)` passes env to the clone and to the follow-up git calls that reach the remote.
   - `repository-info-sync.ts`:
     - Health uses `resolveRemoteAccess()`.
     - Enable and rebuild pass `access`.
     - Refresh and commit & push replace their inline `setRemoteUrl` blocks with `applyRemoteAccess()` and pass `env` to `fetchBranch()` / `pushHead()`.
   - Add a JSDoc "Extension point" note on `resolveRemoteAccess()` / `applyRemoteAccess()` naming the deferred key-path feature (Deferred Items #1).

5. **Re-point service** (new `src/orchestration/remote-repoint.ts`; modify `src/orchestration/repository-info-sync.ts`, `src/orchestration/orchestration.types.ts`, `src/server/index.ts`).
   - Implement `RemoteRepointOrchestrator` (`listClones`, `repointClone`, `repointRepository`) per Approach §4. Its constructor takes `AppConfig`, `ProjectManager`, `RepositoryManager`, `RepositoryInfoSyncOrchestrator` and `ErrorLogManager?`.
   - `repointClone()` rejects targets not returned by `listClones()`: unknown project or workspace, a project that does not reference the repository, or a main folder when sync is disabled.
   - Add a public `RepositoryInfoSyncOrchestrator.repointMainFolder(repositoryId, access)`, which runs `applyRemoteAccess()` inside `runLocked()`.
   - `repointRepository()` returns `RepointResult { clones, skippedStores, probe? }` per Approach §4.
   - Add the `CloneTarget`, `CloneRemoteState`, `CloneRepointResult` and `RepointResult` types.
   - Instantiate the orchestrator in `src/server/index.ts`.

6. **Credential switch service** (new `src/orchestration/credential-switch.ts`; modify `src/models/repository/repository.manager.ts`).
   - Implement the pure `proposeUrlForCredential()` and `planCredentialSwitch()`, and `CredentialSwitchOrchestrator.switchCredential()`, per Approach §5. `urlChanges` is computed by comparing the parsed current and proposed URLs part by part.
   - Add `RepositoryManager.updateRemote(id, { url, credentialId })` on `mutate()`. It strips embedded credentials, checks for duplicate URLs, and sets or clears `CredentialId`.
   - `switchCredential()` regenerates workspace artefacts via `WorkspaceArtifactsOrchestrator.regenerateForRepository()` (best effort, warning logged), as `PUT /:id` does today.
   - `CredentialSwitchOrchestrator` takes `RemoteRepointOrchestrator` in its constructor; after the registry update, `switchCredential()` calls `repointRepository(repositoryId)` and returns `CredentialSwitchResult { repository, clones, skippedStores }`. Validation and registry failures throw before any clone is touched; clone failures are returned, never thrown. Instantiate it in `src/server/index.ts` after the re-point orchestrator.
   - Add the `CredentialSwitchRow`, `CredentialSwitchPreview` and `CredentialSwitchResult` types.

7. **REST** (modify `src/server/routes/config.ts`, `src/server/routes/repositories.ts`).
   - Credentials:
     - `PUT /api/config/credentials` accepts `kind` (default `token` on create) and the kind's fields, validated via `parseFields()`. A change of `kind` on update returns 400.
     - All credential responses are `toPublic()` arrays: `{ id, label, host, kind, token? (masked), sshUser?, sshPort? }`.
   - Repositories:
     - `GET /api/repositories/:id/remotes` → `{ clones: CloneRemoteState[], skippedStores: string[] }`.
     - `POST /api/repositories/:id/repoint` with body `{ target?: CloneTarget, verify?: boolean }`. With `target` it returns a `CloneRepointResult`. Without it, it returns a `RepointResult` for all clones.
     - `POST /api/repositories/:id/switch-credential` with body `{ credentialId, url }` → `CredentialSwitchResult` (`{ repository, clones: CloneRepointResult[], skippedStores }`): the registry switch and all clone updates in one call. Validation failures return 400 and leave registry and clones untouched.
     - `POST /api/repositories/credential-switch/preview` with body `{ repositoryIds, credentialId }` → `{ rows }`. (No `pathRewrite`: its only consumer is the CLI, which calls the planner in-process.)
     - `POST /api/repositories/connection-test` with body `{ url, credentialId? } | { repositoryId }` → `{ ok, category?, hint?, message }`, with a 20 s timeout and credential-stripped messages.
     - The two static `POST` routes are registered before `POST /api/repositories/:id/refresh-timestamp`, `/:id/repoint`, `/:id/switch-credential` and any other same-segment-count `:id` route.
   - Existing endpoints:
     - `PUT /api/repositories/:id/credential` and the URL-edit auto-clear in `PUT /:id` use host plus transport coherence via `extractRemoteHost()` and `parseRemoteUrl()`. A URL change to SSH clears an assigned token credential, and a URL change to HTTPS clears an assigned ssh credential, each with the existing audit entry.
     - Both stay registry-only, with unchanged request and response shapes; clone updates go through `/repoint` or `/switch-credential`.
     - Both `credential-options` endpoints filter by host plus transport and include `kind`.
     - All responses are credential-stripped.

8. **GUI: credential settings** (modify `gui/public/js/views/settings.js`, `gui/public/js/api.js`).
   - The add/update form gets a **Type** select: Token, or "SSH (uses your ~/.ssh keys)". Token shows the Token field. SSH shows "SSH user" (placeholder `git`), "Port" (optional) and the helper text "No secret is stored. Git uses your ~/.ssh keys and ssh-agent."
   - The submitted payload is built from the selected type's fields only. Fields of the hidden type are never sent, so a token typed before switching the type to SSH does not reach the server.
   - The Port input is `type="number"` with `inputmode="numeric"`, `min="1"`, `max="65535"` and the `.form-input` class, so the existing 16px mobile font-size floor (`gui/public/css/styles.css` L1164–L1168) applies.
   - The table columns become Label / Host / Type / Details (masked token, or `user@host[:port]`) / Actions, with the type as text ("Token" / "SSH"). Inline edit covers the kind's fields. In edit mode the type is shown as plain text, not as a disabled select.
   - Update the module JSDoc section list in `settings.js`.

9. **GUI: shared primitives, clone results table, Clones & remotes section, connection test** (new `gui/public/js/components/clone-results-table.js`, `gui/public/js/components/copy-button.js`, `gui/public/js/views/repository-remotes-section.js`; modify `gui/public/js/components/modal-shell.js`, `gui/public/js/views/repository-detail.js`, `gui/public/js/api.js`, `gui/public/css/styles.css`).
   - **`modal-shell.js`**: JSDoc only, no new API. Document that the Tab trap re-queries focusables on every keydown (L127–L139) and therefore covers content swapped in after `mount()`; a test pins this. `setBusy()` keeps its current scope (Escape/backdrop only); callers own their button states.
   - **`copy-button.js`** (new): `createCopyButton(text, { label })` → a button that copies with `navigator.clipboard.writeText()` and confirms "Copied" through a polite status text; when the clipboard is unavailable it selects the command text and says "Press Ctrl+C / Cmd+C to copy". Consumers: the wizard's test results, the "Clones & remotes" connection test and the docs page (step 12).
   - **Clone results table** (`clone-results-table.js`): `renderCloneResults({ repositoryId, results, container, announce, alert })` → `{ element, update(results) }`.
     - It renders one row per `CloneRepointResult` (location "{project} / {workspace}" or "Main folder") with a plain-text status cell (Updated / Unchanged / Failed: {message}) and a summary line ("3 of 4 clones updated, 1 failed").
     - A failed row has a **Retry** button (accessible name "Retry {location}") that posts `api.repositories.repoint(id, { target })`, shows "Updating…" in that row while pending, then replaces the row's status with the returned result. The button is disabled while its request runs.
     - Live regions: the retry outcome goes to `announce(text)` and failure lines to `alert(text)`; both callbacks are supplied by the host, which owns its single `role="status"` and `role="alert"` regions. Rows never carry `aria-live`.
     - The table does not toggle any busy state.
     - Any spinner gets a rule in the existing `prefers-reduced-motion` block (`gui/public/css/styles.css` L921) that stops the animation; the text "Updating…" carries the state on its own.
   - **`buildRepositoryRemotesSection(repo)`** → `{ element, refresh, cleanup }`, mounted after the Credential section:
     - The clone table shows location, credential-stripped current URL (monospace, `overflow-wrap: anywhere`) and match state as text ("Matches" / "Differs"), inside a bounded-height scroll container, with a summary line ("12 clones · 10 match · 2 differ").
     - `skippedStores` render as visible text ("N stores unavailable — their clones aren't listed").
     - The section owns one `role="status"` and one `role="alert"` region.
     - "Update clones" posts `api.repositories.repoint(id)` once, shows "Updating clones…" with the button disabled while pending, renders the returned results with `renderCloneResults`, announces the summary, and refreshes the match states. It is `aria-disabled` with the visible note "All clones already match" when nothing differs.
     - "Test connection" shows "Testing…" with `aria-busy` and the button disabled while pending; the result (category plus hint, with a copy button for `ssh -T git@{host}` where relevant) goes to the status region.
     - `refresh()` updates the table in place so focus on the section's own buttons survives.
   - **`styles.css`**: in the 768px mobile block, reset `.modal--wide` to `min-width: 0; width: 100%` so it no longer overflows; add the monospace/`overflow-wrap: anywhere` URL class, `font-variant-numeric: tabular-nums` for count and summary cells, the focusable horizontal scroll region for the review table, and the bounded-height clone list.
   - **`api.js`**: `api.repositories.{remotes, repoint, switchCredential, connectionTest}` and `api.repositories.credentialSwitch.preview`.

10. **GUI: Change credential wizard and entry points** (new `gui/public/js/components/credential-switch-wizard.js`; modify `gui/public/js/views/repository-detail.js`, `gui/public/js/views/repositories.js`, `gui/public/js/components/repository-modal.js`).
    - **`showCredentialSwitchWizard({ repositoryIds, onClosed })`** on `modal-shell.js` with `className: 'modal--wide'` and the constant title "Change credential", implementing the two stages and the accessibility contract of Approach §6. User-facing copy says "Change credential" and "Update clones", never "re-point".
      - **Stage changes**: the stage's heading ("Step 1 of 2: Choose a credential" / "Step 2 of 2: Review and apply") gets `tabindex="-1"` and receives focus; the stage name is announced through the wizard's single `role="status"` region. The wizard also owns one `role="alert"` region and passes both to `renderCloneResults` as `announce` / `alert`. A **Back** button on stage 2 returns to stage 1 before Apply has run.
      - **Stage 1 (Credential)**: credentials from `api.config.credentials.list()`, one `fieldset` per host with the host as `legend`, one radio per credential labelled with its label, type as text and resulting URL form. The host-change note is visible text. The empty state "No credentials configured" links to `#/settings` with the text "Open Settings (closes this dialog)" and closes the wizard before navigating.
      - **Stage 2, review**: rows from the preview, inside the labelled scroll region. Each proposed-URL input has `aria-label` "Proposed URL for {repository}". The change description comes from `urlChanges` as text. Status labels are text. Blocked rows have a disabled input with `aria-describedby` pointing at the reason. The selection summary line names source hosts and transports. A single **Test connection** button probes the first ready row's proposed URL with the chosen credential, per Approach §6 (pending state, `aria-busy`, result naming the tested URL, announced, copy button for `ssh -T`, request-token guard per insight dab7e8f5). The Apply button label carries the applicable and skipped counts; with no applicable row it is `aria-disabled` with visible reason text.
      - **Stage 2, apply**: `shell.setBusy(true)` once before the loop and `setBusy(false)` once after it; Close stays rendered but `aria-disabled="true"` with the visible explanation; the URL inputs, Back and Apply are disabled. For each ready or unchanged row in order: announce "Updating repository {n} of {N}…", post `api.repositories.switchCredential(id, { credentialId, url })`, set the row's status text, and render the returned clones under the row with `renderCloneResults`. Blocked rows are listed as skipped. A failed repository gets a **Retry** button (re-posts `switchCredential` when the switch failed, or `repoint` when only clones failed) that is usable after the loop ends. Afterwards the summary is announced ("12 repositories: 11 done, 1 failed"), focus moves to the summary heading, and Close is enabled.
      - `onClosed({ applied: boolean })` is called after `shell.close()`, so focus has already been restored to the trigger.
    - **Repository detail Credential section**: show the current credential's label, type and host as text and a "Change credential…" button with `aria-label` "Change credential for {repository name}". The section exposes `refresh(repo)`, which updates the text in place and keeps the button element. After the wizard closes, the header, the Credential section and the "Clones & remotes" section refresh in place, so the shell's focus restoration (which only works while the trigger is still in the document) lands on the button.
    - **Repositories list** (`repositories.js`; the view has no row-click navigation, filter or sort today, only the name link and the Edit/Delete buttons):
      - A leading checkbox column. Row checkboxes have `aria-label` "Select {repository name or ID}"; clicking them never navigates. The header checkbox has `aria-label` "Select all repositories" and is tri-state (`indeterminate` when some rows are selected).
      - Selection is held as a `Set` of repository IDs in view state, so it survives table refreshes (and any later filter or sort) and drops IDs that no longer exist.
      - A toolbar button "Change credential… ({count})" outside the table. With nothing selected it stays focusable but `aria-disabled`, with the visible reason "Select one or more repositories". It opens the wizard with the selected IDs. After the wizard closes, the table refreshes; the selection is cleared when changes were applied and kept when the wizard was cancelled. Focus returns to the toolbar button, which is never replaced.
    - **Repository modal edit mode**: when the URL or the credential differs from the original, a static note appears below the fields: "Existing clones keep their current remote. Use Update clones on the repository page after saving." It is plain text (no live region) and disappears when both values are back to their originals. No request or response shape changes, and no second modal is opened.

11. **CLI group `remotes`** (new `src/cli/remotes.ts`; modify `src/index.ts`, `src/cli/store-services.ts` as needed).
    - `runRemotesCommand(args, rawDeps)`. Deps are wrapped with `terminalSafeWriters()`, and `stdoutIsTerminal` is required.
    - Services come from `createCoreServices()`, extended with the info-sync, re-point and credential-switch orchestrators.
    - Commands per Approach §6:
      - `switch-credential` without `--apply` prints the preview table and exits 0.
      - With `--apply`, it calls `switchCredential()` once per repository (the same flow as the REST endpoint), printing one line per repository and one line per returned clone result, and exits non-zero when any repository or clone failed.
      - `repoint <repoId> [--verify]` calls `repointRepository()` and prints the clone results and, with `--verify`, the probe result.
      - `--all-on-host <host>` selects every repository whose URL host matches.
    - Listed in `printHelp()` and in the group docs.

12. **Documentation** (see Documentation Updates). This includes a new "SSH and switching credentials" section in `gui/public/js/views/docs-git-tokens.js`:
    - SSH credentials hold no key; git uses `~/.ssh` and the agent.
    - Accept a new host key once with `ssh -T git@<host>`.
    - Passphrase keys must be loaded in ssh-agent/Keychain.
    - The server must be started from an environment that sees the agent (Windows note).
    - Multiple keys per host via `~/.ssh/config`.
    - A walkthrough of the four-step workflow, single and bulk, as an ordered list (`<ol>`).
    - Every shell command (`ssh -T git@<host>`, `ssh-add`, the `~/.ssh/config` example) in a `<pre><code>` block with a copy button from `components/copy-button.js`.
    - User-facing wording "Change credential" and "Update clones", never "re-point".

    In `gui/public/js/views/settings.js` the help link text becomes "How to set up Git credentials →" (and its `aria-label` "How to set up Git credentials — documentation"). It also includes the `ctx generate` re-run.

## Dependencies
- Step 2 is independent of step 1. Step 3 depends on step 1 (`git-ssh.ts` uses `parseRemoteUrl()`) and is independent of step 2.
- Step 4 depends on steps 1, 2 and 3. Step 5 depends on step 4. Step 6 depends on steps 1, 2 and 5.
- Step 7 depends on steps 2, 4, 5 and 6.
- Step 8 depends on step 7. Step 9 depends on step 7. Step 10 depends on steps 8 and 9. Step 11 depends on steps 5 and 6.
- Step 12 depends on all others.

## Required Components
- New: `src/git/remote-url.ts`, `src/git/git-ssh.ts`, `src/config/credential-kinds.ts`, `src/orchestration/remote-access.ts`, `src/orchestration/remote-repoint.ts`, `src/orchestration/credential-switch.ts`, `src/cli/remotes.ts`, `gui/public/js/components/clone-results-table.js`, `gui/public/js/components/credential-switch-wizard.js`, `gui/public/js/components/copy-button.js`, `gui/public/js/views/repository-remotes-section.js`.
- Modified: `gui/public/js/components/modal-shell.js`, `src/config/config.types.ts`, `src/config/config.ts`, `src/config/config.constants.ts`, `src/git/git-cli.ts`, `src/git/git.types.ts`, `src/git/git-clone.ts`, `src/git/git-remote.ts`, `src/git/git-branch.ts`, `src/git/git-credentials.ts`, `src/models/store/repository-reference.ts`, `src/models/repository/repository.manager.ts`, `src/orchestration/remote-auth.ts`, `src/orchestration/workspace-orchestrator.ts`, `src/orchestration/repository-orchestrator.ts`, `src/orchestration/repository-main-folder.ts`, `src/orchestration/repository-info-sync.ts`, `src/orchestration/orchestration.types.ts`, `src/server/index.ts`, `src/server/routes/config.ts`, `src/server/routes/repositories.ts`, `src/cli/store-services.ts`, `src/index.ts`, `gui/public/js/api.js`, `gui/public/js/views/settings.js`, `gui/public/js/views/repositories.js`, `gui/public/js/views/repository-detail.js`, `gui/public/js/views/docs-git-tokens.js`, `gui/public/js/components/repository-modal.js`, `gui/public/css/styles.css`.
- Test infrastructure: `src/tests/test-helpers.ts` (modified, new `setupConfigurableFakeGit()`), `src/tests/test-helpers.test.ts` (new).
- External: the user's OpenSSH client and agent (already used by git). No new npm dependencies.

## Assumptions
- The user authenticates to GitHub and GitLab with one key pair from `~/.ssh` that git already picks up (confirmed 2026-12-16).
- The internal GitLab uses `git@<host>:<group>/<project>.git`, so the default SSH user `git` and the SCP form fit. A port switches to the `ssh://` form.
- Repository content is (or will be) imported into GitLab server-side. Paralizer only changes local remotes and the registry.
- Project names stay the same on GitLab, so repository IDs do not change. Whether the group path differs from the GitHub organisation is not yet known: a differing path is edited per row in the wizard, or rewritten in bulk with the CLI's `--path-from`/`--path-to`.
- A system-scope `core.sshCommand` is not consulted before a first clone (only `--global` is, since no repository exists yet). Once a clone exists, the effective value across all scopes is respected.
- The Paralizer server process inherits the user's ssh-agent environment (true when started from a terminal or on macOS).

## Constraints
- HTTPS with PAT credentials remains fully supported. Behaviour for existing token-credential repositories is unchanged unless the user switches them.
- `GIT_TERMINAL_PROMPT=0` and `GIT_ASKPASS=echo` remain forced on every git call.
- The only `GIT_SSH_COMMAND` Paralizer sets is the constant `ssh -o BatchMode=yes`. It never embeds user input, it never overrides an existing env value or an effective `core.sshCommand`, and it is applied on every git call that reaches a remote, polling fetches included.
- Re-pointing changes only `remote.origin.url`, never working trees, refs or stashes. Clone targets are addressed by project/workspace ID, never by a client-supplied path.
- No credential secret appears in any response, log or error message (`toPublic()` and `stripEmbeddedCredentials()`).
- No new runtime npm dependencies.

## Out of Scope
- Moving repository content (history, issues, MRs) from GitHub to GitLab — it is a server-side import done with GitLab's importer.
- Generating or uploading SSH keys — this needs GitLab account access; the user's key is already registered.
- Storing or prompting for key passphrases — ssh-agent/Keychain already does this securely.
- Updating registries or clones on other machines — each machine owns its registry and clones. The new URLs reach a shared folder store on the next project write, and other machines run the same switch (documented).
- Remote drift checks in workspace health — rejected in Structural Improvements; the "Clones & remotes" section covers it.
- Re-pointing remotes other than `origin` — Paralizer creates and manages only `origin`.
- An "SSH only" policy per host — the credential now decides the transport, so a host that should only be reached over SSH simply gets only an `ssh` credential.

## Human Actions

| # | Action | When | Why an agent cannot do it |
|---|--------|------|---------------------------|
| 1 | Run `ssh -T git@<gitlab-host>` once in a terminal to accept the GitLab host key into `~/.ssh/known_hosts` | After the run | Host-key trust is a personal security decision on your machine |
| 2 | Import the GitHub repositories into the internal GitLab (or confirm IT has done so) | After the run | Server-side action on company infrastructure |
| 3 | Add the GitLab SSH credential in Settings, then run **Change credential…** for the repositories on each machine and Paralizer installation you use | After the run | Operates on your real registry and clones |
| 4 | Pull/merge this change into the STABLE workspace's `paralizer` installation and rebuild (`npm run build`) | After the run | Version control is user-managed |
| 5 | Do a manual browser pass of the wizard, the "Clones & remotes" section, the edit-modal note and the Settings form at a narrow width (about 375px) and at 200% zoom, with keyboard only and with a screen reader (VoiceOver) | After the run | Real-browser layout, zoom and assistive-technology output cannot be verified by jsdom tests in an unattended run |

## Acceptance Criteria

- AC-01: `parseRemoteUrl()` parses HTTPS, `ssh://` and SCP URLs (user, port, path) and returns `null` for disallowed forms. `formatRemoteUrl()` round-trips them. `remoteUrlsMatch()` and `isSafeStoreRepositoryUrl()` keep their existing test results. `extractHost()` still returns `null` for SSH.
- AC-02: `config.json` entries without `kind` load as token credentials. `ssh` entries with optional valid `sshUser`/`sshPort` load. Unknown kinds, invalid user or port, and a token on an ssh entry are rejected with field-specific errors.
- AC-03: `runGit()` applies caller `env`, while `GIT_TERMINAL_PROMPT=0` and `GIT_ASKPASS=echo` cannot be overridden. `cloneRepository()`, `fetchBranch()` and `pushHead()` pass `env` through. `resolveSshBatchEnv()` and `resolveRepoSshBatchEnv()` return the `BatchMode` env only for SSH URLs with no `GIT_SSH_COMMAND` in the process env and no effective `core.sshCommand` (local or global scope), and `{}` when the `git config` lookup fails. `fetchRemote()` runs with that env for an SSH `origin` and without it for HTTPS, with its signature and callers unchanged.
- AC-04: `classifyRemoteProbeFailure()` maps representative stderr samples to each category with a hint. `probeRemote()` succeeds against a reachable repository, rejects a URL that fails `isAllowedCloneUrl()` without spawning git, reports `timeout` when the timeout elapses, and passes the caller's `env` to git.
- AC-05: `resolveCredential()` auto-selects per host plus transport and reports host or transport mismatches for explicit IDs. `resolveRemoteAccess()` returns:
  - a token-injected URL for HTTPS + token;
  - the plain URL with the `resolveSshBatchEnv()` env for SSH, with or without an `ssh` credential;
  - a descriptive failure for mismatches and for HTTPS without a token.
- AC-06: Workspace setup, add-to-project, managed-clone creation, info-sync refresh and commit & push run with the resolved access. Token/HTTPS behaviour is unchanged.
- AC-07: `listClones()` reports every workspace clone and the managed main folder with correct match state, and reports unavailable stores as skipped.
- AC-08: `repointClone()` and `repointRepository()`:
  - set `origin` to the access URL, writing the new token for HTTPS and removing the token for SSH;
  - leave working-tree changes and the current branch intact;
  - lock the main folder;
  - reject unknown targets;
  - continue past failures and return every clone's result plus the skipped stores;
  - write one `Severity: 'audit'`, `Source: 'remote-migration'` entry per updated clone (credential-stripped old and new URLs), one `Severity: 'error'` entry of the same source per failed clone, and none for unchanged clones.
- AC-09: `proposeUrlForCredential()` produces correct HTTPS, SCP and `ssh://`-with-port URLs, keeping the path and applying an optional prefix rewrite. `planCredentialSwitch()` yields `ready`, `unchanged`, `conflict` and `invalid` rows correctly, each with `urlChanges` naming exactly the URL parts that differ.
- AC-10: `switchCredential()` validates URL safety and host and transport coherence, updates `Url` and `CredentialId` in one mutation, rejects duplicate URLs, writes a credential audit entry, regenerates artefacts, then re-points every clone through `repointRepository()` and returns the per-clone results and skipped stores. A validation or registry failure leaves registry and clones untouched; a clone failure is reported without rolling back the registry.
- AC-11: The credential REST API creates, updates and deletes `ssh` credentials, rejects kind changes, and never returns an unmasked token.
- AC-12: The remotes, repoint (single target and all), switch-credential, credential-switch preview and connection-test endpoints exist, take precedence over `:id` routes, and return credential-stripped results. `switch-credential` returns the per-clone results of the same call. Host-coherence, auto-clear and credential-options are transport-aware. `PUT /:id` and `PUT /:id/credential` keep their request and response shapes.
- AC-13: Settings creates, edits and deletes Token and SSH credentials, with the type-specific fields. Only the selected type's fields are submitted (no token is sent for an SSH credential after switching type), the type is shown as text in edit mode, the Port input is numeric with 1–65535 bounds, and the SSH helper text states that no secret is stored.
- AC-14: The Change credential wizard, opened from a repository or from a multi-selection, has two stages: credential choice (radio groups per host with the resulting URL form, the host-change note and the empty state linking to Settings), then review and apply (editable URL proposals, text status labels, `urlChanges` described in text, blocked rows disabled with a linked reason, one connection test of the first ready row with a copyable `ssh -T` command). Apply posts one `switch-credential` per applicable repository in order, announces "Updating repository n of N…", shows each repository's status as text and its returned per-clone results, and offers Retry per failed repository and per failed clone. Apply proceeds with ready and unchanged rows and states the skipped count, and is disabled with a reason when no row is applicable. HTTPS→SSH, SSH→HTTPS and same-host token rotation all succeed.
- AC-15: The repository detail page shows clone remote states (location, credential-stripped URL, "Matches"/"Differs", summary line, skipped stores as text), updates all clones in one `repoint` request and renders the returned results ("Update clones" disabled with a note when all match), and tests the connection. In edit mode the repository modal shows the "Existing clones keep their current remote…" note exactly while the URL or credential differs from the original, and sends no extra fields.
- AC-16: `paralizer remotes list|repoint [--verify]|test|switch-credential` work as specified. `switch-credential` is a dry run without `--apply`; with `--apply` it uses `switchCredential()` per repository and prints repository and clone result lines. All output goes through the terminal-safe sink.
- AC-17: The extension-point note on `resolveRemoteAccess()` / `applyRemoteAccess()` and Deferred Items #1 are present.
- AC-18: The documentation listed in Documentation Updates is updated, including the SSH and switching section of the in-app docs page (workflow as an ordered list, commands in code blocks with a copy button) and the renamed Settings help link.
- AC-19: Keyboard, focus and screen-reader behaviour of the wizard, the clone results table and the entry points, verified by jsdom tests:
  - every wizard stage change moves focus to the new stage heading ("Step n of 2: …") and announces the stage in the single status region, the dialog title stays "Change credential", and the Tab trap cycles through the new stage's controls only;
  - while the apply loop runs, Escape and backdrop clicks do nothing, Close is `aria-disabled` with visible explanation, and `setBusy` is set once before and cleared once after the loop;
  - each flow (wizard, "Clones & remotes") announces progress and summaries through one `role="status"` region and failures through one `role="alert"` region, with no `aria-live` on rows;
  - row checkboxes and the select-all checkbox have accessible names, select-all is tri-state, and the bulk button shows the count and a visible reason when disabled;
  - closing the wizard returns focus to the originating control, which is still in the document;
  - every status is conveyed by text, and spinners stop under `prefers-reduced-motion`.
- AC-20: `.modal--wide` no longer forces a minimum width at the 768px breakpoint, the wizard's review table sits in a labelled, focusable horizontal scroll region, and URLs render in monospace with `overflow-wrap: anywhere`.

## Testing Strategy
- Unit tests (Node built-in runner) for the pure modules: the parser and formatter, kind descriptors, probe classifier, URL proposal and switch planner.
- Real-git integration tests against local bare repositories (`file://` remotes in temp dirs, with `process.on('exit')` cleanup) for re-pointing, `core.sshCommand` detection, the switch service and the info-sync wiring.
- A new configurable fake-git binary (`setupConfigurableFakeGit()`, step 3) for env propagation: it answers `git config` lookups from per-test fixtures, can succeed, fail or sleep per subcommand, and records `GIT_SSH_COMMAND` per invocation. The existing `setupFakeGit()` stays as is for its current failure-path tests, because a fake that fails every call cannot answer the `git config` lookup that `fetchRemote()` and the resolver now run first.
- Route tests with `mock-http.ts`.
- GUI tests with jsdom (`*.test.mjs`), including keyboard-only operation, focus movement, focus restoration, accessible names and live-region content for the wizard, the clone results table, "Clones & remotes" and the entry points. Layout at narrow widths and 200% zoom, and real screen-reader output, are outside jsdom's reach; CSS rules are checked in code review and the real-browser pass is Human Action 5.
- No test performs real SSH or network access.

## Test Plan
- `src/tests/remote-url.test.ts` (new) — parse/format round-trips for HTTPS, ssh://, SCP, ports, users, `.git` suffix; null for `ext::`, empty, whitespace; `extractRemoteHost()` per form — AC-01
- `src/tests/git-remote.test.ts` (existing + new) — `remoteUrlsMatch()` unchanged; `classifyRemoteProbeFailure()` samples ("Host key verification failed", "REMOTE HOST IDENTIFICATION HAS CHANGED", "Permission denied (publickey)", HTTPS "Authentication failed", "Could not resolve hostname", "Repository not found" / "does not appear to be a git repository", timeout text); `probeRemote()` succeeds against a real `file://` bare repository in a temp dir, rejects a disallowed URL (`ext::…`) without spawning git (fake-git `argsFile` stays empty), returns `timeout` when the configurable fake sleeps on `ls-remote` past a short `timeoutMs`, and passes the caller's `env` (fake-git `envFile` shows the supplied `GIT_SSH_COMMAND` on `ls-remote`) — AC-01, AC-04
- `src/tests/git-ssh.test.ts` (new) — against temp repositories with an isolated `HOME`/`GIT_CONFIG_GLOBAL`: `resolveSshBatchEnv()` returns the `BatchMode` env for SCP and `ssh://` URLs and `{}` for HTTPS and `file://`; `{}` when `process.env.GIT_SSH_COMMAND` is set, when a local `core.sshCommand` is set, and when only a global `core.sshCommand` is set; `--global` lookup without `repoPath`, returning the `BatchMode` env when no global value exists (exit code 1); `{}` when the lookup fails with any other exit code (configurable fake answering `config` with exit 128); `resolveRepoSshBatchEnv()` reads URL and `core.sshCommand` in one call and returns `{}` for a directory without a repository or without the remote — AC-03, AC-05
- `src/tests/git-branch.test.ts` (existing + new) — via `setupConfigurableFakeGit()`, whose `config` fixture answers the `--get-regexp` lookup: with `remote.origin.url git@host:g/r.git` and no `core.sshcommand`, the `fetch` line in `envFile` carries `GIT_SSH_COMMAND=ssh -o BatchMode=yes`; with an HTTPS URL, and with an SSH URL plus a `core.sshcommand` line, the `fetch` line carries an empty value; with the lookup failing (exit 128) the `fetch` line carries an empty value. A real-git case runs `fetchRemote()` on a temp clone of a `file://` bare repo and confirms the fetch still succeeds — AC-03
- `src/tests/git-status.test.ts`, `src/tests/branch-orchestrator.test.ts` (existing) — pass unchanged, pinning that `fetchRemote()`'s callers need no change — AC-03
- `src/tests/repository-reference.test.ts` (existing) — `isSafeStoreRepositoryUrl()` unchanged — AC-01
- `src/tests/credential-kinds.test.ts` (new) — `parseFields()` for token and ssh: defaults, trimming, user/port validation, token-on-ssh rejection; `toPublic()` masking — AC-02, AC-11
- `src/tests/config.test.ts` (existing + new) — legacy and array formats load; kind-less → token; ssh entries load; invalid kind/user/port throw; duplicate IDs across kinds rejected — AC-02
- `src/tests/git-cli.test.ts` (existing + new) — caller env reaches the child; forced vars cannot be overridden — AC-03
- `src/tests/test-helpers.ts` (modified) — new `setupConfigurableFakeGit()` per step 3 (per-subcommand stdout/stderr/exit code/sleep, `createGitDir` for clone, per-invocation `GIT_SSH_COMMAND` capture in `envFile`); `setupFakeGit()` unchanged. Exercised by its own small self-test in `src/tests/test-helpers.test.ts` (new): a `config` fixture is returned with its exit code, an unlisted subcommand exits 128, `createGitDir` creates `<dest>/.git` both for a plain `clone <url> <dest>` and for a `clone --depth 1 --filter=blob:none --no-checkout <url> <dest>` invocation (with nothing created at the URL or option positions), and a fixture containing a single quote is echoed verbatim — supports AC-03, AC-04, AC-06, AC-12
- `src/tests/git-clone.test.ts` (existing + new) — `env` propagated to clone — AC-03
- `src/tests/git-credentials.test.ts` (existing + new) — transport-aware auto-selection (token for HTTPS, ssh for SCP/ssh://), ambiguity per transport, explicit-ID host and transport mismatch; `extractHost()` still null for SSH — AC-01, AC-05
- `src/tests/remote-auth.test.ts` (existing, migrated to `resolveRemoteAccess`) — every case of AC-05 — AC-05
- `src/tests/workspace-orchestrator.test.ts`, `src/tests/repository-orchestrator.test.ts` (existing + new) — via `setupConfigurableFakeGit()` with `config` answering the `--global` lookup with exit 1 (unset) and `clone` using `createGitDir`: an SSH repository's `clone` line in `envFile` carries `GIT_SSH_COMMAND=ssh -o BatchMode=yes`; with `config` returning a global `core.sshCommand` value, the `clone` line carries an empty value; an HTTPS repository's clone carries an empty value and the token-injected URL as today. Existing inline-script and `setupFakeGit()` tests pass unchanged — AC-06
- `src/tests/repository-main-folder.test.ts`, `src/tests/repository-info-sync.test.ts` (existing + new) — managed clone, refresh and commit & push use `applyRemoteAccess()` (real-git temp repos with `file://` remotes, behaviour unchanged for HTTPS/file URLs); env propagation for an SSH repository is asserted with `setupConfigurableFakeGit()` (`config` answering the lookups, `clone` with `createGitDir`), checking `GIT_SSH_COMMAND=ssh -o BatchMode=yes` on the `clone`, `fetch` and `push` lines of `envFile` — AC-06
- `src/tests/remote-access.test.ts` (new) — `applyRemoteAccess()` sets `origin` on a temp repo; failure credential-stripped — AC-08
- `src/tests/remote-repoint.test.ts` (new) — two projects × two workspaces + main folder against local bare repos: `listClones()` states; `repointClone()` per target, unknown-target rejection; `repointRepository()` keeps a dirty file and current branch, replaces a token URL with an SSH URL, continues past a corrupted clone and returns every clone's result, reports an unavailable store in `skippedStores`; with a mock `ErrorLogManager`, asserts exactly one `Severity: 'audit'`, `Source: 'remote-migration'` entry per updated clone naming the repository, the location and the old and new URLs with no token in the entry, one `Severity: 'error'` entry of the same source for the corrupted clone, and no entry for unchanged clones — AC-07, AC-08
- `src/tests/credential-switch.test.ts` (new) — `proposeUrlForCredential()` for token, ssh, ssh+port, custom user, prefix rewrite; `planCredentialSwitch()` statuses and `urlChanges` (transport only, host only, path prefix only, none); `switchCredential()` coherence rejection and duplicate rejection leave registry and clones untouched; on success `Url`+`CredentialId` updated, audit entry written, every clone re-pointed and its result returned with `skippedStores`; a corrupted clone is reported as failed while the registry change stays — AC-09, AC-10
- `src/tests/repository.manager.test.ts` (existing + new) — `updateRemote()` sets/clears `CredentialId`, strips embedded credentials, rejects duplicates, preserves the existing not-found message pattern — AC-10
- `src/server/__tests__/routes/config.test.ts` (existing + new) — ssh create/update/delete, kind change 400, no unmasked token in any response — AC-11
- `src/server/__tests__/routes/repositories.test.ts` (existing + new) — `/remotes`, `/repoint` (target and all), `/switch-credential` (returns per-clone results; 400 on mismatch with nothing changed), `credential-switch/preview`, `connection-test` (failure path via `setupFakeGit()` with a credential-stripped message and a category; success path with `{ repositoryId }` of a repository whose URL is a real `file://` bare repository in a temp dir, returning `{ ok: true }`; a disallowed URL rejected with 400); route-order regression with decoy repository IDs `credential-switch` and `connection-test`; transport-aware coherence and auto-clear (SSH URL clears token credential and vice versa); `PUT /:id` and `PUT /:id/credential` response shapes unchanged; `credential-options` include `kind` and filter by transport — AC-12
- `src/tests/cli-remotes.test.ts` (new) — `list`, `repoint` with and without `--verify`, `test`, `switch-credential` dry run vs `--apply`, `--all-on-host`, `--path-from/--path-to`, `--url` overrides, exit codes, terminal-safe escaping — AC-16
- `src/tests/cli-help.test.ts` (existing) — `remotes` group in help — AC-16
- `gui/public/js/views/settings.test.mjs` (existing + new) — type switch shows fields; switching from Token (with a typed token) to SSH submits no `token` field; SSH helper text present; Port input has `inputmode="numeric"`, `min="1"`, `max="65535"`; ssh row shows `user@host[:port]` and type as text; inline edit of ssh fields; type rendered as text (no select) in edit mode; help link text "How to set up Git credentials →" — AC-13, AC-18
- `gui/public/js/api.config.test.mjs` (existing + new) — credential payloads with `kind` — AC-13
- `gui/public/js/components/modal-shell.test.mjs` (existing + new) — after replacing the modal content post-`mount()`, Tab and Shift+Tab wrap between the new first and last focusables (trap re-queries); `aria-disabled` buttons stay in the Tab cycle; Escape is ignored while busy — AC-19
- `gui/public/js/components/copy-button.test.mjs` (new) — calls `navigator.clipboard.writeText()` with the text and shows "Copied" in a status element; without a clipboard API, selects the text and shows the keyboard hint — AC-14, AC-18
- `gui/public/js/components/clone-results-table.test.mjs` (new) — one row per result with location text ("{project} / {workspace}", "Main folder") and plain-text status, no `aria-live` on rows; summary line ("3 of 4 clones updated, 1 failed"); Retry only on failed rows, with accessible name "Retry {location}", posting `repoint` with that row's `target`, showing "Updating…" and disabled while pending, then replacing the row status; retry outcome sent to `announce`, failures to `alert`; `update(results)` re-renders; the table never calls `setBusy` — AC-14, AC-15, AC-19
- `gui/public/js/components/credential-switch-wizard.test.mjs` (new) —
  - stage 1: one `fieldset`/`legend` per host with radio inputs; each option shows type text and the resulting URL form; host-change note text; empty state with the Settings link that closes the wizard — AC-14
  - stage 2 review: proposed-URL inputs labelled "Proposed URL for {repository}"; text status labels for all four statuses; `urlChanges` text; blocked rows disabled with `aria-describedby` reason; host/transport summary line for a mixed-host selection; the single Test probes the first ready row's proposed URL with the chosen credential, shows "Testing…", sets `aria-busy`, disables the button, announces a result naming the tested URL, offers a copy button for `ssh -T`, and discards stale responses; no per-row Test and no path-prefix control rendered; Back returns to stage 1 — AC-14
  - apply gating: with some rows blocked the Apply label states applied and skipped counts and only ready/unchanged rows are switched; with all rows blocked Apply is `aria-disabled` with reason text and does nothing when activated — AC-14
  - stage changes: the dialog title stays "Change credential", focus lands on the "Step n of 2: …" heading, the stage name is announced, Tab cycles within the new stage's controls — AC-19
  - apply: one `switchCredential` request per applicable repository, in order; "Updating repository n of N…" announced; row status text and the returned clone results rendered under each row; `setBusy(true)` once before and `setBusy(false)` once after the loop; Escape and backdrop clicks ignored and Close `aria-disabled` with explanation during the loop; inputs, Back and Apply disabled during the loop; no `beforeunload` listener is added; a failed switch offers Retry that re-posts `switchCredential`, a repository with only failed clones offers Retry that posts `repoint`; summary announced, focus on the summary heading, Close enabled afterwards — AC-14, AC-19
  - keyboard-only walkthrough: completing both stages with Tab/Space/Enter only; `onClosed` fires after focus is restored to the trigger — AC-19
  - single- and multi-repository modes; HTTPS→SSH, SSH→HTTPS and token-rotation previews — AC-14
- `gui/public/js/views/repository-detail.test.mjs` (existing, updated) — Credential section shows label, type and host as text; the "Change credential…" button's accessible name includes the repository; after the wizard closes, sections refresh in place, the button element is the same node and holds focus — AC-14, AC-19
- `gui/public/js/views/repositories.test.mjs` (existing + new) — checkbox column; row checkbox `aria-label` "Select {repository}"; header checkbox `aria-label` "Select all repositories" and tri-state (`indeterminate` on partial selection); checkbox clicks do not navigate; selection survives a table refresh and drops removed IDs; toolbar button label shows the count, is `aria-disabled` with visible reason at zero and stays focusable; wizard opened with selected IDs; selection cleared after apply and kept after cancel; focus returns to the toolbar button — AC-14, AC-19
- `gui/public/js/views/repository-remotes-section.test.mjs` (new) — location text ("{project} / {workspace}", "Main folder"), credential-stripped URLs, "Matches"/"Differs" text, summary line; skipped stores shown as text; "Update clones" `aria-disabled` with note when all match, otherwise one `repoint` request with "Updating clones…" pending text, results rendered through the clone results table, summary announced in the section's status region and match states refreshed; "Test connection" pending state, status-region result and copy button; `refresh()` keeps focus on the section's button; cleanup — AC-15, AC-19
- `gui/public/js/components/repository-modal.test.mjs` (existing + new) — in edit mode the "Existing clones keep their current remote…" note is absent initially, appears when the URL or the credential changes, disappears when both return to their originals, and the save payload carries no additional fields — AC-15
- `gui/public/js/views/docs-git-tokens.test.mjs` (new) — the SSH and switching section renders the workflow as an `<ol>`, each command in `<pre><code>` with a copy button, and contains no "re-point" wording — AC-18
- `gui/public/js/components/credential-switch-wizard.test.mjs` (same file, layout hooks) — the modal carries `modal--wide`; the review table sits in an element with `role="region"`, an accessible label and `tabindex="0"`; URL cells carry the monospace URL class — AC-20
- `gui/public/css/styles.css` review (code-review pipeline, no jsdom layout) — `.modal--wide` min-width reset in the 768px block, URL monospace/wrap class, scroll region, bounded clone list, `tabular-nums` cells, spinner rule in the `prefers-reduced-motion` block — AC-19, AC-20
- Code review checklist in the code-review pipeline — extension-point JSDoc and Deferred Items row present — AC-17
- Documentation review in the documentation pipeline against Documentation Updates — AC-18

## Documentation Updates
- `docs/agents/project-manifest/api-surface.md` — new modules and exports (`remote-url.ts`, `git-ssh.ts` with `SSH_BATCH_MODE_COMMAND`, `resolveSshBatchEnv`, `resolveRepoSshBatchEnv`, `credential-kinds.ts`, `remote-access.ts`, `remote-repoint.ts`, `credential-switch.ts`, `cli/remotes.ts`, `probeRemote`, `classifyRemoteProbeFailure`, `RepositoryManager.updateRemote`, `CredentialSwitchResult`, `RepointResult`); changed behaviour of `fetchRemote()` (non-interactive SSH env, signature unchanged); changed signatures (`GitCredentialEntry` union, `RunGitOptions`, `CloneOptions`, `fetchBranch`, `pushHead`, `resolveCredential`, `resolveRemoteAccess`, `createManagedClone`).
- `docs/agents/project-manifest/rest-api.md` — credential payloads and responses with `kind`; the new repository endpoints (`switch-credential` returning per-clone results); transport-aware coherence, auto-clear and credential-options.
- `docs/agents/project-manifest/constraints.md` — credential kinds and their validation; transport-aware host coherence (replacing "SSH URLs skip the check"); the `BatchMode` rule (owned by `src/git/git-ssh.ts`, applied on every remote-reaching git call including polling fetches, never over a user-set `GIT_SSH_COMMAND` or effective `core.sshCommand`); "token-at-rest" amended (switching to SSH removes the token, switching tokens rewrites it); re-point touches only `remote.origin.url` and addresses targets by ID; the new `Source: 'remote-migration'` error-log source next to `credential-audit` (`Severity: 'audit'` per updated clone, `'error'` per failed clone, credential-stripped URLs); the `setupConfigurableFakeGit()` test pattern for env-capture tests; extension-point contract for SSH key paths; GUI accessibility rules for multi-request flows (status conveyed by text, one `role="status"` and one `role="alert"` region per flow, no `aria-live` on table rows).
- `docs/agents/project-manifest/data-flows.md` — credential switch flow (preview → one switch call per repository that re-points its clones and returns per-clone results, with the `credential-audit` entry for the registry change and `remote-migration` entries per clone), access resolution per kind, the non-interactive SSH env on polling fetches, `config.json` credential schema change.
- `docs/agents/project-manifest/gui-frontend.md` — Settings credential types and columns, the two-stage Change credential wizard and the clone results table (with the live-region and focus contract), the `modal-shell.js` trap's re-query behaviour, the new `copy-button.js` component, Repositories multi-select and bulk action, repository detail Credential section change and "Clones & remotes", the edit-modal clone note, docs page section, and the GUI terminology rule ("Change credential", "Update clones").
- `docs/agents/project-manifest/tech-stack.md` — SSH remotes rely on the user's OpenSSH client and agent.
- `src/config/README.md` — `gitCredentials` schema with both kinds and an example `ssh` entry (`config.dist.json` keeps `gitCredentials: []`).
- `src/git/README.md`, `src/orchestration/README.md` — new modules and primitives.
- `docs/cli-reference.md` — the `remotes` command group.
- `gui/public/js/views/docs-git-tokens.js` — SSH and switching section (step 12).
- `README.md` — Features: SSH credentials and switching repositories between credentials, hosts and transports with automatic clone updates.
- `CHANGELOG.md` — entries under the existing bare "Unreleased" heading, including the `BatchMode` behaviour change and the repository detail Credential section change.
- `.context/` — re-run `ctx generate`.

## Deferred Items

| # | Deferred Item | Origin | Reason Deferred | Notes |
|---|---------------|--------|-----------------|-------|
| 1 | Per-credential SSH key file: an optional **private** key path and host-key policy on the `ssh` credential kind, used as `ssh -i '<key>' -o IdentitiesOnly=yes` | Planning discussion 2026-12-16 | The user uses one key for all hosts, which `~/.ssh` handles. One key per host is covered by `~/.ssh/config`. | Reconsider when several keys must be used for the **same** host (two accounts, deploy keys), where `~/.ssh/config` needs host aliases that leak into URLs and shared stores. Required work: `keyPath?` and `hostKeyPolicy?` on `SshCredentialEntry` via the `ssh` descriptor's `parseFields()`; a shell-safe key-path allowlist plus quoting (git runs `GIT_SSH_COMMAND` via `sh -c`); `resolveRemoteAccess()` contributing the key to `env`; a `persistentConfig` field on `GitRemoteAccess` applied by `applyRemoteAccess()` as `core.sshCommand` so manual git in clones uses the key; Settings fields. The kind, resolver and apply primitive seams exist after this plan. |
| 2 | GUI "replace path prefix" helper in the Change credential wizard (single-host selections, server-side re-preview, manual edits kept across re-previews) | Design review 2026-12-16, Decision 6 | It is not yet known whether GitLab group paths differ from the GitHub organisation. Per-row URL editing covers a few differences, and the CLI's `--path-from`/`--path-to` covers bulk rewrites. | Reconsider if the migration shows paths differ across many repositories and users prefer the GUI. `proposeUrlForCredential()` and `planCredentialSwitch()` already accept `pathRewrite`; the work is a `pathRewrite` field on the preview endpoint and the wizard control. |
| 3 | Per-row connection Test in the wizard's review table | Design review 2026-12-16, Decision 6 | All rows share the chosen credential, so the single Test of the first ready row catches host-key, agent and user problems; per-repository testing lives in "Clones & remotes". | Reconsider if per-repository access rights commonly differ on the target host. |

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| **The Paralizer server does not see the ssh-agent** (e.g. started as a Windows service) | The connection test in the wizard reports `permission-denied` with a hint naming the agent environment, and the docs page explains it. Keys without a passphrase work regardless. |
| **Unknown GitLab host key makes every SSH operation fail** | `BatchMode` fails fast with `host-key-unknown` and the hint `ssh -T git@<host>`. The wizard's connection test surfaces it before apply. Human Action 1. |
| **Partial switch** (registry switched but some clones failed) | Each `switch-credential` call returns every clone's result; the wizard offers Retry per failed repository and per failed clone, audit entries record each update, and "Clones & remotes" with "Update clones" makes leftovers visible and re-runnable. Re-point is idempotent. |
| **The browser reloads mid-apply** | Each per-repository call is short and switches the registry before re-pointing that repository's clones on the server, so a reload leaves every repository either untouched or fully processed (or, at worst, with clones that "Clones & remotes" reports as "Differs"). The shell stays busy during the loop (Escape and backdrop ignored) and Close is `aria-disabled` with an explanation; no reload guard is added. |
| **Focus lost after the wizard closes** (focus drops to `body` when the trigger was re-rendered) | `modal-shell.js` restores focus only to an element still in the document, so every entry point refreshes in place without replacing its trigger. Tests assert the focused element after close (AC-19). |
| **The edit-modal note is missed and clones stay on the old remote after a hand-edited URL** | "Clones & remotes" shows "Differs" and the summary count on the repository page; info-sync and workspace operations that resolve access report a credential/URL mismatch with a hint. The Change credential wizard, which does update clones, is the primary path. |
| **The extra `git config` call per polling fetch adds load** | It is a local config read (milliseconds) against a network fetch of seconds; polling is already staggered (`src/server/pollingManager.ts`). |
| **Screen-reader noise or silence during long runs** (per-row live regions announcing every change, or nothing announced at all) | One status region and one alert region per flow, rows without `aria-live`, and per-repository summaries instead of per-clone chatter. Tested in the renderer and wizard tests. |
| **Stage swaps escape the focus trap** | The trap re-queries focusables on every Tab (`modal-shell.js` L127–L139); a new modal-shell test pins this after a content swap, and the wizard test checks Tab cycling per stage. |
| **Wide URL table unusable on narrow screens or at 200% zoom** (`.modal--wide` forces `min-width: 720px`) | The min-width is reset in the 768px block, URLs wrap with `overflow-wrap: anywhere`, and the table sits in its own scroll region. Verified in code review and in the manual browser pass (Human Action 5). |
| **A stale token is submitted when switching a credential's type** | The Settings payload is built from the selected type's fields only; the server also rejects a `token` on an ssh entry (AC-02). |
| **Store references diverge across machines** (`blocked-id-conflict` on materialize elsewhere) | Documented: run the switch on every machine before materializing. The folder store picks up the new URL on the next project write. |
| **Behaviour change for existing SSH repositories** (now run with `BatchMode=yes`, status polling included) | A prompt previously hung until timeout anyway. User-set `GIT_SSH_COMMAND` and `core.sshCommand` at local or global scope are respected. Noted in the CHANGELOG. |
| **Transport-aware coherence makes previously accepted combinations fail** (e.g. a token credential assigned to an SSH repository) | Such a credential had no effect before either, because SSH ignored it. Resolution now reports the mismatch with a hint to use Change credential, and the URL-edit auto-clear removes it going forward. |
| **Concurrent re-point and info-sync operations on the main folder** | The main-folder update runs inside `RepositoryInfoSyncOrchestrator.runLocked()`. |

## Recommended Workflow
- **Workflow:** ledger
- **Rationale:** The work cuts across config, git, orchestration, REST, GUI and CLI. It changes the credential model and rewrites remotes in every clone, which warrants formal QA, security audit and review, and it spans about 12 work packages (the design-review simplifications lighten steps 9 and 10).
