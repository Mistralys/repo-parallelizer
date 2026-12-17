import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { TemplateManager } from '../../models/template/template.manager.js';
import type { ProjectManager } from '../../models/project/project.manager.js';
import { NotFoundError } from '../../errors.js';
import {
    readCustomFileBody,
    readTemplateFromCustomFileBody,
    readTemplateResolveBody,
} from '../custom-file-body.js';
import { errorStatus, sendError, sendJson } from '../requestUtils.js';

/**
 * Registers the file-template routes.
 *
 * | Method | Path                                                   | Success | Failure         |
 * |--------|--------------------------------------------------------|---------|-----------------|
 * | GET    | /api/templates                                         | 200     | —               |
 * | GET    | /api/stores/:storeId/templates                         | 200     | 404/409         |
 * | POST   | /api/stores/:storeId/templates                         | 201     | 400/404/409     |
 * | POST   | /api/stores/:storeId/templates/from-custom-file        | 201     | 400/404/409     |
 * | GET    | /api/stores/:storeId/templates/:templateId             | 200     | 404/409         |
 * | PUT    | /api/stores/:storeId/templates/:templateId             | 200     | 400/404/409     |
 * | DELETE | /api/stores/:storeId/templates/:templateId             | 200     | 404/409         |
 * | POST   | /api/stores/:storeId/templates/:templateId/resolve     | 200     | 400/404/409     |
 *
 * The merged list never carries template content and names the stores it had
 * to skip in `unavailableStores: [{ id, name }]`. Per-store routes answer 409
 * for an unavailable or read-only store and 404 for an unknown store or
 * template. Request bodies are camelCase; responses carry templates as stored
 * (PascalCase fields).
 *
 * The router is first-match-wins: the static `from-custom-file` route is
 * registered before the `:templateId` wildcard routes so that a template
 * whose ID equals `from-custom-file` can never shadow it for POST.
 *
 * The resolve route is advisory: it makes one `resolveForUse` call, answers
 * the final path, the notices and `riskAcknowledgementRequired`, never the
 * content, and writes nothing. The from-template routes re-resolve on submit
 * and remain the only risk gate.
 */
export function registerTemplateRoutes(
    router: Router,
    templateManager: TemplateManager,
    projectManager: ProjectManager,
): void {
    function fail(res: ServerResponse, err: unknown, fallback: number, defaultMessage: string): void {
        sendError(res, errorStatus(err, fallback), err instanceof Error ? err.message : defaultMessage);
    }

    // ------------------------------------------------------------------
    // GET /api/templates — merged list, without content
    // ------------------------------------------------------------------
    router.get('/api/templates', (_req: IncomingMessage, res: ServerResponse): void => {
        try {
            const { templates, unavailableStores } = templateManager.list();
            sendJson(res, 200, {
                templates: templates.map(({ Content: _content, ...rest }) => rest),
                unavailableStores: unavailableStores.map((s) => ({ id: s.storeId, name: s.storeName })),
            });
        } catch (err) {
            fail(res, err, 500, 'Could not list the templates.');
        }
    });

    // ------------------------------------------------------------------
    // Per-store collection
    // ------------------------------------------------------------------
    router.get('/api/stores/:storeId/templates', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            const own = templateManager.listInStore(params['storeId']);
            sendJson(res, 200, own.map(({ Content: _content, ...rest }) => rest));
        } catch (err) {
            fail(res, err, 400, 'Could not list the templates.');
        }
    });

    router.post('/api/stores/:storeId/templates', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const input = await readCustomFileBody(req, res);
        if (input === undefined) return;
        try {
            sendJson(res, 201, templateManager.create(params['storeId'], input));
        } catch (err) {
            fail(res, err, 400, 'Could not create the template.');
        }
    });

    // Static route first: see the class comment on shadowing.
    router.post('/api/stores/:storeId/templates/from-custom-file', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readTemplateFromCustomFileBody(req, res);
        if (body === undefined) return;
        try {
            const files = body.workspaceId === undefined
                ? projectManager.listCustomFiles(body.projectId)
                : projectManager.listWorkspaceCustomFiles(body.projectId, body.workspaceId);
            const file = files.find((f) => f.Id === body.fileId);
            if (file === undefined) {
                throw new NotFoundError(`Custom file "${body.fileId}" does not exist.`);
            }
            sendJson(res, 201, templateManager.createFromCustomFile(params['storeId'], file));
        } catch (err) {
            fail(res, err, 400, 'Could not save the custom file as a template.');
        }
    });

    // ------------------------------------------------------------------
    // Single template
    // ------------------------------------------------------------------
    router.get('/api/stores/:storeId/templates/:templateId', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, templateManager.get({ storeId: params['storeId'], templateId: params['templateId'] }));
        } catch (err) {
            fail(res, err, 400, 'Could not read the template.');
        }
    });

    router.put('/api/stores/:storeId/templates/:templateId', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const input = await readCustomFileBody(req, res);
        if (input === undefined) return;
        try {
            sendJson(
                res,
                200,
                templateManager.update({ storeId: params['storeId'], templateId: params['templateId'] }, input),
            );
        } catch (err) {
            fail(res, err, 400, 'Could not update the template.');
        }
    });

    router.delete('/api/stores/:storeId/templates/:templateId', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, templateManager.remove({ storeId: params['storeId'], templateId: params['templateId'] }));
        } catch (err) {
            fail(res, err, 400, 'Could not delete the template.');
        }
    });

    // ------------------------------------------------------------------
    // POST …/resolve — read-only, advisory preview of a copy
    // ------------------------------------------------------------------
    router.post('/api/stores/:storeId/templates/:templateId/resolve', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readTemplateResolveBody(req, res);
        if (body === undefined) return;
        try {
            const targetStoreId = projectManager.getStoreIdOf(body.projectId);
            const resolution = templateManager.resolveForUse(
                { storeId: params['storeId'], templateId: params['templateId'] },
                targetStoreId,
                body.overrides,
            );
            sendJson(res, 200, {
                directory: resolution.directory,
                fileName: resolution.fileName,
                notices: {
                    executable: resolution.executable,
                    autoExecuting: resolution.autoExecuting,
                    crossStore: resolution.crossStore,
                },
                riskAcknowledgementRequired: resolution.riskAcknowledgementRequired,
            });
        } catch (err) {
            fail(res, err, 400, 'Could not resolve the template.');
        }
    });
}
