import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { StoreRegistry } from '../../models/store/store-registry.js';
import { StoreTrustRequiredError } from '../../orchestration/store-orchestrator.js';
import type { StoreOrchestrator, EditStoreInput } from '../../orchestration/store-orchestrator.js';
import { parseMaterializeResolutions } from '../../orchestration/store-materialize-orchestrator.js';
import type { StoreMaterializeOrchestrator } from '../../orchestration/store-materialize-orchestrator.js';
import { STORE_TRUST_WARNING } from '../../models/store/store-trust.js';
import { errorStatus, readStringField, sendError, sendJson, readObjectBody } from '../requestUtils.js';

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Registers the `/api/stores` resource group: project store lifecycle, review,
 * repository aliases, materialize and store-wide regeneration.
 *
 * | Method | Path                                          | Success | Failure     |
 * |--------|-----------------------------------------------|---------|-------------|
 * | GET    | /api/stores                                   | 200     | —           |
 * | POST   | /api/stores/preview                           | 200     | 400         |
 * | POST   | /api/stores/create                            | 201     | 400/409     |
 * | POST   | /api/stores/connect                           | 201     | 400/409     |
 * | PUT    | /api/stores/:id                               | 200     | 400/404/409 |
 * | DELETE | /api/stores/:id                               | 200     | 404/409     |
 * | GET    | /api/stores/:id/aliases                       | 200     | 404         |
 * | PUT    | /api/stores/:id/aliases/:storeRepositoryId    | 200     | 400/404     |
 * | DELETE | /api/stores/:id/aliases/:storeRepositoryId    | 200     | 404         |
 * | POST   | /api/stores/:id/refresh                       | 200     | 404/409     |
 * | POST   | /api/stores/:id/acknowledge                   | 200     | 404/409     |
 * | GET    | /api/stores/:id/materialize                   | 200     | 404/409     |
 * | POST   | /api/stores/:id/materialize                   | 200     | 400/404/409 |
 * | POST   | /api/stores/:id/regenerate                    | 200     | 404/409     |
 *
 * Status mapping: validation errors 400, unknown store 404, `ConflictError`
 * family (`Store*Error`) 409 (see `errorStatus`). The error body is
 * `{ error }`.
 *
 * **Trust gate.** The server has no authentication and binds to 127.0.0.1, so
 * `POST /api/stores/connect` enforces `trustAcknowledged === true` from the
 * request content: without it the answer is 400 carrying
 * `{ error, trustWarning, preview }` (the preview is `null` when the folder
 * cannot be previewed) and nothing is registered.
 *
 * `PUT /api/stores/:id` takes an optional boolean `trustAcknowledged`, passed
 * unchanged to `editStore`. A re-point of `path` without it is answered 400
 * with the same `{ error, trustWarning, preview }` shape as connect.
 *
 * Configuration persistence happens inside the shared `StoreRegistry`, which
 * holds the explicit `configPath`; `registry` is used here for the list only.
 */
export function registerStoreRoutes(
    router: Router,
    storeOrchestrator: StoreOrchestrator,
    materializeOrchestrator: StoreMaterializeOrchestrator,
    registry: StoreRegistry,
): void {
    /** Sends `err` with its mapped status; unrecognised errors fall back to `fallback`. */
    function fail(res: ServerResponse, err: unknown, fallback: number, defaultMessage: string): void {
        sendError(res, errorStatus(err, fallback), err instanceof Error ? err.message : defaultMessage);
    }

    /** Reads `body[field]` when present; sends a 400 and returns `false` when it is not a string. */
    function optionalString(
        res: ServerResponse,
        body: Record<string, unknown>,
        field: string,
    ): { ok: true; value: string | undefined } | { ok: false } {
        const value = body[field];
        if (value !== undefined && typeof value !== 'string') {
            sendError(res, 400, `Field ${field} must be a string.`);
            return { ok: false };
        }
        return { ok: true, value };
    }

    // ------------------------------------------------------------------
    // GET /api/stores
    // ------------------------------------------------------------------
    router.get('/api/stores', (_req: IncomingMessage, res: ServerResponse): void => {
        sendJson(res, 200, registry.listStores());
    });

    // ------------------------------------------------------------------
    // POST /api/stores/preview
    // ------------------------------------------------------------------
    router.post('/api/stores/preview', async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        const storePath = await readStringField(req, res, 'path');
        if (storePath === undefined) return;
        try {
            sendJson(res, 200, storeOrchestrator.previewStore(storePath));
        } catch (err) {
            fail(res, err, 400, 'Could not preview the store.');
        }
    });

    // ------------------------------------------------------------------
    // POST /api/stores/create
    // ------------------------------------------------------------------
    router.post('/api/stores/create', async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        for (const field of ['path', 'id', 'name'] as const) {
            if (typeof body[field] !== 'string') {
                sendError(res, 400, `Missing required field: ${field} (string).`);
                return;
            }
        }
        if (body['description'] !== undefined && body['description'] !== null && typeof body['description'] !== 'string') {
            sendError(res, 400, 'Field description must be a string.');
            return;
        }

        try {
            const summary = storeOrchestrator.createStore({
                path: body['path'] as string,
                id: body['id'] as string,
                name: body['name'] as string,
                ...(typeof body['description'] === 'string' ? { description: body['description'] } : {}),
            });
            sendJson(res, 201, summary);
        } catch (err) {
            fail(res, err, 400, 'Could not create the store.');
        }
    });

    // ------------------------------------------------------------------
    // POST /api/stores/connect
    // ------------------------------------------------------------------
    router.post('/api/stores/connect', async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        if (typeof body['path'] !== 'string') {
            sendError(res, 400, 'Missing required field: path (string).');
            return;
        }
        const storePath = body['path'];

        if (body['trustAcknowledged'] !== true) {
            let preview: unknown = null;
            try {
                preview = storeOrchestrator.previewStore(storePath);
            } catch {
                // The folder cannot be previewed; the warning is still returned.
            }
            sendJson(res, 400, {
                error: `Connecting a store requires an explicit trust acknowledgement. ${STORE_TRUST_WARNING}`,
                trustWarning: STORE_TRUST_WARNING,
                preview,
            });
            return;
        }

        try {
            sendJson(res, 201, storeOrchestrator.connectStore(storePath, true));
        } catch (err) {
            fail(res, err, 400, 'Could not connect the store.');
        }
    });

    // ------------------------------------------------------------------
    // PUT /api/stores/:id — edit name / description / path
    // ------------------------------------------------------------------
    router.put('/api/stores/:id', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const changes: EditStoreInput = {};
        if (body['trustAcknowledged'] !== undefined) {
            if (typeof body['trustAcknowledged'] !== 'boolean') {
                sendError(res, 400, 'Field trustAcknowledged must be a boolean.');
                return;
            }
            changes.trustAcknowledged = body['trustAcknowledged'];
        }
        for (const field of ['name', 'path'] as const) {
            const read = optionalString(res, body, field);
            if (!read.ok) return;
            if (read.value !== undefined) changes[field] = read.value;
        }
        // An empty description clears it; the orchestrator validates length and type.
        if (body['description'] !== undefined) {
            if (typeof body['description'] !== 'string') {
                sendError(res, 400, 'Field description must be a string.');
                return;
            }
            changes.description = body['description'];
        }
        if (Object.keys(changes).length === 0) {
            sendError(res, 400, 'At least one of name, description or path must be provided.');
            return;
        }

        try {
            sendJson(res, 200, storeOrchestrator.editStore(params['id'], changes));
        } catch (err) {
            if (err instanceof StoreTrustRequiredError) {
                sendJson(res, 400, { error: err.message, trustWarning: err.warning, preview: err.preview });
                return;
            }
            fail(res, err, 400, 'Could not edit the store.');
        }
    });

    // ------------------------------------------------------------------
    // DELETE /api/stores/:id — disconnect (registration only)
    // ------------------------------------------------------------------
    router.delete('/api/stores/:id', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, storeOrchestrator.disconnectStore(params['id']));
        } catch (err) {
            fail(res, err, 400, 'Could not disconnect the store.');
        }
    });

    // ------------------------------------------------------------------
    // Aliases
    // ------------------------------------------------------------------
    router.get('/api/stores/:id/aliases', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, storeOrchestrator.listAliases(params['id']));
        } catch (err) {
            fail(res, err, 400, 'Could not list the aliases.');
        }
    });

    router.put('/api/stores/:id/aliases/:storeRepositoryId', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const localId = await readStringField(req, res, 'localId');
        if (localId === undefined) return;
        try {
            sendJson(res, 200, storeOrchestrator.setAlias(params['id'], params['storeRepositoryId'], localId));
        } catch (err) {
            fail(res, err, 400, 'Could not set the alias.');
        }
    });

    router.delete('/api/stores/:id/aliases/:storeRepositoryId', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, storeOrchestrator.removeAlias(params['id'], params['storeRepositoryId']));
        } catch (err) {
            fail(res, err, 400, 'Could not remove the alias.');
        }
    });

    // ------------------------------------------------------------------
    // Refresh / acknowledge
    // ------------------------------------------------------------------
    router.post('/api/stores/:id/refresh', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, storeOrchestrator.refreshStore(params['id']));
        } catch (err) {
            fail(res, err, 400, 'Could not refresh the store.');
        }
    });

    router.post('/api/stores/:id/acknowledge', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, storeOrchestrator.acknowledgeStore(params['id']));
        } catch (err) {
            fail(res, err, 400, 'Could not acknowledge the store.');
        }
    });

    // ------------------------------------------------------------------
    // Materialize / regenerate
    // ------------------------------------------------------------------
    router.get('/api/stores/:id/materialize', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, materializeOrchestrator.previewMaterialize(params['id']));
        } catch (err) {
            fail(res, err, 400, 'Could not preview the materialize.');
        }
    });

    router.post('/api/stores/:id/materialize', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        let resolutions: ReturnType<typeof parseMaterializeResolutions> = { ok: true, resolutions: [] };
        if (body['resolutions'] !== undefined) {
            resolutions = parseMaterializeResolutions(body['resolutions']);
            if (!resolutions.ok) {
                sendError(res, 400, resolutions.message);
                return;
            }
        }

        try {
            const result = materializeOrchestrator.applyMaterialize(params['id'], resolutions.resolutions);
            sendJson(res, 200, result);
        } catch (err) {
            fail(res, err, 400, 'Could not materialize the store.');
        }
    });

    router.post('/api/stores/:id/regenerate', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, materializeOrchestrator.regenerateStore(params['id']));
        } catch (err) {
            fail(res, err, 400, 'Could not regenerate the store.');
        }
    });
}
