# HTTP Server

Built-in HTTP server providing a REST API and static file serving for the GUI. Uses only Node.js built-in `http` module — no Express or other framework.

## Key Concepts

- **Custom Router**: Method-based route registration with path parameter extraction (`:param` syntax).
- **Static file server**: Serves the `gui/public/` directory for the frontend SPA.
- **Polling Manager**: Periodically fetches git status for active workspaces, caching results for the GUI.
- **REST API**: Full CRUD for repositories, projects, workspaces, plus branch operations, status polling, and error log access.
- **Error Log**: `startServer()` creates a single `ErrorLogManager` instance and shares it across all subsystems (WorkspaceOrchestrator, BranchOrchestrator, PollingManager, Router, and credential route handlers). The credential route handlers (`config.ts`, `repositories.ts`) emit `Severity: 'audit'` entries with `Source: 'credential-audit'` on every successful credential mutation. No external reference to the manager is returned; the instance is internal to the server lifecycle.

## Folder Structure

| Directory/File | Responsibility |
|---|---|
| `index.ts` | Server start/stop lifecycle |
| `app-launcher.ts` | Fire-and-forget external application launcher (internal — not re-exported from `index.ts`) |
| `router.ts` | HTTP request router with parameter extraction |
| `staticServer.ts` | Static file serving for GUI assets |
| `pollingManager.ts` | Periodic git status polling and caching |
| `request-guard.ts` | `checkLocalRequest()` — Host/Origin/Content-Type cross-site protection applied before routing |
| `requestUtils.ts` | JSON body parsing, response helpers |
| `routes/` | REST API endpoint handlers (one file per resource domain) |
| `routes/error-log.ts` | `GET /api/error-log`, `GET /api/error-log/:id`, `DELETE /api/error-log` |
| `routes/repository-info-sync.ts` | `registerRepositoryInfoSyncRoutes()` — status/settings/refresh/recreate-main-folder/import/commit-push under `/api/repositories/:id/info-sync*`; kept separate from `routes/repositories.ts` so that file stays focused. See `api-surface.md`/`rest-api.md`. |
| `routes/repository-files.ts` | `registerRepositoryFilesRoutes()` (Milestone 2) — CRUD for repository-scoped custom files under `/api/repositories/:id/files*`, the repository-scoped counterpart of `routes/projects.ts`'s custom-files routes. Every mutation is gated on info sync being enabled for the repository and runs behind the same per-repository lock as `routes/repository-info-sync.ts`. See `api-surface.md`/`rest-api.md`. |
| `__tests__/` | Server-specific unit tests |

## Internal Modules

### `app-launcher.ts` — Application Launcher

Exports `launchApplication(command, args)` as a **module-internal utility** — it is **not** re-exported from `src/server/index.ts` and is not part of the public server barrel. Files that need it import it directly:

```typescript
import { launchApplication } from './app-launcher.js';
```

On Windows, launches run through `cmd.exe`, which always starts even when the target command does not exist. `isCommandOnPath()` therefore looks the command up with `where` first, and the launch rejects with a "not found on the PATH" message instead of reporting a false success.

This is intentional. `launchApplication` is a low-level process-spawning primitive specific to the menu's "open browser" use case; exposing it on the server barrel would imply it is part of the server's REST API surface, which it is not. Future contributors should import it directly rather than adding it to the barrel export.

## Integration Points

- **Dependencies**: `config`, `models` (all managers), `orchestration` (all orchestrators), `error-log` (`ErrorLogManager`).
- **Consumed by**: CLI entry point (server start), GUI (REST API).
- **Serves**: `gui/public/` as static files.
