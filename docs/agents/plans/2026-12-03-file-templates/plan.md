
# Plan — Repo Parallelizer File Templates MS01: Template Storage and Copy

## Plan Audit Cycles
- Audits: none — Plan Auditor v1.15.0
- Architectural Reviews: none — Plan Architect Reviewer v2.7.0

## Milestones

| Milestone | Plan | Delivers |
|-----------|------|----------|
| MS01 | `file-templates` (this plan) | Template management in any store, and creating project-level and workspace-level custom files from a template as an independent copy; GUI, REST and CLI; plus workspace-level CLI add/update/delete, transfer route tests and the narrow-viewport fix |
| MS02 | `file-templates-ms02-template-links` | Linked instances: a read-only custom file that follows its template's whole definition (path, name, label, description, AGENTS flag, content), with propagation, detach, and the effects of store moves (with a confirmation dialog and explicit REST/CLI choices), disconnects and git sharing |
| MS03 | `file-templates-ms03-custom-file-variables` | Declarative variable commands (`{showvar: $WORKSPACE_ID}` style) rendered into every custom file, project-level and workspace-level, template-derived or not, when files are written into workspace folders; built-in variables and, leaning yes, user-defined ones managed beside templates |

The milestone numbers are identifiers, not a mandated run order: the owner's run order is MS01, MS03, MS02 (D12); MS03 does not depend on MS02. The folder of this plan carries no `-ms01-` infix because the requested output path was `2026-12-03-file-templates/`. Its plan name is therefore `file-templates`; renaming the folder to `…-file-templates-ms01-template-copy` is safe and changes nothing in the siblings except this table's name cell.

## Summary

Paralizer gets a "file templates" feature. A template is a reusable file definition (default path, label, description, content, listed-in-AGENTS flag) saved in a project store the user chooses: the built-in default store or a connected folder store. MS01 delivers template management (create, edit, delete, "save as template" from an existing custom file) and creating a custom file from a template as an independent COPY, at project level and workspace level, through GUI, REST and CLI with parity. Templates become one more source kind next to the owner-to-owner transfer that was just shipped (`ProjectManager.transferCustomFile`, see `docs/agents/plans/2026-12-03-custom-files-move-copy/synthesis.md`). Links are a separate milestone (MS02). Repository-level files get no templates at all (decision D5). The milestone also closes three follow-ups of the previous plan that the product owner pulled into scope: workspace-level add/update/delete in the CLI, mock-based route tests for the existing transfer routes, and the narrow-viewport overflow of `.modal--wide` and the header nav (which gains the Templates link here). The link semantics D6–D10 are decided (see Decisions), and template variables are a separate planned feature, MS03, that applies to all custom files and not only to templates.

## Decisions

All decisions are made. Each answer is concentrated in one place in the code, so a later reversal is a local change, not a redesign.

| # | Decision | Answer | Where it lives |
|---|----------|----------------|----------------|
| D1 | May a template from store A be used in a project that lives in store B? | **Decided by the owner (as recommended): split by mode.** COPY: yes, from any available store into a project in any store. LINK (MS02): no, a link resolves only inside the project's own store. | `assertTemplateUsable()` in `src/models/template/template-policy.ts` (new) |
| D2 | Can a template change its store after creation? | **Decided by the owner (as recommended): no.** The store is chosen at creation. Moving a template is "save as template in the other store, then delete". | `TemplateManager` offers no move |
| D3 | How strict is the risk gate when a copy is made from a folder-store template that is executable or sits on an auto-running config path? | **Decided by the owner (as recommended).** The server requires an explicit `acknowledgeRisk: true` (CLI: `--yes`) for such a template from a folder store; the default store needs none. | `TemplateRisk` check in `TemplateManager`/routes (step 8) |
| D4 | What does a link follow (MS02)? | **Decided by the owner:** everything — path, file name, label, description, the listed-in-AGENTS flag and content. A linked instance is effectively a symlink of the template's whole definition and is read-only until detached; detaching turns it into an independent copy. To get different values the user makes a copy instead. Purpose: less maintenance by centralizing files. | MS02; not built here, recorded so MS01's model does not preclude it (a template already holds the complete definition) |
| D5 | Do repository-level files get templates? | **Decided by the owner:** no, final. Repository-level files are narrow-use (gitignored local-clone supporting files such as temporary docs and shell scripts) and need no templates. | Nothing; plain Out of Scope |
| D6 | A template path change moves every linked instance (D4). What if the new path collides with an existing file in an owner? | **Decided by the owner (confirmed as recommended).** The template update is validated against every linked owner first and refused as a whole with 409 naming each colliding owner and file; nothing is written. No partial application, no silent rename. | MS02 template update path |
| D7 | May one template be linked more than once? | **Decided by the owner (confirmed as recommended).** At most one link of a template per project, counting the project level and all its workspaces. A second link, at the same or the other level, is refused. Two links of one template would always collide on path (D4), and the refusal states that. | MS02 link creation |
| D8 | May link creation accept overrides (path, name, label, description, flag)? | **Decided by the owner (confirmed as recommended).** No. A link request carrying any override is rejected with 400 and a hint to use copy. Overrides remain a copy-only feature (MS01 keeps them for copies). | MS02 REST body reader and CLI flags |
| D9 | How does a linked instance appear and behave? | **Decided by the owner (confirmed as recommended).** Read-only everywhere with a visible "linked to {template}" marker: list, show, `--json`, REST list/get (fields `Linked`, `LinkState: ok or dangling`, template reference), GUI table (badge, Edit disabled, row actions Detach, Copy, Delete). Update of a linked instance is refused (409, hint: detach or copy). Delete removes the link only. Copy of a linked instance yields an independent copy of the resolved values; move of a linked instance is refused until detached. The instance stores a snapshot of the full definition (refreshed on propagation) so a dangling link and a store read without the template stay usable. Detach: CLI `custom-files detach`, REST action, GUI row action. | MS02 |
| D10 | Does moving a project to another store detach links silently with a report, or ask for confirmation first? | **Decided by the owner.** Moving a project always shows a confirmation dialog with a summary of the consequences. With no links it is a plain confirmation. With links the dialog lists the affected links and offers three choices: detach them into independent copies, delete the linked files (destructive; the dialog lists exactly which files), or cancel. REST and CLI offer the same choices as explicit parameters so agents choose deliberately and never meet a prompt. | MS02: GUI move dialog, `PUT /api/projects/:id/store` (extended, today `StoreOrchestrator.moveProject`), `paralizer storage move` (`src/cli/storage.ts`). Not built here, no MS01 code |
| D11 | Are template variables part of templates only? | **Decided by the owner: no, a separate planned feature (MS03) for ALL custom files** (project and workspace level, template-derived or not). Variables resolve per owner (for example per workspace) when the file is written into a workspace folder; the stored definition keeps the placeholders, so a linked instance keeps the template's placeholders and is rendered per workspace. Preferred syntax: declarative commands such as `{showvar: $WORKSPACE_ID}`, borrowing the command/parameter style of Mailcode (https://github.com/Mistralys/mailcode) without rebuilding it. Built-ins expected; user-defined variables managed beside templates are leaned towards yes. The open details live in the MS03 stub. | MS03; the write path `writeCustomFiles` in `src/orchestration/custom-files.ts`, driven by `src/orchestration/workspace-artifacts.ts`. MS01 copies keep content verbatim, which already keeps placeholders intact |
| D12 | Run order of MS02 (links) and MS03 (variables)? | **Decided by the owner: MS01, then MS03 (variables), then MS02 (links).** The numbers stay as identifiers. MS03's store-level variable layer lives in the store next to the templates, so MS03 depends on MS01's template-store layer; MS02 no longer needs to precede it, and MS02 is finalized after MS03 so linked instances render through the variables write path. | Milestone order only; no MS01 code |

### D1 evaluated: "a template from store A must not be used in store B"

The instinct is right for links and wrong for copies.

**Why NO is right for links.**
- A link is a persisted reference. Store registration IDs are the only identity (`StoreMarker.Id` in `src/models/store/store.types.ts`); a machine rejects two stores with the same ID (`StoreIdConflict`), and the ID `default` names a different store on every machine. A reference such as "store `team`, template `x`" written into a project of store B cannot be resolved by a colleague who has not connected `team`.
- Store disconnect (`STORE_DISCONNECT_NOTICE`) removes the registration while the projects of that store vanish with it. If links stay inside one store, template and linked files disappear and return together, so no link ever dangles because of a disconnect.
- Git sharing: a store folder is what travels. Templates stored beside the projects that link them travel with them. A cross-store link would share one half of a reference.
- Project move (`ProjectManager.moveToStore`): with same-store links only, a move to another store is the one event that breaks links, and it is detected at a single place (MS02 confirms with the user first and then detaches the affected links or deletes the linked files, per D10).
- A default-store template can never be linked from a folder-store project, because the default store is machine-local.

**Why NO is wrong for copies.**
- A copy is a snapshot. It stores its content in the project and holds no reference, so disconnect, git sharing and moves cannot break it.
- The main use of copy is promotion: build a file in a personal default-store template, then use it in team-store projects. A blanket NO forces the same template to be duplicated into every store and kept in sync by hand, which is the problem links exist to solve.
- Blocking gives no protection: a user can copy the content by hand. What protects the user is visibility and the trust model, so the plan adds both (preview lists templates, fingerprint covers templates, risk gate, notice in the dialog).

**Consequences of the recommendation, by event**

| Event | Copy (MS01) | Link (MS02, same-store only) |
|-------|-------------|------------------------------|
| Template store disconnected | Copies unaffected; the template is unavailable for new copies until reconnected | Template and linked files vanish together; return together |
| Store shared via git | Copy is ordinary project content; a reader of store B never needs store A | Link and template travel in the same store |
| Project moved between stores | Unaffected | Confirmation dialog first (D10); affected links are then detached into copies or their files deleted, as the user chose |
| Template edited or deleted | Unaffected | Edit propagates; delete refused while linked, or detach-all |
| Content of an untrusted store | Copied content enters store B's tree; other users of B inherit it. The copy is flagged in the dialog and passes the risk gate (D3); B's reviewed-content fingerprint flags the new content for B's other users | Same, plus later changes arrive via template edits, covered by the template-inclusive fingerprint |

If the owner prefers NO for copies as well, set the policy's copy rule to same-store; nothing else changes.

### D4 in detail: what the link semantics mean for MS01

- **MS01 is unaffected.** The copy path (D1, cross-store copies allowed) neither stores nor reads provenance. The template already holds the complete definition (path, name, label, description, flag, content), which is exactly what a link follows, so MS02 adds an optional field on `CustomFile` and no change to the template model.
- **Path follows the template (D6).** A template path change moves the instance's on-disk copy in every workspace and may collide with an existing file there; D6 makes the update all-or-nothing.
- **One link per template per project (D7)** and **no overrides on links (D8)** keep the instance fully determined by the template.
- **Appearance and behaviour (D9)** are specified so MS01's list shape, row-action menu (step 11) and REST `mode` field do not need rework: the menu is where Detach joins later.
- **Variables (D11)** are a separate planned feature, MS03, not part of this plan. They resolve per owner at write time, so a linked instance keeps the template's placeholders and is rendered per workspace; nothing in MS01 or MS02 blocks them. MS01 copies keep template content verbatim, placeholders included.

## Architectural Context

- **Layers:** Storage → Models → Error Log → Git → Orchestration → Server → CLI (`AGENTS.md` section 5). Model code must not import orchestration or server code.
- **Custom files:** `CustomFile` (`src/models/project/custom-file.ts`) is validated by `validateCustomFileInput` and persisted inline in `ProjectData.CustomFiles` and `ProjectWorkspace.CustomFiles` (`src/models/project/project.types.ts`). The scope-neutral rules live in `src/models/file-definition.ts`.
- **Transfer:** `ProjectManager.transferCustomFile(source, fileId, target, mode, overrides)` with the `CustomFileOwner` union (`src/models/project/project.manager.ts` L48–L53, L795–L860) is owner-agnostic; REST in `src/server/routes/projects.ts` (L510) and `src/server/routes/workspaces.ts` (L353); CLI in `src/cli/custom-files.ts` (L314–L350); GUI in `gui/public/js/components/custom-file-transfer-dialog.js` through `CustomFilesScope` (`gui/public/js/views/project-custom-files.js` L83–L135).
- **Stores:** `ProjectStoreBackend` (`src/models/store/project-store-backend.ts`) is implemented by `DefaultProjectStore` (legacy `projects-index.json` layout, byte-identical) and `FolderProjectStore` (`.workspace/projects/{id}/…`, write funnel `write/remove/rename/writeMarker`, `guardedStorePath`, atomic writes, status `ready` required for writes). The pure format module is `src/models/store/store-project-file.ts`. `StoreRegistry` (`src/models/store/store-registry.ts`) resolves backends.
- **Trust:** a connect shows a preview of projects and flags executable and auto-executing custom files (`src/orchestration/store-orchestrator.ts` L92–L371, `src/models/store/store-trust.ts`); `contentChangedSinceReview` is driven by the store content fingerprint (`FolderProjectStore.computeContentFingerprint`, L277).
- **CLI services:** all groups take collaborators from `createCoreServices()` (`src/cli/store-services.ts`); groups printing store-sourced text wrap writers with `terminalSafeWriters()` (`src/cli/terminal-safe-io.ts`).

## Approach / Architecture

**Data model (new).** `src/models/template/file-template.ts` defines `FileTemplate` with the same field set as `CustomFile` (`Id`, `Directory`, `FileName`, `Label`, `Description`, `Content`, `ListInAgents`, `DateModified`), `FileTemplateInput`, and `validateFileTemplateInput()`, which reuses `validateCustomFileInput(input, [])`, so path-segment, reserved-name, label, description and content rules stay single-sourced. A template's path is a default suggestion; two templates may share one. `TemplateRef = { storeId, templateId }` addresses a template across stores.

**Persistence.** A sibling interface `TemplateStoreBackend` (new, `src/models/store/template-store-backend.ts`) declares `listTemplates()`, `readTemplate(id)`, `writeTemplate(template)`, `removeTemplate(id)`. `ProjectStoreBackend` extends it, so each store has exactly one backend object, one status, one write funnel and one fingerprint.
- Default store: lazily created `{storageFolder}/file-templates.json` (`{ SchemaVersion, Templates: FileTemplate[] }`, content inline), written with `writeJsonFileAtomic`. Never created by a read, so `project-store.default-baseline.test.ts` stays green.
- Folder store: `.workspace/templates/{template-id}/template.json` (definition without content) and `.workspace/templates/{template-id}/content/{FileName}` (raw bytes). The `content/` level keeps a file named `template.json` from colliding with the definition. Parsing and serialising live in a pure module `src/models/store/store-template-file.ts` (new) that mirrors `store-project-file.ts` (reads through `StoreFileSource`, everything untrusted and re-validated, problems reported as `StoreProblem`s, invalid templates excluded). Writes go through new funnel methods in `FolderProjectStore`, with `guardedStorePath`, atomic writes, orphan removal and `assertWritable()`.
- Limits (constants in `store-template-file.ts`): `STORE_MAX_TEMPLATES` 200 and the shared `STORE_MAX_TOTAL_CONTENT_BYTES` budget.
- Fingerprint: `computeContentFingerprint()` includes templates, and a store without templates keeps its current fingerprint byte for byte, so upgrading never flags every store as changed.

**Manager (new).** `TemplateManager` (`src/models/template/template.manager.ts`) is stateless like the other managers: `list()` merged over all available stores (entries carry `StoreId`, store name, and the executable and auto-executing flags), `get(ref)`, `create(storeId, input)`, `update(ref, input)`, `remove(ref)`, `createFromCustomFile(storeId, file)`. Unavailable stores are skipped in `list()` with the store named in the result, and throw `StoreUnavailableError` on direct access (existing behaviour of the registry).

**Template as a source.** `ProjectManager.createCustomFileFromTemplate(ref, target: CustomFileOwner, overrides)` builds a `CustomFileInput` from the template and calls the same private owner-dispatch helper that `transferCustomFile` now uses (step 1), so validation, collisions and limits are identical to add and transfer. A copy gets a fresh `Id` and no provenance, consistent with existing copies. `assertTemplateUsable({ templateStoreId, targetStoreId, mode })` (D1) runs first and returns whether the use is cross-store.

**Trust surface.** `StorePreview` gains a `templates` array (path, label, executable, autoExecuting) so a store's templates are visible before connect, in the GUI warning and in `paralizer storage connect|review`. The classification reuses one helper extracted from `previewFile()`. Creating a copy from a folder-store template that is flagged requires `acknowledgeRisk` (D3), enforced server-side like `trustAcknowledged` on connect.

**REST.**
- `GET /api/templates` — merged list, without content, with flags and store info.
- `GET|POST /api/stores/:storeId/templates`, `GET|PUT|DELETE /api/stores/:storeId/templates/:templateId`.
- `POST /api/stores/:storeId/templates/from-custom-file` — save-as-template; body names the owner (project, optional workspace) and the file.
- `POST /api/projects/:id/custom-files/from-template` and `POST /api/projects/:id/workspaces/:wid/custom-files/from-template` — body `{ templateStoreId, templateId, mode: 'copy', directory?, fileName?, acknowledgeRisk? }`; the body reader is shared with transfer in `src/server/custom-file-body.ts`. Response 201 with the created `CustomFile` plus a `notices` object (`executable`, `autoExecuting`, `crossStore`) computed from the final path.
- A new `mode` field exists from the start so MS02 adds `'link'` without a new route.

**CLI (parity).** New group `paralizer templates` in `src/cli/templates.ts`: `list`, `show`, `add`, `update`, `delete`, `save <project-id> <file> --store <id> [--workspace <ID>]`, `use <template> <project-id> [--store <id>] [--workspace <ID>] [--directory …] [--file-name …] [--yes]`. Template references resolve through the existing `resolveFileReference` (`src/cli/file-command-helpers.ts`, generic over `{ Id: string }`). The group wraps its writers with `terminalSafeWriters()`; `show` content goes through `writeContent`. `use` follows the REST mutation sequence (manager call, then regenerate target, best-effort), so workspace-level targets are addressable with `--workspace`. Separately, `paralizer custom-files add|update|delete` gain `--workspace <ID>` (step 14), the convention `list`, `show`, `copy` and `move` already use, so workspace-level custom files have full CLI parity with their REST routes (`src/server/routes/workspaces.ts` L273–L330).

**GUI.**
- New view `gui/public/js/views/templates.js` at route `#/templates` (nav link): list across stores with a Store column, create (store select, immutable afterwards), edit and delete, using the shared `file-definition-editor.js` fields.
- `CustomFilesScope` gains `loadTemplates` and `createFromTemplate` (bound to the owner); both custom-file sections show a **New from template** button that opens a new dialog `gui/public/js/components/custom-file-from-template-dialog.js` on `modal-shell.js`: template select grouped by store, editable path, notices (executable, auto-running path, "comes from store X"), and a required "I have reviewed this content" checkbox when D3 applies.
- Row actions: `file-definition-editor.js` folds the secondary actions (Copy / Move, Save as template) into one disclosure menu, as the previous synthesis recommended before a fourth action is added.
- `store-trust-warning.js` and `store-connect-dialog.js` render the preview's templates.

**Closing the previous plan's follow-ups (owner decisions).**
- *CLI workspace add/update/delete (step 14).* `runCustomFilesCommand` dispatch (`src/cli/custom-files.ts` L153–L164) already routes `add`, `update`, `delete`; each handler learns `--workspace`. With it, the handler calls `addWorkspaceCustomFile`, `updateWorkspaceCustomFile`, `removeWorkspaceCustomFile` (`src/models/project/project.manager.ts` L712, L734, L768), and syncs like the REST handlers: `regenerateWorkspace` only for that workspace, `removeWorkspaceCustomFileCopy` first when an update moved the path or on delete. `CustomFilesCliDeps` widens its `Pick` of `ProjectManager` accordingly. `CUSTOM_FILES_HELP` is updated.
- *Route tests for the transfer routes (step 15).* The routes at `src/server/routes/projects.ts` L498 and `src/server/routes/workspaces.ts` L349 get mock-based tests in the existing route test files, reusing the fixture of the workspace custom-file tests (`buildCustomFileSut`, `sendWs`, `WS_FILE_BODY` in `src/server/__tests__/routes/workspaces.test.ts` L940–L1000) and the project-route fixture in `projects.test.ts`.
- *Narrow-viewport layout (step 16).* Verified today: `.modal--wide` has `min-width: 720px` with no narrow-viewport rule (`gui/public/css/styles.css` L2683), `.nav-links` is a non-wrapping flex row (L198), and the nav links are static anchors in `gui/public/index.html` L15–L20. The step settles both at 375 px with the Templates link present: a `@media (max-width: 640px)` block (the breakpoint `.modal--form` already uses, L918) sets `.modal--wide` to `min-width: 0` with a viewport-bound width, and lets the nav links wrap or scroll horizontally so every link stays reachable without a page-level horizontal scrollbar. The exact CSS is the implementer's; the acceptance criterion is AC-18.

## Rationale

- **One backend per store, extended** rather than a parallel template backend: a second registry would duplicate status, writability, path guarding, fingerprinting and unavailability handling, and templates must inherit all of them to be covered by the trust model.
- **Template as another source kind** of the new owner-agnostic operation: the previous plan was designed for this; validation rules stay single-sourced.
- **Store-level storage, not per-project**: templates must be usable by several projects and the user chooses their store, so they cannot live inside a project file.
- **No provenance on copies**: the product requirement says copies are independent afterwards; provenance would add dangling references for no behaviour. MS02 adds an optional field for links only, an optional-field addition with no schema bump.
- **Policy as a function with a decision-shaped name** (`assertTemplateUsable`) is justified by a current consumer (`createCustomFileFromTemplate`, REST notices) and a named trajectory (MS02 adds the link rule; D1 may flip). No configuration knob is introduced.
- **CLI/REST parity** is a project convention (`constraints.md`), so a CLI group ships in the same milestone as the REST routes.

## Considered Alternatives

| Decision | Chosen Shape | Alternatives Considered | Trade-Off Summary |
|----------|--------------|-------------------------|-------------------|
| Template persistence | Extend `ProjectStoreBackend` through a `TemplateStoreBackend` base interface | Separate template backend and registry; templates inline in `project.json` | One status, funnel, guard and fingerprint per store; a parallel stack duplicates the security-relevant code, inline storage cannot be shared across projects |
| Default-store layout | Single lazily created `file-templates.json` | One JSON per template under a folder; extend `projects-index.json` | Few templates, inline content like `projects/{id}.json`; keeps `projects-index.json` and the legacy layout byte-identical |
| Folder-store layout | `templates/{id}/template.json` + `content/{FileName}` | Flat `templates/{id}.json` with inline content | Raw content byte-for-byte as for custom files, reviewable in git diffs; flat JSON would diff as escaped strings |
| Cross-store rule | Copy anywhere, link same-store (D1) | NO for both; YES for both | NO for both blocks personal-to-team promotion for no protection; YES for links produces unresolvable references |
| Source abstraction | Template as a second source of the owner-agnostic add path | Separate "create from template" code path | A second path would re-implement collision and limit validation |
| CLI shape | New `templates` group including `use` and `save` | Put `from-template` under `custom-files` | Template management and use share store selection and risk flags, and `custom-files` would gain a store-aware surface it does not otherwise have |
| Risk gate | Server-enforced `acknowledgeRisk` for flagged folder-store templates (D3) | Notice only; refuse flagged templates | Notice only leaves the server open to a script bypass; refusing blocks legitimate shared tooling files |
| Row actions | Disclosure menu for Copy / Move / Save as template | Add a fourth button | Previous synthesis recommended the menu; a fourth button overflows narrow rows |
| Link semantics (D4) | Link follows the whole definition, read-only until detached | Content-only link; link with local overrides | The owner chose maximum centralization; partial or overridable links reintroduce per-instance drift and a per-field "which side wins" rule |
| Workspace CLI parity | `--workspace` on existing `add`/`update`/`delete` | New `workspace-files` command group | `--workspace` is already the convention on `list`/`show`/`copy`/`move`; a second group would split one concept in two |
| Narrow-viewport fix | Media-query rules for `.modal--wide` and `.nav-links` at the existing 640 px breakpoint | Hamburger nav; shrinking the modal width globally | One more nav link is the only new pressure; a hamburger is a redesign, and a global width change affects dialogs that fit |

## Pattern Alignment

- **Pure store format module, I/O in the backend** — follows `src/models/store/store-project-file.ts` / `folder-project-store.ts`.
- **Write funnel** — new template writers are added to the funnel in `FolderProjectStore`; `constraints.md` is updated to list them.
- **Stateless manager** — `TemplateManager` re-reads on every call like `ProjectManager` (`constraints.md`, Stateless Managers).
- **Lazily created default-store document** — follows `repository-files/{repo-id}.json` (`data-flows.md` L212).
- **Thin REST adapters, shared body reader** — follows `src/server/routes/stores.ts` and `src/server/custom-file-body.ts`.
- **CLI group on the shared service graph with terminal-safe writers** — follows `src/cli/custom-files.ts` and `src/cli/store-services.ts`.
- **Shared builder plus scope object in the GUI** — follows `CustomFilesScope` in `gui/public/js/views/project-custom-files.js`.
- **Departure:** a store-level (not project-level) aggregate is new in the store tree, next to `projects/`. The departure is required by the feature; the layout deliberately mirrors the project layout.
- **Optional-field policy** — no `SCHEMA_VERSION` bump: the store schema gains a sibling directory and a new lazily created file, not a changed field (`constraints.md`, Schema Version Policy).

## Structural Improvements

| Structure | Observation | Decision | Reason |
|-----------|-------------|----------|--------|
| `src/models/project/project.manager.ts` (`transferCustomFile`) | Owner-dispatch ternaries are inline; a template source needs "add to owner" again | Promoted to step 1 | Template creation and transfer must share one add path |
| `src/orchestration/store-orchestrator.ts` (`previewFile`) | Only place that classifies executable and auto-executing | Promoted to step 7 | The template preview and the risk gate must not re-derive the flags |
| `gui/public/js/components/file-definition-editor.js` | Three row actions; synthesis recommends a menu | Promoted to step 11 | This plan adds a fourth action |
| `src/models/store/folder-project-store.ts` write funnel | Four documented writers, templates add more | Promoted to step 4 | The funnel must stay the single writer; docs updated in step 13 |
| `src/models/project/custom-file.ts` (`CustomFile` fields) | `FileTemplate` repeats the field set | Rejected | Extracting a shared `FileDefinition` base touches repository files, store parser and every importer; the field sets will diverge in MS02 (links add provenance to `CustomFile` only). Repository-level files get no templates (D5), so there is no third consumer that would justify the extraction |
| `gui/public/js/views/project-custom-files.js` (`EXECUTABLE_EXTENSIONS`) | Client duplicate of the server heuristic | Rejected | The server returns the flags (`notices`, list entries), so the dialog does not need the client copy; removing the existing use is outside this plan's blast radius |
| `src/cli/custom-files.ts` (no workspace add/update/delete) | Parity gap from the previous synthesis | Promoted to step 14 | Owner decision; the file is already touched by the dependency widening and the new `templates` group shares its helpers |
| `src/server/routes/projects.ts` and `workspaces.ts` (transfer routes) | No route-level tests for `transferCustomFile` routes | Promoted to step 15 | Owner decision; this plan adds sibling from-template routes in the same files and the body reader they share |
| `gui/public/css/styles.css` (`.modal--wide`, `.nav-links`) | `min-width: 720px` with no narrow rule; non-wrapping nav row | Promoted to step 16 | Owner decision; this plan adds a nav link and a dialog to the same surfaces |

## Detailed Steps

1. **Extract the owner-dispatch helpers** in `src/models/project/project.manager.ts`: private `listFilesOf(owner)` and `addFileTo(owner, input)` (and `removeFileFrom(owner, id)`), used by `transferCustomFile`. No behaviour change; `src/tests/custom-file-transfer.test.ts` and `src/tests/project.manager.test.ts` must stay green unchanged.
2. **Template model and policy** (new): `src/models/template/file-template.ts` (`FileTemplate`, `FileTemplateInput`, `TemplateRef`, `validateFileTemplateInput`, executable / auto-executing classification helper `classifyTemplateFile(path, content)` built on `isExecutableFile` and `isAutoExecutingConfigPath`) and `src/models/template/template-policy.ts` (`assertTemplateUsable`, D1). No dependencies.
3. **Store template file format** (new): `src/models/store/store-template-file.ts` — pure `serialiseTemplate`, `parseTemplate`, `computeTemplateFingerprint`, constants (`STORE_TEMPLATES_DIR`, `STORE_TEMPLATE_FILE`, `STORE_MAX_TEMPLATES`), reusing `StoreFileSource`, `StoreProblem`, `STORE_MAX_TOTAL_CONTENT_BYTES` from `store-project-file.ts`. Depends on 2.
4. **Backends**: new `src/models/store/template-store-backend.ts`; `ProjectStoreBackend` extends it. Implement in `DefaultProjectStore` (`file-templates.json`, lazy, atomic) and `FolderProjectStore` (funnel methods, orphan removal of `templates/`, `assertWritable`, `guardedStorePath`), and fold templates into `computeContentFingerprint()` with the no-templates-means-unchanged rule. Update every test fake of `ProjectStoreBackend`. Depends on 3 and 17 (the pinned fingerprint must exist before `computeContentFingerprint()` changes).
5. **`TemplateManager`** (new `src/models/template/template.manager.ts`) and wiring: `createCoreServices()` in `src/cli/store-services.ts`, and the server's service construction in `src/server/index.ts`. Depends on 4.
6. **Template as a source**: `ProjectManager.createCustomFileFromTemplate(ref, target, overrides)`, calling `assertTemplateUsable`, reading through the registry, then `addFileTo` (step 1). Depends on 1, 2, 4.
7. **Trust surface**: add `templates` to `StorePreview` in `src/orchestration/store-orchestrator.ts`, extract the shared classification helper out of `previewFile()`, extend `formatPreview` in `src/cli/storage.ts`, and update `STORE_TRUST_WARNING` wording only if the preview text requires it (leave it unchanged otherwise). Audit entries (`store-audit`) for template create, update and delete in folder stores use the existing orchestrator audit pattern. Depends on 2, 4.
8. **REST**: new `src/server/routes/templates.ts` registered in `src/server/router.ts`; from-template routes in `src/server/routes/projects.ts` and `src/server/routes/workspaces.ts`; shared body reader additions in `src/server/custom-file-body.ts`; risk gate (D3) and `notices`; regenerate the target after a copy (best-effort, `warning` on failure). The router is first-match-wins, so register the static `/templates/from-custom-file` and `/custom-files/from-template` routes before any same-segment `:id` wildcard route. Depends on 5, 6, 7.
9. **CLI**: new `src/cli/templates.ts` (`TEMPLATES_HELP`, injected deps, terminal-safe writers), dispatch and `printUsage()` entry in `src/index.ts`, same mutation sequence as step 8. Depends on 5, 6, 7.
10. **GUI data layer and view**: `api.templates` and from-template calls in `gui/public/js/api.js`; new `gui/public/js/views/templates.js`, route and nav link (static anchor in `gui/public/index.html`, next to Settings) per the router contract in `gui-frontend.md`. Depends on 8.
11. **GUI custom-file integration**: extend `CustomFilesScope` (`loadTemplates`, `createFromTemplate`) in `gui/public/js/views/project-custom-files.js` and `workspace-custom-files.js`; new `gui/public/js/components/custom-file-from-template-dialog.js`; disclosure menu in `file-definition-editor.js` with **Save as template**; template list in `store-trust-warning.js` / `store-connect-dialog.js`. Depends on 8, 10.
12. **Tests** per the Test Plan, written with each step above (not deferred to the end). Run `npm test` and `npm run test:gui`.
13. **Documentation and manifest updates** per Documentation Updates; re-run `ctx generate` for the new files (`.context/project-folder-structure.md`). Depends on 1–11 and 14–17.
14. **CLI workspace-level add/update/delete** in `src/cli/custom-files.ts`: `--workspace <ID>` on `add`, `update`, `delete`; widen the `Pick` in `CustomFilesCliDeps` and the default deps; extend the sync helper for workspace owners (regenerate that workspace only; remove the old copy first on a path-changing update and on delete); update `CUSTOM_FILES_HELP` and its examples. No dependencies on other steps.
15. **Route tests for the existing transfer routes**: add mock-based tests to `src/server/__tests__/routes/projects.test.ts` and `src/server/__tests__/routes/workspaces.test.ts` (copy and move, response bodies, source removal and regeneration sequence on move, 400/404 mapping, tolerated sync failure). No dependencies on other steps; the step-8 route tests reuse its fixtures.
16. **Narrow-viewport layout**: settle `.modal--wide` and the header `.nav-links` at 375 px in `gui/public/css/styles.css`, with the Templates link in `gui/public/index.html` present, plus the stylesheet test. Depends on 10 (nav link) and 11 (dialog).
17. **Pin the no-templates fingerprint oracle** (runs first; no dependencies; step 4 depends on it): before step 4 touches `computeContentFingerprint()` (`src/models/store/folder-project-store.ts` L277), build a hand-made fixture folder store holding one project with a project-level and a workspace-level custom file, compute its fingerprint with the current code, and record the value as a committed constant in `src/tests/folder-project-store.templates.test.ts`, with a comment naming how it was captured. The constant lives in the repository, so no later step cleans or overwrites it. AC-05's no-templates assertion compares against it.

## Dependencies

- Previous plan `2026-12-03-custom-files-move-copy` (`transferCustomFile`, `CustomFileOwner`, shared transfer dialog, CLI copy/move) — its code is in the working tree and must be present.
- No new runtime dependencies (`tech-stack.md` unchanged).

## Required Components

New:
- `src/models/template/file-template.ts`, `src/models/template/template-policy.ts`, `src/models/template/template.manager.ts`
- `src/models/store/template-store-backend.ts`, `src/models/store/store-template-file.ts`
- `src/server/routes/templates.ts`
- `src/cli/templates.ts`
- `gui/public/js/views/templates.js`, `gui/public/js/components/custom-file-from-template-dialog.js`

Modified:
- `src/models/project/project.manager.ts`, `src/models/store/project-store-backend.ts`, `src/models/store/default-project-store.ts`, `src/models/store/folder-project-store.ts`
- `src/orchestration/store-orchestrator.ts`, `src/models/store/store-trust.ts` (only if the warning text changes)
- `src/server/router.ts`, `src/server/index.ts`, `src/server/__tests__/routes/projects.test.ts`, `src/server/__tests__/routes/workspaces.test.ts` (tests only), `src/server/routes/projects.ts`, `src/server/routes/workspaces.ts`, `src/server/custom-file-body.ts`
- `src/cli/store-services.ts`, `src/cli/storage.ts`, `src/index.ts`
- `src/cli/custom-files.ts`, `gui/public/index.html` (nav link), `gui/public/js/api.js`, `gui/public/js/router.js`, `gui/public/js/app.js` (only if the router contract requires it), `gui/public/js/views/project-custom-files.js`, `gui/public/js/views/workspace-custom-files.js`, `gui/public/js/components/file-definition-editor.js`, `gui/public/js/components/store-trust-warning.js`, `gui/public/js/components/store-connect-dialog.js`, `gui/public/css/styles.css`

## Assumptions

- D1–D12 are all decided by the owner (D1–D3 and D6–D10 as recommended, the others as stated in the table); D12 (run order MS01, MS03, MS02) does not affect MS01 code.
- Template content is text only, UTF-8, max 256 KB, like custom files (`FILE_DEFINITION_MAX_CONTENT_BYTES`).
- Template IDs are UUIDs (`randomUUID`), like custom file IDs.
- Template labels need not be unique (store names and descriptions are not either); the UI always shows the store beside the label.
- The uncommitted working-tree changes from the previous plan are the baseline.

## Constraints

- All relative imports carry the `.js` extension; CommonJS output, `__dirname` not `import.meta.url` (`AGENTS.md`).
- Store-tree writes only through `FolderProjectStore`'s funnel; every path through `guardedStorePath`; atomic writes.
- The default store's existing files stay byte-identical; reading never creates `file-templates.json`.
- A store with no templates keeps its current content fingerprint.
- CLI groups printing store-sourced text use `terminalSafeWriters()`.
- Tests that create temp files register a `process.on('exit')` cleanup handler (`AGENTS.md` section 4).
- A new exported type in a work package is checked against the plan by a type audit before the package is marked complete (`AGENTS.md` section 4).

## Out of Scope

- Linked instances, provenance field on `CustomFile`, link propagation, detach — MS02, because copies must ship first and links change the project data model.
- Repository-level (`RepositoryFile`) templates — not wanted at all (D5, final): repository-level files are narrow-use, gitignored local-clone supporting files (temporary docs, shell scripts) and do not need templates.
- Moving a template between stores (D2) — "save as template in the other store, then delete" covers it without new store-write machinery.
- Variables, placeholders or parameter substitution — a separate planned feature for all custom files (D11, MS03), not template-specific; a copy here is verbatim content, which keeps the line-ending and executable rules unchanged and keeps any placeholder text intact for MS03 to render.
- Template versioning or history — not requested; store folders under git already provide history.
- A hamburger or otherwise redesigned navigation — step 16 only makes the existing nav and wide modals fit at 375 px.
- Changing `STORE_TRUST_WARNING` into a templates-specific text — the existing warning already names instructions and executable files; only the preview content grows.
- A CHANGELOG entry — left to the changelog curator, as in the previous plan.

## Human Actions

| # | Action | When | Why an agent cannot do it |
|---|--------|------|---------------------------|
| 1 | Finalize MS03 (variables) with the Planner, passing this plan's `synthesis.md` (run order D12: MS01, MS03, MS02) | After the run | Finalizing is a new Planner session that a person starts |
| 2 | Finalize MS02 (links) with the Planner once MS03 has been implemented, passing MS03's `synthesis.md` and this plan's if its follow-ups are still open | After the run | Finalizing is a new Planner session that a person starts |

## Acceptance Criteria

- AC-01: A template can be created, listed, read, updated and deleted in the default store and in a connected folder store; the store is chosen at creation and shown everywhere the template is listed.
- AC-02: A template is validated with the same path, label, description and content rules as a custom file; an invalid input is rejected with a user-presentable message and nothing is written.
- AC-03: A folder-store template is persisted as `.workspace/templates/{id}/template.json` plus raw content under `content/`, through the funnel only; a symlinked, oversized or malformed template in a store directory is excluded with a `StoreProblem` and never read as content.
- AC-04: A default store without templates has no `file-templates.json` after any read operation, and its existing files are byte-identical.
- AC-05: A folder store without templates has the same content fingerprint as before this change; a store with templates changes its fingerprint when a template changes, so `contentChangedSinceReview` flags it.
- AC-06: A custom file can be created from a template as a copy at project level and at workspace level; it gets a fresh `Id`, no provenance, and the template's content verbatim; collisions, reserved names and limits are reported exactly as for add.
- AC-07: With the recommended D1, a copy from the default store or any available folder store into a project of any store succeeds, and `notices.crossStore` is true when the stores differ; changing the policy's copy rule to same-store makes cross-store copies fail with a clear message.
- AC-08: A copy from a folder-store template that is executable or on an auto-running path is refused with 400 unless `acknowledgeRisk: true` (CLI `--yes`) is sent; a default-store template, or an unflagged one, needs none; the flag is evaluated on the final path.
- AC-09: A store preview (GUI warning, `paralizer storage connect|review`) lists the store's templates with `[EXECUTABLE]` / `[AUTO-RUN CONFIG]` marks.
- AC-10: A custom file can be saved as a template in a chosen store, from project and workspace level.
- AC-11: Every REST capability above has a matching `paralizer templates …` command with the same mutation sequence, listed in `paralizer help`; workspace targets are addressable with `--workspace`.
- AC-12: Template content printed by the CLI passes the terminal-safe sink; redirected `show` output is byte-exact.
- AC-13: The GUI offers a Templates view and a **New from template** action in both custom-file sections; the dialog shows the store, the notices and the required review checkbox when AC-08 applies; the row actions Copy / Move and Save as template live in one keyboard-operable menu.
- AC-14: A template from a disconnected or unavailable store is absent from the merged list with the store named, and a direct request answers 409.
- AC-15: Existing behaviour is unchanged: `transferCustomFile` tests, the default-store baseline test and the existing CLI and GUI suites pass without changes to existing assertions; only test fakes are extended for the new backend methods and new tests are added.
- AC-16: `paralizer custom-files add|update|delete` accept `--workspace <ID>` and act on that workspace's own files with the same validation as REST; only that workspace is regenerated, the old copy is removed first when an update moves the path or on delete, exit codes and the sync-failure warning behave as for project-level commands, and `paralizer help` and `CUSTOM_FILES_HELP` document it.
- AC-17: The project-level and workspace-level transfer routes have mock-based route tests covering copy, move (source removal and regeneration sequence), 400 and 404 mapping, and a tolerated sync failure.
- AC-18: At a 375 px viewport width, with the Templates nav link present, the header nav shows every link without a page-level horizontal scrollbar, and `.modal--wide` and `.modal--form` dialogs fit inside the viewport with all content reachable.

## Testing Strategy

Model and store format are unit-tested in isolation (pure parse/serialise with hostile input). Backends are tested against real temporary folders, including the fingerprint and funnel rules. Manager and route logic is tested with the existing fakes and scratch data folders. CLI follows `cli-custom-files.test.ts` (injected deps). GUI components are tested as `*.test.mjs` beside the component. A manual end-to-end run through the real server against a scratch data folder (default store and a folder store, copy at project and workspace level, risk gate) closes the milestone.

## Test Plan

- `src/tests/file-template.test.ts` — input validation reuses custom-file rules; duplicate paths among templates allowed; reserved root names rejected; classification helper flags executable and auto-running paths — AC-02, AC-08
- `src/tests/template-policy.test.ts` — copy allowed cross-store with `crossStore: true`; same-store rule rejects cross-store with the message; unknown mode rejected — AC-07
- `src/tests/store-template-file.test.ts` — round trip; content byte-exact; oversize, symlink-shaped source, bad IDs, missing content, more than `STORE_MAX_TEMPLATES`, total budget exceeded yield problems and exclusion; fingerprint stable and content-sensitive — AC-03, AC-05
- `src/tests/default-store-templates.test.ts` — CRUD in `file-templates.json`; atomic write; no file after list/read on an empty store — AC-01, AC-04
- `src/tests/project-store.default-baseline.test.ts` — unchanged, must still pass — AC-04, AC-15
- `src/tests/folder-project-store.templates.test.ts` — CRUD through the funnel; read-only store refuses writes (`StoreReadOnlyError`); symlinked `templates/` component refused; orphan removal; fingerprint of the step-17 fixture store equals the constant pinned before step 4, and changes after a template edit — AC-01, AC-03, AC-05
- `src/tests/template.manager.test.ts` — merged list across stores, unavailable store skipped and named, direct access to it throws `StoreUnavailableError`, `createFromCustomFile` — AC-01, AC-10, AC-14
- `src/tests/project.manager.template.test.ts` — `createCustomFileFromTemplate` for project and workspace owners; fresh `Id`; no provenance; collision and reserved-name rejection; cross-store copy — AC-06, AC-07
- `src/tests/custom-file-transfer.test.ts` — unchanged, must still pass after the helper extraction — AC-15
- `src/tests/store-orchestrator.test.ts` — preview lists templates with flags; audit entries for template mutations in folder stores — AC-09
- `src/tests/cli-storage.test.ts` — `formatPreview` prints template lines with `[EXECUTABLE]` / `[AUTO-RUN CONFIG]` — AC-09
- `src/server/__tests__/routes/templates.test.ts` — template CRUD routes, merged list, 409 for an unavailable store, from-custom-file, from-template at project and workspace level, `acknowledgeRisk` gate with the flag evaluated on the overridden path, `notices`, and a record whose Id equals the static segment (`from-custom-file`) not shadowing the static routes — AC-01, AC-06, AC-08, AC-10, AC-14
- `src/tests/cli-templates.test.ts` — list/show/add/update/delete/save/use, `--workspace`, `--yes` gate, terminal-safe output, byte-exact redirected `show`, reference resolution — AC-11, AC-12
- `src/tests/cli-help.test.ts` — `paralizer help` lists the `templates` group — AC-11
- `gui/public/js/api.templates.test.mjs` — endpoint paths, bodies and error mapping — AC-13
- `gui/public/js/views/templates.test.mjs` — list with store column, create with store select, edit without store select, delete confirmation — AC-01, AC-13
- `gui/public/js/components/custom-file-from-template-dialog.test.mjs` — template grouping by store, notices, review checkbox required when flagged, server rejection shown inline, focus trap and Escape via `modal-shell` — AC-08, AC-13
- `gui/public/js/components/file-definition-editor.test.mjs` — secondary actions in one menu, keyboard operation, Save as template callback — AC-13
- `gui/public/js/components/store-trust-warning.test.mjs` — preview templates rendered with marks — AC-09
- `gui/public/js/views/project-custom-files.test.mjs`, `gui/public/js/views/workspace-custom-files.test.mjs` — New from template wiring through the scope, hidden when the scope has no `loadTemplates` — AC-13
- `src/tests/cli-custom-files.test.ts` — extended: `add`, `update`, `delete` with `--workspace` call the workspace manager methods, regenerate only that workspace, remove the old copy on a path change and on delete, leave project files untouched, report exit code 2 on sync failure, reject an unknown workspace; project-level behaviour unchanged — AC-16
- `src/tests/cli-help.test.ts` — also asserts that the custom-files help mentions `--workspace` for add/update/delete — AC-16
- `src/server/__tests__/routes/projects.test.ts` — `POST /api/projects/:id/custom-files/:fileId/transfer`: copy 201 with the created file, move removes the source copy then regenerates target and source, 400 for a bad body or validation failure, 404 for an unknown project or file, sync failure tolerated — AC-17
- `src/server/__tests__/routes/workspaces.test.ts` — `POST …/workspaces/:wid/custom-files/:fileId/transfer`: same cases with `targetWorkspaceId`, only the involved workspaces regenerated — AC-17
- `gui/public/js/responsive-layout.test.mjs` (new) — reads `gui/public/css/styles.css` and asserts a `max-width` media block that removes the `.modal--wide` minimum width and keeps `.nav-links` from overflowing, and that `gui/public/index.html` carries the Templates link — AC-18
- Manual end-to-end run (recorded in the synthesis), including a 375 px check of the header nav and of every wide or form dialog — AC-06, AC-07, AC-08, AC-18

## Documentation Updates

- `docs/agents/project-manifest/api-surface.md` — `FileTemplate`, `FileTemplateInput`, `TemplateRef`, `validateFileTemplateInput`, `classifyTemplateFile`, `assertTemplateUsable`, `TemplateManager`, `TemplateStoreBackend` and the extended `ProjectStoreBackend`, `store-template-file.ts` exports, `ProjectManager.createCustomFileFromTemplate`, `StorePreview.templates`, and the widened `CustomFilesCliDeps`.
- `docs/agents/project-manifest/rest-api.md` — the new template routes, the two from-template routes, the `acknowledgeRisk` gate and `notices` shape.
- `docs/agents/project-manifest/gui-frontend.md` — narrow-viewport rules for `.modal--wide` and the header nav, Templates route and view, from-template dialog, `CustomFilesScope` additions, the row-action menu, trust-preview rendering.
- `docs/agents/project-manifest/constraints.md` — funnel rule extended to template writers; template trust rule (untrusted content, risk gate, preview coverage, fingerprint rule); CLI/REST parity entry for `templates`; the Custom Files entry that workspace-level files are CLI-addressable only on `list/show/copy/move` now reads `add/update/delete` too; the narrow-viewport rule for wide modals and the nav; D1 policy recorded as the standing rule.
- `docs/agents/project-manifest/data-flows.md` — storage tree entry for `file-templates.json`, folder store layout (`templates/`), create-from-template flow, store preview and fingerprint changes.
- `docs/agents/project-manifest/tech-stack.md` — no change (no dependency or tooling change); state this in the synthesis.
- `.context/project-folder-structure.md` — regenerate with `ctx generate` (new source files).
- `src/cli/templates.ts` `TEMPLATES_HELP` and `printUsage()` in `src/index.ts` — the command documentation lives only there; the generated workspace `AGENTS.md` is not extended (it points at `paralizer help`).
- `docs/agents/project-manifest/curation-log.md` — record the D1 decision.

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| **Store content fingerprint changes on upgrade and flags every store as modified** | Templates enter the fingerprint only when present; AC-05 and a dedicated test pin the no-templates case |
| **Untrusted template content becomes an executable file in team workspaces** | Preview lists templates, fingerprint covers them, server-enforced risk gate for flagged folder-store templates (D3), notice in the dialog |
| **Extending `ProjectStoreBackend` breaks test fakes and other implementers** | Step 4 updates every fake; type-check through `npm test` |
| **A hostile store holds a symlinked or oversized `templates/` tree** | `guardedStorePath`, limits, and hostile-content tests built by hand (per the funnel rule) |
| **D1 answered differently after the run** | One function and one policy test change; the data layout is independent of the policy |
| **MS02 needs provenance and schema changes the MS01 shape blocks** | Copies carry none by design; the optional link field is a non-breaking addition; templates already hold the whole definition a link follows (D4); `createCustomFileFromTemplate` already takes `mode` at the REST boundary |
| **Workspace CLI mutations diverge from the REST sequence** | Step 14 mirrors `src/server/routes/workspaces.ts` L273–L330 and AC-16 tests the regenerate and copy-removal order |
| **Responsive CSS changes regress dialogs or nav on wide screens** | Rules sit inside a `max-width: 640px` media block only; stylesheet test plus the manual 375 px and desktop check |
| **Template ID collisions or label ambiguity in CLI references** | UUID IDs; `resolveFileReference` reports ambiguity and supports ID prefixes; `--store` narrows |
| **Row-action menu regresses keyboard or screen reader use** | Native disclosure semantics, component test for keyboard operation, accessibility check in the manual run |
