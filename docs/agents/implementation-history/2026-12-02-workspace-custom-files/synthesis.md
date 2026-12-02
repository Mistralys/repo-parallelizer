
## Synthesis

### Completion Status
- Date: 2026-12-02
- Status: COMPLETE
- Completed by: Web GUI Specialist Agent
- Research brief: none found
- Archived in Ledger: 2026-12-02

### Outcome Summary

A single workspace can now carry its own custom files, in addition to the project-level files that go into every workspace. A DEV workspace can define a marker file that is written only into the DEV folder, kept in sync like project files, and optionally listed in that workspace's `AGENTS.md`. The files are managed in a new "Workspace custom files" section on the workspace page, backed by new REST endpoints and folder-store persistence.

### Interface Implementation Summary
- **Workspace page:** new "Workspace custom files" section below the workspace directives, with the same list, add/edit form, "Unsaved changes" indicator, inline server errors and delete confirmation as the project Custom Files tab. The texts name the workspace, and the delete dialog states that only that workspace's copy is removed. The section loads and refreshes itself, so the workspace view never re-renders.
- **Shared UI:** the project section builder takes an optional scope object (texts plus bound API calls), so both views use one implementation. The project tab is unchanged in behaviour.
- **Data and sync:** optional `CustomFiles` on each workspace record (no schema bump). Files go only to their own workspace folder, after the project's files, through the existing regeneration choke-point. A moved, renamed or deleted file has its old copy removed first.
- **Collision rule:** a path must be unique across the project's files and the workspace's own files (case-insensitive). The same path in two different workspaces is fine. Project-level adds and edits now also reject a path used by a workspace file.
- **Folder stores:** workspace files are persisted under `workspace-files/{WS}/{id}/{FileName}`, parsed and validated on read, included in the content fingerprint, and listed in the trust preview (with a `workspace` field).
- **REST:** four endpoints under `/api/projects/:id/workspaces/:wid/custom-files`. Request-body parsing is shared with the project routes.

### Documentation Updates
- `docs/agents/project-manifest/rest-api.md`, `api-surface.md`, `gui-frontend.md`, `data-flows.md`, `constraints.md`: new endpoints, manager and orchestrator methods, the workspace section and scope parameter, sync flow, and the collision, persistence and CLI-gap conventions.
- `README.md` (feature list) and `gui/README.md` (view table).
- Not touched: `CHANGELOG.md` (curated by the changelog curator) and the CTX-generated `.context/` files (re-run `ctx generate` to pick up the new source files).

### Verification Summary
- Browser checks: an isolated server (temporary config, storage and projects folders, separate port; the user's running instance and real data were not used). Walked on the workspace page: list with an existing file, add through the form (file written to disk with the right path), rejected duplicate path shown inline as an alert, discard-changes confirmation, delete confirmation text and on-disk removal, project Custom Files tab still renders. API checks with `curl`: create, project-vs-workspace collision rejection, unknown workspace 404, the marker file written only to the DEV folder and listed only in DEV's `AGENTS.md`. Viewports: 1280px and 375px.
- Accessibility and responsive audit: reused the existing editor, so labelled controls, `role="switch"`, `role="alert"` errors, table caption and scoped headers, descriptive action names and focus styles carry over. Focus moves to the first field when the editor opens. At 375px the section stays inside the viewport and its table scrolls in its own wrapper. No new animation or transition was added, so reduced motion needs no handling. No new colours, so no new contrast pairs. Not done: automated contrast measurement, a real 200% browser zoom (the 375px check stands in for it) and assistive technology. Two gaps are logged below.
- Tests run: `npm test` (tsc build + backend suites, including new `workspace-custom-files.test.ts` and extended store and route tests); `npm run test:gui` (including new `workspace-custom-files.test.mjs`).
- Static analysis run: `tsc` strict via the build. No separate frontend linter is configured.
- Result: PASS. The pre-existing 375px page overflow (global nav, long path block) was observed and is not caused by this change.

### Interface Insights

#### Implementation Decisions
- [HIGH] (decision) `src/models/project/project.manager.ts`: Colliding paths between a project file and a workspace file are rejected in both directions (case-insensitive) rather than letting the workspace file override the project one. That keeps delete and move semantics unambiguous, since removing a copy can never destroy another definition's file. The writer still emits workspace files last as defence in depth, and the folder-store parser rejects a store containing such a collision. A per-workspace override could be added later as an explicit feature.
- [MEDIUM] (decision) `src/models/store/store-project-file.ts`: Workspace file content lives in `workspace-files/{WS}/{id}/{FileName}`, next to `custom-files/` rather than inside it, because project file Ids are free-form and a nested folder name could collide. The parser's custom-file routine was parameterised (base directory, scope label, shared byte budget) instead of copied, and orphan removal walks both trees.
- [MEDIUM] (decision) `src/orchestration/store-orchestrator.ts`: The store trust preview now lists workspace-level files too, so the trust dialog shows everything a store would write, including auto-executing config paths. The GUI trust components do not yet render the new `workspace` field.

#### Follow-Up Items
- [MEDIUM] (improvement) `src/cli/custom-files.ts`: `paralizer custom-files` manages project-level files only, while `constraints.md` asks for CLI/REST parity. Add a `--workspace <ID>` option reusing `file-command-helpers.ts`. Left out of scope here.
- [MEDIUM] (visual-bug) `gui/public/css/styles.css` (global nav, workspace header path): pre-existing. At 375px the workspace page overflows horizontally (about 634px against 375px), although the new section itself fits. Wrap or collapse the nav and the long Path block on narrow screens.
- [LOW] (accessibility-gap) `gui/public/js/views/workspace-custom-files.js`: after a save or delete the section body is rebuilt, so keyboard focus falls back to the page body (the project tab behaves the same). Restore focus to the Add button or the edited row after `load()`.
- [LOW] (ux-friction) `gui/public/js/views/workspace-custom-files.js`: the workspace page cannot show which project-level files also land in this workspace. A read-only note linking to the project's Custom Files tab would help.
- [LOW] (consistency) `gui/public/js/views/workspace-detail.js`: the stacked directives and custom-files sections have no shared spacing rule or divider (no CSS exists for either wrapper class). A common section class would give them consistent rhythm.
- [LOW] (improvement) `src/server/routes/workspaces.ts`: the routes are tested against a mocked `ProjectManager` (the suite's pattern); real manager and writer behaviour is covered in `src/tests/workspace-custom-files.test.ts`. An HTTP-level test with real managers would close the gap.
- [LOW] (refactor) `gui/public/js/views/project-custom-files.js`: `buildCustomFilesSection` keeps a `projectId` argument that only feeds the default scope. A follow-up could drop it from the signature.

### Additional Comments
- The plan folder was created through the ad-hoc entry path; `plan.md` is unchanged since implementation began.
- Workspace files are written only to workspaces whose folder exists; a not-yet-set-up workspace receives them when setup runs. Deleting a workspace removes its folder, and its definitions go with the workspace record.
- A first attempt to stop the test server with `pkill` was blocked because the pattern could also have matched the user's own running instance. The test server was stopped by its PID (port 4391) instead; the user's instance was not touched.
