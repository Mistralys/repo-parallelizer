# Tech Stack & Patterns

## Runtime & Language

| Item | Value |
|---|---|
| Runtime | Node.js >= 18 |
| Language | TypeScript 5.4+ (strict mode) |
| Target | ES2022 |
| Module system | Node16 (emits CommonJS; `.js` extensions in relative imports) |
| Module resolution | Node16 |

## Dependencies

### Production

| Package | Version | Purpose |
|---|---|---|
| `picocolors` | ^1.x | Terminal color output for the CLI menu and setup wizard. Zero transitive dependencies. |

> Runtime dependencies are permitted when vetted for size, security, and zero transitive dependencies.

### Dev Dependencies

| Package | Purpose |
|---|---|
| `typescript` ^5.4.0 | TypeScript compiler |
| `@types/node` ^25.5.1 | Node.js type definitions |
| `@picocss/pico` ^2.1.1 | Classless CSS framework — base styling layer for the GUI |
| `jsdom` ^29.0.2 | DOM simulation for GUI component tests |

## External Tools

| Tool | Min Version | Purpose |
|---|---|---|
| Git | >= 2.28 | All repository operations — spawned via `child_process.spawn()` with `shell: false` |
| npm | >= 9 | Package management |

> **Repository info sync's managed main folder** uses partial clone (`--filter=blob:none`) and cone-mode sparse checkout (`sparse-checkout set --cone`) — both need git >= 2.25, already covered by the >= 2.28 minimum above. No new runtime npm dependency was added for this feature (`node:crypto`, used for the info-file hash, is built in).

## GUI Browser Requirements

The web GUI uses `color-mix()` (CSS Color Level 5) in `gui/public/css/styles.css` for focus-state background blending. The following minimum browser versions are required:

| Browser | Minimum version |
|---|---|
| Chromium / Chrome / Edge | 111 |
| Firefox | 113 |
| Safari | 16.2 |

> The tool targets single-developer local use; no legacy browser support is intended.

## Architectural Patterns

### Layered Architecture

The backend follows a strict layered architecture, bottom to top:

1. **Storage** (`src/storage/`) — JSON file I/O primitives.
2. **Models** (`src/models/`) — Stateless CRUD managers (Repository, Project, Workspace). Each re-reads from disk on every call. Project store backends live in `src/models/store/` (store registry, default and folder backends, marker/project-file parser, local state).
3. **Error Log** (`src/error-log/`) — Stateless, bounded error log manager (`ErrorLogManager`). Persists runtime faults and warnings to `error-log.json` with FIFO eviction at 500 entries.
4. **Git** (`src/git/`) — Stateless functions wrapping Git CLI subprocess calls.
5. **Orchestration** (`src/orchestration/`) — Composes models + git for high-level multi-step operations (clone, branch switch, workspace creation).
6. **Server** (`src/server/`) — HTTP server with a custom `Router`, REST API route handlers, static file serving, and a `PollingManager` for periodic git status polling.
7. **CLI** (`src/index.ts`, `src/cli/`) — Interactive menu plus non-interactive command groups (`custom-files`, `help`). The `custom-files`, `directives`, `repo-files`, `repo-roles`, `regenerate` and `storage` groups all run through one module-private `runCommandGroup({ help, createDeps, run, emptyArgsShowsHelp })` helper in `src/index.ts`, which owns the help-flag, empty-args, config-failure (two stderr lines, exit 1) and `process.exitCode` handling (never `process.exit()`); `regenerate` sets `emptyArgsShowsHelp` off because empty args mean "regenerate everything".

### Stateless Managers

All managers (`RepositoryManager`, `ProjectManager`, `WorkspaceManager`, `ErrorLogManager`) are **stateless** — they re-read their backing JSON files from disk on every public method call. This ensures concurrent writes from other processes are always reflected.

### Dependency Injection

Orchestrators and managers receive their dependencies via constructor injection. No service locator or DI container is used.

### GUI — Vanilla SPA

The frontend is a **vanilla JavaScript SPA** (no framework) using:
- Hash-based routing (`#/path`)
- ES modules loaded natively by the browser
- A custom `Router` class with parameter extraction
- Dependency injection of the router into views via `setRouter()` to avoid circular imports

## Build & Scripts

| Script | Command | Description |
|---|---|---|
| `build` | `tsc` | One-shot TypeScript compilation to `dist/` |
| `dev` | `tsc --watch` | Watch mode — recompile on save |
| `start` | `node dist/index.js` | Run compiled CLI |
| `test` | `tsc && node --test dist/tests/*.test.js dist/server/__tests__/*.test.js dist/server/__tests__/**/*.test.js` | Compile then run all tests with Node.js built-in test runner |
| `test:gui` | `node --test 'gui/public/js/**/*.test.mjs'` | Run all GUI frontend unit tests (auto-discovers all `.test.mjs` files under `gui/public/js/`) |
| `copy-vendor` | `mkdir -p gui/public/css/vendor && cp ...pico.classless.min.css gui/public/css/vendor/` | Copy Pico CSS from node_modules to gui vendor directory |
| `postinstall` | `npm run copy-vendor` | Auto-runs `copy-vendor` after `npm install` |

## Test Framework

Node.js built-in test runner (`node --test`). No external test framework.

## CLI Distribution

### Binary

The `paralizer` binary is declared in `package.json` `"bin"` and can be installed globally via `npm link` or `npm install -g`.

### Launcher Scripts

Two convenience launcher scripts are provided for running the CLI menu without `npm link`:

| File | Platform | Invocation |
|---|---|---|
| `menu.sh` | Unix / macOS | `./menu.sh [command] [options]` |
| `menu.cmd` | Windows | `menu.cmd [command] [options]` |
| `start-paralizer.cmd` | Windows | `start-paralizer.cmd` — starts the GUI server directly (`node dist\index.js serve`); intended as a taskbar/desktop shortcut target |

The menu scripts `cd` to their own directory before invoking `node dist/index.js menu "$@"` / `node dist\index.js menu %*`, ensuring the tool resolves paths correctly regardless of the caller's working directory. All three launchers run `node scripts/ensure-build.js` before starting Node. That dependency-free script builds `dist/` when it is missing or when the newest file in `src/` is newer than the newest file in `dist/`, and it never loads anything from `dist/`, so a stale or broken build cannot block its own repair (the in-menu "Check install" runs from `dist/` and cannot). `start-paralizer.cmd` follows the same pattern but runs `serve`, and pauses on failure so a shortcut's console window stays readable.

> **Note:** `menu.sh` uses `dirname "$0"` (not `realpath`) — if the script is symlinked, the `cd` will target the symlink's location, not the real file's location.

### npm Package Distribution

`package.json` is configured for `npm publish` with the following fields:

| Field | Value | Purpose |
|---|---|---|
| `main` | `dist/index.js` | Entry point for `require('repo-parallelizer')` |
| `files` | Curated per-subdirectory list: `dist/cli/`, `dist/config/`, `dist/git/`, `dist/models/`, `dist/orchestration/`, `dist/server/*.js[.map]`, `dist/server/routes/`, `dist/storage/`, `dist/utils/`, `dist/errors.js[.map]`, `dist/index.js[.map]`, `gui/public/`, `config.dist.json`, `menu.sh`, `menu.cmd`, `start-paralizer.cmd`, `scripts/ensure-build.js` | Controls what's included in the published tarball. Compiled test artefacts (`dist/tests/`, `dist/server/__tests__/`) are excluded by this curated list and by `.npmignore`. |
| `keywords` | `git`, `repository`, `workspace`, `vscode`, `parallel`, `clone`, `branch`, `cli` | npm search discoverability |
| `repository` | `{ type: "git", url: "..." }` | Source repository link on npmjs.com |

`package.json`, `README.md`, and `LICENSE` are always included by npm automatically regardless of the `files` field.

> **Pre-publish checklist:**
> 1. Replace the placeholder `repository.url` with the actual repository URL.
> 2. Add `menu.sh text eol=lf` to `.gitattributes` to prevent CRLF conversion on Windows checkouts.
