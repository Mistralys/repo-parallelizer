
# Research Brief

Request: "File templates" — custom files at project and workspace level are created from a template, as an independent COPY (MS01) or as a LINK that follows the template's whole definition and is read-only until detached (MS02). The user picks the store a template is saved in. Cross-store use is a decision to confirm. Repository-level files get no templates (owner decision, final). The owner also pulled three follow-ups of the previous plan into MS01: CLI workspace add/update/delete, route tests for the existing transfer routes, and narrow-viewport overflow of `.modal--wide` and the header nav.

## Scope Sketch

- Template model and policy — `src/models/template/` — new code
- Store persistence of templates — `src/models/store/` (`project-store-backend.ts`, `default-project-store.ts`, `folder-project-store.ts`, `store-project-file.ts`, new template file format) — modification + new code
- Template use as a custom-file source — `src/models/project/project.manager.ts` — modification
- Store trust surface (preview, fingerprint) — `src/orchestration/store-orchestrator.ts`, `src/models/store/store-trust.ts`, `src/cli/storage.ts`, GUI trust components — modification
- REST — `src/server/routes/` (`projects.ts`, `workspaces.ts`, `stores.ts`, new `templates.ts`), `src/server/custom-file-body.ts`, `src/server/router.ts` — new code + modification
- CLI — `src/cli/` (`custom-files.ts`, `file-command-helpers.ts`, `store-services.ts`, new `templates.ts`), `src/index.ts` — new code + integration
- GUI — `gui/public/js/` (`api.js`, `views/project-custom-files.js`, `views/workspace-custom-files.js`, `components/file-definition-editor.js`, `components/custom-file-transfer-dialog.js`, `components/store-trust-warning.js`, new view + dialog) — new code + modification
- CLI workspace-level add/update/delete — `src/cli/custom-files.ts` — modification
- Transfer route tests — `src/server/__tests__/routes/projects.test.ts`, `workspaces.test.ts` — new tests in existing files
- Narrow-viewport layout — `gui/public/css/styles.css`, `gui/public/index.html` — modification
- Manifest docs — `docs/agents/project-manifest/*` — modification

Split estimate: roughly 13 WPs for template storage + copy (project and workspace) and roughly 9 more for links; together past the 14-WP threshold, with a clean cut after the copy-only part (copies carry no provenance, so links are purely additive). Milestones: MS01 template storage and copy, MS02 links, MS03 custom file variables (added later, all custom files, not template-specific). The three follow-ups add roughly 3 WPs to MS01 (about 16 including them is accepted as one plan because each is small and independent). Repository-level templates are not wanted (owner decision) and are plain Out of Scope in both plans.

## Area: Custom file model and shared rules

### Verified References
- `src/models/project/custom-file.ts` (L1–L120): `CustomFile` = `Id, Directory, FileName, Label, Description, Content, ListInAgents, DateModified`. No origin/provenance field. `CustomFileInput` is the editable subset. `validateCustomFileInput(input, others)` rejects reserved root names, bad path segments, case-insensitive path collisions with `others`. It re-exports the generic rules from `file-definition.ts`.
- `src/models/file-definition.ts`: scope-neutral rules (`validateLabel`, `validateDescription`, `validateFileContent`, `isExecutableFile`, `applyLineEndingPolicy`, `joinRelativePath`, limits 256 KB content / 120 label / 1000 description).
- `src/models/project/project.types.ts` (L35, L74): `ProjectWorkspace.CustomFiles?` and `ProjectData.CustomFiles?`; `ProjectIndexEntry.StoreId?` marks the owning store.
- `src/models/project/project.manager.ts` (L48–L53): `CustomFileOwner` union (project | workspace) and `CustomFileTransferMode = 'copy' | 'move'`. (L595, L717): new files get `Id: randomUUID()`.
- `src/models/project/project.manager.ts` (L795–L860): `transferCustomFile(source, fileId, target, mode, overrides)`. Its tail repeats `target.kind === 'project' ? addCustomFile : addWorkspaceCustomFile` and the matching source lookup ternary. The doc comment states another source kind (a template) can feed the same target path.
- `src/models/store/store-project-file.ts` (L55–L80): constants `STORE_CUSTOM_FILES_DIR`, `STORE_WORKSPACE_FILES_DIR`, limits `STORE_MAX_CUSTOM_FILES` 500, `STORE_MAX_TOTAL_CONTENT_BYTES` 16 MB, `STORE_MAX_PROJECTS` 1000.

### Established Patterns
- Owner-agnostic operation plus owner union — `src/models/project/project.manager.ts` (`transferCustomFile`)
- Validation on every write entry, with the same rules for add, update, transfer — `src/models/project/custom-file.ts`
- Shared REST body reader — `src/server/custom-file-body.ts`

### Structural Observations
- `src/models/project/project.manager.ts`: the owner-dispatch ternaries (list by owner, add to owner, remove from owner) are inline in `transferCustomFile`. A template source needs "add to owner" a second time.
- `src/models/project/custom-file.ts`: `FileTemplate` would repeat the field set of `CustomFile`.

### Constraints
- Copies get a fresh `Id` and carry no provenance today (previous synthesis).
- Adding an optional field to a persisted model needs no `SCHEMA_VERSION` bump (`constraints.md`, Schema Version Policy).

## Area: Store persistence

### Verified References
- `src/models/store/project-store-backend.ts` (whole file): `ProjectStoreBackend` has `storeId`, `kind`, `list/has/read/write/readLocalState/writeLocalState/remove/rename/describe`. Project-only; no template methods.
- `src/models/store/default-project-store.ts` (L2, L29): built-in store, `{storageFolder}/projects-index.json` plus `projects/{id}.json`, legacy layout kept byte-identical.
- `src/models/store/folder-project-store.ts` (L1–L45, L333, L542–L614, L667): layout `.workspace/store.json`, `.workspace/projects/{id}/project.json`, `custom-files/{id}/{FileName}`, `workspace-files/{WS}/{id}/{FileName}`. Write funnel is `write/remove/rename/writeMarker`; every path passes `guardedStorePath` (symlink and containment refusal); atomic writes via `writeFileAtomic`; `assertWritable()` requires status `ready`; `computeContentFingerprint()` (L277) hashes per-project fingerprints.
- `src/models/store/store-project-file.ts` (L96–L143, L634, L774): pure parse/serialise through `StoreFileSource`; `computeProjectFingerprint`. Everything read is untrusted and re-validated; a project failing validation yields `StoreProblem`s and is excluded.
- `src/models/store/store-registry.ts` (L264, L281, L323, L348): `getBackend(storeId)`, `listAllProjects()`, `locate(projectId)`, `backendOf(projectId)`; no per-store template access.
- `src/models/store/store.types.ts` (L132–L146): `StoreMarker` has `Id` (kebab-case, not `default`), `Name`, `Description?`. There is no machine-independent store identity beyond that `Id`. A machine refuses two stores with the same ID (`StoreIdConflict`). The ID `default` names a different, machine-local store on every machine.
- `src/storage/json-storage.ts` (L33–L105): `readJsonFile`, `writeJsonFile`, `writeFileAtomic`, `writeJsonFileAtomic`, `ensureDirectory`.
- Project move: `ProjectManager.moveToStore` (documented in `data-flows.md` §11a): writes target, verifies, removes source.
- Store disconnect (`STORE_DISCONNECT_NOTICE`, `store-trust.ts`): removes only the registration; the store's projects disappear from this machine until reconnected.

### Established Patterns
- Pure store-format module separate from the I/O backend — `src/models/store/store-project-file.ts`
- Lazily created per-aggregate JSON document in the default storage — `repository-files/{repo-id}.json` (`data-flows.md` L212)
- Machine-local overlay never written into the store tree — `src/models/store/store-local-state.ts`

### Structural Observations
- `src/models/store/folder-project-store.ts`: the write-funnel rule in `constraints.md` names four methods; templates add more writers to the same funnel.
- `src/models/store/folder-project-store.ts` (`projectDirNames`, L415): enumerates only `.workspace/projects/`; a sibling `.workspace/templates/` does not collide.

### Constraints
- Store tree mutations only through the funnel (`constraints.md`, Folder Store Write Funnel).
- Store content is untrusted; limits and symlink refusal apply to anything new.
- `StoreProjectFile` limit constants live in `store-project-file.ts`.

## Area: Store trust surface

### Verified References
- `src/models/store/store-trust.ts` (L1–L69): `STORE_TRUST_WARNING`, `AUTO_EXECUTING_CONFIG_PATHS`, `isAutoExecutingConfigPath(relativePath)` (heuristic flag, never a rejection).
- `src/orchestration/store-orchestrator.ts` (L92–L106, L136, L347–L371, L822–L835): `StorePreviewCustomFile { workspace?, path, label, executable, autoExecuting }`, `StorePreviewProject`, `StorePreview`, `previewStore(path)`, `previewFile()`. The preview lists projects only; templates would be invisible to the trust decision.
- `src/orchestration/store-orchestrator.ts` (L780–L800): `acknowledgeStore` records the content fingerprint as reviewed; `StoreRegistry.fingerprintOf` drives `contentChangedSinceReview`.
- `src/cli/storage.ts` (L475): `formatPreview` prints `[EXECUTABLE]` / `[AUTO-RUN CONFIG]` suffixes.
- `constraints.md` (Storage CLI Output Sink): every CLI group that prints store-sourced text wraps writers with `terminalSafeWriters()` (`src/cli/terminal-safe-io.ts`); `show` content goes through `writeContent` (byte-exact when redirected, escaped on a terminal).

### Established Patterns
- Trust enforced from request content on the server, not the client (`POST /api/stores/connect`, `trustAcknowledged`; CLI `--trust`).
- Audit entries with `Source: 'store-audit'`.

### Structural Observations
- `src/orchestration/store-orchestrator.ts`: `previewFile()` is the only classifier of "executable / auto-executing"; template preview and the from-template risk gate should call the same helper instead of re-deriving the flags.

### Constraints
- Auto-executing detection is a heuristic aid, not a security boundary; the connect-time trust acknowledgement remains the gate.

## Area: REST layer

### Verified References
- `src/server/routes/projects.ts` (L510) and `src/server/routes/workspaces.ts` (L353): transfer routes calling `projectManager.transferCustomFile`, then removing source copies on a move, then regenerating target and source.
- `src/server/custom-file-body.ts` (L63): shared body reader for transfer.
- `src/server/routes/stores.ts`: `/api/stores` routes, thin adapters over `StoreOrchestrator`.
- `docs/agents/project-manifest/rest-api.md` (L294–L318, L332–L336, L373–L377): store, project custom-file, workspace custom-file route tables.

### Established Patterns
- Thin route adapters, validation in managers — `src/server/routes/stores.ts`
- Best-effort regeneration after a mutation, failure logged as `warning`, response unchanged — `rest-api.md` L336

### Constraints
- Server has no authentication and binds to `127.0.0.1`; the request guard applies to all endpoints (`rest-api.md` L7).

## Area: CLI

### Verified References
- `src/cli/custom-files.ts` (L1–L70, L314–L350): command group with injected deps (`CustomFilesCliDeps`), `CUSTOM_FILES_HELP`, copy/move handler using the same manager call and sync sequence as REST.
- `src/cli/file-command-helpers.ts` (L21–L201): `EXIT_*`, `UsageError`, `parseCommandArgs`, `requirePositionals`, `FILE_FIELD_OPTIONS`, `readContentSource`, `readFlagPair`, generic `resolveFileReference<T extends { Id: string }>`, `readStdin`.
- `src/cli/store-services.ts`: `createCoreServices()` / `createStoreServices()` shared graph; no group builds a manager itself.
- `src/index.ts` (L13, L88, L278): group dispatch and the top-level `printUsage()`; help listing `custom-files`.
- `src/tests/cli-custom-files.test.ts`, `src/tests/cli-help.test.ts`, `src/tests/cli-storage.test.ts`: CLI test patterns.

### Established Patterns
- CLI/REST parity with identical mutation sequences — `constraints.md` (Custom Files)
- Generated workspace `AGENTS.md` only points at `paralizer help`; command docs live in `CUSTOM_FILES_HELP` / `printUsage()`.

### Constraints
- Workspace-level custom files are CLI-addressable only through `--workspace` on `list/show/copy/move`.
- Do not construct managers or registries in a CLI group (`constraints.md`).

## Area: GUI

### Verified References
- `gui/public/js/views/project-custom-files.js` (L75–L135): `EXECUTABLE_EXTENSIONS` client heuristic, `CustomFilesScope` typedef (intro, caption, deleteEffect, pathPrefixLabel, create, update, remove, targetLabel, loadTargets, transfer), `projectScope(projectId)`.
- `gui/public/js/views/workspace-custom-files.js` (L12): workspace section reusing the shared builder through its own scope.
- `gui/public/js/components/file-definition-editor.js`: shared editor and file table; rows carry Edit, Delete and (opt-in `onTransfer`) Copy / Move.
- `gui/public/js/components/custom-file-transfer-dialog.js`: shared transfer dialog on `modal-shell.js`.
- `gui/public/js/components/store-trust-warning.js`, `store-connect-dialog.js`: store trust UI.
- `gui/public/js/api.js` (L1363): `api.stores` namespace; project custom-file calls live under `api.projects.customFiles`.
- `gui/public/js/components/form-helpers.js`, `confirm-dialog.js`, `toast.js`, `tabs.js`.

### Established Patterns
- Shared builder plus a scope object instead of duplicating project/workspace views — `gui/public/js/views/project-custom-files.js`
- GUI component tests as `*.test.mjs` beside the component, run by `npm run test:gui`.

### Structural Observations
- `gui/public/js/components/file-definition-editor.js`: rows now have three actions; the previous synthesis recommends folding secondary actions into a menu before a fourth is added.
- `gui/public/js/views/project-custom-files.js`: `EXECUTABLE_EXTENSIONS` duplicates the server's `isExecutableFile` heuristic on the client.

### Constraints
- Vanilla JS SPA, no build step, hash-based routing; new views follow the router injection and cleanup contract in `gui-frontend.md`.

## Area: Manifest documents

### Verified References
- `AGENTS.md` section 2 (maintenance rules): `api-surface.md` (exported types/functions), `rest-api.md` (endpoints), `gui-frontend.md` (routes/views/components), `constraints.md` (conventions), `data-flows.md` (flows, storage layout, startup), `tech-stack.md` (dependencies, tooling); new files: re-run `ctx generate`.
- `docs/agents/project-manifest/data-flows.md` (L182–L184, L212–L214, L220–L263): storage tree, repository-files precedent, folder store layout and write order, trust flow, regenerate flow.
- `docs/agents/project-manifest/constraints.md`: "Folder Store Write Funnel", "Store Connect Flow and Path Input", "Storage CLI Output Sink", "Custom Files" sections.
- Working tree already holds uncommitted changes to the four manifest documents from the previous plan; this plan appends to them.

### Constraints
- `docs/agents/implementation-history/` is archive only; the previous plan `2026-12-03-custom-files-move-copy` is still under `docs/agents/plans/` and is not edited.

## Area: CLI workspace-level add/update/delete (owner-promoted follow-up)

### Verified References
- `src/cli/custom-files.ts` (L46–L55, L153–L164, L238–L312, L375–L408): `CustomFilesCliDeps` picks `listWorkspaceCustomFiles` and `transferCustomFile` only; `handleAdd`, `handleUpdate`, `handleDelete` are project-only; `listFiles(deps, projectId, workspaceId)` already switches owner; copy/move already call `regenerateWorkspace` and `removeWorkspaceCustomFileCopy` (L359–L361).
- `src/models/project/project.manager.ts` (L712, L734, L768): `addWorkspaceCustomFile`, `updateWorkspaceCustomFile`, `removeWorkspaceCustomFile` exist.
- `src/server/routes/workspaces.ts` (L260–L330): the REST sequence to mirror — remove the old copy first when an update moved the path or on delete, then regenerate only that workspace, best-effort.
- `src/server/__tests__/routes/workspaces.test.ts` (L940–L1000): fixture `buildCustomFileSut`, `sendWs`, `WS_FILE_BODY` and assertions on the regeneration call order.

### Structural Observations
- `src/cli/custom-files.ts`: the three mutating handlers hard-code the project owner while `listFiles` and the transfer handler are owner-aware.

## Area: Transfer route tests (owner-promoted follow-up)

### Verified References
- `src/server/routes/projects.ts` (L493–L523): `POST /api/projects/:id/custom-files/:fileId/transfer`; `src/server/routes/workspaces.ts` (L349–L360): the workspace counterpart. `src/server/__tests__/routes/projects.test.ts` has a custom-files list test (L1142) and no transfer test; `workspaces.test.ts` has no transfer test.

## Area: Narrow-viewport layout (owner-promoted follow-up)

### Verified References
- `gui/public/css/styles.css` (L198–L201): `.nav-links { display: flex; gap: 8px; }`, no wrap, no overflow rule; `.nav-link` padding `6px 14px` (L209–L217).
- `gui/public/css/styles.css` (L906–L925): `.modal--form` has a narrow rule at `@media (max-width: 640px)`; (L2683–L2688): `.modal--wide { max-width: 960px; min-width: 720px; max-height: 90vh; overflow-y: auto; }` with no narrow rule, so it cannot fit a 375 px viewport.
- `gui/public/index.html` (L15–L20): the nav links are static anchors (Dashboard, Repositories, Notes, Error Log, Settings); the Templates link is added here.

### Constraints
- Vanilla CSS, no build step; GUI tests are `.mjs` component tests, so layout is verified by a stylesheet-text test plus a manual 375 px check.

## Link semantics recorded for MS02 (owner decision, no MS01 code)

- A link follows path, file name, label, description, the listed-in-AGENTS flag and content; the instance is read-only until detached, and detaching yields an independent copy. The `FileTemplate` field set already equals the `CustomFile` definition, so no template-model change is implied.
- Consequences identified for the owner to confirm (plan decisions D6–D9): a template path change moves instances and can collide; one link per template per project; no overrides on links; read-only appearance and detach in list/show/CLI/REST/GUI. D10 (project move between stores) is decided: always a confirmation dialog; with links it offers detach into copies, delete the linked files (listed exactly) or cancel, with explicit REST/CLI equivalents; MS02 work. D6–D9 are confirmed as recommended.

## Variables recorded for MS03 (owner decision, no MS01 code)

- Variables are a separate planned feature for all custom files, resolved per owner when files are written into workspace folders, so a linked instance keeps the template's placeholders and is rendered per workspace. They are not excluded and not copy-only.
- Write path (verified): `writeCustomFiles(projectsFolder, projectId, workspaceId, files, repositoryIds)` in `src/orchestration/custom-files.ts` (L99), called from `src/orchestration/workspace-artifacts.ts` (L320). Rendering would sit there; stored definitions stay unrendered.
- Project move today: `PUT /api/projects/:id/store` (`src/server/routes/projects.ts` L300) calls `StoreOrchestrator.moveProject` (`src/orchestration/store-orchestrator.ts` L815), CLI `paralizer storage move` (`src/cli/storage.ts` L338); both have no confirmation or link handling yet (MS02, D10).
