import type { IncomingMessage, ServerResponse } from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Router } from '../router.js';
import type { WorkspaceManager } from '../../models/workspace/workspace.manager.js';
import type { WorkspaceOrchestrator } from '../../orchestration/workspace-orchestrator.js';
import type { WorkspaceArtifactsOrchestrator } from '../../orchestration/workspace-artifacts.js';
import type { ProjectManager } from '../../models/project/project.manager.js';
import type { AppConfig } from '../../config/config.types.js';
import type { ErrorLogManager } from '../../error-log/error-log.manager.js';
import type { WorkspaceInfo } from '../../models/workspace/workspace.types.js';
import { errorStatus, sendJson, sendError, sendErrorFrom, readStringField, readObjectBody } from '../requestUtils.js';
import { getWorkspaceFilePath } from '../../orchestration/vscode-workspace.js';
import { checkWorkspaceHealth } from '../../orchestration/workspace-health.js';
import type { TemplateManager } from '../../models/template/template.manager.js';
import { previewCustomFile } from '../custom-file-preview.js';
import { readCustomFilePreviewBody, readCustomFileBody, readCustomFileFromTemplateBody, readCustomFileTransferBody } from '../custom-file-body.js';
import { copyTemplateIntoOwner } from '../../orchestration/template-use.js';
import { launchApplication, launchTerminal } from '../app-launcher.js';

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Registers workspace routes for the `/api/projects/:id/workspaces` resource
 * group on the provided `Router` instance.
 *
 * Handlers delegate to the supplied `WorkspaceManager`, `ProjectManager`,
 * and (on launch failure) `ErrorLogManager`, mapping results or errors to the
 * appropriate HTTP status codes:
 *
 * | Method | Path                                                              | Success | Failure     |
 * |--------|-------------------------------------------------------------------|---------|-------------|
 * | GET    | /api/projects/:id/workspaces                                     | 200     | 404         |
 * | POST   | /api/projects/:id/workspaces                                     | 201     | 400/404     |
 * | GET    | /api/projects/:id/workspaces/:wid                                | 200     | 404         |
 * | PUT    | /api/projects/:id/workspaces/:wid                                | 200     | 400/404     |
 * | PUT    | /api/projects/:id/workspaces/:wid/rename                         | 200     | 400/404     |
 * | DELETE | /api/projects/:id/workspaces/:wid                                | 204     | 404         |
 * | POST   | /api/projects/:id/workspaces/:wid/setup                          | 200     | 400/404/500 |
 * | GET    | /api/projects/:id/workspaces/:wid/health                         | 200     | 404         |
 * | POST   | /api/projects/:id/workspaces/:wid/regenerate-workspace-file      | 200     | 400/404/500 |
 * | POST   | /api/projects/:id/workspaces/:wid/launch/vscode                  | 200     | 400/404/500 |
 * | POST   | /api/projects/:id/workspaces/:wid/launch/github-desktop/:rid     | 200     | 400/404/500 |
 * | POST   | /api/projects/:id/workspaces/:wid/launch/terminal                | 200     | 400/404/500 |
 * | GET    | /api/projects/:id/workspaces/:wid/directives                     | 200     | 404         |
 * | POST   | /api/projects/:id/workspaces/:wid/directives                     | 201     | 400/404     |
 * | PUT    | /api/projects/:id/workspaces/:wid/directives/:directiveId        | 200     | 400/404     |
 * | DELETE | /api/projects/:id/workspaces/:wid/directives/:directiveId        | 204     | 400/404     |
 * | GET    | /api/projects/:id/workspaces/:wid/custom-files                   | 200     | 404         |
 * | POST   | /api/projects/:id/workspaces/:wid/custom-files                   | 201     | 400/404     |
 * | PUT    | /api/projects/:id/workspaces/:wid/custom-files/:fileId           | 200     | 400/404     |
 * | DELETE | /api/projects/:id/workspaces/:wid/custom-files/:fileId           | 204     | 404         |
 * | POST   | /api/projects/:id/workspaces/:wid/custom-files/from-template     | 201     | 400/404/409 |
 *
 * The workspace directive mutations (body `{ text }`) are followed by a
 * best-effort `regenerateWorkspace()` of that workspace only; a failure is
 * logged as a warning and does not change the response.
 */
export function registerWorkspaceRoutes(
    router: Router,
    workspaceManager: WorkspaceManager,
    workspaceOrchestrator: WorkspaceOrchestrator,
    appConfig: AppConfig,
    projectManager: ProjectManager,
    errorLogManager: ErrorLogManager,
    /**
     * Choke-point orchestrator for the per-workspace artefact set
     * (`.code-workspace` + generated index files).
     *
     * Consulted by `PUT /:wid`, `DELETE /:wid`, and `PUT /:wid/rename` after
     * their `WorkspaceManager` call succeeds, so the artefact set is
     * regenerated or removed to match — a failure inside one of those calls
     * is logged to `errorLogManager` at `Severity: 'warning'` and does not
     * affect the handler's own response. Also consulted directly by
     * `POST /:wid/regenerate-workspace-file`, whose own try/catch maps a
     * failure to a `500` response instead (see that handler for details).
     */
    workspaceArtifactsOrchestrator: WorkspaceArtifactsOrchestrator,
    /**
     * Overrides the default `launchApplication` function.
     *
     * **For testing only.** Production callers must not pass this argument.
     * When omitted, the real `launchApplication` (from `app-launcher.ts`) is used.
     *
     * @param command - Application command name (e.g. `'code'`, `'github'`).
     * @param args    - Arguments passed to the spawned process.
     * @returns       A Promise that resolves when the application launches successfully,
     *                or rejects with an `Error` if the OS-level spawn fails.
     */
    launchFn: (command: string, args: string[]) => Promise<void> = launchApplication,
    /**
     * Overrides the default `launchTerminal` function.
     *
     * **For testing only.** Production callers must not pass this argument.
     * When omitted, the real `launchTerminal` (from `app-launcher.ts`) is used.
     *
     * @param directoryPath - The workspace folder to open a terminal window at.
     * @returns             A Promise that resolves when the terminal launches successfully,
     *                      or rejects with an `Error` if the OS-level spawn fails.
     */
    launchTerminalFn: (directoryPath: string) => Promise<void> = launchTerminal,
    /**
     * Template manager; enables `POST /:wid/custom-files/from-template`. The
     * route is not registered when omitted.
     */
    templateManager?: TemplateManager,
): void {

    // Helper: compute absolute workspace folder path.
    function workspaceFolder(projectId: string, workspaceId: string): string {
        return path.join(appConfig.projectsFolder, projectId, workspaceId);
    }

    /**
     * Records a `Severity: 'warning'` entry when an artefact-choke-point call
     * fails after its triggering `WorkspaceManager` operation has already
     * succeeded. The triggering handler's own response is unaffected — the
     * artefact set going briefly stale is preferable to surfacing a 5xx for a
     * mutation that otherwise completed correctly.
     *
     * @param operation   - Short identifier for the lifecycle action in
     *                      progress (e.g. `'delete-workspace'`).
     * @param projectId   - The project ID involved in the operation.
     * @param workspaceId - The workspace ID involved in the operation.
     * @param err         - The error thrown by the artefact-choke-point call.
     */
    function logArtifactWarning(
        operation: string,
        projectId: string,
        workspaceId: string,
        err: unknown,
    ): void {
        const message = err instanceof Error ? err.message : String(err);
        errorLogManager.append({
            Severity: 'warning',
            Source: 'workspace-index',
            Operation: operation,
            Context: { ProjectId: projectId, WorkspaceId: workspaceId },
            Message: `Failed to update workspace artefacts after "${operation}": ${message}`,
        });
    }

    /**
     * Best-effort sibling refresh: rewrites the index files of every workspace
     * of `projectId` so their sibling tables reflect a just-completed
     * create / rename / delete. Runs in its own try/catch, so neither a thrown
     * error nor a per-workspace `failed` entry can affect the caller's
     * response; each is logged as a warning with operation `refresh-siblings`.
     *
     * @param projectId            - The project whose workspaces are refreshed.
     * @param triggeringWorkspaceId - The workspace whose lifecycle change triggered the refresh.
     */
    function refreshSiblingsBestEffort(projectId: string, triggeringWorkspaceId: string): void {
        try {
            const result = workspaceArtifactsOrchestrator.refreshProjectIndexes(projectId);
            for (const failure of result.failed) {
                logArtifactWarning(
                    'refresh-siblings',
                    projectId,
                    triggeringWorkspaceId,
                    new Error(`workspace "${failure.workspaceId}": ${failure.error}`),
                );
            }
        } catch (err) {
            logArtifactWarning('refresh-siblings', projectId, triggeringWorkspaceId, err);
        }
    }

    // ------------------------------------------------------------------
    // Directives — /api/projects/:id/workspaces/:wid/directives[/:directiveId]
    // ------------------------------------------------------------------

    /** Best-effort regeneration of one workspace after a directive change; failures are logged. */
    function regenerateBestEffort(operation: string, projectId: string, workspaceId: string): void {
        try {
            workspaceArtifactsOrchestrator.regenerateWorkspace(projectId, workspaceId);
        } catch (err) {
            logArtifactWarning(operation, projectId, workspaceId, err);
        }
    }

    router.get('/api/projects/:id/workspaces/:wid/directives', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, projectManager.listDirectives(params['id'], { kind: 'workspace', workspaceId: params['wid'] }));
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Not found.');
        }
    });

    router.post('/api/projects/:id/workspaces/:wid/directives', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        const workspaceId = params['wid'];
        const text = await readStringField(req, res, 'text');
        if (text === undefined) return;

        try {
            const created = projectManager.addDirective(projectId, { kind: 'workspace', workspaceId }, { Text: text });
            regenerateBestEffort('add-workspace-directive', projectId, workspaceId);
            sendJson(res, 201, created);
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not add directive.');
        }
    });

    router.put('/api/projects/:id/workspaces/:wid/directives/:directiveId', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        const workspaceId = params['wid'];
        const text = await readStringField(req, res, 'text');
        if (text === undefined) return;

        try {
            const updated = projectManager.updateDirective(
                projectId, { kind: 'workspace', workspaceId }, params['directiveId'], { Text: text },
            );
            regenerateBestEffort('update-workspace-directive', projectId, workspaceId);
            sendJson(res, 200, updated);
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not update directive.');
        }
    });

    router.delete('/api/projects/:id/workspaces/:wid/directives/:directiveId', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const projectId = params['id'];
        const workspaceId = params['wid'];
        try {
            projectManager.removeDirective(projectId, { kind: 'workspace', workspaceId }, params['directiveId']);
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Directive not found.');
            return;
        }
        regenerateBestEffort('delete-workspace-directive', projectId, workspaceId);
        res.writeHead(204, {});
        res.end('');
    });

    // ------------------------------------------------------------------
    // Workspace custom files — /api/projects/:id/workspaces/:wid/custom-files[/:fileId]
    //
    //   Same body/response shapes as the project-level custom-file routes,
    //   but the file is written into this workspace's folder only. Delete and
    //   move/rename first remove the previous on-disk copy. A sync failure is
    //   logged as a warning and does not change the response.
    // ------------------------------------------------------------------

    router.get('/api/projects/:id/workspaces/:wid/custom-files', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, projectManager.listWorkspaceCustomFiles(params['id'], params['wid']));
        } catch (err) {
            sendError(res, errorStatus(err, 404), err instanceof Error ? err.message : 'Workspace not found.');
        }
    });

    // POST /api/projects/:id/workspaces/:wid/custom-files/preview
    //   Body `{ fileName, content, directory?, lineEnding? }`. Renders unsaved
    //   content for this workspace; writes nothing. Registered before the
    //   `:fileId` routes.
    router.post('/api/projects/:id/workspaces/:wid/custom-files/preview', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        const workspaceId = params['wid'];
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        const body = await readCustomFilePreviewBody(req, res);
        if (body === undefined) return;

        sendJson(res, 200, previewCustomFile(body, appConfig.projectsFolder, projectId, workspaceId));
    });

    router.post('/api/projects/:id/workspaces/:wid/custom-files', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        const workspaceId = params['wid'];
        const input = await readCustomFileBody(req, res);
        if (input === undefined) return;

        try {
            const created = projectManager.addWorkspaceCustomFile(projectId, workspaceId, input);
            regenerateBestEffort('add-workspace-custom-file', projectId, workspaceId);
            sendJson(res, 201, created);
        } catch (err) {
            sendErrorFrom(res, err, 400, 'Could not add custom file.');
        }
    });

    // POST /api/projects/:id/workspaces/:wid/custom-files/from-template
    //   Body `{ templateStoreId, templateId, directory?, fileName?, acknowledgeRisk? }`.
    //   Copies the template into this workspace as an independent custom file
    //   (201 with the file plus `notices`). Only this workspace is regenerated,
    //   best-effort.
    if (templateManager !== undefined) {
        router.post('/api/projects/:id/workspaces/:wid/custom-files/from-template', async (
            req: IncomingMessage,
            res: ServerResponse,
            params: Record<string, string>,
        ): Promise<void> => {
            const projectId = params['id'];
            const workspaceId = params['wid'];
            const body = await readCustomFileFromTemplateBody(req, res);
            if (body === undefined) return;

            try {
                const { created, notices } = copyTemplateIntoOwner(
                    templateManager, projectManager, { kind: 'workspace', projectId, workspaceId }, body,
                );
                regenerateBestEffort('add-workspace-custom-file-from-template', projectId, workspaceId);
                sendJson(res, 201, { ...created, notices });
            } catch (err) {
                sendErrorFrom(res, err, 400, 'Could not copy the template.');
            }
        });
    }

    router.put('/api/projects/:id/workspaces/:wid/custom-files/:fileId', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        const workspaceId = params['wid'];
        const input = await readCustomFileBody(req, res);
        if (input === undefined) return;

        try {
            const { previous, updated } = projectManager.updateWorkspaceCustomFile(
                projectId, workspaceId, params['fileId'], input,
            );
            try {
                // A moved or renamed file must not leave its old copy behind.
                if (previous.Directory !== updated.Directory || previous.FileName !== updated.FileName) {
                    workspaceArtifactsOrchestrator.removeWorkspaceCustomFileCopy(projectId, workspaceId, previous);
                }
            } catch (err) {
                logArtifactWarning('update-workspace-custom-file', projectId, workspaceId, err);
            }
            regenerateBestEffort('update-workspace-custom-file', projectId, workspaceId);
            sendJson(res, 200, updated);
        } catch (err) {
            sendErrorFrom(res, err, 400, 'Could not update custom file.');
        }
    });

    router.delete('/api/projects/:id/workspaces/:wid/custom-files/:fileId', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const projectId = params['id'];
        const workspaceId = params['wid'];

        try {
            const removed = projectManager.removeWorkspaceCustomFile(projectId, workspaceId, params['fileId']);
            try {
                workspaceArtifactsOrchestrator.removeWorkspaceCustomFileCopy(projectId, workspaceId, removed);
            } catch (err) {
                logArtifactWarning('delete-workspace-custom-file', projectId, workspaceId, err);
            }
            regenerateBestEffort('delete-workspace-custom-file', projectId, workspaceId);
            res.writeHead(204, {});
            res.end('');
        } catch (err) {
            sendErrorFrom(res, err, 404, 'Custom file not found.');
        }
    });

    // POST /api/projects/:id/workspaces/:wid/custom-files/:fileId/transfer
    //   Body `{ mode: 'copy'|'move', targetWorkspaceId, directory?, fileName? }`.
    //   Copies/moves the file to another workspace of the same project (a copy
    //   may target this workspace with a different path). 201 with the created
    //   file. A move removes the source copy; both workspaces are regenerated.
    router.post('/api/projects/:id/workspaces/:wid/custom-files/:fileId/transfer', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        const workspaceId = params['wid'];
        const body = await readCustomFileTransferBody(req, res, 'targetWorkspaceId');
        if (body === undefined) return;

        try {
            const { created, removed } = projectManager.transferCustomFile(
                { kind: 'workspace', projectId, workspaceId }, params['fileId'],
                { kind: 'workspace', projectId, workspaceId: body.targetId }, body.mode, body.overrides,
            );
            if (removed) {
                try {
                    workspaceArtifactsOrchestrator.removeWorkspaceCustomFileCopy(projectId, workspaceId, removed);
                } catch (err) {
                    logArtifactWarning('transfer-workspace-custom-file', projectId, workspaceId, err);
                }
            }
            regenerateBestEffort('transfer-workspace-custom-file', projectId, body.targetId);
            if (body.targetId !== workspaceId) regenerateBestEffort('transfer-workspace-custom-file', projectId, workspaceId);
            sendJson(res, 201, created);
        } catch (err) {
            sendErrorFrom(res, err, 400, 'Could not transfer custom file.');
        }
    });

    // Helper: augment a WorkspaceInfo with an `Initialized` boolean and `FolderPath` string.
    function withInitialized<T extends { ProjectID: string; WorkspaceID: string }>(ws: T): T & { Initialized: boolean; FolderPath: string } {
        const wsFolder = workspaceFolder(ws.ProjectID, ws.WorkspaceID);
        return { ...ws, Initialized: fs.existsSync(wsFolder), FolderPath: wsFolder };
    }

    /**
     * Look up a workspace by project and workspace ID.
     *
     * Sends a `404` response and returns `undefined` when the workspace (or its
     * parent project) cannot be found, so callers can use a one-line early-exit
     * guard:
     *
     * ```ts
     * const workspace = resolveWorkspace(res, projectId, workspaceId);
     * if (workspace === undefined) return; // 404 already sent
     * ```
     *
     * @param res         - The outgoing HTTP response (used to send the 404 error).
     * @param projectId   - The ID of the parent project.
     * @param workspaceId - The ID of the workspace to look up.
     * @returns The matching `WorkspaceInfo` on success, or `undefined` when a 404
     *          has already been written to `res`.
     */
    function resolveWorkspace(
        res: ServerResponse,
        projectId: string,
        workspaceId: string,
    ): WorkspaceInfo | undefined {
        try {
            const ws = workspaceManager.getById(projectId, workspaceId);
            if (ws === undefined) {
                sendError(res, 404, `Workspace "${workspaceId}" not found in project "${projectId}".`);
                return undefined;
            }
            return ws;
        } catch (err) {
            sendError(res, errorStatus(err, 404), err instanceof Error ? err.message : 'Not found.');
            return undefined;
        }
    }

    // ------------------------------------------------------------------
    // GET /api/projects/:id/workspaces — list all workspaces
    // ------------------------------------------------------------------
    router.get('/api/projects/:id/workspaces', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            const workspaces = workspaceManager.list(params['id']);
            sendJson(res, 200, workspaces.map(withInitialized));
        } catch (err) {
            const status = errorStatus(err, 500);
            sendError(res, status, status === 500 || !(err instanceof Error) ? 'Internal server error.' : err.message);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/projects/:id/workspaces — create a workspace
    // ------------------------------------------------------------------
    router.post('/api/projects/:id/workspaces', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { workspaceId, description } = body as {
            workspaceId?: unknown;
            description?: unknown;
        };

        if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
            sendError(res, 400, 'Missing required field: workspaceId (non-empty string).');
            return;
        }

        const desc = typeof description === 'string' ? description : undefined;

        try {
            const created = workspaceManager.create(params['id'], workspaceId.trim(), desc);
            refreshSiblingsBestEffort(params['id'], created.WorkspaceID);
            sendJson(res, 201, created);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Could not create workspace.';
            sendError(res, errorStatus(err, 400), msg);
        }
    });

    // ------------------------------------------------------------------
    // GET /api/projects/:id/workspaces/:wid — get one workspace
    // ------------------------------------------------------------------
    router.get('/api/projects/:id/workspaces/:wid', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const workspace = resolveWorkspace(res, params['id'], params['wid']);
        if (workspace === undefined) return;
        sendJson(res, 200, withInitialized(workspace));
    });

    // ------------------------------------------------------------------
    // PUT /api/projects/:id/workspaces/:wid — update workspace description and/or notes
    // ------------------------------------------------------------------
    router.put('/api/projects/:id/workspaces/:wid', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { description, notes } = body as { description?: unknown; notes?: unknown };

        const hasDescription = typeof description === 'string';
        const hasNotes = typeof notes === 'string';

        if (!hasDescription && !hasNotes) {
            sendError(res, 400, 'Request body must include at least one updatable field: description or notes.');
            return;
        }

        const changes: { Description?: string; Notes?: string } = {};
        if (hasDescription) changes.Description = description as string;
        if (hasNotes) changes.Notes = notes as string;

        const projectId = params['id'];
        const workspaceId = params['wid'];

        try {
            const updated = workspaceManager.update(projectId, workspaceId, changes);

            // Regenerate this workspace's artefact set so an edited
            // description/notes value is reflected without a manual
            // regenerate step.
            try {
                workspaceArtifactsOrchestrator.regenerateWorkspace(projectId, workspaceId);
            } catch (err) {
                logArtifactWarning('update-workspace', projectId, workspaceId, err);
            }

            sendJson(res, 200, updated);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Not found.';
            sendError(res, errorStatus(err, 400), msg);
        }
    });

    // ------------------------------------------------------------------
    // PUT /api/projects/:id/workspaces/:wid/rename — rename a workspace
    // ------------------------------------------------------------------
    router.put('/api/projects/:id/workspaces/:wid/rename', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { newId } = body as { newId?: unknown };

        if (typeof newId !== 'string' || newId.trim() === '') {
            sendError(res, 400, 'Missing required field: newId (non-empty string).');
            return;
        }

        const projectId = params['id'];
        const oldId = params['wid'];

        try {
            const renamed = workspaceManager.rename(projectId, oldId, newId.trim());

            // `WorkspaceManager.rename()` is data-layer only (no filesystem
            // move), so `project.Workspaces[renamed.WorkspaceID]` already
            // exists by the time it returns — unlike
            // `WorkspaceOrchestrator.renameWorkspace()`'s on-disk folder move,
            // no `workspaceMeta` override is required here.
            try {
                workspaceArtifactsOrchestrator.regenerateWorkspace(projectId, renamed.WorkspaceID);
                workspaceArtifactsOrchestrator.removeWorkspace(projectId, oldId);
            } catch (err) {
                logArtifactWarning('rename-workspace', projectId, renamed.WorkspaceID, err);
            }

            refreshSiblingsBestEffort(projectId, renamed.WorkspaceID);

            sendJson(res, 200, renamed);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Could not rename workspace.';
            sendError(res, errorStatus(err, 400), msg);
        }
    });

    // ------------------------------------------------------------------
    // DELETE /api/projects/:id/workspaces/:wid — delete a workspace
    // ------------------------------------------------------------------
    router.delete('/api/projects/:id/workspaces/:wid', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const projectId = params['id'];
        const workspaceId = params['wid'];

        try {
            workspaceManager.remove(projectId, workspaceId);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Not found.';
            sendError(res, errorStatus(err, 400), msg);
            return;
        }

        try {
            workspaceArtifactsOrchestrator.removeWorkspace(projectId, workspaceId);
        } catch (err) {
            logArtifactWarning('delete-workspace', projectId, workspaceId, err);
        }

        refreshSiblingsBestEffort(projectId, workspaceId);

        res.writeHead(204, {});
        res.end('');
    });

    // ------------------------------------------------------------------
    // POST /api/projects/:id/workspaces/:wid/setup — initialize workspace
    // filesystem (create folder, clone repos, generate .code-workspace file).
    // Idempotent: skips repositories whose folder already exists on disk.
    // ------------------------------------------------------------------
    router.post('/api/projects/:id/workspaces/:wid/setup', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        const workspaceId = params['wid'];

        // Verify workspace data entry exists
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        try {
            const result = await workspaceOrchestrator.createWorkspace(projectId, workspaceId);
            sendJson(res, 200, result);
        } catch (err) {
            sendError(res, 500, err instanceof Error ? err.message : 'Failed to set up workspace.');
        }
    });

    // ------------------------------------------------------------------
    // POST /api/projects/:id/workspaces/:wid/regenerate-workspace-file
    // Regenerates the full per-workspace artefact set (the .code-workspace
    // file plus the three generated index files) from the current project
    // repository list without cloning, via the WorkspaceArtifactsOrchestrator
    // choke-point. Lightweight, no git operations. The route path is kept
    // despite the wider behaviour — renaming it would break the existing
    // GUI client method and the workspace-health `fixAction` contract for no
    // user-visible gain.
    // ------------------------------------------------------------------
    router.post('/api/projects/:id/workspaces/:wid/regenerate-workspace-file', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const projectId = params['id'];
        const workspaceId = params['wid'];

        // Verify project exists.
        const project = projectManager.getById(projectId);
        if (!project) {
            sendError(res, 404, `Project "${projectId}" not found.`);
            return;
        }

        // Verify workspace data entry exists.
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        // Verify workspace folder exists on disk (workspace must be initialized).
        const wsFolder = workspaceFolder(projectId, workspaceId);
        if (!fs.existsSync(wsFolder)) {
            sendError(res, 400, `Workspace folder does not exist. Run setup first.`);
            return;
        }

        try {
            workspaceArtifactsOrchestrator.regenerateWorkspace(projectId, workspaceId);
            sendJson(res, 200, { success: true });
        } catch (err) {
            sendError(res, 500, err instanceof Error ? err.message : 'Failed to regenerate workspace file.');
        }
    });

    // ------------------------------------------------------------------
    // GET /api/projects/:id/workspaces/:wid/health
    // Returns a WorkspaceHealthReport describing any structural issues.
    // Uninitialized workspaces (folder not yet created) are considered
    // healthy and return { healthy: true, issues: [] } immediately.
    // ------------------------------------------------------------------
    router.get('/api/projects/:id/workspaces/:wid/health', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const projectId   = params['id'];
        const workspaceId = params['wid'];

        // Verify project exists and obtain its repository list.
        const project = projectManager.getById(projectId);
        if (!project) {
            sendError(res, 404, `Project "${projectId}" not found.`);
            return;
        }

        // Verify workspace data entry exists.
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        // Uninitialized workspaces are considered healthy — they have not been
        // set up yet, so structural checks are not applicable.
        const wsDir = workspaceFolder(projectId, workspaceId);
        if (!fs.existsSync(wsDir)) {
            sendJson(res, 200, { healthy: true, issues: [] });
            return;
        }

        const report = checkWorkspaceHealth(
            projectId,
            workspaceId,
            appConfig.projectsFolder,
            project.Repositories,
            errorLogManager,
        );
        sendJson(res, 200, report);
    });

    // ------------------------------------------------------------------
    // POST /api/projects/:id/workspaces/:wid/launch/vscode
    // Opens the workspace's .code-workspace file in VS Code.
    // ------------------------------------------------------------------
    router.post('/api/projects/:id/workspaces/:wid/launch/vscode', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId   = params['id'];
        const workspaceId = params['wid'];

        // Verify workspace data entry exists.
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        // Verify the .code-workspace file exists on disk.
        const wsFilePath = getWorkspaceFilePath(appConfig.projectsFolder, projectId, workspaceId);
        if (!fs.existsSync(wsFilePath)) {
            sendError(res, 400, 'Workspace file does not exist. Run setup first.');
            return;
        }

        try {
            await launchFn('code', [wsFilePath]);
            sendJson(res, 200, { success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to launch VS Code.';
            errorLogManager.append({
                Severity: 'error',
                Source: 'app-launcher',
                Operation: 'launch-vscode',
                Context: { ProjectId: projectId, WorkspaceId: workspaceId },
                Message: message,
            });
            sendError(res, 500, message);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/projects/:id/workspaces/:wid/launch/github-desktop/:rid
    // Opens a repository directory in GitHub Desktop.
    // ------------------------------------------------------------------
    router.post('/api/projects/:id/workspaces/:wid/launch/github-desktop/:rid', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId   = params['id'];
        const workspaceId = params['wid'];
        const repoId      = params['rid'];

        // Verify project exists and contains the requested repository.
        const project = projectManager.getById(projectId);
        if (!project) {
            sendError(res, 404, `Project "${projectId}" not found.`);
            return;
        }
        // repoId is validated against the project allow-list here, which also prevents
        // path traversal: only IDs that were registered (kebab-case validated at creation
        // time) can match, so a segment like '..' can never reach the filesystem join below.
        if (!project.Repositories.includes(repoId)) {
            sendError(res, 404, `Repository "${repoId}" not found in project "${projectId}".`);
            return;
        }

        // Verify workspace data entry exists.
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        // Verify the repository directory exists on disk.
        const repoDir = path.join(appConfig.projectsFolder, projectId, workspaceId, repoId);
        if (!fs.existsSync(repoDir)) {
            sendError(res, 400, 'Repository directory does not exist. Run setup first.');
            return;
        }

        try {
            await launchFn('github', [repoDir]);
            sendJson(res, 200, { success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to launch GitHub Desktop.';
            errorLogManager.append({
                Severity: 'error',
                Source: 'app-launcher',
                Operation: 'launch-github-desktop',
                Context: { ProjectId: projectId, WorkspaceId: workspaceId, RepositoryId: repoId },
                Message: message,
            });
            sendError(res, 500, message);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/projects/:id/workspaces/:wid/launch/terminal
    // Opens the workspace's root folder in a native terminal window.
    // ------------------------------------------------------------------
    router.post('/api/projects/:id/workspaces/:wid/launch/terminal', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId   = params['id'];
        const workspaceId = params['wid'];

        // Verify workspace data entry exists.
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        // Verify the workspace root folder exists on disk.
        const wsDir = workspaceFolder(projectId, workspaceId);
        if (!fs.existsSync(wsDir)) {
            sendError(res, 400, 'Workspace directory does not exist. Run setup first.');
            return;
        }

        try {
            await launchTerminalFn(wsDir);
            sendJson(res, 200, { success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Failed to launch terminal.';
            errorLogManager.append({
                Severity: 'error',
                Source: 'app-launcher',
                Operation: 'launch-terminal',
                Context: { ProjectId: projectId, WorkspaceId: workspaceId },
                Message: message,
            });
            sendError(res, 500, message);
        }
    });
}
