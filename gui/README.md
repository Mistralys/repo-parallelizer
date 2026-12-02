# GUI Frontend

Vanilla JavaScript single-page application for managing repositories, projects, and workspaces. No build step, no framework — served directly by the built-in HTTP server.

## Key Concepts

- **Hash-based routing**: Navigation uses URL hash fragments (`#/path`). The router extracts parameters and dispatches to view functions.
- **ES modules**: All JavaScript files use native ES module imports.
- **Dependency injection**: The router is injected into views via `setRouter()` to avoid circular imports.
- **API client**: The `api.js` module provides a namespaced client (`repositories`, `projects`, `workspaces`, `branches`, `status`) matching the REST API, including `api.repositories.infoSync.*` for the opt-in `.workspace/info.json` repository sync and `api.repositories.files.*` (Milestone 2) for repository-scoped custom files, alongside `api.projects.customFiles.*` for the project-scoped equivalent.
- **Shared file editor/table component**: `components/file-definition-editor.js` (Milestone 2) factors the project Custom Files tab's table/form markup, Tab-key handling, and dirty-change tracking out into `buildFileDefinitionTable()`/`buildFileDefinitionEditor()`, reused by both `views/project-custom-files.js` and `views/repository-files-section.js` so the two near-identical file-management UIs (project-scoped vs. repository-scoped) do not diverge.
- **Shared tabs component**: `components/tabs.js` builds the accessible tab strip and panels (roving tabindex, arrow/Home/End keys, `aria-labelledby`) used by the project, workspace and settings views. The workspace page uses four tabs: Repositories, Notes, Directives and Custom Files.
- **Settings tab shell**: `views/settings.js` wraps the existing sections in a General tab and lazily builds the Storage tab from `views/settings-storage.js` (project stores, aliases, and the `components/store-*.js` dialogs); `#/settings/:tab` deep-links to a tab. See `docs/agents/project-manifest/gui-frontend.md`.
- **Store dialogs**: `store-materialize-dialog.js` blocks Apply while any local ID is not kebab-case (inline error); 409 responses for an unavailable store surface as error messages in the dialog and through `runAction`; the connect preview shows an `auto-runs` badge on files that execute automatically (styled as a warning); the store form dialog and repository modal also check kebab-case IDs client-side before submitting.
- **Project store integration**: `views/project-storage-section.js` is a thin Storage section shown in the project page's Storage tab (only when a folder store exists) (current store, move select, link to `#/settings/storage`); `views/dashboard.js` adds a create-form store select and a store badge when folder stores exist. See `docs/agents/project-manifest/gui-frontend.md`.
- **Static stylesheet test**: `public/js/__tests__/styles.info-sync.test.mjs` reads `public/css/styles.css` as plain text and asserts a handful of string-level accessibility/responsive rules for the info-sync CSS — the first GUI test to inspect the stylesheet rather than rendered DOM, since the jsdom test runner has no CSS engine. See `docs/agents/project-manifest/constraints.md`/`gui-frontend.md` for the pattern.
- **Shared partial-clone fallback notice**: `views/repository-info-sync-section.js`'s module-private `notifyFilterFallback(result, transfer)` shows the "a full {clone|fetch} was used" info toast whenever an action's response carries `filterFallback: true`, called after Save (on enable), Refresh, recreate-main-folder, and Commit & Push — one shared helper instead of each call site re-implementing the same text and condition.

## Folder Structure

| Directory/File | Responsibility |
|---|---|
| `public/index.html` | HTML shell with `#app` container |
| `public/css/styles.css` | Full stylesheet with CSS custom properties |
| `public/js/app.js` | Application bootstrap and route registration |
| `public/js/router.js` | Hash-based SPA router with parameter extraction |
| `public/js/api.js` | REST API client with namespaced methods |
| `public/js/views/` | Page-level view functions (dashboard, project detail, etc.) |
| `public/js/components/` | Reusable UI components (dialogs, toasts, badges) |
| `public/js/utils/` | Utility functions (JSON key normalisation) |
| `public/js/views/settings-storage.js` | Settings Storage tab: project stores, alias panel (add form keeps typed values until a successful add), Materialize and Regenerate buttons (run through `runAction` busy state) |
| `public/js/views/project-storage-section.js` | Storage section on the project page (current store, move select) |
| `public/js/views/workspace-custom-files.js` | "Workspace custom files" section of the workspace page (files written into that one workspace); reuses the project Custom Files list/editor |
| `public/js/components/store-connect-dialog.js` | Connect dialog and `renderStorePreview()`; flags auto-executing custom files with an `auto-runs` badge |
| `public/js/components/store-form-dialog.js` | Create/edit store dialog |
| `public/js/components/store-materialize-dialog.js` | Materialize dialog; validates local IDs against `KEBAB_CASE_PATTERN` before Apply |
| `public/js/components/store-trust-warning.js` | Shared store trust warning text |

## Integration Points

- **Dependencies**: Server REST API (all data access via HTTP).
- **Served by**: `src/server/staticServer.ts`.
