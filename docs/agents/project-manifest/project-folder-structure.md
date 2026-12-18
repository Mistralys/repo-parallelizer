# Project Folder Structure

A curated top-level map of the repository, plus a module map. It names the places an agent needs to find first and leaves out anything a directory listing shows on its own. Generated and vendored folders are collapsed.

## Top-Level Map

```
paralizer/
├── src/                     TypeScript source: CLI, server, domain layers
│   ├── index.ts             Entry point (CLI dispatch, menu, GUI launch)
│   ├── errors.ts            Shared error types
│   ├── cli/                 CLI command groups (`templates.ts`: `paralizer templates`, file-template management and use; `variables.ts`: `paralizer variables builtins`, built-in variable and command listing derived from the registries) and the interactive menu
│   ├── config/              Configuration loading and validation
│   ├── storage/             JSON file persistence primitives
│   ├── models/              CRUD managers for repositories, projects, workspaces
│   │   ├── store/           Project stores; `store-format-helpers.ts` holds the parse helpers shared by the project and template file formats (`isRecord`, `errorMessage`, `ProblemCollector`, `readStringWithProblems`, `readStringOrError`); `store-template-file.ts` is the pure template layout (`templates/{id}/template.json` + `content/{FileName}`); `template-store-backend.ts` is the `TemplateStoreBackend` contract that `ProjectStoreBackend` extends (default store: `file-templates.json`; folder store: `.workspace/templates/`)
│   │   └── template/        File templates: model, use policy, manager
│   ├── git/                 Git CLI subprocess wrappers
│   ├── orchestration/       Composite operations across models and git (`template-use.ts` is the from-template core shared by the REST routes and `paralizer templates use`; `custom-file-rendering.ts` renders a custom file for one workspace inside `writeCustomFiles`)
│   ├── server/              HTTP server, router, REST route handlers
│   │   └── routes/          One handler module per REST resource (`templates.ts`: file-template routes; `variables.ts`: `GET /api/variables/builtins`; `custom-file-body.ts` and `custom-file-preview.ts` in `server/` hold the shared custom-file, transfer, template resolve, preview and save body readers / the shared preview renderer)
│   ├── error-log/           Persistent bounded error log
│   ├── utils/               Path resolution, slugs, terminal-safe text
│   └── tests/               Shared test helpers and golden fixtures
├── gui/                     Vanilla JS single-page app (served by src/server)
│   └── public/              index.html, css/, js/ (api client, router, views, components, utils)
├── docs/
│   ├── agents/              Agent-facing docs
│   │   ├── project-manifest/  This manifest
│   │   ├── plans/           Implementation plans
│   │   ├── implementation-history/  Records of completed plans
│   │   └── research/        Research notes
│   ├── projects/            Project-level descriptions
│   ├── changelog-history/   Archived changelog entries
│   └── *.md                 User-facing guides (CLI reference and others)
├── config.dist.json         Configuration template; config.json is the local copy
├── menu.sh / menu.cmd       Launchers for the interactive menu
├── dist/                    Compiled output (generated, collapsed)
└── node_modules/            Dependencies (collapsed)
```

Most unit tests live in `src/tests/`; server tests sit in `src/server/__tests__/`, and the GUI's tests are `*.test.mjs` files beside its scripts in `gui/public/js/`.

Each module folder under `src/`, and `gui/`, carries its own `README.md`; those are the per-module overviews and the first place to look for a module's intent.

## Module Map

Descriptions and dependency links of the modules. "Related modules" is the dependency direction recorded for each module (the modules it works with or builds on), not an exhaustive import graph.

| Module | Path | Role | Related modules |
|---|---|---|---|
| config | `src/config/` | Loads and validates the application configuration from a JSON file on disk. | storage |
| storage | `src/storage/` | Low-level JSON file persistence primitives with typed read/write and storage initialization. | models |
| models | `src/models/` | Stateless CRUD managers for repositories, projects, and workspaces, backed by JSON files on disk. | config, storage, orchestration |
| models/template | `src/models/template/` | File templates: `file-template.ts` (`FileTemplate`, validation, the single executable / auto-running classifier), `template-policy.ts` (decision D1: which stores a template may be used from). `template.manager.ts` (`TemplateManager`: merged list, CRUD, save-from-custom-file, `resolveForUse`). | models, store |
| models/variables | `src/models/variables/` | Variable engine for custom file content: `variable-names.ts` (name rules), `variable-commands.ts` (command registry, `showvar`), `variable-syntax.ts` (escape-aware linear parser), `variable-renderer.ts`, `variable-usage.ts` (usage validation), `builtin-variables.ts` (built-in variable registry), `variable-issue.ts` (issue type). Pure, no I/O. | models |
| git | `src/git/` | Stateless functions wrapping Git CLI subprocess calls for clone, branch, and status operations. | orchestration |
| orchestration | `src/orchestration/` | High-level composite operations coordinating models and Git commands for multi-step workflows. | config, git, models, server |
| server | `src/server/` | Built-in HTTP server with REST API (including `routes/templates.ts`, the file-template routes), static file serving, and periodic git status polling. | config, models, orchestration, gui |
| error-log | `src/error-log/` | Persistent, bounded error log: append, query, and clear over a JSON-backed store with FIFO eviction. | config, storage |
| utils | `src/utils/` | Shared helpers for path resolution and slug generation/validation. | models, orchestration |
| tests | `src/tests/` | Shared test utilities, workspace-index golden-baseline fixtures and their capture script, and the server-layer unit test suites. | config |
| gui | `gui/` | Vanilla JavaScript SPA for managing repositories, projects, workspaces, and file templates (`js/views/templates.js`, route `#/templates`; the **New from template** dialog is `js/components/custom-file-from-template-dialog.js`, the row-menu **Save as template** dialog is `js/components/custom-file-save-as-template-dialog.js`; the helpers shared by the Templates and custom files views are in `js/template-utils.js`) via the REST API. | server |

Layering, in short: `config` and `storage` sit at the bottom, `models` and `git` build on them, `orchestration` composes the two, and `server` and the CLI sit on top. The module `README.md` files, [api-surface.md](api-surface.md) and [data-flows.md](data-flows.md) carry the detail.
