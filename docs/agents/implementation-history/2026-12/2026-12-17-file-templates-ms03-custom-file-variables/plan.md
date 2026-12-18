
# Plan — Repo Parallelizer File Templates MS03: Custom File Variables

## Plan Audit Cycles
- Audits: 2 (Sonnet 5.5 ×2) — Plan Auditor v1.15.0
- Architectural Reviews: 1 (Sonnet 5.5 ×1) — Plan Architect Reviewer v2.7.0

## Prior Project Context

- MS01 (`file-templates`) shipped templates in default and folder stores, copying through `TemplateManager.resolveForUse` → `ProjectManager.createCustomFileFromTemplate`, one classifier (`classifyTemplateFile`) and one gate definition (`riskAcknowledgementRequired`). This plan keeps both and adds no client-side classifier.
- MS01's fingerprint oracle (a pinned constant, `NO_TEMPLATES_FINGERPRINT` in `src/tests/folder-project-store.templates.test.ts`) proved that upgrades do not flag stores as changed. Step 1 reuses that pattern for the new optional `LineEnding` field.
- This plan carries the actionable follow-ups of the MS01 synthesis (`docs/agents/plans/2026-12-17-file-templates/synthesis.md`) that touch the same code; see "Synthesis Items Carried" below.
- Insights used: typed orchestrator errors that REST and the CLI translate (e82f2caa); new CLI groups wrap their deps with `terminalSafeWriters()` (84a8f451); static routes are registered before `:id` wildcards (c95184f8); test-helper JSDoc convention (406d0a37); build a shared primitive before its second consumer (cdcc6460); fail clearly on mechanically detectable defects, and go no further (7d13934f); stale `dist/tests` files keep `npm test` red (6729bdbf).

## Milestones

| Milestone | Plan | Delivers |
|-----------|------|----------|
| MS01 | `file-templates` | Template management in any store, and creating project-level and workspace-level custom files from a template as an independent copy; GUI, REST and CLI; plus workspace-level CLI add/update/delete, transfer route tests and the narrow-viewport fix |
| MS02 | `file-templates-ms02-template-links` | Linked instances: a read-only custom file that follows its template's whole definition (path, name, label, description, AGENTS flag, content), with propagation, detach, and the effects of store moves (with a confirmation dialog and explicit REST/CLI choices), disconnects and git sharing |
| MS03 | `file-templates-ms03-custom-file-variables` (this plan) | The variable command syntax (`{showvar: $WORKSPACE.ID}`) rendered into every project-level and workspace-level custom file when it is written into a workspace folder; built-in variables; save-time validation and preview; a per-file line-ending setting |
| MS04 | `file-templates-ms04-custom-variables` | User-defined variables in three layers (store, project, workspace; the narrowest wins), scalar and object variables, management in GUI, REST and CLI, store trust coverage, and the cross-store copy choice for undefined variables |

Run order (owner decision D12, extended at this finalization): MS01, MS03, MS04, MS02.

## Summary

Custom files gain declarative variable commands such as `{showvar: $WORKSPACE.ID}`. They are rendered when the file is written into a workspace folder. They apply to every project-level and workspace-level custom file, whether it came from a template or not, and resolve per workspace. Stored content is never rewritten. A file that contains no known command is written byte for byte as today. This milestone delivers:

- a pure parser and renderer with Mailcode-style escaping;
- a registry of built-in variables limited to IDs and paths;
- rendering in the single write path, with loud failure reporting;
- save-time validation and a rendered preview through REST, the CLI and the GUI;
- a per-file line-ending setting (Linux or Windows, preset by file type) on custom files and templates.

User-defined variables moved to MS04 when the milestone was split during finalization. This plan builds the seams MS04 plugs into: the `VariableLookup` value-source seam (MS04 adds the layer chain), a name registry and a `variables` CLI group and REST route file. The plan also carries the actionable items of the MS01 synthesis (`docs/agents/plans/2026-12-17-file-templates/synthesis.md`) that sit in code it already touches: the own-write protocol for template mutations, the CLI/REST from-template parity, a machine-readable error code, and GUI and helper cleanups.

## Decisions

All decisions are made. D-numbers continue the MS01 table; V-numbers are this plan's.

| # | Decision | Answer |
|---|----------|--------|
| D11 | Variables for all custom files | Owner: project-level and workspace-level custom files, template-derived or not; rendered at write time per workspace; stored content keeps placeholders. Repository-level files excluded (D5). |
| D12 | Run order | Owner: MS01, MS03, then MS04 (split out here), then MS02. |
| V1 | Syntax | Owner: Mailcode-style commands, `{command: $VARIABLE "quoted parameter"}`; one command in this milestone, `showvar`, registered in a command registry so later commands are additive. |
| V2 | Undefined variable | Owner: fail loudly — the file is not written and the error names the file and the variable. Save-time validation catches it earlier. |
| V3 | Naming | Owner: Mailcode convention, uppercase dot-separated segments of `A-Z`, `0-9`, `_`, each starting with a letter (`$PROJECT.ID`). The `CUSTOM_` prefix is reserved for user-defined variables (MS04); built-ins never use it. |
| V4 | Escaping | Owner: Mailcode's model — a literal command is written `\{showvar: $X\}` and inner quotes as `\"`. Only backslashes directly before the opening brace of a *known* command count: an odd number escapes the command (output: half the backslashes, rounded down, then the command written out literally, its `\}` written `}`); an even number leaves it live (output: half the backslashes). Backslashes elsewhere, and braces that do not start a known command, are never touched. |
| V5 | Byte-identical invariant | Owner: a file without a known command renders byte-identical to its stored content (line-ending handling aside, which is unchanged for files without a setting). |
| V6 | Built-in variables | Owner, at this finalization: IDs and paths only — `$WORKSPACE.ID`, `$WORKSPACE.PATH`, `$PROJECT.ID`, `$PROJECT.PATH`, `$PROJECTS_FOLDER`. `$PROJECT.NAME` and other free text are deliberately excluded (trust decision). Each built-in carries a safety class (`identifier` or `path`); free-text classes do not exist. |
| V7 | Line endings | Owner: a per-file `LineEnding` of `lf` (Linux) or `crlf` (Windows), preset by file type (`.bat`, `.cmd`, `.ps1` → `crlf`, everything else → `lf`). Files saved before the feature have no setting and keep `applyLineEndingPolicy`. The preset applies when a file or template is created or edited afterwards; the editor shows it. Clarified at the 2026-12-17 review: the managers fill the preset only on create; an update that omits the field keeps the stored value (absent stays absent), so a CLI or REST edit that never mentions line endings cannot convert a file. The edit-time preset reaches files through the GUI editor, which always sends the select's value and states next to the select, for a file without a setting, that saving applies the shown setting. Copies, transfers and template copies carry the value (an absent value stays absent). Repository-level files are unaffected. |
| V8 | Size | Owner: the 256 KB `FILE_DEFINITION_MAX_CONTENT_BYTES` limit applies to stored content and to rendered output; a render that exceeds it fails loudly. |
| V9 | Executable bit | Owner: existing rule (shell extension or `#!` first line), evaluated on the rendered content. |
| V10 | Where a failed render goes | Planner: the stale on-disk copy is left as is (never deleted). The failure goes to the error log (`Severity: 'error'`, `Source: 'custom-files'`, `Operation: 'render'`), is returned in the regeneration result, and is printed by `paralizer regenerate`. Save-time validation makes runtime failures rare (store content changed behind Paralizer's back, or output over the size limit). |
| V11 | Where save-time validation runs | Planner: in the managers' save paths, never in `validateCustomFileInput`, which the folder-store parser also calls; stored content with a bad command must load and fail at render time, not vanish from the store. Both managers call one exported `assertVariableUsage(content, isKnown)` with one shared predicate (review 2026-12-17). |

## Architectural Context

- **Layers:** Storage → Models → Error Log → Git → Orchestration → Server → CLI (`AGENTS.md` section 5). Model code imports neither orchestration nor server code.
- **Custom files:** `CustomFile` / `CustomFileInput` / `validateCustomFileInput` in `src/models/project/custom-file.ts`; the scope-neutral rules (`isExecutableFile`, `applyLineEndingPolicy`, `FILE_DEFINITION_MAX_CONTENT_BYTES`, `joinRelativePath`) live in `src/models/file-definition.ts`, which repository-level files share. `FileTemplate` (`src/models/template/file-template.ts`) mirrors the field set, and `FileTemplateInput = CustomFileInput`.
- **Write path:** `writeCustomFiles` (`src/orchestration/custom-files.ts` L99–L159) writes `applyLineEndingPolicy(...)` of the stored content and sets the mode from `isExecutableFile`. Its only caller is `WorkspaceArtifactsOrchestrator.regenerateWorkspace` (`src/orchestration/workspace-artifacts.ts` L275–L337), which discards the result; it has 21 non-test call sites.
- **Save paths:** `ProjectManager.addCustomFile`, `updateCustomFile`, `addWorkspaceCustomFile`, `updateWorkspaceCustomFile`, `transferCustomFile`, `createCustomFileFromTemplate` (`src/models/project/project.manager.ts` L587–L880); `TemplateManager.create`, `update`, `createFromCustomFile`, `resolveForUse` (`src/models/template/template.manager.ts`).
- **Store formats:** `store-project-file.ts` (custom-file records picked explicitly, L155–L168; parse L479–L560; fingerprint L739–L810, where `canonicalJson` skips `undefined`); `store-template-file.ts`; the `file-templates.json` handling in `default-project-store.ts` (L266–L305); `FolderProjectStore.computeContentFingerprint` (L291–L308).
- **Own-write protocol:** `ProjectManager.withSnapshot` (L136–L145) over `StoreRegistry.fingerprintOf` / `refreshSnapshot` (`store-registry.ts` L469–L502); template writes skip it.
- **Template use:** `copyTemplateIntoOwner` (`src/server/template-copy.ts`) serves both from-template routes; `paralizer templates use` (`src/cli/templates.ts` L324–L390) re-implements it.
- **REST errors:** `{ error }` from `sendError` (`src/server/requestUtils.ts` L73), status from `errorStatus` (L134).
- **GUI:** `buildFileDefinitionEditor` (`gui/public/js/components/file-definition-editor.js` L317) is shared by the custom-file sections and the Templates view; `CustomFilesScope` (`gui/public/js/views/project-custom-files.js`) binds owner operations.

## Approach / Architecture

**Engine (new, pure, model layer) — `src/models/variables/`.**
- `variable-names.ts`: `isValidVariableName(name)`, `CUSTOM_VARIABLE_PREFIX = 'CUSTOM_'`, `isCustomVariableName(name)`. This is the one definition of the V3 rules; MS04 validates custom names through it.
- `variable-commands.ts`: the command registry `VARIABLE_COMMANDS: ReadonlyMap<string, VariableCommandSpec>`. A spec holds the command name, its parameter shape (`showvar`: exactly one variable, no quoted parameters) and a `render(args, lookup)` function. It is the only list of "known commands", which the escaping rule (V4) depends on. Future commands are additive entries (named trajectory: the stub's "richer commands can be a later milestone").
- `variable-syntax.ts`: `parseVariableContent(content): ParsedContent`. A single left-to-right scan produces segments: literal text, a live command (name, arguments, source offset, line, column) or a syntax issue. A `{` starts a command only when the command name and `:` follow it directly. Anything else stays literal, so JSON, shell braces and LaTeX are untouched. Backslash runs are counted only directly before such a brace (V4).
- `variable-renderer.ts`: `renderVariableContent(content, lookup: VariableLookup): VariableRenderResult`, where `VariableLookup = (name: string) => string | undefined` and the result is `{ ok: true, content } | { ok: false, issues: VariableIssue[] }`. A `VariableIssue` (declared in `variable-issue.ts`) is `{ kind: 'syntax' | 'undefined-variable' | 'too-large', message, line?, column?, variable? }`. The renderer short-circuits when no command boundary is present and returns the input string itself (V5). It also enforces V8 on the output.
- `variable-usage.ts`: `validateVariableUsage(content, isKnown: (name) => boolean): VariableIssue[]` and `assertVariableUsage(content, isKnown): void`, which throws `VariableIssueError` (with every issue, its message naming each variable) when the first returns any issue. The `CUSTOM_` message is produced inside `validateVariableUsage`. A references lister (`listVariableReferences`) is not built here: its only consumer is MS04's cross-store notice, and MS04 adds it next to that consumer (review 2026-12-17).
- `builtin-variables.ts`: `BUILTIN_VARIABLES: readonly BuiltinVariable[]`, each `{ name, description, safety: 'identifier' | 'path', resolve(ctx: BuiltinVariableContext): string }`, with `BuiltinVariableContext = { projectsFolder, projectId, workspaceId }`. It also exports `builtinLookup(ctx): VariableLookup` and `isBuiltinVariableName(name)`. The registry is self-describing, so the REST list, the CLI list and the GUI syntax help all read from it, and nobody maintains a second list.
- `VariableIssueError` (new, in `src/errors.ts`, extends the new `CodedError`, below): thrown by save paths with `code = 'variable-usage'` and `issues`.

**Value sources: the lookup seam, built for MS04.** Rendering and preview take a `VariableLookup`, and that function type is the seam. MS03 passes `builtinLookup(...)` directly. MS04 adds the workspace, project and store layers in front of it, and with them the composition function (a chain where the first source that defines a name wins); building that composition now, with a single source and no caller, would be speculative (review 2026-12-17). "Known" at save time is `isBuiltinVariableName` in MS03 — the one predicate both managers pass to `assertVariableUsage` — and MS04 replaces it with "built-in, or defined in a layer the owner can see".

**Line endings (V7).**
- `file-definition.ts` gains `type LineEndingSetting = 'lf' | 'crlf'`, `defaultLineEndingFor(fileName)` and `applyLineEnding(content, setting: LineEndingSetting | undefined, fileName)`. With an `undefined` setting, `applyLineEnding` delegates to the unchanged `applyLineEndingPolicy`, so repository-level files and legacy custom files behave exactly as today.
- `CustomFile` and `FileTemplate` gain an optional `LineEnding?: LineEndingSetting`, and `CustomFileInput` gains an optional `LineEnding?`. `validateCustomFileInput` validates the value when present and passes it through.
- The managers apply the preset on create when the input omits the value. On update, an omitted value keeps the stored one (absent stays absent); a supplied value replaces it. An explicit value always wins. The GUI editor always sends its select's value, which is where the edit-time preset of V7 takes effect, visibly (see GUI).
- Transfers and `createCustomFileFromTemplate` copy the source value as it is, absent included.
- The folder-store project and template formats, and `file-templates.json`, write the field only when it is present and parse it as optional. The fingerprints include it only when present (`canonicalJson` already skips `undefined`), so existing stores keep their fingerprints; step 1 pins this.

**Rendering in the write path.**
- `src/orchestration/custom-file-rendering.ts` (new) holds `renderCustomFileForWorkspace(file, lookup): RenderedCustomFile`. The result is either `{ ok: true, content, executable }` or `{ ok: false, issues }`. On success, `content` is the rendered content after `applyLineEnding(rendered, file.LineEnding, file.FileName)`, and `executable` is `isExecutableFile(file.FileName, rendered)` (V9).
- `writeCustomFiles` gains a `lookup: VariableLookup` parameter and writes the rendered content and mode. `CustomFilesResult` gains `failed: { path: string; issues: VariableIssue[] }[]`. A failed file is not written, and its existing copy stays (V10).
- `regenerateWorkspace` builds the lookup from `builtinLookup({ projectsFolder, projectId, workspaceId })`. It returns a new `WorkspaceRegenerationResult { customFiles: CustomFilesResult }` (callers that ignore it compile unchanged) and logs each failure to the error log.
- `regenerateProject` aggregates the per-workspace results for its in-process callers. `paralizer regenerate` does not use it: its project and workspace modes call `regenerateWorkspace` per workspace and read each returned result, and its `--store` mode goes through `StoreMaterializeOrchestrator.regenerateStore`, which also calls `regenerateWorkspace` per workspace. `regenerateStore` therefore carries the render failures too, in a new `renderFailures: { workspaceId, path, message }[]` field on `StoreRegenerateProjectResult`, so every mode of the command prints them and exits non-zero (2, `EXIT_SYNC_FAILED`) when any occur. The field also reaches `POST /api/stores/:id/regenerate` and the `regenerate` part of a materialize apply, which return that result unchanged.
- The REST preview routes call the same `renderCustomFileForWorkspace`, and nothing else on the content (in particular not `applyLineEnding` a second time), so preview and write can never disagree.

**Save-time validation (V11).**
- Both managers call the exported `assertVariableUsage(content, isBuiltinVariableName)` from `src/models/variables/variable-usage.ts`; neither keeps a private copy of the wiring. `isBuiltinVariableName` is the single shared "known" predicate in MS03, so MS04 replaces one predicate instead of editing two private methods.
- `ProjectManager` calls it in `addCustomFile`, `updateCustomFile`, `addWorkspaceCustomFile`, `updateWorkspaceCustomFile`, `transferCustomFile` and `createCustomFileFromTemplate`.
- `TemplateManager` calls it in `create`, `update` and `createFromCustomFile`. `resolveForUse` calls it too, so a copy of a foreign template with an unknown variable is refused before anything is written, with the variable named. Because the transfer dialog and the from-template dialog may show only the message, the `VariableIssueError` message itself names every offending variable and its line (for example "The content uses variables that are not available here: $FOO (line 3)").
- A `CUSTOM_` name is reported as "user-defined variables are not available yet". This is a clear message rather than a silent pass, and MS04 replaces it.

**Own-write protocol for every store write (synthesis item 3).**
- `StoreRegistry.runOwnWrite(storeId, action)` (new) is the extracted body of `ProjectManager.withSnapshot`: capture `fingerprintOf`, run the action, then `refreshSnapshot` with `fingerprintBefore`. It is a no-op wrapper for the default store.
- `ProjectManager.withSnapshot` delegates to it.
- `TemplateManager.create`, `update`, `remove` and `createFromCustomFile` run their backend writes through it. `TemplateManagerRegistry` (the `Pick` type in `template.manager.ts`) widens by `runOwnWrite`.
- MS04's store-level variable writes are its third consumer.

**Template use core in orchestration (synthesis item 4).**
- `copyTemplateIntoOwner` moves from `src/server/template-copy.ts` to `src/orchestration/template-use.ts` (new) with its result types. The server file is deleted, and both routes and `paralizer templates use` call the moved function, so the CLI gains the workspace pre-check and the risk-gate error.
- The moved function's fourth parameter becomes an orchestration-owned `TemplateUseRequest { templateStoreId, templateId, overrides: { directory?, fileName? }, acknowledgeRisk }`, defined in `template-use.ts`. Today it is the server-layer `CustomFileFromTemplateBody` (`src/server/custom-file-body.ts` L177), and keeping that import would only relocate the layering violation (review 2026-12-17). `readCustomFileFromTemplateBody` keeps its HTTP parsing and returns a `TemplateUseRequest` (`CustomFileFromTemplateBody` becomes a type alias of it, or is removed where no other consumer remains), and `cli/templates.ts` builds one from its flags. No module under `src/orchestration/` imports from `src/server/`. MS04's cross-store variable choice adds its field to `TemplateUseRequest`, in one neutral place.
- The gate throws `RiskAcknowledgementRequiredError` (new, `CodedError`, code `risk-acknowledgement-required`). The CLI catches it to print its `--yes` hint; REST maps it to 400 with the code.
- `use --dry-run` stays a CLI-only branch that calls `resolveForUse` directly.

**Machine-readable error codes (synthesis item 5).**
- `src/errors.ts` gains `CodedError extends Error { readonly code: string }`.
- `src/server/requestUtils.ts` gains `sendErrorFrom(res, err, fallback, defaultMessage)`, which answers `{ error, code?, issues? }`, takes the status from `errorStatus` and adds the `code` (and, for `VariableIssueError`, the `issues`).
- `sendError` keeps its signature.
- The from-template, custom-file and template routes switch to `sendErrorFrom`, and the GUI checks `code` instead of matching the message text.

**REST.**
- `src/server/custom-file-body.ts`: `readCustomFileBody` accepts an optional `lineEnding` (`'lf' | 'crlf'`), which the template body readers share. Custom-file and template responses carry `LineEnding` as stored.
- `POST /api/projects/:id/custom-files/preview`, body `{ content, fileName, directory?, lineEnding?, workspaceId }`, answers 200 `{ ok: true, content, executable, lineEnding }` or 200 `{ ok: false, issues }`. The route builds a synthetic file whose `LineEnding` is the body's `lineEnding` as given (absent stays absent, exactly as it would be stored) and hands it to `renderCustomFileForWorkspace` only. The first answer's `lineEnding` is that effective setting, and `null` means the legacy policy. A missing project or workspace answers 404.
- Preview body rules: the body is read by a dedicated `readCustomFilePreviewBody` (new, in `custom-file-body.ts`), not by `readCustomFileBody`, because a preview has no label or description. It requires `content` and `fileName` as strings, and `workspaceId` as a string on the project-level route; `directory` is an optional string; `lineEnding`, when present, must be `'lf'` or `'crlf'`. The content then passes `validateFileContent(content, FILE_DEFINITION_MAX_CONTENT_BYTES)` (256 KB, no NUL byte), and the file name and directory pass `validateFileLocation(fileName, directory)` (new, exported from `src/models/project/custom-file.ts`, extracted from `validateCustomFileInput`, which then calls it): non-empty file name, no separators, `checkPathSegment` on the name and every directory segment, no absolute directory. The reserved-root-name and path-collision checks do not apply, since a preview writes nothing and must work for an unsaved edit of an existing file. Any violation answers 400 `{ error }` with the validator's message.
- `POST /api/projects/:id/workspaces/:wid/custom-files/preview` takes the same body without `workspaceId`.
- Preview works on unsaved content, so the editor can preview before saving; it writes nothing. Both preview routes are static segments registered before the `:fileId` routes.
- `GET /api/variables/builtins` answers `{ variables: [{ name, description, safety }], commands: [{ name, usage }] }`. It lives in `src/server/routes/variables.ts` (new; MS04 adds the layer routes there).
- Saves that fail the usage check answer 400 `{ error, code: 'variable-usage', issues }`.

**CLI.**
- `paralizer custom-files add|update` and `paralizer templates add|update` gain `--line-ending lf|crlf`.
- `paralizer custom-files preview <project-id> <file> [--workspace <ID>] [--for <WS>]` renders a stored file for one workspace. `--for` is needed for project-level files and defaults to `STABLE`. The rendered content is written through `writeContent`, and issues go to stderr with a non-zero exit.
- `paralizer variables builtins` is in the new group `src/cli/variables.ts`, registered in `src/index.ts`. It lists the built-ins and the command syntax, and MS04 adds the layer subcommands.
- `list` and `show` print the line-ending setting (`--json` carries it).
- Usage-check failures print each issue with line and column.

**GUI.**
- **Editor** (`file-definition-editor.js`):
  - A **Line endings** select (`Linux (LF)` / `Windows (CRLF)`) with a visible label and no fixed width. Its rules:
    - The select's value is always sent in the payload (V7: the editor is where the edit-time preset applies).
    - For a new file, and for an existing file without a stored setting, the select follows `defaultLineEndingFor` of the file-name field until the user changes the select; a cleared or missing extension gives `Linux (LF)`. For an existing file with a stored setting, the select shows that setting and never follows the file name.
    - For an existing file without a stored setting, a hint sits visibly next to the select (linked with `aria-describedby`, not a tooltip): "This file has no line-ending setting yet. Saving applies the setting shown here."
    - When `Windows (CRLF)` is selected for a file the executable rule treats as executable (shell extension or `#!` first line, judged on the typed content by the existing client hint), a warning hint says the script may fail on Linux and macOS. It does not block saving, since an explicit value wins (V7).
    - The select is part of `snapshot()`, so a change marks the form dirty and Cancel asks before discarding it.
  - A **Variables** disclosure, a native `<details>`/`<summary>`, with the command syntax, the escape syntax (`\{showvar: $X\}`) and the built-in list. The list is fetched from `api.variables.builtins()` on the first open and cached at module level for the session; a failed fetch shows "Could not load the variable list." with a **Retry** button, and the syntax text stays visible either way. Insert-at-cursor buttons are not offered.
  - A **Preview** button in `.form-actions`, shown when the caller passes a `previewContent` callback. Its states:
    - While a request runs, the button is disabled and `aria-busy`; each request carries a sequence token, and a response whose token is not the latest is dropped.
    - Success renders the content with `textContent` into a read-only `<pre>` inside a bounded, focusable region (`tabindex="0"`, `role="region"`, `aria-label` "Rendered preview for workspace {ID}"), followed by a one-line status from the server's answer: "Line endings: Linux (LF)" / "Windows (CRLF)" / "As typed (no setting)", and "Will be marked executable" when `executable` is true. After a preview, the server's `executable` replaces the client hint's guess for that content.
    - `{ ok: false, issues }` lists each issue with line and column in the preview region; a transport failure (network, 404 for a deleted workspace) shows its message there.
    - Any input in the content, file name, directory, line-ending or workspace field marks a shown result as stale ("Out of date — preview again"), so it never misrepresents the current file.
    - Only a short status ("Preview ready", "Preview found 2 problems", "Preview failed") is announced, through one `aria-live="polite"` status element; the rendered content itself is not announced.
  - A `noun` option (default `'custom file'`) drives every user-facing string that names the item: the default new-file title (`New {Noun}`, which `newTitle` still overrides), the discard confirmation ("Discard your unsaved changes to this {noun}?"), the save fallback ("Failed to save {noun}.") and the delete fallback ("Failed to delete {noun}.") (synthesis item 7).
  - Save-time 400 answers with `code: 'variable-usage'` render through the existing `formError` (`role="alert"`) as a list of issues with line and column, focus moves to it, and the form stays open. No second live region is added for them.
- **Custom-file sections:** `CustomFilesScope` gains `previewContent` and, at project level, `loadPreviewWorkspaces`.
  - Project level: `projectScope(projectId, { projectName, workspaces })` becomes exported and is called by `project-detail.js`, which already loads the project and its workspaces (`project-detail.js` L887–L894). The preview shows a **Preview for workspace** select over those workspaces, defaulting to `STABLE` and falling back to the first entry when `STABLE` is absent; with no workspaces the Preview button is disabled with the hint "This project has no workspaces to preview for." Changing the select marks a shown result stale and does not mark the form dirty. When no list is passed (the default scope), `loadPreviewWorkspaces` fetches `api.workspaces.list(projectId)` on the first preview.
  - Workspace level: the preview renders for that workspace.
- **REST error object in `api.js`:** thrown errors keep `message` and `status` exactly as today and gain optional `code` and `issues` properties, so existing callers and tests are unaffected.
- **CSS (`gui/public/css/styles.css`):** one small additive block — a `.scroll-region--bounded` modifier (`max-height` with `overflow: auto`) for the preview, `white-space: pre-wrap` on the preview `<pre>`, and a wrapping layout for the editor's `.form-actions` and the new selects inside a `max-width: 768px` rule, so the controls work at 375 px and 200 % zoom. No existing rule changes.
- **Templates view:** line endings and the Variables help, but no preview, because a template has no workspace to render for (see Out of Scope).
- **Synthesis cleanups:**
  - `normaliseTemplate`, `storeLabel` and `DEFAULT_STORE_LABEL` move to `gui/public/js/template-utils.js` (new), which breaks the import cycle.
  - The store-select filter (`ready && writable !== false`) becomes `selectableStores(stores)` in that module.
  - `templateContextLabel` gets the project name passed into `projectScope` (falling back to the ID when absent), rendered through `textContent`; the workspace scope keeps `Workspace "{ID}"`, since a workspace has no other name.
  - The from-template dialog reads `code === 'risk-acknowledgement-required'`, and its two edge cases (a non-409 resolve error clears `ackRequired`; a later successful resolve resets `conflict`) are fixed and tested.
  - The from-template dialog gains a `variable-usage` state. When the resolve or the submit answers `code: 'variable-usage'`, it shows a persistent explanation that the template uses variables not available here, listing each variable and its line in the template; **Create** stays disabled; the template select stays usable; and choosing another template clears the state. The existing `status` checks (409, 400) stay next to `code`.
  - The transfer dialog shows the server message for a `variable-usage` refusal, which names the variables (see Save-time validation); it gets no dedicated state.

**Trust (built-ins only).** The built-in values are IDs and paths (V6), and a built-in can never produce a `#!` line or a command. The existing classification on stored content therefore stays correct in MS03; a test pins that every built-in's safety class is `identifier` or `path`. Store-level variable definitions, and risk classification of content that custom variables can produce, are MS04 (named in its stub).

## Rationale

- **Render at write time, never store rendered content.** Values differ per workspace, and a stored rendering would turn one definition into many. Rendering in `writeCustomFiles` reaches every trigger through the existing choke point.
- **One pure engine with a lookup function.** Parser and renderer know nothing about stores, projects or templates, so they can be tested exhaustively with strings. A lookup function is the smallest interface that MS04's layer chain can satisfy.
- **A command registry instead of a hard-coded `showvar`.** The escaping rule (V4) is defined in terms of "known commands", so the set of known commands needs exactly one definition. Later commands are additive.
- **Self-describing built-in registry.** REST, the CLI and the GUI help all list built-ins; one array with descriptions and safety classes removes three hand-kept lists. The safety class makes the trust decision testable.
- **Validation in the managers, not in `validateCustomFileInput`.** Store parsing reuses that function, so putting the check there would silently drop stored files whose content fails it (V11). The managers share one exported `assertVariableUsage` and one predicate instead of two private copies, because MS04 must widen "known" in exactly those ten call sites.
- **Line-ending preset on create only, in the managers.** An update that never mentions line endings (a CLI description change, a REST client) must not convert a legacy file's endings behind the user's back. The owner's edit-time preset (V7) still applies through the GUI editor, where the select and its hint make the conversion visible before saving.
- **No chain composition in MS03.** The `VariableLookup` function type is the seam MS04 needs; a composition function with one source, and a reference lister with no caller, would be exports without a consumer, and MS04 runs next.
- **Leave a failed copy in place.** Deleting it could break a workspace that depends on the file; leaving it is visible in the error log and in `regenerate`'s output, and save-time validation prevents the common cause.
- **Returning a result from `regenerateWorkspace`.** "Fail loudly" needs a channel. A return value plus an error-log entry reaches the CLI, the GUI error badge and tests without changing the 21 call sites.
- **Line-ending setting as an optional field.** No schema bump and no fingerprint change for existing data; the absent value keeps today's policy, as the owner decided.
- **Moving the copy core to orchestration.** The CLI may not depend on the server layer for business logic, and parity drift already happened once. One function serving both is the durable fix, and MS04's cross-store variable choice extends it in one place. Its request type moves with it (`TemplateUseRequest`), so the fix is not undone by an orchestration import of a server type.
- **Error codes now.** This plan adds a second coded refusal (`variable-usage`) next to the risk gate, and MS04 adds a third (the cross-store variable choice). Codes keep the GUI off message text.

## Considered Alternatives

| Decision | Chosen Shape | Alternatives Considered | Trade-Off Summary |
|----------|--------------|-------------------------|-------------------|
| Where rendering happens | In `writeCustomFiles`, per workspace, through `renderCustomFileForWorkspace` | Render in `ProjectManager` on save and store per-workspace output; render in each REST/CLI caller | Stored renderings multiply data and go stale when a workspace is renamed; per-caller rendering duplicates logic and misses triggers such as store refresh |
| Engine shape | Pure parser + renderer with a `VariableLookup` function and a command registry | Regex replace of `{showvar: …}`; embedding a template library | A regex cannot express the backslash-parity escape rule or report line and column; a library adds a runtime dependency (the project vets every dependency) and syntax the owner did not want |
| Built-in names | Dotted (`$WORKSPACE.ID`) | Flat (`$WORKSPACE_ID`, the stub's first example) | Dotted names follow the owner's naming decision (Mailcode convention, dot as property access) and match the object syntax MS04 introduces; the stub's examples were illustrative |
| Failed render | Skip the file, keep the stale copy, log and return the failure | Delete the stale copy; write the unrendered content; throw and abort the whole regeneration | Deleting can break a working workspace; writing placeholders produces broken files silently; aborting blocks index files and other custom files for one bad file |
| Save-time check placement | Manager save paths, through one exported `assertVariableUsage(content, isKnown)` | Inside `validateCustomFileInput`; a private method on each manager; a separate `validateCustomFileForSave` stage | The store parser calls `validateCustomFileInput`, so stored files would disappear from a store; private copies duplicate the wiring MS04 must widen; a new save stage adds a concept with no second rule to justify it |
| Copy core request type | `TemplateUseRequest` owned by `template-use.ts` | Keep the server `CustomFileFromTemplateBody` as the parameter; put the core in a manager | The server type would leave orchestration depending on the server layer; a manager-owned core couples two managers |
| Lookup composition | `VariableLookup` type only; MS04 adds the chain | Ship `chainLookups` and `listVariableReferences` now | Both would have no MS03 caller, and MS04 (next in run order) may need a different shape for object variables |
| Preview transport | REST route rendering unsaved content | GUI-side renderer; preview only of saved files | A client renderer duplicates the engine and can drift; saved-only preview forces a save before checking, which the stub's "errors surface when a file is edited" rules out |
| Line-ending storage | Optional `LineEnding` field; managers preset on create; the GUI editor sends the shown value on edit | Required field with migration; derive from extension only; managers preset on every update | A required field needs a schema bump and changes fingerprints; extension-only is today's policy, which the owner chose to make configurable; preset on every update converts legacy files through unrelated CLI/REST edits |
| Own-write protocol placement | `StoreRegistry.runOwnWrite` used by every manager | Copy `withSnapshot` into `TemplateManager`; refresh from the routes | A copy is the third duplicate once MS04 lands; route-level refresh misses the CLI |
| Copy core placement | `src/orchestration/template-use.ts` | Keep in `src/server/`, import it from the CLI; leave the CLI duplicate | CLI importing server code inverts the layering; the duplicate already drifted (no workspace pre-check) |
| Template preview | Not offered (validation and syntax help only) | Render against a chosen project and workspace | A template has no owner; choosing one adds a project and workspace picker to the Templates view for a check the copy's own preview already offers |
| Milestone split | MS03 built-ins and engine; MS04 user-defined variables | One MS03 of about 19 WPs | Built-ins ship and work alone, so the cut is clean; one plan would exceed the 14-WP guideline (owner approved the split) |

## Pattern Alignment

- **Pure model modules with I/O elsewhere** — `src/models/variables/` follows `src/models/project/custom-file.ts` and `src/models/store/store-project-file.ts`.
- **Write choke point** — rendering goes into `writeCustomFiles` under `WorkspaceArtifactsOrchestrator` (`constraints.md` L147: never write a custom file outside `writeCustomFiles`).
- **Optional fields without schema bumps** — `LineEnding` follows `CustomFiles?`, `Directives?` (`src/models/project/project.types.ts`).
- **Fingerprint oracle** — step 1 follows `NO_TEMPLATES_FINGERPRINT` (`src/tests/folder-project-store.templates.test.ts` L16).
- **Typed errors translated by REST and CLI** — `CodedError` follows the `StoreUnavailableError` / `errorStatus` pattern (`src/errors.ts`, `src/server/requestUtils.ts`; insight e82f2caa).
- **CLI groups on the shared service graph with terminal-safe writers** — `src/cli/variables.ts` follows `src/cli/templates.ts`.
- **Thin route files per resource** — `src/server/routes/variables.ts` follows `src/server/routes/templates.ts`.
- **Editor options rather than forks** — the editor gains options (`noun`, `previewContent`, line endings), as `showExecutable` and `formatPathPreview` already are.
- **Typed inputs defined next to their consumer** — `TemplateUseRequest` follows `CustomFileInput` (`src/models/project/custom-file.ts`); the server body reader produces it, as route readers already produce model inputs.
- **Shared own-property util** — `hasOwnKey` stays in `src/utils/own-property.ts`, where both store files already import it; step 2's helper module imports it from there rather than re-exporting or copying it.
- **Exported scope-neutral validators** — `assertVariableUsage` and `validateFileLocation` follow the exported validators in `src/models/project/custom-file.ts` (L111–L159).
- **Departure:** `src/orchestration/template-use.ts` moves a route helper down into orchestration. It is justified because the CLI needs it and the layering forbids CLI → server business logic. `src/server/template-copy.ts` is removed, not kept as a re-export, and orchestration imports nothing from `src/server/`.
- **Departure:** `regenerateWorkspace` changes its return type from `void` to a result. This is additive for callers. It is justified by V2 (fail loudly needs a channel).

## Structural Improvements

| Structure | Observation | Decision | Reason |
|-----------|-------------|----------|--------|
| `src/orchestration/workspace-artifacts.ts` (`regenerateWorkspace`) | `writeCustomFiles`' result is discarded; failing files are invisible | Promoted to step 9 | Fail-loudly (V2) requires the channel |
| `src/orchestration/custom-files.ts` | Line endings and mode come from stored content | Promoted to step 9 | Rendered content must drive both (V9) |
| `src/models/file-definition.ts` (`applyLineEndingPolicy`) | Fixed policy, no per-file input | Promoted to step 5 (`applyLineEnding` wraps it) | V7; the policy stays the fallback for absent settings and repository files |
| `src/models/store/store-project-file.ts` / `store-template-file.ts` (`isRecord`, `errorMessage`, `readString`; `ProblemCollector` in the project file only) | Duplicated helpers; MS04 adds a third format. `hasOwnKey` is already shared through `src/utils/own-property.ts` and is not touched | Promoted to step 2 | Both files are touched for `LineEnding`; extracting before the third consumer (insight cdcc6460) |
| `src/models/project/custom-file.ts` (`validateCustomFileInput` path checks) | File-name and directory rules are inline in `validateCustomFileInput`; the preview body needs the same rules without label, description, reserved-name or collision checks | Promoted to step 10 | Extracting `validateFileLocation` gives the preview route the save rules without a second copy; the file is already touched in step 5 |
| `src/models/store/store-template-file.ts` (`FileName` validated after the stat probe) | MS01 security note (Low) | Promoted to step 2 | Same file, same step; validation before I/O is the codebase's guard order |
| `ProjectManager.withSnapshot` / `TemplateManager` writes | Own-write protocol private to one manager; template writes skip it | Promoted to step 7 | Synthesis item 3; MS04's variable writes need it too |
| `src/server/template-copy.ts` / `src/cli/templates.ts` (`handleUse`) | Copy core duplicated; CLI lacks the workspace pre-check | Promoted to step 8 | Synthesis item 4 |
| `src/server/requestUtils.ts` (`sendError`) | No machine-readable code; GUI matches message text | Promoted to step 3 | Synthesis item 5; this plan adds a second coded refusal |
| `src/models/template/template.manager.ts` / `src/cli/templates.ts` (`joinPath`) | Duplicates `joinRelativePath` | Promoted to step 8 | Synthesis item 8; both files are touched |
| `src/cli/custom-files.ts` (`handleTransfer`, `report()`) | `handleTransfer` duplicates `syncOwner`; "All workspaces are in sync" printed for workspace-scoped mutations | Promoted to step 12 | Synthesis items 8; the file gains `--line-ending` and `preview` |
| `gui/public/js/views/project-custom-files.js` ↔ `views/templates.js` | Static import cycle; duplicated store-select filter; `templateContextLabel` shows the project ID | Promoted to step 13 | Synthesis items 6, 8, 11; both views are touched |
| `gui/public/js/components/file-definition-editor.js` | Hard-coded "custom file" wording, visible in the Templates view | Promoted to step 14 | Synthesis item 7; the editor is the main GUI change |
| `gui/public/js/components/custom-file-from-template-dialog.js` | `/acknowledg/i` match; two state edge cases | Promoted to step 13 | Synthesis items 5 and 9; the dialog switches to codes |
| `src/server/routes/templates.ts` (per-store routes fall back to 400, merged list to 500) | Inconsistent fallback status | Rejected | Changing fallbacks alters existing client-visible statuses for no user-facing gain; the routes switch to `sendErrorFrom` with their current fallbacks unchanged. Listed in Deferred Items |
| `src/server/routes/workspaces.ts` (`registerWorkspaceRoutes` positional `undefined` placeholders) | Options object would be cleaner | Rejected | This plan adds no parameter to it (the preview route uses `config` and `projectManager`, already passed); refactoring 30+ test constructions has no consumer here |
| `src/models/template/template.manager.ts` (`StoreRegistry.listStores()/getBackend()` rebuild per call) | O(stores) rebuilds per manager call | Rejected | Rendering uses built-ins only and never touches the registry in MS03; MS04, whose store-level lookups do, owns it (named in its stub) |
| `gui/public/js/views/project-custom-files.js` (`EXECUTABLE_EXTENSIONS`) | Client copy of the heuristic, for the editor hint | Rejected | The hint is advisory and pre-dates templates; the preview now reports the server's `executable` for rendered content, which is the authoritative answer; removing the hint is cosmetic |
| `gui/public/css/styles.css` (separate `max-width: 768px` blocks) | Consolidation candidate | Rejected | This plan adds only a small additive block for the editor's new controls (step 14) and changes no existing rule; consolidating the existing blocks touches unrelated views. Listed in Deferred Items |
| `gui/public/js/views/project-custom-files.js` (`projectScope(projectId)` with the ID only, used as a default argument) | The scope cannot show the project name or offer the workspace list that `project-detail.js` already loaded | Promoted to step 13 | `projectScope` becomes exported with an optional `{ projectName, workspaces }` context, and `project-detail.js` passes it; the label and the preview workspace select both need it |
| `src/server/custom-file-body.ts` (`CustomFileFromTemplateBody`) | Server-owned request shape that the moved copy core would otherwise import | Promoted to step 8 | Replaced by the orchestration-owned `TemplateUseRequest` (review 2026-12-17) |

## Synthesis Items Carried

The MS01 synthesis (`docs/agents/plans/2026-12-17-file-templates/synthesis.md`, Deferred & Follow-Up Items) is distributed as follows; each promoted item names its step.

| Synthesis item | Where |
|----------------|-------|
| 1–2. 375 px browser check and manual end-to-end run | Human Actions (After the run, combined with this plan's own GUI check) |
| 3. Own-write protocol for template mutations | Step 7 |
| 4. CLI `use` / REST from-template parity; `save`/`use` flags in `api-surface.md` | Steps 8 and 16 |
| 5. Machine-readable code for the acknowledgement 400 | Steps 3, 8, 13 |
| 6. `normaliseTemplate`/`storeLabel` utils module (import cycle) | Step 13 |
| 7. Editor noun option | Step 14 |
| 8. Shared helpers: store-select filter (13), `joinPath` (8), `handleTransfer`/`report()` (12), `isRecord`/`readString` (2), shared custom-file route-test mock (11) | Steps as named |
| 8. Shared `StorePreview` builder for CLI tests | MS04 stub (MS04 extends `StorePreview`) |
| 9. Tests: unparseable template vs fingerprint (step 1/5), 409 on from-template and per-store routes, auto-executing gate route test, malformed JSON on `from-custom-file` (step 11), dialog edge cases and save-as-template view glue (step 13) | Steps as named |
| 9. Tests: classifier backslash/extensionless shebang, multi-project fixture, stray-file orphan case | Deferred Items (code not touched) |
| 10. `max-width: 768px` consolidation | Deferred Items |
| 11. Project name in `templateContextLabel` | Step 13 |
| Security: `removeTemplate` recursive `rmSync` TOCTOU | MS02 stub (template deletion with linked instances touches it) |
| Security: `FileName` validated after the stat probe | Step 2 |
| Reviewer: per-store 400 vs 500 fallback | Deferred Items |

## Detailed Steps

1. **Capture the oracles (no dependencies; runs before any other step).** Add committed constants in `src/tests/fixtures/ms03-oracles.ts` (new), computed on the unchanged code:
   - (a) `FOLDER_STORE_WITH_FILES_FINGERPRINT`: the `computeContentFingerprint()` of a folder-store fixture built with `src/tests/fixtures/folder-store-fixture.ts`. The fixture holds a project with project-level and workspace-level custom files and two templates, none with a `LineEnding`.
   - (b) `WRITE_GOLDEN`: the bytes and POSIX modes that `writeCustomFiles` writes for a fixture set covering `.bat`, `.cmd`, `.sh`, a shebang file without an extension, CRLF plain text, LF plain text, JSON with `{` braces, shell with `\{`, and a LaTeX snippet. Bytes are stored base64.

   Capture with a one-off helper in the style of `src/tests/fixtures/capture-golden.ts`. Pinning tests in `src/tests/ms03-oracles.test.ts` (new) assert both against the current code now and keep asserting them after every later step. The fixtures live in the repository's test tree, which no step cleans. The pinned constants in `src/tests/fixtures/ms03-oracles.ts` are never edited after this step. The only permitted later edit to the pinning test is the one named in step 9 (the `writeCustomFiles` call site).
2. **Extract shared store-format helpers** into `src/models/store/store-format-helpers.ts` (new): `isRecord`, `errorMessage`, `readString` and `ProblemCollector`. `isRecord`, `errorMessage` and `readString` exist as local copies in both store files; `ProblemCollector` exists only in `store-project-file.ts` and moves so MS04's third format can use it. The two `readString` copies differ in shape (the project file's reports into a `ProblemCollector`, the template file's returns an `Error`): the shared module keeps both behaviours under distinct, documented names rather than forcing one shape on both, so neither file's behaviour changes. `store-project-file.ts` and `store-template-file.ts` import them and drop their local copies. `hasOwnKey` is not part of the extraction: both files already import it from `src/utils/own-property.ts`, and they keep doing so (the new module imports it from there too). While there, move the `FileName` validation in `store-template-file.ts` before the content stat probe. There is no behaviour change, so `store-project-file.test.ts`, `store-template-file.test.ts` and step 1's oracles stay green.
3. **Error codes.** In `src/errors.ts`, add `CodedError` and `VariableIssueError` (code `variable-usage`, `issues: VariableIssue[]`, importing only the `VariableIssue` type) and `RiskAcknowledgementRequiredError` (code `risk-acknowledgement-required`). In `src/server/requestUtils.ts`, add `sendErrorFrom(res, err, fallback, defaultMessage)`. The `VariableIssue` interface is declared in `src/models/variables/variable-issue.ts` (new, types only, created in this step); `errors.ts` imports it with `import type`, and the engine (step 4) imports it too.
4. **Variable engine** (new, pure): `src/models/variables/variable-names.ts`, `variable-commands.ts` (`showvar`), `variable-syntax.ts`, `variable-renderer.ts` (`renderVariableContent`), `variable-usage.ts` (`validateVariableUsage`, `assertVariableUsage`), as described in Approach. No chain composition and no reference lister are built (MS04 adds them). It implements V1, V3, V4, V5 and V8 exactly, with line and column on every issue. There is no I/O and no imports outside `src/models/variables/`, `src/models/file-definition.ts` and, for `assertVariableUsage`, `VariableIssueError` from `src/errors.ts`.
5. **Built-in registry and line-ending model.**
   - Add `src/models/variables/builtin-variables.ts` (V6).
   - In `src/models/file-definition.ts`, add `LineEndingSetting`, `defaultLineEndingFor` and `applyLineEnding`.
   - Add `LineEnding?` to `CustomFile`, `CustomFileInput` and `FileTemplate`. `validateCustomFileInput` validates it when present.
   - Store formats: `customFileRecord` / `parseCustomFiles` / `fingerprintFile` in `store-project-file.ts` handle the field only when present. Do the same in `serialiseTemplate` / `parseTemplate` / `computeTemplateFingerprint` in `store-template-file.ts`, and in the `file-templates.json` read and write in `default-project-store.ts`.
   - Step 1's fingerprint oracle must stay equal. Add a test that a store with one file carrying `LineEnding` changes the fingerprint, and a test that an unparseable template does not affect the fingerprint (synthesis item 9).
6. **Save paths.**
   - `ProjectManager`:
     - Apply `defaultLineEndingFor(FileName)` when the input omits `LineEnding` in `addCustomFile` and `addWorkspaceCustomFile`. In `updateCustomFile` and `updateWorkspaceCustomFile`, an omitted value keeps the stored one (absent stays absent) and a supplied value replaces it. `transferCustomFile` and `createCustomFileFromTemplate` carry the source value unchanged; `FileTemplate.LineEnding` becomes the copy's value.
     - Call the exported `assertVariableUsage(content, isBuiltinVariableName)` in all six save paths (V11).
   - `TemplateManager`: apply the preset in `create` (an `update` that omits the value keeps the stored one; `createFromCustomFile` carries the file's value), and call the same `assertVariableUsage(content, isBuiltinVariableName)` in `create`, `update`, `createFromCustomFile` and `resolveForUse`.
7. **Own-write protocol.** Add `StoreRegistry.runOwnWrite(storeId, action)`. `ProjectManager.withSnapshot` delegates to it, and `TemplateManager`'s four mutations write through it; widen `TemplateManagerRegistry`. Test: an own template create, update and delete in a folder store leaves `contentChangedSinceReview` false, while a foreign edit of a template file still sets it.
8. **Template use core.**
   - Move `copyTemplateIntoOwner` and its result types to `src/orchestration/template-use.ts`, and delete `src/server/template-copy.ts`. The gate throws `RiskAcknowledgementRequiredError`.
   - Define `TemplateUseRequest` in `template-use.ts` as the function's request parameter. `readCustomFileFromTemplateBody` (`src/server/custom-file-body.ts`) returns a `TemplateUseRequest`; `CustomFileFromTemplateBody` is removed, or kept only as an alias of it where a server consumer still names it. No file under `src/orchestration/` imports from `src/server/`.
   - `routes/projects.ts` and `routes/workspaces.ts` import from the new module.
   - `paralizer templates use` builds a `TemplateUseRequest` from its flags and calls it, and `--dry-run` stays separate. The CLI maps `RiskAcknowledgementRequiredError` to its existing `--yes` message.
   - Replace both `joinPath` copies (`template.manager.ts`, `cli/templates.ts`) with `joinRelativePath`.
9. **Rendering in the write path.**
   - Add `src/orchestration/custom-file-rendering.ts`.
   - `writeCustomFiles(projectsFolder, projectId, workspaceId, files, repositoryIds, lookup)` writes rendered content and mode, and fills `failed`.
   - `WorkspaceArtifactsOrchestrator.regenerateWorkspace` builds `builtinLookup(...)`, returns `WorkspaceRegenerationResult` and logs failures through `errorLogManager` (`Severity: 'error'`, `Source: 'custom-files'`, `Operation: 'render'`, `Context: { ProjectId, WorkspaceId, Path }`, the message naming the file and the variable).
   - `regenerateProject` returns the aggregated results.
   - `StoreMaterializeOrchestrator.regenerateStore` (`src/orchestration/store-materialize-orchestrator.ts`) reads each `regenerateWorkspace` result and appends its failures to a new `renderFailures: { workspaceId: string; path: string; message: string }[]` field on `StoreRegenerateProjectResult` (always present, empty when none). A workspace with render failures still counts as `refreshed`: the other files were written, and `failed` keeps meaning "regeneration threw". The error-log entries come from `regenerateWorkspace`; `regenerateStore` does not log them a second time.
   - `src/cli/regenerate.ts`: in project and workspace mode, it reads the `WorkspaceRegenerationResult` of each `regenerateWorkspace` call; in `--store` mode, it reads `renderFailures`. In both, each failure prints as `<project>/<workspace>: render failed: <path>: <message>` after the workspace's line, and any failure makes the command exit `EXIT_SYNC_FAILED` (2), as a thrown workspace failure does. `REGENERATE_HELP` names render failures in its exit-code line. The `RegenerateCliDeps` picks stay as they are.
   - Step 1's write golden must stay equal. Because `writeCustomFiles` gains the required `lookup` parameter, update the call site in `src/tests/ms03-oracles.test.ts` to pass a built-in lookup (`builtinLookup({ projectsFolder, projectId, workspaceId })` for the fixture's own values). That call site is the only permitted edit to the oracle test; the pinned constants in `src/tests/fixtures/ms03-oracles.ts` and the assertions stay untouched.
10. **REST: model surface.**
    - `custom-file-body.ts` reads `lineEnding`. Custom-file and template routes answer through `sendErrorFrom`.
    - In `src/models/project/custom-file.ts`, extract the file-name and directory checks of `validateCustomFileInput` into the exported `validateFileLocation(fileName, directory): { fileName, directory }`; `validateCustomFileInput` calls it, with no behaviour change (its existing tests stay green).
    - Add `readCustomFilePreviewBody` to `custom-file-body.ts`, applying the preview body rules of Approach → REST (types, `lineEnding` value, `validateFileContent`, `validateFileLocation`; no label or description; 400 on any violation).
    - Add the two preview routes in `routes/projects.ts` and `routes/workspaces.ts` (registered before the `:fileId` routes), each reading its body through `readCustomFilePreviewBody` and building a synthetic file from the body (its `LineEnding` exactly the body's `lineEnding`, absent when absent) and calling only `renderCustomFileForWorkspace` with `builtinLookup` for the requested workspace. The route does not call `applyLineEnding` itself; the renderer already does.
    - Add `src/server/routes/variables.ts` with `GET /api/variables/builtins`, registered in `src/server/index.ts`.
11. **REST: tests and route-test helper.**
    - Add `src/server/__tests__/helpers/mock-custom-file-owner.ts` (new, `**Consumers**`/`**Exports**` JSDoc), shared by the custom-file, transfer and from-template route tests in `projects.test.ts` and `workspaces.test.ts`.
    - Add route tests for:
      - preview (ok, issues, unknown workspace 404) and `lineEnding` round trip;
      - preview body rejections (400): missing `content` or `fileName`, missing `workspaceId` at project level, an invalid `lineEnding` value, a `fileName` with a separator or `..`, an absolute `directory`, content over 256 KB, content with a NUL byte; and acceptance of a body with no label or description;
      - 400 `variable-usage` with `issues`;
      - 400 `risk-acknowledgement-required` with code;
      - 409 on the from-template routes and the per-store template routes;
      - the auto-executing path gate;
      - malformed JSON on `from-custom-file`;
      - `GET /api/variables/builtins`.
12. **CLI.**
    - Add `--line-ending` on `custom-files add|update` and `templates add|update`, and add `custom-files preview`.
    - Add the new `src/cli/variables.ts` (`builtins`; deps wrapped with `terminalSafeWriters()`; required `stdoutIsTerminal`), registered in `src/index.ts` with a top-level help line.
    - `list`/`show`/`--json` carry `LineEnding`.
    - Usage-check failures print issues.
    - `handleTransfer` uses `syncOwner`, and `report()` prints "The workspace is in sync." for workspace-scoped mutations.
    - Update the help texts.
13. **GUI: shared modules and the from-template dialog.**
    - Add `gui/public/js/template-utils.js` (new) with `DEFAULT_STORE_LABEL`, `storeLabel`, `normaliseTemplate` and `selectableStores`. Both views import from it, which ends the cycle.
    - `projectScope` becomes exported as `projectScope(projectId, { projectName?, workspaces? } = {})`; `project-detail.js` passes the project name and the workspace list it already loads into `buildCustomFilesSection`. `templateContextLabel` uses the name, falling back to the ID.
    - `custom-file-from-template-dialog.js` checks `code`, its two edge cases are fixed, and it gains the `variable-usage` state described in Approach (persistent explanation listing variables and lines, **Create** disabled, template select usable, cleared on template change).
    - `api.js` exposes `code` and `issues` on thrown API errors, keeping `message` and `status` unchanged.
    - Tests: `template-utils.test.mjs`; dialog edge-case tests and the `variable-usage` state (shown on resolve and on submit, Create disabled, cleared on template change); `openSaveAsTemplateDialog` glue tests (store-list failure toast, filtering); `projectScope` label with and without a name.
14. **GUI: editor features.**
    - `file-definition-editor.js` gains, as specified in Approach → GUI:
      - the line-ending select (always sent; follow-until-touched for new and setting-less files only; visible legacy hint; CRLF-on-executable warning; part of `snapshot()`);
      - the Variables `<details>` disclosure (lazy fetch on first open, module-level cache, error with Retry, escape syntax shown);
      - the optional Preview (`previewContent` option) with its busy, stale, out-of-order, issues, transport-error and status-line behaviour, in a bounded focusable region;
      - the `noun` option driving the default title, the discard confirmation and the save and delete fallbacks (`newTitle` still overrides the title);
      - save-time `variable-usage` issues listed in the existing `formError` (`role="alert"`) with focus moved to it.
    - `api.js` gains `api.variables.builtins()` and `previewCustomFile` / `previewWorkspaceCustomFile`.
    - `project-custom-files.js` and `workspace-custom-files.js` pass `previewContent` (the project level with the **Preview for workspace** select, default `STABLE`, fallback to the first workspace, disabled with a hint when there are none), and `templates.js` passes `noun: 'template'` without preview.
    - `gui/public/css/styles.css` gains the small additive block named in Approach (bounded preview modifier, `pre-wrap`, wrapping actions and selects at narrow widths).
    - Accessibility: every new control has a visible label; the preview region is focusable with an accessible name naming the workspace; only a short preview status is announced through one `aria-live="polite"` element; save refusals use the existing `role="alert"` form error.
    - Tests are added beside each module (see Test Plan).
15. **Engine and integration tests** (see Test Plan). These cover the parser, renderer, escape table, byte-identical property, built-in registry, line-ending functions, save-path checks and write-path rendering, plus a test proving a CLI and REST from-template copy produce identical results.
16. **Documentation** (see Documentation Updates), including the `templates save|use` flags in `api-surface.md` (synthesis item 4).
17. **Exit gate.**
    - Run `npm run build`, `npm test` and `npm run test:gui`.
    - Delete stale `dist/tests/*.test.js` files whose source was removed before judging failures (insight 6729bdbf); `src/server/template-copy.ts` moves in step 8, so check for `dist/server/template-copy.js` and its test output too.
    - Step 1's oracles pass unchanged.
    - Where the `ai-insights-browser` command is available to the pipeline, open the GUI at its documented local address and check the editor's new controls (line-ending select and hints, Variables disclosure, Preview with workspace select and status line) at 375 px and at 200 % zoom, recording what was checked in the pipeline summary. Where it is not available, record that; Human Action 1 covers the check either way.

## Dependencies

- Step 1 has no dependencies and runs first. Steps 2, 5 and 9 depend on it, because their changes must keep its oracles equal.
- Step 2 → 5 (store formats change after the helpers move).
- Step 3 → 4 → 5 → 6 → 9.
- Step 7 is independent of 3–6, and step 6's template writes must merge on top of it (sequence 7 before 6 if they run in one stream).
- Step 3 → 8; step 8 → 10, 12.
- Steps 9 and 10 depend on 4 and 5. Step 9 → 10: the preview routes import `renderCustomFileForWorkspace` from `src/orchestration/custom-file-rendering.ts`, which step 9 creates, so the two steps never run in parallel. Step 11 depends on 10 (and therefore on 9).
- Step 12 depends on 6, 8 and 9. Step 13 depends on 10. Step 14 depends on 10 and 13.
- Step 15 is per step, and its integration part needs 9–12. Step 16 depends on all code steps, and step 17 on everything.

## Required Components

- New: `src/models/variables/variable-issue.ts`, `variable-names.ts`, `variable-commands.ts`, `variable-syntax.ts`, `variable-renderer.ts`, `variable-usage.ts`, `builtin-variables.ts`.
- New: `src/models/store/store-format-helpers.ts`; `src/orchestration/custom-file-rendering.ts`; `src/orchestration/template-use.ts`; `src/server/routes/variables.ts`; `src/cli/variables.ts`; `gui/public/js/template-utils.js`; `src/server/__tests__/helpers/mock-custom-file-owner.ts`; `src/tests/fixtures/ms03-oracles.ts`.
- Removed: `src/server/template-copy.ts`.
- Modified:
  - Model layer: `src/errors.ts`, `src/models/file-definition.ts`, `src/models/project/custom-file.ts`, `src/models/project/project.manager.ts`, `src/models/template/file-template.ts`, `src/models/template/template.manager.ts`.
  - Store layer: `src/models/store/store-project-file.ts`, `store-template-file.ts`, `default-project-store.ts`, `store-registry.ts`.
  - Orchestration: `src/orchestration/custom-files.ts`, `workspace-artifacts.ts`, `store-materialize-orchestrator.ts`.
  - Server: `src/server/requestUtils.ts`, `custom-file-body.ts`, `index.ts`, `routes/projects.ts`, `routes/workspaces.ts`, `routes/templates.ts`.
  - CLI: `src/cli/custom-files.ts`, `templates.ts`, `regenerate.ts`, `src/index.ts`.
  - GUI: `gui/public/js/api.js`, `components/file-definition-editor.js`, `components/custom-file-from-template-dialog.js`, `views/project-custom-files.js`, `views/project-detail.js`, `views/workspace-custom-files.js`, `views/templates.js`, `gui/public/css/styles.css`.

## Assumptions

- MS01 is implemented as recorded in its synthesis (19/19 WPs); the files cited in the research brief exist on `feature/custom-files-copy-move`.
- No release happens between MS03 and MS04 (owner: milestones split work, nothing ships between them), so the interim "user-defined variables are not available yet" message is never seen by users of a release.
- `config.projectsFolder` is the user's own configured path; `$PROJECTS_FOLDER` and the path built-ins expose nothing the user did not configure.

## Constraints

- Stored content is never rewritten by rendering; the store fingerprint of a store without `LineEnding` values must not change (AC-02).
- Repository-level files keep today's behaviour exactly (no rendering, no line-ending setting).
- No new runtime dependency.
- All relative imports carry `.js`; model code does not import orchestration or server code.

## Out of Scope

- User-defined variables (store, project and workspace layers; object variables; their management, trust coverage and the cross-store copy choice). They form MS04 (`file-templates-ms04-custom-variables`), split out at this finalization with owner approval.
- Template preview rendering. A template has no workspace to render for; validation and syntax help cover authoring, and the copy's own preview renders it in place.
- Variables in repository-level files. These are narrow-use, gitignored local files (D5), and the owner scoped variables to custom files.
- Rebuilding Mailcode's control structures or full command set. The owner wants only a simple command syntax; later commands are additive registry entries.
- Free-text built-ins such as `$PROJECT.NAME`, which the owner excluded under the trust decision (V6).
- Linked instances, which are MS02.

## Human Actions

| # | Action | When | Why an agent cannot do it |
|---|--------|------|---------------------------|
| 1 | In a real browser at 375 px and 200 % zoom, check: MS01's dialogs (from-template, credential wizard, store materialize, save-as-template, transfer, store connect), the Templates delete confirmation and the row-action menu; this plan's editor line-ending select, Variables disclosure and preview region; and one end-to-end run (create a file with `{showvar: $WORKSPACE.ID}`, preview, save, regenerate, inspect the workspace copy) | After the run | No pipeline has browser tooling; MS01 synthesis items 1–2 are still open |
| 2 | Finalize MS04 with the Planner, passing this plan's `synthesis.md` | After the run | Finalizing is a new Planner session that a person starts |

## Acceptance Criteria

- AC-01: `renderVariableContent` renders `{showvar: $NAME}` with the looked-up value and implements the V4 escape table exactly (0–4 backslashes before a known command; escaped command with `\}` and `\"`).
- AC-02: Step 1's oracles hold after all steps: the pinned folder-store fingerprint is unchanged, and `writeCustomFiles` writes byte-identical content and identical modes for every golden file (V5). The pinned constants and the test's assertions are unchanged since step 1; the only edit to `src/tests/ms03-oracles.test.ts` is step 9's `writeCustomFiles` call site, which passes a built-in lookup.
- AC-03: An undefined variable, a syntax error or an output over 256 KB makes the renderer return issues with line, column and variable name; `writeCustomFiles` skips that file, keeps any existing copy, and reports it in `failed`.
- AC-04: `regenerateWorkspace` returns the failures and logs each to the error log (`Source: 'custom-files'`, `Operation: 'render'`). `regenerateStore` carries them in `StoreRegenerateProjectResult.renderFailures` without logging them again. `paralizer regenerate` prints them and exits 2 in all three modes: project, single workspace and `--store`.
- AC-05: The five built-ins resolve to the workspace ID, workspace folder, project ID, project folder and projects folder; every registry entry has safety class `identifier` or `path`, and no name starts with `CUSTOM_`.
- AC-06: Saving (add, update, both scopes, transfer, from-template) and template create, update, save-as and `resolveForUse` reject content with a syntax issue or an unknown variable with `VariableIssueError`, whose message names each offending variable and its line; both managers do so through the single exported `assertVariableUsage`; a `CUSTOM_` name is rejected with a message saying user-defined variables are not available yet; the folder-store parser still loads such stored content.
- AC-07: `LineEnding` is optional on custom files and templates; omitted on create it becomes `defaultLineEndingFor(FileName)`; omitted on update it keeps the stored value (absent stays absent); explicit values win; transfers and template copies carry the source value (absent stays absent); a file without the setting is written with `applyLineEndingPolicy`, one with it is written with exactly LF or CRLF.
- AC-08: The executable bit is derived from the rendered content.
- AC-09: An own template create, update or delete in a folder store does not set `contentChangedSinceReview`; a foreign change still does.
- AC-10: `paralizer templates use` and the from-template routes share `copyTemplateIntoOwner` from `src/orchestration/template-use.ts`, which takes an orchestration-owned `TemplateUseRequest`; no file under `src/orchestration/` imports from `src/server/`; the CLI refuses an unknown workspace before reading the template; `src/server/template-copy.ts` no longer exists.
- AC-11: REST refusals for the risk gate and the usage check carry `code` (`risk-acknowledgement-required`, `variable-usage`) and, for the latter, `issues`; the from-template dialog relies on `code`, not on message text, and on `variable-usage` shows the variables and lines, keeps **Create** disabled and clears the state when another template is chosen; `api.js` errors keep `message` and `status` and add `code` and `issues`.
- AC-12: Both preview routes render unsaved content for a workspace through `renderCustomFileForWorkspace` alone (no second line-ending pass), with the body's `lineEnding` used as given, and answer issues as `{ ok: false, issues }`; a preview body needs no label or description, and is rejected with 400 when its types, `lineEnding` value, content (size, NUL byte) or file location (the `validateFileLocation` rules shared with `validateCustomFileInput`) are invalid; `GET /api/variables/builtins` lists the registry and the `showvar` usage.
- AC-13: The CLI offers `--line-ending` on `custom-files add|update` and `templates add|update`, `custom-files preview`, and `paralizer variables builtins`, all through terminal-safe writers; workspace-scoped mutations report "The workspace is in sync."
- AC-14: The GUI editor shows a labelled line-ending select that follows the file name only for new and setting-less files until touched, shows a visible hint on setting-less files and a warning for CRLF on an executable file, and is part of dirty tracking; a Variables `<details>` help listing the built-ins and the escape syntax, with a failure message and Retry; a Preview for custom files (with a **Preview for workspace** select at project level, default `STABLE`) that is busy while running, ignores out-of-order answers, marks a shown result stale on any input change, shows the server's line-ending and executable status, and renders in a bounded focusable region; save-time usage issues in the `role="alert"` form error; and template wording (title, discard, error fallbacks) in the Templates view; all controls are keyboard-operable and labelled.
- AC-15: `project-custom-files.js` and `templates.js` no longer import each other; the store-select filter has one definition; `templateContextLabel` shows the project name passed by `project-detail.js`, falling back to the ID.
- AC-16: `store-project-file.ts` and `store-template-file.ts` use `store-format-helpers.ts`; template `FileName` is validated before any filesystem probe.
- AC-17: `npm run build`, `npm test` and `npm run test:gui` pass with zero failures.

## Testing Strategy

The engine is pure, so it is tested exhaustively with string tables (escape parity, byte identity, boundaries, line and column). Model changes are tested at the manager level with the existing in-memory and fixture stores. Fingerprint stability and write output are pinned by step 1's oracles, captured before any change. Orchestration is tested against temp workspace folders with exit cleanup handlers (`AGENTS.md` section 4). REST is tested with the existing mock-based route tests and a shared helper; the CLI with the existing deps-injection tests; the GUI with `*.test.mjs` beside each module. Real-browser checks are a human action.

## Test Plan

- `src/tests/ms03-oracles.test.ts` (new) — pinned fingerprint and write golden equal the captured constants — AC-02
- `src/tests/variable-syntax.test.ts` (new) — the escape table for 0–4 backslashes, unknown commands and stray braces untouched, malformed commands report line and column, `\"` in parameters — AC-01, AC-03
- `src/tests/variable-usage.test.ts` (new) — `validateVariableUsage` issues for syntax and unknown names, `CUSTOM_` message, `assertVariableUsage` throws `VariableIssueError` whose message names each variable and line and passes silently for known names — AC-06
- `src/tests/variable-renderer.test.ts` (new) — substitution, undefined variable issue names the variable, output over 256 KB fails, files without commands return the identical string (property test over the step 1 fixture set and random ASCII with braces and backslashes) — AC-01, AC-02, AC-03
- `src/tests/variable-names.test.ts` (new) — V3 name rules, `CUSTOM_` detection — AC-05, AC-06
- `src/tests/builtin-variables.test.ts` (new) — values for a sample context, safety classes, no `CUSTOM_` names, registry order stable — AC-05
- `src/tests/file-definition.line-endings.test.ts` (new) — `defaultLineEndingFor` table, `applyLineEnding` for `lf`/`crlf`/`undefined` including mixed endings — AC-07
- `src/tests/store-format-helpers.test.ts` (new) — helpers behave as the removed copies; `store-template-file.test.ts` extended: `FileName` rejected before probe — AC-16
- `src/tests/store-project-file.test.ts`, `store-template-file.test.ts`, `default-store-templates.test.ts` (extended) — `LineEnding` round trip, absent field not written, invalid value reported as a problem, fingerprint changes only when present, unparseable template does not affect the fingerprint — AC-02, AC-07
- `src/tests/project.manager.test.ts`, `project.manager.template.test.ts`, `custom-file-transfer.test.ts` (extended) — preset on create, an update without the field keeps a stored value and keeps an absent one absent, explicit wins, carry on transfer and template copy, `VariableIssueError` on all six save paths, `CUSTOM_` message — AC-06, AC-07
- `src/tests/template.manager.test.ts` (extended) — preset on create only (update without the field keeps the stored value); usage check on create, update, save-as and `resolveForUse`; own-write protocol (with `store-registry.test.ts` for `runOwnWrite`) — AC-06, AC-09
- `src/tests/folder-project-store.test.ts` (extended) — stored content with a bad command still loads — AC-06
- `src/tests/custom-files.test.ts` (extended) — rendered write, failed file skipped and existing copy kept, mode from rendered content, LF/CRLF settings, repository-folder create-only rule unchanged — AC-03, AC-07, AC-08
- `src/tests/project-orchestrator.test.ts` or a new `src/tests/workspace-artifacts.render.test.ts` — `regenerateWorkspace` returns failures and logs them with the specified fields — AC-04
- `src/tests/template-use.test.ts` (new) — the moved core taking a `TemplateUseRequest`: gate error type and code, workspace 404 before template read, created value equals resolution; a source scan asserts no file under `src/orchestration/` imports from `src/server/` — AC-10, AC-11
- `src/tests/cli-templates.test.ts` (extended) — `use` through the shared core, unknown workspace refused, `--yes` message, `--line-ending` — AC-10, AC-13
- `src/tests/cli-custom-files.test.ts` (extended) — `--line-ending`, `preview` (ok and issues, `--for` default `STABLE`), workspace-scoped sync message, transfer sync through `syncOwner` — AC-13
- `src/tests/cli-variables.test.ts` (new) and `cli-help.test.ts` (extended) — `variables builtins` output escaped through the sink; top-level help lists the group — AC-13
- `src/tests/cli-regenerate.test.ts` (extended) — render failures printed and exit code 2 in project, workspace and `--store` mode (fake `regenerateWorkspace` returning failures, fake `regenerateStore` returning `renderFailures`); a run without failures still exits 0 — AC-04
- `src/tests/store-materialize-orchestrator.test.ts` (extended) — `regenerateStore` copies a workspace's render failures into `renderFailures`, keeps that workspace in `refreshed`, answers an empty array when there are none, and adds no error-log entry of its own for them — AC-04
- `src/server/__tests__/routes/projects.test.ts`, `workspaces.test.ts` (extended, via the new helper) — preview routes (a CRLF body renders CRLF exactly once; an absent `lineEnding` answers `null` and the legacy policy; the rendered content equals what `writeCustomFiles` writes for the same file), `lineEnding` body and response, `variable-usage` 400 with issues, `risk-acknowledgement-required` code, 409 on from-template, auto-executing gate, static preview route not shadowed by `:fileId`, preview body rejections (missing fields, invalid `lineEnding`, unsafe file name or directory, oversize or NUL content) and a body without label or description accepted — AC-07, AC-11, AC-12
- `src/tests/custom-files.test.ts` (extended; it holds the existing `validateCustomFileInput` tests) — `validateFileLocation` accepts and rejects the same names and directories `validateCustomFileInput` does, and `validateCustomFileInput` behaviour is unchanged — AC-12
- `src/server/__tests__/routes/templates.test.ts` (extended) — 409 on per-store routes, malformed JSON on `from-custom-file`, coded usage errors — AC-11
- `src/server/__tests__/routes/variables.test.ts` (new) — builtins listing — AC-12
- `gui/public/js/template-utils.test.mjs` (new) — `storeLabel`, `normaliseTemplate`, `selectableStores` — AC-15
- `gui/public/js/components/custom-file-from-template-dialog.test.mjs` (extended) — code-based checkbox reveal, the two edge cases, project name in context, `variable-usage` state on resolve and on submit (variables and lines shown, Create disabled, template select usable, cleared on template change) — AC-11, AC-15
- `gui/public/js/views/project-custom-files.test.mjs` (extended) — `openSaveAsTemplateDialog` glue (failure toast, filtering); `projectScope` label with a name and the ID fallback; project-level preview workspace select (default `STABLE`, fallback to the first workspace, disabled with a hint when empty, select change marks the result stale without marking the form dirty) — AC-14, AC-15
- `gui/public/js/components/file-definition-editor.test.mjs` (extended) — AC-14:
  - line endings: value always in the payload; follows the file name for new and setting-less files until touched, never for a file with a stored setting; cleared extension gives LF; visible hint on setting-less files; CRLF warning for a `.sh` or `#!` file; select change marks the form dirty;
  - Variables help: fetched once on first open and cached, failure message with Retry, escape syntax shown;
  - preview: button busy during a request, an earlier slow response does not overwrite a later one, stale marker after content/file name/directory/line-ending changes, issues list, transport error shown, status line from the server's `lineEnding` and `executable`, only the short status is in the live region, content set through `textContent`;
  - save-time `variable-usage` issues in the `role="alert"` form error with focus moved there;
  - `noun` drives the default title, discard confirmation and both fallbacks, and `newTitle` overrides the title.
- `gui/public/js/views/templates.test.mjs`, `workspace-custom-files.test.mjs` (extended) — template noun in title, discard confirmation and fallbacks (no string says "custom file") and no preview; workspace preview binding — AC-14
- `gui/public/js/api.*.test.mjs` (new `api.variables.test.mjs`) — builtins and preview calls, `code`/`issues` added to errors while `message` and `status` are unchanged — AC-11, AC-12
- Exit gate — `npm run build`, `npm test`, `npm run test:gui` — AC-17

## Documentation Updates

- `docs/agents/project-manifest/project-folder-structure.md` — `src/models/variables/`, `store-format-helpers.ts`, `custom-file-rendering.ts`, `template-use.ts` (and removal of `src/server/template-copy.ts`), `routes/variables.ts`, `cli/variables.ts`, `gui/public/js/template-utils.js`.
- `docs/agents/project-manifest/api-surface.md`:
  - every new export (engine including `assertVariableUsage`, registry, `LineEndingSetting`, `applyLineEnding`, `defaultLineEndingFor`, `CodedError`, `VariableIssueError`, `RiskAcknowledgementRequiredError`, `StoreRegistry.runOwnWrite`, `renderCustomFileForWorkspace`, `WorkspaceRegenerationResult`, the moved `copyTemplateIntoOwner` and `TemplateUseRequest` (and the changed return type of `readCustomFileFromTemplateBody`), `sendErrorFrom`, `validateFileLocation`, `readCustomFilePreviewBody`, and the `store-format-helpers.ts` exports);
  - the changed signatures (`writeCustomFiles`, `regenerateWorkspace`, `regenerateProject`, `CustomFilesResult`, `StoreRegenerateProjectResult.renderFailures`) and the `LineEnding` fields;
  - the `templates save|use` flags (synthesis item 4).
- `docs/agents/project-manifest/rest-api.md` — preview routes, `GET /api/variables/builtins`, `lineEnding` in custom-file and template bodies and responses, the `{ error, code, issues }` error shape and the two codes, and `renderFailures` in the `POST /api/stores/:id/regenerate` response.
- `docs/agents/project-manifest/data-flows.md` — rendering in the workspace write flow (lookup, failure handling, error log); `LineEnding` in the folder-store project and template formats and `file-templates.json`; own-write protocol now covering templates.
- `docs/agents/project-manifest/constraints.md`:
  - the variable syntax rules (V1, V3–V5, V8) and "never render outside `writeCustomFiles`";
  - "variable-usage validation lives in manager save paths through `assertVariableUsage`, never in `validateCustomFileInput`";
  - the line-ending rule (V7, preset on create; updates keep the stored value) replacing the fixed-policy statement for custom files;
  - "orchestration never imports from `src/server/`; request types the CLI and REST share live in orchestration" (`TemplateUseRequest`);
  - "every store write goes through `StoreRegistry.runOwnWrite`";
  - "REST refusals the GUI branches on carry a `code`";
  - the CLI/REST parity entry for `templates use` pointing at `template-use.ts`;
  - the built-in safety-class rule.
- `docs/agents/project-manifest/gui-frontend.md` — editor options (`noun`, `previewContent`, line endings, Variables help) and their states, the exported `projectScope(projectId, context)`, `template-utils.js`, the code-based dialog behaviour including the `variable-usage` state, the `code`/`issues` properties of API errors, and the `.scroll-region--bounded` modifier.
- `docs/agents/project-manifest/curation-log.md` — record V1–V11, the split into MS03/MS04 and the run order MS01, MS03, MS04, MS02.
- `docs/cli-reference.md` — `variables` group row, `custom-files preview`, `--line-ending`.
- `CHANGELOG.md` — entries under the current `## v1.8.0 - **WIP; UNRELEASED**` heading: variables with built-ins, preview, line-ending setting, regenerate failure reporting.

## Deferred Items

| # | Deferred Item | Origin | Reason Deferred | Notes |
|---|---------------|--------|-----------------|-------|
| 1 | Shared `StorePreview` builder for CLI tests | MS01 synthesis item 8 (WP-009) | MS03 does not change `StorePreview` | Recorded in the MS04 stub, which extends `StorePreview` with variable definitions |
| 2 | `removeTemplate` recursive `rmSync` TOCTOU hardening | MS01 synthesis, Security (WP-005) | MS03 does not touch template deletion | Recorded in the MS02 stub (template deletion with linked instances) |
| 3 | Classifier tests for backslash paths and extensionless shebangs | MS01 synthesis item 9 (WP-003) | `classifyTemplateFile` is not touched | Reconsider when the classifier changes (MS04 risk classification of rendered content) |
| 4 | Multi-project fixture for aggregation order | MS01 synthesis item 9 (WP-001) | No aggregation code is touched | — |
| 5 | Stray-file orphan test under `templates/{id}/` | MS01 synthesis item 9 (WP-005) | `removeOrphans` is not touched | — |
| 6 | Consolidate the `max-width: 768px` blocks in `styles.css` | MS01 synthesis item 10 | This plan only adds a small block for its own editor controls; consolidating the existing blocks touches unrelated views | Reconsider with the next GUI layout plan |
| 10 | Deduplicate repeated error-log entries for a file that fails to render on every regeneration | Design review 2026-12-17, Decision 7 | Implementation detail with no MS03 evidence of log noise; each regeneration logging its failure is the specified V10 behaviour | Reconsider if the error log shows repeated render entries in practice |
| 7 | Unify per-store template route fallbacks (400) with the merged list (500) | MS01 synthesis, Reviewer (WP-010) | Changes existing client-visible statuses for no user-facing gain | — |
| 8 | `registerWorkspaceRoutes` options object | MS01 synthesis, Developer (WP-011) | No parameter is added in this plan | Do it when a parameter is next added |
| 9 | `StoreRegistry` backend rebuild per call (O(stores)) | MS01 synthesis, Developer (WP-007) | MS03 rendering never touches the registry | Recorded in the MS04 stub, whose store-level lookups run per sync |

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| **Existing files change on disk after the upgrade** | V5 short-circuit plus step 1's write golden (captured before any change) and the property test over braces and backslashes |
| **Every connected store flags "changed since review" after the upgrade** | `LineEnding` is written and fingerprinted only when present; step 1's pinned fingerprint guards it |
| **A bad command in store content (git pull) silently breaks a workspace file** | Parser accepts stored content; render failure keeps the old copy and is logged, returned and printed (V10, AC-03, AC-04) |
| **Preview and write disagree** | Both call `renderCustomFileForWorkspace`; the preview route test asserts equality with a written file |
| **Moving `copyTemplateIntoOwner` breaks route behaviour** | Route tests (synthesis gaps closed in step 11) pin status codes and bodies before and after the move |
| **Stale compiled `dist/server/template-copy.js` or orphaned test output keeps `npm test` red** | Step 17 deletes stale `dist` files before judging failures (insight 6729bdbf) |
| **Preset on edit changes line endings of a legacy file unexpectedly** | The managers preset on create only, so CLI and REST updates without the field keep a legacy file legacy; the GUI editor applies the owner's edit-time preset (V7) visibly, with a hint next to the select on setting-less files; CLI `show` prints the setting |
| **Preview shows an outdated or out-of-order result** | Sequence token drops late answers; any input change marks the result stale; editor tests cover both |
| **Escape rule misread by implementers** | V4 is restated as a table-driven test (0–4 backslashes, live and escaped) written in step 15 from the decision text |

## Recommended Workflow
- **Workflow:** ledger
- **Rationale:** Cross-cutting change across model, store formats, orchestration, REST, CLI and GUI with a security-relevant write path and pinned compatibility oracles, which benefits from formal QA, security audit and review stages.
