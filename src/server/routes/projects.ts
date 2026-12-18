import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { ProjectManager } from '../../models/project/project.manager.js';
import type { WorkspaceArtifactsOrchestrator } from '../../orchestration/workspace-artifacts.js';
import type { RepositoryOrchestrator } from '../../orchestration/repository-orchestrator.js';
import type { StoreOrchestrator } from '../../orchestration/store-orchestrator.js';
import type { ErrorLogManager } from '../../error-log/error-log.manager.js';
import { errorStatus, sendJson, sendError, sendErrorFrom, readStringField, readObjectBody } from '../requestUtils.js';
import type { ProjectData } from '../../models/project/project.types.js';
import type { TemplateManager } from '../../models/template/template.manager.js';
import { previewCustomFile } from '../custom-file-preview.js';
import type { AppConfig } from '../../config/config.types.js';
import { readCustomFilePreviewBody, readCustomFileBody, readCustomFileFromTemplateBody, readCustomFileTransferBody } from '../custom-file-body.js';
import { copyTemplateIntoOwner } from '../../orchestration/template-use.js';

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Registers the standard routes for the `/api/projects` resource group
 * and its nested `/repositories` sub-resource on the provided `Router` instance.
 *
 * All handlers delegate to the supplied `ProjectManager` (and optionally
 * `RepositoryManager`) and map results or errors to the appropriate HTTP
 * status codes:
 *
 * | Method | Path                                      | Success | Failure |
 * |--------|-------------------------------------------|---------|---------|
 * | GET    | /api/projects                             | 200     | —       |
 * | GET    | /api/projects/:id                         | 200     | 404     |
 * | POST   | /api/projects                             | 201     | 400/404/409 |
 * | PUT    | /api/projects/:id                         | 200     | 404     |
 * | PUT    | /api/projects/:id/rename                  | 200     | 404/400/409 |
 * | PUT    | /api/projects/:id/store                   | 200     | 404/400/409 |
 * | DELETE | /api/projects/:id                         | 204     | 404     |
 * | POST   | /api/projects/:id/repositories            | 200     | 404/400 |
 * | DELETE | /api/projects/:id/repositories/:repoId   | 204     | 404, 500 |
 * | GET    | /api/projects/:id/custom-files            | 200     | 404     |
 * | POST   | /api/projects/:id/custom-files            | 201     | 404/400 |
 * | PUT    | /api/projects/:id/custom-files/:fileId    | 200     | 404/400 |
 * | DELETE | /api/projects/:id/custom-files/:fileId    | 204     | 404     |
 * | POST   | /api/projects/:id/custom-files/from-template | 201  | 404/400/409 |
 * | GET    | /api/projects/:id/directives              | 200     | 404     |
 * | POST   | /api/projects/:id/directives              | 201     | 404/400 |
 * | PUT    | /api/projects/:id/directives/:directiveId | 200     | 404/400 |
 * | DELETE | /api/projects/:id/directives/:directiveId | 204     | 404     |
 * | PUT    | /api/projects/:id/repositories/:repoId/role | 200   | 404/400 |
 *
 * `GET /api/projects` entries carry `StoreId`; `GET /api/projects/:id` adds a
 * `StoreId` field (from `getStoreIdOf`, it is not part of `ProjectData`).
 * `POST /api/projects` accepts an optional `storeId`; `PUT /:id/store { storeId }`
 * moves a project to another store without regenerating any artefact. A
 * `Store*Error` (or any `ConflictError`) thrown by a handler answers 409 with
 * its message, an unknown store or project 404.
 *
 * The directive and role mutations (request bodies `{ text }` and `{ role }`)
 * are followed by a best-effort `refreshProjectIndexes()` that rewrites the
 * index files of every workspace of the project; a failure is logged as a
 * warning and does not change the response. Workspace-scoped directives live
 * in `routes/workspaces.ts`.
 *
 * The four lifecycle handlers that mutate a project's metadata or
 * workspace/repository set — `PUT /:id`, `DELETE /:id`, `PUT /:id/rename`,
 * and `POST /:id/repositories` —
 * additionally call
 * `workspaceArtifacts` (the per-workspace artefact choke-point) after their
 * `ProjectManager` call succeeds, so the generated `.code-workspace` and
 * index files never go stale. A failure inside one of those calls is logged
 * to `errorLogManager` at `Severity: 'warning'` and does not affect the
 * handler's own response — see `logArtifactWarning()` below.
 *
 * `DELETE /:id/repositories/:repoId` reaches the same artefact choke-point
 * indirectly through `repositoryOrchestrator.removeRepositoryFromProject()`
 * instead, which also deletes the repository's clone folders from every
 * workspace of the project (under a path-traversal guard) and emits an
 * `unlink-repository` audit entry — mirroring how
 * `DELETE /api/repositories/:id` delegates to
 * `repositoryOrchestrator.deleteRepositoryGlobally()` in `routes/repositories.ts`.
 */
export function registerProjectRoutes(
    router: Router,
    projectManager: ProjectManager,
    /**
     * Choke-point orchestrator for the per-workspace artefact set
     * (`.code-workspace` + generated index files). Consulted by the four
     * lifecycle handlers listed above.
     */
    workspaceArtifacts: WorkspaceArtifactsOrchestrator,
    /**
     * Orchestrator for repository lifecycle operations across projects.
     * `DELETE /:id/repositories/:repoId` calls
     * `removeRepositoryFromProject()` on it so unlinking a repository also
     * removes its clone folders from every workspace of the project and
     * emits the audit trail entry, rather than only updating the project's
     * data record.
     */
    repositoryOrchestrator: RepositoryOrchestrator,
    errorLogManager: ErrorLogManager,
    /**
     * Store orchestrator; `PUT /:id/store` calls `moveProject()` on it so a
     * move writes the `move-project` audit entry, as the CLI does.
     */
    storeOrchestrator: StoreOrchestrator,
    /**
     * Template manager; enables `POST /:id/custom-files/from-template`. The
     * route is not registered when omitted.
     */
    templateManager?: TemplateManager,
    /**
     * Application config; supplies the projects folder for the built-in
     * variables of `POST /:id/custom-files/preview`. The route is not
     * registered when omitted.
     */
    appConfig?: AppConfig,
): void {
    /**
     * Records a `Severity: 'warning'` entry when an artefact-choke-point call
     * fails after its triggering `ProjectManager` operation has already
     * succeeded. The triggering handler's own response is unaffected — the
     * artefact set going briefly stale is preferable to surfacing a 5xx for a
     * mutation that otherwise completed correctly.
     *
     * @param operation - Short identifier for the lifecycle action in progress
     *                    (e.g. `'delete-project'`, `'rename-project'`).
     * @param projectId - The project ID involved in the operation.
     * @param workspaceId - The workspace ID involved, when applicable.
     * @param err       - The error thrown by the artefact-choke-point call.
     */
    function logArtifactWarning(
        operation: string,
        projectId: string,
        workspaceId: string | undefined,
        err: unknown,
    ): void {
        const message = err instanceof Error ? err.message : String(err);
        errorLogManager.append({
            Severity: 'warning',
            Source: 'workspace-index',
            Operation: operation,
            Context: workspaceId !== undefined
                ? { ProjectId: projectId, WorkspaceId: workspaceId }
                : { ProjectId: projectId },
            Message: `Failed to update workspace artefacts after "${operation}": ${message}`,
        });
    }

    /**
     * Look up a project by ID.
     *
     * Sends a `404` response and returns `undefined` when the project
     * cannot be found.
     *
     * @param res       - The outgoing HTTP response (used to send the 404 error).
     * @param projectId - The ID of the project to look up.
     * @returns The matching `ProjectData` on success, or `undefined` when a 404
     *          has already been written to `res`.
     */
    function resolveProject(
        res: ServerResponse,
        projectId: string,
    ): ProjectData | undefined {
        // A `StoreUnavailableError` propagates to the router safety net (409).
        const project = projectManager.getById(projectId);
        if (project === undefined) {
            sendError(res, 404, `Project with ID "${projectId}" not found.`);
            return undefined;
        }
        return project;
    }

    // ------------------------------------------------------------------
    // GET /api/projects — list all
    // ------------------------------------------------------------------
    router.get('/api/projects', (
        _req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        const projects = projectManager.list();
        sendJson(res, 200, projects);
    });

    // ------------------------------------------------------------------
    // GET /api/projects/:id — get one by ID
    // ------------------------------------------------------------------
    router.get('/api/projects/:id', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const project = resolveProject(res, params['id']);
        if (project === undefined) return;
        let storeId: string;
        try {
            storeId = projectManager.getStoreIdOf(project.Id);
        } catch (err) {
            sendError(res, errorStatus(err, 404), err instanceof Error ? err.message : 'Project not found.');
            return;
        }
        sendJson(res, 200, { ...project, StoreId: storeId });
    });

    // ------------------------------------------------------------------
    // POST /api/projects — create
    // ------------------------------------------------------------------
    router.post('/api/projects', async (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { name, repositoryIds, description, id, storeId } = body as {
            name?: unknown;
            repositoryIds?: unknown;
            description?: unknown;
            id?: unknown;
            storeId?: unknown;
        };

        if (typeof name !== 'string' || name.trim() === '') {
            sendError(res, 400, 'Missing required field: name (non-empty string).');
            return;
        }

        const repoIds: string[] = [];
        if (repositoryIds !== undefined) {
            if (!Array.isArray(repositoryIds)) {
                sendError(res, 400, 'Field repositoryIds must be an array of strings.');
                return;
            }
            for (const rid of repositoryIds as unknown[]) {
                if (typeof rid !== 'string') {
                    sendError(res, 400, 'Field repositoryIds must contain only strings.');
                    return;
                }
                repoIds.push(rid);
            }
        }

        if (storeId !== undefined && (typeof storeId !== 'string' || storeId.trim() === '')) {
            sendError(res, 400, 'Field storeId must be a non-empty string.');
            return;
        }

        const explicitId = typeof id === 'string' ? id : undefined;
        const desc = typeof description === 'string' ? description : undefined;

        try {
            const project = projectManager.create(name.trim(), repoIds, desc, explicitId, storeId);
            sendJson(res, 201, project);
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not create project.');
        }
    });

    // ------------------------------------------------------------------
    // PUT /api/projects/:id — update name / description
    // ------------------------------------------------------------------
    router.put('/api/projects/:id', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const id = params['id'];

        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { name, description } = body as { name?: unknown; description?: unknown };

        const changes: { Name?: string; Description?: string } = {};
        if (typeof name === 'string') changes.Name = name;
        if (typeof description === 'string') changes.Description = description;

        if (Object.keys(changes).length === 0) {
            sendError(res, 400, 'At least one of name or description must be provided.');
            return;
        }

        try {
            const updated = projectManager.update(id, changes);

            // Regenerate the artefact set for every workspace so an edited
            // description is reflected without a manual regenerate step.
            try {
                workspaceArtifacts.regenerateProject(id);
            } catch (err) {
                logArtifactWarning('update-project', id, undefined, err);
            }

            sendJson(res, 200, updated);
        } catch (err) {
            sendError(res, errorStatus(err, 404), err instanceof Error ? err.message : 'Project not found.');
        }
    });

    // ------------------------------------------------------------------
    // PUT /api/projects/:id/store — move to another store
    // ------------------------------------------------------------------
    router.put('/api/projects/:id/store', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const targetStoreId = await readStringField(req, res, 'storeId');
        if (targetStoreId === undefined) return;
        if (targetStoreId.trim() === '') {
            sendError(res, 400, 'Field storeId must be a non-empty string.');
            return;
        }
        try {
            // No artefact regeneration: the project's content and workspaces are unchanged.
            const moved = storeOrchestrator.moveProject(params['id'], targetStoreId.trim());
            sendJson(res, 200, { ...moved, StoreId: targetStoreId.trim() });
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not move project.');
        }
    });

    // ------------------------------------------------------------------
    // PUT /api/projects/:id/rename — rename (change project ID)
    // ------------------------------------------------------------------
    router.put('/api/projects/:id/rename', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const oldId = params['id'];

        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { newId } = body as { newId?: unknown };

        if (typeof newId !== 'string' || newId.trim() === '') {
            sendError(res, 400, 'Missing required field: newId (non-empty string).');
            return;
        }

        try {
            const renamed = projectManager.rename(oldId, newId.trim());

            // Regenerate the artefact set for every workspace under the new
            // project ID, then remove the stale set left behind under the old
            // ID. `renamed.Workspaces` reflects the post-rename data, so the
            // regenerate side already has everything it needs — unlike
            // `WorkspaceOrchestrator.renameWorkspace()`'s on-disk folder move,
            // no `workspaceMeta` override is required here (see
            // `RegenerateWorkspaceOverrides`).
            for (const workspaceId of Object.keys(renamed.Workspaces)) {
                try {
                    workspaceArtifacts.regenerateWorkspace(renamed.Id, workspaceId);
                    workspaceArtifacts.removeWorkspace(oldId, workspaceId);
                } catch (err) {
                    logArtifactWarning('rename-project', renamed.Id, workspaceId, err);
                }
            }

            sendJson(res, 200, renamed);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Could not rename project.';
            sendError(res, errorStatus(err, 400), msg);
        }
    });

    // ------------------------------------------------------------------
    // DELETE /api/projects/:id — delete a project
    // ------------------------------------------------------------------
    router.delete('/api/projects/:id', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const projectId = params['id'];

        // Captured before removal — the workspace list is unavailable once the
        // project's data file is gone, and it's needed to remove every
        // workspace's artefact set below.
        let project: ProjectData | undefined;
        try {
            project = projectManager.getById(projectId);
            projectManager.remove(projectId);
        } catch (err) {
            const status = errorStatus(err, 404);
            sendError(
                res,
                status,
                err instanceof Error && status === 409
                    ? err.message
                    : `Project with ID "${projectId}" not found.`,
            );
            return;
        }

        if (project !== undefined) {
            for (const workspaceId of Object.keys(project.Workspaces)) {
                try {
                    workspaceArtifacts.removeWorkspace(projectId, workspaceId);
                } catch (err) {
                    logArtifactWarning('delete-project', projectId, workspaceId, err);
                }
            }
        }

        res.writeHead(204, {});
        res.end('');
    });

    // ------------------------------------------------------------------
    // Custom files — /api/projects/:id/custom-files[/:fileId]
    //
    //   Request bodies are camelCase (`directory`, `fileName`, `label`,
    //   `description`, `content`, `listInAgents`); responses carry the stored
    //   PascalCase `CustomFile` shape. Every mutation syncs the files into all
    //   workspaces through the artefact choke-point; delete and move/rename
    //   first remove the previous on-disk copies. A sync failure is logged as
    //   a warning and does not change the response.
    // ------------------------------------------------------------------

    router.get('/api/projects/:id/custom-files', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, projectManager.listCustomFiles(params['id']));
        } catch (err) {
            sendError(res, errorStatus(err, 404), err instanceof Error ? err.message : 'Project not found.');
        }
    });

    // POST /api/projects/:id/custom-files/preview
    //   Body `{ workspaceId, fileName, content, directory?, lineEnding? }`.
    //   Renders unsaved content for that workspace; writes nothing. 200 with
    //   `{ ok: true, content, executable, lineEnding }` or `{ ok: false, issues }`.
    //   Registered before the `:fileId` routes.
    if (appConfig !== undefined) {
        router.post('/api/projects/:id/custom-files/preview', async (
            req: IncomingMessage,
            res: ServerResponse,
            params: Record<string, string>,
        ): Promise<void> => {
            const projectId = params['id'];
            const project = resolveProject(res, projectId);
            if (project === undefined) return;

            const body = await readCustomFilePreviewBody(req, res, true);
            if (body === undefined) return;

            const workspaceId = body.workspaceId as string;
            if (!Object.prototype.hasOwnProperty.call(project.Workspaces, workspaceId)) {
                sendError(res, 404, `Workspace "${workspaceId}" not found in project "${projectId}".`);
                return;
            }
            sendJson(res, 200, previewCustomFile(body, appConfig.projectsFolder, projectId, workspaceId));
        });
    }

    router.post('/api/projects/:id/custom-files', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        if (resolveProject(res, projectId) === undefined) return;

        const input = await readCustomFileBody(req, res);
        if (input === undefined) return;

        try {
            const created = projectManager.addCustomFile(projectId, input);
            try {
                workspaceArtifacts.regenerateProject(projectId);
            } catch (err) {
                logArtifactWarning('add-custom-file', projectId, undefined, err);
            }
            sendJson(res, 201, created);
        } catch (err) {
            sendErrorFrom(res, err, 400, 'Could not add custom file.');
        }
    });

    // POST /api/projects/:id/custom-files/from-template
    //   Body `{ templateStoreId, templateId, directory?, fileName?, acknowledgeRisk? }`.
    //   Copies the template into this project as an independent custom file
    //   (201 with the file plus `notices`). Registered before the `:fileId`
    //   routes. The target project is re-synced, best-effort.
    if (templateManager !== undefined) {
        router.post('/api/projects/:id/custom-files/from-template', async (
            req: IncomingMessage,
            res: ServerResponse,
            params: Record<string, string>,
        ): Promise<void> => {
            const projectId = params['id'];
            if (resolveProject(res, projectId) === undefined) return;

            const body = await readCustomFileFromTemplateBody(req, res);
            if (body === undefined) return;

            try {
                const { created, notices } = copyTemplateIntoOwner(
                    templateManager, projectManager, { kind: 'project', projectId }, body,
                );
                try {
                    workspaceArtifacts.regenerateProject(projectId);
                } catch (err) {
                    logArtifactWarning('add-custom-file-from-template', projectId, undefined, err);
                }
                sendJson(res, 201, { ...created, notices });
            } catch (err) {
                sendErrorFrom(res, err, 400, 'Could not copy the template.');
            }
        });
    }

    router.put('/api/projects/:id/custom-files/:fileId', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        if (resolveProject(res, projectId) === undefined) return;

        const input = await readCustomFileBody(req, res);
        if (input === undefined) return;

        try {
            const { previous, updated } = projectManager.updateCustomFile(projectId, params['fileId'], input);
            try {
                // A moved or renamed file must not leave its old copy behind.
                if (previous.Directory !== updated.Directory || previous.FileName !== updated.FileName) {
                    workspaceArtifacts.removeCustomFileCopies(projectId, previous);
                }
                workspaceArtifacts.regenerateProject(projectId);
            } catch (err) {
                logArtifactWarning('update-custom-file', projectId, undefined, err);
            }
            sendJson(res, 200, updated);
        } catch (err) {
            sendErrorFrom(res, err, 400, 'Could not update custom file.');
        }
    });

    router.delete('/api/projects/:id/custom-files/:fileId', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const projectId = params['id'];

        try {
            const removed = projectManager.removeCustomFile(projectId, params['fileId']);
            try {
                workspaceArtifacts.removeCustomFileCopies(projectId, removed);
                workspaceArtifacts.regenerateProject(projectId);
            } catch (err) {
                logArtifactWarning('delete-custom-file', projectId, undefined, err);
            }
            res.writeHead(204, {});
            res.end('');
        } catch (err) {
            sendErrorFrom(res, err, 404, 'Custom file not found.');
        }
    });

    // POST /api/projects/:id/custom-files/:fileId/transfer
    //   Body `{ mode: 'copy'|'move', targetProjectId, directory?, fileName? }`.
    //   Copies/moves the file to another project (a copy may target this
    //   project with a different path). 201 with the created file. A move
    //   removes the source's on-disk copies; both projects are re-synced.
    router.post('/api/projects/:id/custom-files/:fileId/transfer', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        if (resolveProject(res, projectId) === undefined) return;

        const body = await readCustomFileTransferBody(req, res, 'targetProjectId');
        if (body === undefined) return;

        try {
            const { created, removed } = projectManager.transferCustomFile(
                { kind: 'project', projectId }, params['fileId'],
                { kind: 'project', projectId: body.targetId }, body.mode, body.overrides,
            );
            try {
                if (removed) workspaceArtifacts.removeCustomFileCopies(projectId, removed);
                workspaceArtifacts.regenerateProject(body.targetId);
                if (body.targetId !== projectId) workspaceArtifacts.regenerateProject(projectId);
            } catch (err) {
                logArtifactWarning('transfer-custom-file', projectId, undefined, err);
            }
            sendJson(res, 201, created);
        } catch (err) {
            sendErrorFrom(res, err, 400, 'Could not transfer custom file.');
        }
    });

    // ------------------------------------------------------------------
    // Directives — /api/projects/:id/directives[/:directiveId]
    // Repository role — PUT /api/projects/:id/repositories/:repoId/role
    //
    //   Request bodies are `{ text: string }` (directives) and
    //   `{ role: string }` (role; empty clears it). Every mutation refreshes
    //   the index files of all workspaces, best-effort.
    // ------------------------------------------------------------------

    /**
     * Rewrites the index files of every workspace of the project. Never
     * throws: a thrown error or a per-workspace failure is logged as a warning.
     */
    function refreshIndexesBestEffort(operation: string, projectId: string): void {
        try {
            const result = workspaceArtifacts.refreshProjectIndexes(projectId);
            for (const failure of result.failed) {
                logArtifactWarning(operation, projectId, failure.workspaceId, new Error(failure.error));
            }
        } catch (err) {
            logArtifactWarning(operation, projectId, undefined, err);
        }
    }

    router.get('/api/projects/:id/directives', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, projectManager.listDirectives(params['id'], { kind: 'project' }));
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Project not found.');
        }
    });

    router.post('/api/projects/:id/directives', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        if (resolveProject(res, projectId) === undefined) return;

        const text = await readStringField(req, res, 'text');
        if (text === undefined) return;

        try {
            const created = projectManager.addDirective(projectId, { kind: 'project' }, { Text: text });
            refreshIndexesBestEffort('add-directive', projectId);
            sendJson(res, 201, created);
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not add directive.');
        }
    });

    router.put('/api/projects/:id/directives/:directiveId', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        if (resolveProject(res, projectId) === undefined) return;

        const text = await readStringField(req, res, 'text');
        if (text === undefined) return;

        try {
            const updated = projectManager.updateDirective(projectId, { kind: 'project' }, params['directiveId'], { Text: text });
            refreshIndexesBestEffort('update-directive', projectId);
            sendJson(res, 200, updated);
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not update directive.');
        }
    });

    router.delete('/api/projects/:id/directives/:directiveId', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const projectId = params['id'];
        try {
            projectManager.removeDirective(projectId, { kind: 'project' }, params['directiveId']);
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Directive not found.');
            return;
        }
        refreshIndexesBestEffort('delete-directive', projectId);
        res.writeHead(204, {});
        res.end('');
    });

    router.put('/api/projects/:id/repositories/:repoId/role', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];
        if (resolveProject(res, projectId) === undefined) return;

        const role = await readStringField(req, res, 'role');
        if (role === undefined) return;

        try {
            const stored = projectManager.setRepositoryRole(projectId, params['repoId'], role);
            refreshIndexesBestEffort('set-repository-role', projectId);
            sendJson(res, 200, { role: stored });
        } catch (err) {
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not set repository role.');
        }
    });

    // ------------------------------------------------------------------
    // POST /api/projects/:id/repositories — link a repo to a project
    // ------------------------------------------------------------------
    router.post('/api/projects/:id/repositories', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const projectId = params['id'];

        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { repositoryId } = body as { repositoryId?: unknown };

        if (typeof repositoryId !== 'string' || repositoryId.trim() === '') {
            sendError(res, 400, 'Missing required field: repositoryId (non-empty string).');
            return;
        }

        try {
            const updated = projectManager.addRepository(projectId, repositoryId.trim());

            try {
                workspaceArtifacts.regenerateProject(projectId);
            } catch (err) {
                logArtifactWarning('link-repository', projectId, undefined, err);
            }

            sendJson(res, 200, updated);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Could not link repository.';
            sendError(res, errorStatus(err, 400), msg);
        }
    });

    // ------------------------------------------------------------------
    // DELETE /api/projects/:id/repositories/:repoId — unlink a repo
    //
    //   Routes through `RepositoryOrchestrator.removeRepositoryFromProject()`
    //   rather than `projectManager.removeRepository()` directly, so the
    //   unlink also deletes the repository's clone folders from every
    //   workspace of the project (under a path-traversal guard) and emits an
    //   `unlink-repository` audit entry. Both the project-existence and
    //   repository-association checks are performed here rather than relying
    //   on `removeRepositoryFromProject()`'s own not-found throws, because
    //   those throws are plain `Error`s (not `NotFoundError`) and would
    //   otherwise be misclassified as a 500 below — mirrors the precondition
    //   precedent in `routes/repositories.ts`'s `DELETE /:id` handler.
    // ------------------------------------------------------------------
    router.delete('/api/projects/:id/repositories/:repoId', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const projectId = params['id'];
        const repoId = params['repoId'];

        const project = resolveProject(res, projectId);
        if (project === undefined) return;

        if (!project.Repositories.includes(repoId)) {
            sendError(res, 404, `Repository "${repoId}" is not listed in project "${projectId}".`);
            return;
        }

        try {
            repositoryOrchestrator.removeRepositoryFromProject(projectId, repoId);
        } catch {
            sendError(res, 500, 'Internal server error.');
            return;
        }

        res.writeHead(204, {});
        res.end('');
    });
}
