
# Research Brief — File Templates MS03: Custom File Variables

Researched 2026-12-17 on branch `feature/custom-files-copy-move`, after MS01 (`file-templates`) was implemented. The milestone was split during finalization: user-defined variables moved to the new MS04 (`file-templates-ms04-custom-variables`, stub). This brief covers MS03 only.

## Scope Sketch

- Variable command engine — `src/models/variables/` (new) — new code (pure parser, renderer, name rules, built-in registry)
- Custom-file model and line endings — `src/models/file-definition.ts`, `src/models/project/custom-file.ts`, `src/models/template/file-template.ts` — modification
- Store formats and fingerprints — `src/models/store/store-project-file.ts`, `store-template-file.ts`, `default-project-store.ts`, `folder-project-store.ts` — modification (optional `LineEnding` field; shared parse helpers)
- Save paths — `src/models/project/project.manager.ts`, `src/models/template/template.manager.ts` — modification (variable-usage validation, line-ending preset)
- Write path — `src/orchestration/custom-files.ts`, `src/orchestration/workspace-artifacts.ts`, `src/cli/regenerate.ts` — modification (render per workspace, report failures)
- Own-write protocol — `src/models/store/store-registry.ts`, `ProjectManager.withSnapshot` — modification (synthesis item 3)
- Template use core — `src/server/template-copy.ts` → orchestration, `src/cli/templates.ts` — refactor (synthesis item 4)
- REST — `src/server/routes/projects.ts`, `workspaces.ts`, `templates.ts`, `src/server/custom-file-body.ts`, `src/server/requestUtils.ts`, new `routes/variables.ts` — modification + new
- CLI — `src/cli/custom-files.ts`, `src/cli/templates.ts`, new `src/cli/variables.ts`, `src/index.ts` — modification + new
- GUI — `gui/public/js/components/file-definition-editor.js`, `custom-file-from-template-dialog.js`, `views/project-custom-files.js`, `views/templates.js`, `gui/public/js/api.js` — modification
- Documentation — `docs/agents/project-manifest/*`, `docs/cli-reference.md`, `CHANGELOG.md` — modification

## Area: Write path

### Verified References
- `src/orchestration/custom-files.ts` (L99–L159): `writeCustomFiles(projectsFolder, projectId, workspaceId, files, repositoryIds): CustomFilesResult` — guard chain via `guardedFileTarget` (`src/utils/path-guard.ts`), skips reserved root names, create-only inside repository folders (`.paralizer-managed-files.json`), writes `applyLineEndingPolicy(file.FileName, file.Content)` (L143), `chmod` from `isExecutableFile(file.FileName, file.Content)` (L145). `CustomFilesResult = { written: string[]; skipped: string[] }` (L63–L66).
- `src/orchestration/custom-files.ts` (L172–L210): `removeCustomFileCopy(...)` — path-only, unaffected by content.
- `src/orchestration/workspace-artifacts.ts` (L275–L337): `WorkspaceArtifactsOrchestrator.regenerateWorkspace(projectId, workspaceId, overrides?)` returns `void`; calls `writeCustomFiles(this.config.projectsFolder, projectId, workspaceId, [...project.CustomFiles, ...workspaceMeta.CustomFiles], repositoryIds)` (L320–L327) and discards the result. The orchestrator has an optional `errorLogManager` (constructor L90–L104) used by `safeSync` with `Severity: 'warning'`.
- `src/orchestration/workspace-artifacts.ts` (L215–L255): `buildIndexContext` already assembles `projectsFolder`, `projectId`, `workspaceId` for the index files — the same values the built-ins need.
- `regenerateWorkspace(` has 21 non-test call sites (grep), so a return value must stay ignorable.
- `src/cli/regenerate.ts`: `paralizer regenerate` uses `artifacts.regenerateWorkspace` per workspace.
- `src/error-log/error-log.types.ts` (L37): `Source: string` — free-form, no union to extend.

### Established Patterns
- One write choke-point for workspace artefacts — `WorkspaceArtifactsOrchestrator` (class doc, `workspace-artifacts.ts` L55–L88).
- Failures that must not break regeneration are logged to the error log, not thrown — `safeSync` (`workspace-artifacts.ts` L112–L130).

### Structural Observations
- `src/orchestration/workspace-artifacts.ts`: `writeCustomFiles`' result (`skipped`) is discarded; a failing file is invisible today.
- `src/orchestration/custom-files.ts`: line endings and executable bit are derived from stored content; rendering needs them derived from rendered content.

### Constraints
- Stored content is never rewritten; only the on-disk copy is rendered (stub scope).
- The workspace folder must exist; no `mkdir` of the root (`custom-files.ts` L109).

## Area: Custom-file model and line endings

### Verified References
- `src/models/file-definition.ts` (L16): `FILE_DEFINITION_MAX_CONTENT_BYTES = 256 * 1024`; (L102–L109) `validateFileContent`; (L112–L125) `isExecutableFile(fileName, content)` — shell extensions or `#!` start; (L132–L141) `applyLineEndingPolicy(fileName, content)` — `.bat`/`.cmd` CRLF, executable LF, otherwise as typed; (L62–L64) `joinRelativePath(directory, fileName)`.
- `src/models/file-definition.ts` header (L1–L13): shared with repository-level files (`src/models/repository/custom-file.ts`).
- `src/models/project/custom-file.ts` (L52–L79): `CustomFile { Id, Directory, FileName, Label, Description, Content, ListInAgents, DateModified }`; (L82–L89) `CustomFileInput`; (L111–L159) `validateCustomFileInput(input, others)`; re-exports `applyLineEndingPolicy`, `isExecutableFile` (L30–L34).
- `src/models/template/file-template.ts` (L20–L37): `FileTemplate` with the same fields; (L40) `type FileTemplateInput = CustomFileInput`; (L81–L83) `validateFileTemplateInput` reuses `validateCustomFileInput(input, [])`; (L92–L99) `classifyTemplateFile`.
- `src/models/store/store-project-file.ts` (L37, L562): the folder-store parser calls `validateCustomFileInput` on every stored custom file — anything added to that function also rejects stored data.

### Established Patterns
- Optional fields need no `SCHEMA_VERSION` bump; absent means the legacy behaviour (`project.types.ts` L69–L95, `constraints.md` Schema Version Policy).
- Scope-neutral rules live in `file-definition.ts`; scope-specific rules build on them.

### Structural Observations
- `applyLineEndingPolicy` is a fixed policy with no per-file input; the setting needs a second function that takes the setting and falls back to the policy when absent.

### Constraints
- Repository-level files are out of scope for variables and line-ending settings (D5; stub Out of Scope); `file-definition.ts` changes must leave `src/models/repository/custom-file.ts` behaviour unchanged.

## Area: Store formats and fingerprints

### Verified References
- `src/models/store/store-project-file.ts` (L155–L168): `customFileRecord` picks fields explicitly; (L180–L238) `serialiseProject`; (L479–L560) `parseCustomFiles` reads each field with `readString` and `hasOwnKey`; (L260–L310) private `isRecord`, `ProblemCollector`, `readString`, `checkNoMarker`; (L739–L746) `canonicalJson` drops keys whose value is `undefined`; (L752–L761) `fingerprintFile`; (L774–L810) `computeProjectFingerprint`.
- `src/models/store/store-template-file.ts` (330 lines): pure template format; re-implements smaller `ProblemCollector`, `readString`, `isRecord` (MS01 synthesis, WP-004); exports `serialiseTemplate`, `parseTemplate`, `parseTemplates`, `computeTemplateFingerprint`, `isValidTemplateId`.
- `src/models/store/folder-project-store.ts` (L21–L26): write funnel `write`, `remove`, `rename`, `writeMarker`, `writeTemplate`, `removeTemplate`; (L291–L308) `computeContentFingerprint()` — project lines then `@template:` lines only when templates exist.
- `src/models/store/default-project-store.ts` (L36–L42, L266–L305): `file-templates.json` `{ SchemaVersion, Templates }`, each record re-validated through `validateFileTemplateInput`.
- `src/tests/folder-project-store.templates.test.ts` (L16): `NO_TEMPLATES_FINGERPRINT` pinned constant — the MS01 oracle pattern.
- `src/tests/fixtures/`: `capture-golden.ts`, `folder-store-fixture.ts`, `default-store-baseline.ts` exist.

### Established Patterns
- Pure format module, I/O in the backend (`store-project-file.ts` / `folder-project-store.ts`).
- Fingerprint stability through `canonicalJson` skipping `undefined` and through conditional lines.

### Structural Observations
- `isRecord`, `readString`, `ProblemCollector` exist twice (project and template formats); MS04 adds a third format (store-level variables).
- `store-template-file.ts`: `FileName` validated after the stat probe (MS01 security note, Low).

### Constraints
- A store without the new field must keep its fingerprint byte for byte, or every connected store flags `contentChangedSinceReview` after the upgrade.

## Area: Save paths

### Verified References
- `src/models/project/project.manager.ts`: `addCustomFile` (L587), `updateCustomFile` (L612), `addWorkspaceCustomFile` (L713), `updateWorkspaceCustomFile` (L735), `transferCustomFile` (L807), `createCustomFileFromTemplate` (L865), `getStoreIdOf` (L224); `saveProject`/`withSnapshot` (L126–L145).
- `src/models/template/template.manager.ts`: `create` (L141), `update` (L157), `remove` (L175), `createFromCustomFile` (L192), `resolveForUse` (L217–L250); writes call `backend.writeTemplate` / `removeTemplate` directly with no snapshot refresh; private `joinPath` (L294) duplicates `joinRelativePath`.
- `src/models/project/directive.ts`: `DirectiveScope` union (`project` | `workspace`) with `ProjectManager.resolveDirectiveScope` (L913–L950) — precedent for scoped data (relevant to MS04).

### Constraints
- Variable-usage validation must not live in `validateCustomFileInput`, because the store parser calls it (stored data would be dropped).

## Area: Own-write protocol

### Verified References
- `src/models/project/project.manager.ts` (L136–L145): `withSnapshot(backend, action)` — `fingerprintOf` before, `refreshSnapshot(storeId, { fingerprintBefore })` after, folder stores only.
- `src/models/store/store-registry.ts` (L95–L104): `RefreshSnapshotOptions.fingerprintBefore`; (L469–L472) `fingerprintOf`; (L484–L502) `refreshSnapshot` advances the reviewed fingerprint only when it matched before the write.

### Structural Observations
- The protocol lives privately in `ProjectManager`; `TemplateManager` mutations skip it (MS01 synthesis, Deferred item 3), so a user's own template edit in a folder store flags `contentChangedSinceReview`.

## Area: Template use core (CLI/REST parity)

### Verified References
- `src/server/template-copy.ts` (L32–L67): `copyTemplateIntoOwner(templateManager, projectManager, owner, body)` — workspace 404 pre-check, `resolveForUse`, D3 gate (plain `Error`, mapped to 400), `createCustomFileFromTemplate`; used by `routes/projects.ts` (L469) and `routes/workspaces.ts` (L310).
- `src/cli/templates.ts` (L324–L390): `handleUse` re-implements the same sequence without the workspace pre-check; private `joinPath` (L422); `noticeLines` (L427).
- `src/cli/custom-files.ts`: `handleTransfer` (L336) duplicates `syncOwner` (L422); `report()` (L443–L445) prints "All workspaces are in sync." for workspace-scoped mutations too.
- `src/server/requestUtils.ts` (L73–L75): `sendError(res, status, message)` → `{ error }`; (L134–L138) `errorStatus(err, fallback)` maps `NotFoundError` 404, `ConflictError` 409.
- `src/errors.ts`: `NotFoundError`, `ConflictError`, `StoreUnavailableError`, `StoreReadOnlyError`, `StoreConflictError` — no error code field.

### Structural Observations
- The copy core sits in the server layer, so the CLI cannot share it and drifted.
- REST errors carry no machine-readable code; the GUI dialog matches `/acknowledg/i` in the message (MS01 synthesis, Deferred item 5).

## Area: REST

### Verified References
- `src/server/routes/templates.ts`: route table (L1–L12), local `fail()` with `errorStatus` (L46–L49); registered in `src/server/index.ts` (L239) as `registerTemplateRoutes(router, templateManager, projectManager)`.
- `src/server/index.ts` (L235): `registerWorkspaceRoutes(router, workspaceManager, workspaceOrchestrator, config.appConfig, projectManager, errorLogManager, workspaceArtifactsOrchestrator, undefined, undefined, templateManager)`.
- `src/server/custom-file-body.ts`: `readCustomFileBody` (L13–L46) reads camelCase fields; `CustomFileFromTemplateBody` (L183–L229) with `acknowledgeRisk`.
- `src/server/__tests__/routes/`: `projects.test.ts`, `workspaces.test.ts`, `templates.test.ts` exist; `__tests__/helpers/` follows the `**Consumers**`/`**Exports**` JSDoc convention (insight 406d0a37).

### Constraints
- First-match-wins router: static routes before `:id` wildcards of the same segment count (insight c95184f8).

## Area: CLI

### Verified References
- `src/index.ts` (L18, L65, L148–L152, L309): group registration and top-level help line per group.
- `src/cli/templates.ts`: `TemplatesCliDeps`, `runTemplatesCommand`, `--yes`, `--dry-run`, help text (L100–L126).
- `src/cli/custom-files.ts`: `runCustomFilesCommand`, `--workspace` on all subcommands, content via `file-command-helpers.ts`.
- `src/cli/terminal-safe-io.ts`: `terminalSafeWriters()`, required `stdoutIsTerminal` (insight 84a8f451).
- `src/tests/cli-custom-files.test.ts`, `cli-templates.test.ts`, `cli-help.test.ts`, `cli-regenerate.test.ts` exist.

## Area: GUI

### Verified References
- `gui/public/js/components/file-definition-editor.js` (L317–L420): `buildFileDefinitionEditor({ file, showExecutable, pathPrefixLabel, computeExecutableHint, formatPathPreview, newTitle, onSave, onDelete, onClose })`; content textarea with Tab handling; "List in AGENTS.md" switch; hard-coded "custom file" fallback wording (MS01 synthesis).
- `gui/public/js/views/project-custom-files.js`: `CustomFilesScope` (`projectScope`, L118), `openFromTemplateDialog` (L328), `openSaveAsTemplateDialog` (L364), client `EXECUTABLE_EXTENSIONS` (L37); static import cycle with `templates.js`.
- `gui/public/js/views/templates.js`: `DEFAULT_STORE_LABEL` (L34), `storeLabel` (L43), `normaliseTemplate` (L54), `renderTemplates` (L75).
- `gui/public/js/components/custom-file-from-template-dialog.js` (435 lines): matches `/acknowledg/i` to reveal the review checkbox.
- `gui/public/js/api.js` (L1468–L1480): `api.templates` namespace; `api.directives` test pattern in `api.directives.test.mjs`.
- Project tabs `project-detail.js` (L973–L978); workspace tabs `workspace-detail.js` (L118–L123).

### Constraints
- Store-sourced text rendered with `textContent` only (MS01 security note).
- GUI tests run with `npm run test:gui` (`*.test.mjs` beside the module).

## Area: Documentation

### Verified References
- `AGENTS.md` section 2: manifest maintenance table (folder structure, api-surface, rest-api, gui-frontend, constraints, data-flows).
- `docs/agents/project-manifest/constraints.md` (L147, L151, L155): custom-file write rule, CLI/REST parity rule, workspace-level files rule.
- `docs/cli-reference.md` (L12, L20): command group table.
- `CHANGELOG.md`: current heading `## v1.8.0 - **WIP; UNRELEASED**`.

## Strategic Context

- No strategic vision is recorded for `paralizer`. The latest project, `2026-12-17-file-templates` (MS01), completed 19/19 WPs; its synthesis recommends: keep one classifier and one gate definition, resolve once and copy a value, reuse the fingerprint oracle pattern, reuse the owner-agnostic dialog patterns.
- Insights used: e82f2caa (typed orchestrator errors translated by REST/CLI), 84a8f451 (CLI sink fail-closed; new groups wrap deps), c95184f8 (static routes before wildcards), 406d0a37 (test-helper JSDoc convention), cdcc6460 (build shared primitives before the second consumer), 7d13934f (validation ceiling: fail clearly on mechanically detectable defects), 6729bdbf (stale `dist/tests` files keep `npm test` red).

## Area: Template use core (additions)
- [added by: Plan Architect Reviewer; L1–L5 import verified by Planner 2026-12-17] `src/server/template-copy.ts` (L1–L5): imports `CustomFileFromTemplateBody` from `./custom-file-body.js` (server layer); the moved orchestration module must not keep that import. Gate throws plain `Error` at L52–L56.
- `src/server/custom-file-body.ts` (L177–L229): `CustomFileFromTemplateBody { templateStoreId, templateId, overrides: { directory?, fileName? }, acknowledgeRisk: boolean }`, produced by `readCustomFileFromTemplateBody(req, res)`, which sends its own 400s.
- `src/models/project/project.manager.ts` (L5) and `src/models/template/template.manager.ts` (L14) already import typed errors from `../../errors.js`, so model code throwing `VariableIssueError` follows an existing import direction.

## Area: GUI (review integration, 2026-12-17)

### Verified References
- `gui/public/js/components/file-definition-editor.js`: `newTitle` option defaults to `'New Custom File'` (L297, L323); path summary `aria-live="polite"` (L438); `formError` with `role="alert"` (L456–L460); delete fallback `'Failed to delete.'` (L496); `snapshot()` drives dirty tracking (L508); discard confirm `'Discard your unsaved changes to this custom file?'` (L524); save fallback `'Failed to save custom file.'` (L562).
- `gui/public/js/api.js` (L70–L72): thrown API errors are `Error(message)` with `err.status`; no `code` or `issues` today.
- `gui/public/js/components/custom-file-from-template-dialog.js` (L175–L305): `resolveSeq` request token, `ackRequired` and `conflict` flags; 409 handling at L256, L289, L362.
- `gui/public/js/views/project-custom-files.js` (L118–L141): `projectScope(projectId)` has only the ID; `templateContextLabel: \`Project "${projectId}"\`` (L138); `buildCustomFilesSection(projectId, rawFiles, onRefresh, scope = projectScope(projectId))` (L155).
- `gui/public/js/views/project-detail.js` (L887–L894, L1003–L1005): the project view already loads `api.projects.get(projectId)` and `api.workspaces.list(projectId)` in parallel and calls `buildCustomFilesSection(normProject.id, normProject.customFiles, refresh)` with the default scope.
- `gui/public/js/views/workspace-custom-files.js` (L42–L67): workspace scope, `templateContextLabel: \`Workspace "${wid}"\``.
- `gui/public/css/styles.css` (L2855–L2863): `.scroll-region { overflow-x: auto; }` plus a `:focus-visible` outline; no height bound.

### Constraints
- The editor always posts a full payload, so a select whose value is always sent would convert a legacy file's line endings on any GUI edit.
- [added by: Plan Architect Reviewer, unverified] `src/errors.ts`: `NotFoundError` (L6), `ConflictError` (L19), `StoreUnavailableError` (L30), `StoreReadOnlyError` (L41), `StoreConflictError` (L52) all extend `Error` directly or via `ConflictError`.

## Area: Store format helpers (audit additions)
- [added by: Plan Auditor, verified by Planner 2026-12-17] `hasOwnKey` is not a local helper of `store-project-file.ts` or `store-template-file.ts`; both import it from `src/utils/own-property.ts` (`store-project-file.ts` L34, `store-template-file.ts` L21). Local copies exist only for `isRecord` (project L260, template L146), `errorMessage` (L280 / L150), `readString` (L285 / L154) and `ProblemCollector` (project file only, L265). The two `readString` copies differ in shape: the project file's takes a `ProblemCollector`, the template file's `readString(raw, key, required): string | undefined | Error` returns an `Error`.
- [verified by Planner 2026-12-17] `src/server/custom-file-body.ts` L13–L46: `readCustomFileBody` requires `fileName`, `label`, `content` as strings, so it rejects a body without `label`; it checks shapes only ("content rules ... are enforced later by `ProjectManager`").
- [verified by Planner 2026-12-17] `src/models/project/custom-file.ts` L111–L160: `validateCustomFileInput(input, others)` validates label and description, then inline file-name checks (non-empty, no separators, `checkPathSegment`), directory checks (no leading `/` or drive letter, `normaliseDirectory`, `checkPathSegment` per segment), reserved root names, path collision against `others`, then `validateFileContent(content, CUSTOM_FILE_MAX_CONTENT_BYTES)`. Existing tests live in `src/tests/custom-files.test.ts`.
- [verified by Planner 2026-12-17] `src/models/file-definition.ts`: `checkPathSegment(segment, what)` (L39), `normaliseDirectory(raw)` (L54, does not validate), `validateFileContent(content, maxBytes)` (L102, size and NUL byte).
- [added by: Plan Auditor, unverified] `src/orchestration/workspace-artifacts.ts` L115–L130: `safeSync` shows the `errorLogManager?.append({ Severity, Source, Operation, Context, Message })` call shape (optional manager).
- [added by: Plan Auditor, unverified] `src/cli/regenerate.ts` L34: deps type is `Pick<WorkspaceArtifactsOrchestrator, 'regenerateWorkspace'>`.

## Area: Regenerate reporting (audit cycle 2 additions)
- [verified by Planner 2026-12-17] `src/cli/regenerate.ts` L33–L42: `RegenerateCliDeps` picks `artifacts: Pick<WorkspaceArtifactsOrchestrator, 'regenerateWorkspace'>` and a separate `storeRegenerator: Pick<StoreMaterializeOrchestrator, 'regenerateStore'>`; the CLI never calls `regenerateProject`. Project/workspace mode (L115–L125) calls `regenerateWorkspace` per target, prints `<pid>/<ws>: ok` or `failed: <message>`, and returns `EXIT_SYNC_FAILED` when any threw. `--store` mode (`regenerateStore`, L162–L178) prints `project.failed` entries the same way. Help text (L67–L68) documents exit code 2 for "a workspace failed".
- [verified by Planner 2026-12-17] `src/orchestration/store-materialize-orchestrator.ts` L157–L169: `StoreRegenerateProjectResult { projectId, refreshed: string[], failed: { workspaceId, error }[] }`, `StoreRegenerateResult { projects }`; L177 `MaterializeApplyResult.regenerate?: StoreRegenerateResult`. `regenerateStore` (L597–L640) calls `this.workspaceArtifacts.regenerateWorkspace(entry.Id, workspaceId)` per workspace, discards the return value, records throws in `failed` and logs them via `logRegenerateFailure` (`Severity: 'warning'`).
- [verified by Planner 2026-12-17] `src/server/routes/stores.ts` L335–L341: `POST /api/stores/:id/regenerate` answers `regenerateStore(id)` unchanged; `rest-api.md` L324 documents the route.
- [verified by Planner 2026-12-17] Existing tests: `src/tests/cli-regenerate.test.ts` (fake `regenerateStore` at L74), `src/tests/store-materialize-orchestrator.test.ts` (`regenerateStore` cases from L255).
