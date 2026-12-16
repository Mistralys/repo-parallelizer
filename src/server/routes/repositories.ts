import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { RepositoryManager } from '../../models/repository/repository.manager.js';
import type { WorkspaceArtifactsOrchestrator } from '../../orchestration/workspace-artifacts.js';
import type { RepositoryOrchestrator } from '../../orchestration/repository-orchestrator.js';
import { errorStatus, sendJson, sendError, readObjectBody } from '../requestUtils.js';
import type { Repository } from '../../models/repository/repository.types.js';
import type { AppConfig, GitCredentialEntry } from '../../config/config.types.js';
import type { ErrorLogManager } from '../../error-log/error-log.manager.js';
import { hasEmbeddedCredentials, hostsEqual, resolveCredential, stripEmbeddedCredentials } from '../../git/git-credentials.js';
import { parseRemoteUrl } from '../../git/remote-url.js';
import { probeRemote } from '../../git/git-remote.js';
import { isAllowedCloneUrl } from '../../git/git-clone.js';
import { resolveRemoteAccess } from '../../orchestration/remote-auth.js';
import { RemoteOperationError } from '../../orchestration/repository-info-sync.js';
import type { RemoteRepointOrchestrator } from '../../orchestration/remote-repoint.js';
import { planCredentialSwitch, type CredentialSwitchOrchestrator } from '../../orchestration/credential-switch.js';
import type { CloneTarget, CredentialSwitchPathRewrite } from '../../orchestration/orchestration.types.js';
import { MAX_REPOSITORY_DESCRIPTION_LENGTH } from '../../config/config.constants.js';

/** Timeout of the `POST /api/repositories/connection-test` probe (`git ls-remote`). */
export const CONNECTION_TEST_TIMEOUT_MS = 20_000;

/**
 * Parses a `CloneTarget` from untrusted JSON. Returns `undefined` for any
 * shape other than `{ kind: 'main' }` or a workspace target with string IDs.
 */
function parseCloneTarget(value: unknown): CloneTarget | undefined {
    if (typeof value !== 'object' || value === null) return undefined;
    const t = value as Record<string, unknown>;
    if (t['kind'] === 'main') return { kind: 'main' };
    if (t['kind'] === 'workspace' && typeof t['projectId'] === 'string' && typeof t['workspaceId'] === 'string') {
        return { kind: 'workspace', projectId: t['projectId'], workspaceId: t['workspaceId'] };
    }
    return undefined;
}

/**
 * Validates a candidate `description` field extracted from a request body.
 *
 * `undefined` is a valid "not provided" value and is accepted as-is. Any other
 * non-string value, or a string whose trimmed length exceeds
 * `MAX_REPOSITORY_DESCRIPTION_LENGTH`, is rejected with a `400` naming the
 * limit. The manager itself trims and re-validates the length again, but
 * validating here lets the route answer with a precise 400 message before any
 * manager call, mirroring the `url`/`name` validation already in these
 * handlers.
 *
 * @param res         - The outgoing HTTP response (used to send the 400 error).
 * @param description - The raw `description` value from the parsed request body.
 * @returns `true` when `description` is valid (including `undefined`), or
 *          `false` when a 400 has already been written to `res`.
 */
function validateDescription(res: ServerResponse, description: unknown): boolean {
    if (description === undefined) return true;

    if (typeof description !== 'string') {
        sendError(res, 400, 'Field description, when provided, must be a string.');
        return false;
    }

    if (description.trim().length > MAX_REPOSITORY_DESCRIPTION_LENGTH) {
        sendError(
            res,
            400,
            `Field description exceeds the maximum length of ${MAX_REPOSITORY_DESCRIPTION_LENGTH} characters.`,
        );
        return false;
    }

    return true;
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Registers all routes for the `/api/repositories` resource group on the
 * provided `Router` instance. This includes the standard CRUD routes and the
 * credential-management routes that require access to the application
 * configuration.
 *
 * All handlers delegate to the supplied `RepositoryManager` and map results
 * or errors to the appropriate HTTP status codes:
 *
 * | Method | Path                                        | Success | Failure |
 * |--------|---------------------------------------------|---------|---------|
 * | GET    | /api/repositories                           | 200     | —       |
 * | GET    | /api/repositories/:id                       | 200     | 404     |
 * | POST   | /api/repositories                           | 201     | 400     |
 * | PUT    | /api/repositories/:id                       | 200     | 400/404 |
 * | DELETE | /api/repositories/:id                       | 204     | 404     |
 * | POST   | /api/repositories/:id/refresh-timestamp     | 200     | 404     |
 * | PUT    | /api/repositories/:id/credential            | 200     | 400/404 |
 * | GET    | /api/repositories/:id/credential-options    | 200     | 404     |
 * | GET    | /api/repositories/credential-options        | 200     | 400     |
 * | GET    | /api/repositories/:id/remotes               | 200     | 404     |
 * | POST   | /api/repositories/:id/repoint               | 200     | 400/404 |
 * | POST   | /api/repositories/:id/switch-credential     | 200     | 400/404 |
 * | POST   | /api/repositories/credential-switch/preview | 200     | 400/404 |
 * | POST   | /api/repositories/connection-test           | 200     | 400/404 |
 */
export function registerRepositoryRoutes(
    router: Router,
    repoManager: RepositoryManager,
    appConfig: AppConfig,
    /**
     * Choke-point orchestrator for the per-workspace artefact set
     * (`.code-workspace` + generated index files).
     *
     * Consulted directly by `PUT /:id`, which calls `regenerateForRepository()`
     * after a successful update so an edited description is reflected without
     * a manual regenerate step — a failure there is logged to
     * `errorLogManager` at `Severity: 'warning'` and does not affect the
     * handler's own response (see `logArtifactWarning()` below).
     * `DELETE /:id` reaches the choke-point indirectly through
     * `repositoryOrchestrator` instead.
     */
    workspaceArtifactsOrchestrator: WorkspaceArtifactsOrchestrator,
    /**
     * Orchestrator for repository lifecycle operations across projects.
     * `DELETE /:id` calls `deleteRepositoryGlobally()` on it so a repository
     * deletion also removes its clone folders from every referencing project
     * and regenerates each affected workspace's artefact set.
     */
    repositoryOrchestrator: RepositoryOrchestrator,
    /**
     * Enumerates and re-points the local clones of a repository's `origin`.
     * Backs `GET /:id/remotes` and `POST /:id/repoint`.
     */
    remoteRepointOrchestrator: RemoteRepointOrchestrator,
    /**
     * Switches a repository to a credential (registry update plus clone
     * re-point in one call). Backs `POST /:id/switch-credential`.
     */
    credentialSwitchOrchestrator: CredentialSwitchOrchestrator,
    errorLogManager?: ErrorLogManager,
): void {
    /**
     * Records a `Severity: 'warning'` entry when the artefact choke-point call
     * fails after a `PUT /:id` update has already succeeded. The handler's own
     * response is unaffected — the artefact set going briefly stale is
     * preferable to surfacing a 5xx for an edit that otherwise completed
     * correctly. Mirrors `logArtifactWarning()` in `routes/projects.ts` and
     * `routes/workspaces.ts`.
     *
     * @param repositoryId - The repository ID involved in the operation.
     * @param err          - The error thrown by the artefact-choke-point call.
     */
    function logArtifactWarning(repositoryId: string, err: unknown): void {
        const message = err instanceof Error ? err.message : String(err);
        errorLogManager?.append({
            Severity: 'warning',
            Source: 'workspace-index',
            Operation: 'update-repository',
            Context: { RepositoryId: repositoryId },
            Message: `Failed to update workspace artefacts after "update-repository": ${message}`,
        });
    }

    /**
     * Look up a repository by ID.
     *
     * Sends a `404` response and returns `undefined` when the repository
     * cannot be found.
     *
     * @param res          - The outgoing HTTP response (used to send the 404 error).
     * @param repositoryId - The ID of the repository to look up.
     * @returns The matching `Repository` on success, or `undefined` when a 404
     *          has already been written to `res`.
     */
    function resolveRepository(
        res: ServerResponse,
        repositoryId: string,
    ): Repository | undefined {
        const repo = repoManager.getById(repositoryId);
        if (repo === undefined) {
            sendError(res, 404, `Repository with ID "${repositoryId}" not found.`);
            return undefined;
        }
        return repo;
    }

    /**
     * Filters `credentials` down to those that fit `url` (same host and the
     * kind matching the URL's transport: `token` for HTTPS, `ssh` for SSH),
     * masks token secrets, and computes `autoSelected` when exactly one
     * credential matches. Shared by the by-ID and by-URL credential-options
     * handlers so the filter/mask/`autoSelected` computation cannot drift
     * between them.
     *
     * @param url         - The repository URL to match against. Local paths,
     *                      `file://` and unparseable URLs match no credential.
     * @param credentials - The full set of configured Git credential entries.
     */
    function buildCredentialOptionsResponse(
        url: string,
        credentials: GitCredentialEntry[],
    ): { credentials: GitCredentialEntry[]; autoSelected?: string } {
        const parsed = parseRemoteUrl(url);
        const wantedKind = parsed === null || parsed.transport === 'file' || parsed.host === ''
            ? null
            : parsed.transport === 'https' ? 'token' : 'ssh';

        const matching = parsed !== null && wantedKind !== null
            ? credentials.filter((c) => c.kind === wantedKind && hostsEqual(c.host, parsed.host))
            : [];

        // Mask tokens before sending — never expose raw tokens over the API.
        const maskedCredentials: GitCredentialEntry[] = matching.map((c) =>
            c.kind === 'token' ? { ...c, token: '***' } : { ...c },
        );

        const responseBody: { credentials: GitCredentialEntry[]; autoSelected?: string } = {
            credentials: maskedCredentials,
        };

        if (matching.length === 1) {
            responseBody.autoSelected = matching[0].id;
        }

        return responseBody;
    }

    /**
     * Maps an error thrown by a re-point / credential-switch orchestrator call
     * to an HTTP response: not found `404`, conflict `409`, an unresolvable
     * remote access `502`; any other error is a `400` when `validation` is set
     * (the orchestrator throws plain `Error` for rejected input) and a `500`
     * otherwise. Messages are credential-stripped.
     */
    function sendOrchestratorError(res: ServerResponse, err: unknown, validation: boolean): void {
        const message = stripEmbeddedCredentials(err instanceof Error ? err.message : 'Internal server error.');
        if (err instanceof RemoteOperationError) {
            sendError(res, 502, message);
            return;
        }
        const status = errorStatus(err, validation ? 400 : 500);
        sendError(res, status, status === 500 ? 'Internal server error.' : message);
    }

    // ------------------------------------------------------------------
    // GET /api/repositories — list all
    // ------------------------------------------------------------------
    router.get('/api/repositories', (
        _req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        const repos = repoManager.list();
        sendJson(res, 200, repos);
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/credential-switch/preview
    //
    //   Body: { repositoryIds: string[], credentialId: string,
    //           pathRewrite?: { from: string, to: string } }
    //   Response: { credentialId, rows: CredentialSwitchRow[] }
    //
    //   Registered before every same-segment-count `:id` route (see the
    //   `credential-options` note below): `/credential-switch/preview` has the
    //   same shape as `/:id/refresh-timestamp`.
    // ------------------------------------------------------------------
    router.post('/api/repositories/credential-switch/preview', async (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { repositoryIds, credentialId, pathRewrite } = body as {
            repositoryIds?: unknown;
            credentialId?: unknown;
            pathRewrite?: unknown;
        };

        if (!Array.isArray(repositoryIds) || repositoryIds.some((r) => typeof r !== 'string')) {
            sendError(res, 400, 'Missing required field: repositoryIds (array of strings).');
            return;
        }
        if (typeof credentialId !== 'string' || credentialId === '') {
            sendError(res, 400, 'Missing required field: credentialId (non-empty string).');
            return;
        }

        let rewrite: CredentialSwitchPathRewrite | undefined;
        if (pathRewrite !== undefined) {
            const pr = pathRewrite as Record<string, unknown> | null;
            if (typeof pr !== 'object' || pr === null || typeof pr['from'] !== 'string' || typeof pr['to'] !== 'string') {
                sendError(res, 400, 'Field pathRewrite, when provided, must be { from: string, to: string }.');
                return;
            }
            rewrite = { from: pr['from'], to: pr['to'] };
        }

        const credential = (appConfig.gitCredentials ?? []).find((c) => c.id === credentialId);
        if (credential === undefined) {
            sendError(res, 400, `Credential with ID "${credentialId}" does not exist in the application configuration.`);
            return;
        }

        const repositories: Repository[] = [];
        for (const repositoryId of repositoryIds as string[]) {
            const repo = resolveRepository(res, repositoryId);
            if (repo === undefined) return;
            repositories.push(repo);
        }

        try {
            sendJson(res, 200, planCredentialSwitch(repositories, credential, rewrite, repoManager.list()));
        } catch (err) {
            sendOrchestratorError(res, err, false);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/connection-test
    //
    //   Body: { url: string, credentialId?: string } | { repositoryId: string }
    //   Response: { ok: boolean, category?: string, hint?: string, message: string }
    //
    //   Probes the remote with `git ls-remote` (20 s timeout). A failed probe
    //   is a normal 200 result with `ok: false`; only invalid input is a 4xx.
    //   Messages are credential-stripped.
    // ------------------------------------------------------------------
    router.post('/api/repositories/connection-test', async (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { url, credentialId, repositoryId } = body as {
            url?: unknown;
            credentialId?: unknown;
            repositoryId?: unknown;
        };

        let target: Repository;
        if (typeof repositoryId === 'string' && repositoryId !== '') {
            const repo = resolveRepository(res, repositoryId);
            if (repo === undefined) return;
            target = repo;
        } else {
            if (typeof url !== 'string' || url.trim() === '') {
                sendError(res, 400, 'Provide either repositoryId (non-empty string) or url (non-empty string).');
                return;
            }
            if (credentialId !== undefined && typeof credentialId !== 'string') {
                sendError(res, 400, 'Field credentialId, when provided, must be a string.');
                return;
            }
            const trimmed = url.trim();
            if (!isAllowedCloneUrl(trimmed) || hasEmbeddedCredentials(trimmed)) {
                sendError(res, 400, 'The URL must be a plain https://, ssh:// or git@host:path remote (or a local path) without embedded credentials.');
                return;
            }
            if (
                typeof credentialId === 'string'
                && !(appConfig.gitCredentials ?? []).some((c) => c.id === credentialId)
            ) {
                sendError(res, 400, `Credential with ID "${credentialId}" does not exist in the application configuration.`);
                return;
            }
            target = { Id: 'connection-test', Name: trimmed, Url: trimmed };
            if (typeof credentialId === 'string') target.CredentialId = credentialId;
        }

        try {
            const access = await resolveRemoteAccess(target, appConfig.gitCredentials ?? []);
            if (!access.ok) {
                sendJson(res, 200, {
                    ok: false,
                    category: 'other',
                    hint: 'Select a credential that fits the repository host and transport.',
                    message: stripEmbeddedCredentials(access.message),
                });
                return;
            }

            const probe = await probeRemote(access.url, { env: access.env, timeoutMs: CONNECTION_TEST_TIMEOUT_MS });
            if (probe.ok) {
                sendJson(res, 200, { ok: true, message: 'Connection successful.' });
                return;
            }
            sendJson(res, 200, {
                ok: false,
                category: probe.failure?.category ?? 'other',
                hint: probe.failure?.hint ?? '',
                message: stripEmbeddedCredentials(probe.stderr) || 'The remote could not be reached.',
            });
        } catch (err) {
            sendOrchestratorError(res, err, false);
        }
    });

    // ------------------------------------------------------------------
    // GET /api/repositories/credential-options?url= — list matching credentials
    //   for an arbitrary URL, without requiring an existing repository record.
    //
    //   Registered before GET /api/repositories/:id — both patterns have the
    //   same path-segment count, so registration order decides which one
    //   matches first (mirrors the /sources-before-/:id precedent in
    //   error-log.ts's route registration).
    //
    //   Used by the create/edit repository modal to match credentials as the
    //   user types a URL, before the repository is saved (create mode) or as
    //   the URL field is edited in-place (edit mode).
    //
    //   Query parameter:
    //     url — required, non-empty string. 400 when missing or empty.
    //
    //   Response shape mirrors GET /:id/credential-options:
    //     {
    //       credentials: GitCredentialEntry[],  // token masked
    //       autoSelected?: string               // id of the sole matching credential
    //     }
    // ------------------------------------------------------------------
    router.get('/api/repositories/credential-options', (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        const rawUrl = req.url ?? '';
        const queryString = rawUrl.includes('?') ? rawUrl.split('?')[1] : '';
        const qs = new URLSearchParams(queryString);
        const url = qs.get('url');

        if (url === null || url.trim() === '') {
            sendError(res, 400, 'Missing required query parameter: url (non-empty string).');
            return;
        }

        const credentials: GitCredentialEntry[] = appConfig.gitCredentials ?? [];

        const responseBody = buildCredentialOptionsResponse(url.trim(), credentials);
        sendJson(res, 200, responseBody);
    });

    // ------------------------------------------------------------------
    // GET /api/repositories/:id — get one
    // ------------------------------------------------------------------
    router.get('/api/repositories/:id', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const repo = resolveRepository(res, params['id']);
        if (repo === undefined) return;
        sendJson(res, 200, repo);
    });

    // ------------------------------------------------------------------
    // POST /api/repositories — create
    // ------------------------------------------------------------------
    router.post('/api/repositories', async (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { url, name, id, description } = body as {
            url?: unknown;
            name?: unknown;
            id?: unknown;
            description?: unknown;
        };

        if (typeof url !== 'string' || url.trim() === '') {
            sendError(res, 400, 'Missing required field: url (non-empty string).');
            return;
        }

        if (!validateDescription(res, description)) return;

        const params: { url: string; name?: string; id?: string; description?: string } = { url: url.trim() };
        if (typeof name === 'string') params.name = name;
        if (typeof id === 'string') params.id = id;
        if (typeof description === 'string') params.description = description;

        try {
            const repo = repoManager.add(params);
            sendJson(res, 201, repo);
        } catch (err) {
            sendError(res, 400, err instanceof Error ? err.message : 'Could not create repository.');
        }
    });

    // ------------------------------------------------------------------
    // PUT /api/repositories/:id — update
    // ------------------------------------------------------------------
    router.put('/api/repositories/:id', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const id = params['id'];

        // Captured pre-update so a subsequent URL-driven host change can be
        // compared against the credential association that existed before this
        // request (see host-incoherence auto-clear below).
        const preUpdateRepo = resolveRepository(res, id);
        if (preUpdateRepo === undefined) return;

        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { name, url, description } = body as { name?: unknown; url?: unknown; description?: unknown };

        if (typeof name !== 'string' || name.trim() === '') {
            sendError(res, 400, 'Missing required field: name (non-empty string).');
            return;
        }

        if (url !== undefined && (typeof url !== 'string' || url.trim() === '')) {
            sendError(res, 400, 'Field url, when provided, must be a non-empty string.');
            return;
        }

        if (!validateDescription(res, description)) return;

        const updateParams: { name: string; url?: string; description?: string } = { name: name.trim() };
        if (typeof url === 'string') updateParams.url = url;
        if (typeof description === 'string') updateParams.description = description;

        try {
            let updated = repoManager.update(id, updateParams);

            // Incoherence auto-clear: a URL edit that moves the repository to a
            // different host, or to a transport its pinned credential does not
            // serve (SSH URL with a token credential, HTTPS URL with an ssh
            // credential), would strand the CredentialId. Mirrors
            // PUT /:id/credential's coherence guard, but clears rather than
            // rejects since this is an incidental side effect of an
            // otherwise-valid name/URL edit.
            if (typeof url === 'string' && preUpdateRepo.CredentialId !== undefined) {
                const credentials: GitCredentialEntry[] = appConfig.gitCredentials ?? [];
                const resolution = resolveCredential(updated.Url, credentials, preUpdateRepo.CredentialId);

                if (resolution !== null && 'mismatch' in resolution) {
                    const reason = resolution.mismatch.reason === 'transport' ? 'transport' : 'host';
                    updated = repoManager.updateCredential(id, null);
                    errorLogManager?.append({
                        Severity: 'audit',
                        Source: 'credential-audit',
                        Operation: 'clear-credential',
                        Context: { RepositoryId: id },
                        Message: `Credential association cleared for repository "${id}" after a URL edit changed its ${reason}.`,
                    });
                }
            }

            // Regenerate the artefact set for every workspace of every
            // project referencing this repository, so an edited description
            // is reflected without a manual regenerate step.
            try {
                workspaceArtifactsOrchestrator.regenerateForRepository(id);
            } catch (err) {
                logArtifactWarning(id, err);
            }

            sendJson(res, 200, updated);
        } catch (err) {
            // update() throws NotFoundError if the ID was removed
            // between the resolveRepository() check and the update() call
            // (race condition). Any other Error (e.g. duplicate URL) is
            // surfaced as a 400, mirroring POST /api/repositories.
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not update repository.');
        }
    });

    // ------------------------------------------------------------------
    // DELETE /api/repositories/:id — delete
    //
    //   Routes through `RepositoryOrchestrator.deleteRepositoryGlobally()`
    //   rather than `repoManager.remove()` directly, so the deletion also
    //   removes the repository's clone folders from every referencing project
    //   and regenerates each affected workspace's artefact set. The existence
    //   check is performed here (via `resolveRepository`) rather than relying
    //   on `deleteRepositoryGlobally()`'s own not-found throw, because that
    //   throw is a plain `Error` (not a `NotFoundError`) and would otherwise
    //   be misclassified as a 500 below.
    // ------------------------------------------------------------------
    router.delete('/api/repositories/:id', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const id = params['id'];

        if (resolveRepository(res, id) === undefined) return;

        try {
            repositoryOrchestrator.deleteRepositoryGlobally(id);
        } catch (err) {
            const status = errorStatus(err, 500);
            sendError(res, status, status === 500 || !(err instanceof Error) ? 'Internal server error.' : err.message);
            return;
        }

        // 204 No Content — no body
        res.writeHead(204, {});
        res.end('');
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/:id/refresh-timestamp — record manual refresh
    //   Writes the current timestamp to LastRefreshedAt for the repository.
    //   Called by the GUI whenever the user triggers a manual refresh on
    //   the repository detail screen.
    // ------------------------------------------------------------------
    router.post('/api/repositories/:id/refresh-timestamp', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const id = params['id'];
        try {
            const updated = repoManager.touchRefreshTimestamp(id);
            sendJson(res, 200, updated);
        } catch (err) {
            const status = errorStatus(err, 500);
            sendError(res, status, status === 500 || !(err instanceof Error) ? 'Internal server error.' : err.message);
        }
    });

    // ------------------------------------------------------------------
    // PUT /api/repositories/:id/credential — set or clear credential
    //
    //   Accepts `{ credentialId: string | null }`.
    //   - When `credentialId` is a non-empty string, validates that it
    //     references an existing entry in `appConfig.gitCredentials`, then
    //     calls `RepositoryManager.updateCredential()` to persist the
    //     association.
    //   - When `credentialId` is `null`, clears the association.
    //   Returns the updated `Repository` on success (200).
    // ------------------------------------------------------------------
    router.put('/api/repositories/:id/credential', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const id = params['id'];

        const repo = resolveRepository(res, id);
        if (repo === undefined) return;

        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { credentialId } = body as { credentialId?: unknown };

        if (credentialId !== null && typeof credentialId !== 'string') {
            sendError(res, 400, 'Missing required field: credentialId (string or null).');
            return;
        }

        if (typeof credentialId === 'string') {
            // Validate that the referenced credential exists in the config.
            const credentials: GitCredentialEntry[] = appConfig.gitCredentials ?? [];
            const credential = credentials.find((c) => c.id === credentialId);
            if (!credential) {
                sendError(
                    res,
                    400,
                    `Credential with ID "${credentialId}" does not exist in the application configuration.`,
                );
                return;
            }

            // Coherence guard: reject when the credential does not fit the
            // repository URL — a different host, or a kind that does not serve
            // the URL's transport (token for HTTPS, ssh for SSH). Local paths
            // and `file://` URLs need no credential and are exempt.
            const resolution = resolveCredential(repo.Url, credentials, credentialId);
            if (resolution !== null && 'mismatch' in resolution) {
                const repoHost = parseRemoteUrl(repo.Url)?.host ?? '';
                sendError(
                    res,
                    400,
                    resolution.mismatch.reason === 'transport'
                        ? `Credential "${credentialId}" is a ${credential.kind} credential, which does not serve the transport of repository URL host "${repoHost}". A token credential serves HTTPS URLs and an SSH credential serves SSH URLs.`
                        : `Credential "${credentialId}" is configured for host "${credential.host}" but repository URL resolves to "${repoHost}".`,
                );
                return;
            }
        }

        try {
            const updated = repoManager.updateCredential(id, credentialId as string | null);

            // Audit log — emit assign or clear event.
            const auditOperation = credentialId === null ? 'clear-credential' : 'assign-credential';
            errorLogManager?.append({
                Severity: 'audit',
                Source: 'credential-audit',
                Operation: auditOperation,
                Context: { RepositoryId: id },
                Message: credentialId === null
                    ? `Credential association cleared for repository "${id}".`
                    : `Credential "${credentialId}" assigned to repository "${id}".`,
            });

            sendJson(res, 200, updated);
        } catch (err) {
            const status = errorStatus(err, 500);
            sendError(res, status, status === 500 || !(err instanceof Error) ? 'Internal server error.' : err.message);
        }
    });

    // ------------------------------------------------------------------
    // GET /api/repositories/:id/credential-options — list matching credentials
    //
    //   Returns the subset of `appConfig.gitCredentials` whose `host` matches
    //   the hostname of the repository's remote URL.  Tokens are masked (replaced
    //   with `"***"`) before being sent to the client.
    //
    //   Response shape:
    //     {
    //       credentials: GitCredentialEntry[],  // token masked
    //       autoSelected?: string               // id of the sole matching credential
    //     }
    //
    //   `autoSelected` is included only when exactly one credential matches the
    //   repository's host.
    // ------------------------------------------------------------------
    router.get('/api/repositories/:id/credential-options', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const id = params['id'];

        const repo = resolveRepository(res, id);
        if (repo === undefined) return;

        const credentials: GitCredentialEntry[] = appConfig.gitCredentials ?? [];

        const responseBody = buildCredentialOptionsResponse(repo.Url, credentials);
        sendJson(res, 200, responseBody);
    });

    // ------------------------------------------------------------------
    // GET /api/repositories/:id/remotes — clones and their `origin` state
    //   Response: { clones: CloneRemoteState[], skippedStores: string[] }
    // ------------------------------------------------------------------
    router.get('/api/repositories/:id/remotes', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const repo = resolveRepository(res, params['id']);
        if (repo === undefined) return;

        try {
            sendJson(res, 200, await remoteRepointOrchestrator.listClones(repo.Id));
        } catch (err) {
            sendOrchestratorError(res, err, false);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/:id/repoint — re-point clone `origin` remotes
    //   Body: { target?: CloneTarget, verify?: boolean }
    //   With `target`: re-points that one clone -> CloneRepointResult.
    //   Without: re-points every clone -> RepointResult (`verify` adds a probe).
    // ------------------------------------------------------------------
    router.post('/api/repositories/:id/repoint', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const repo = resolveRepository(res, params['id']);
        if (repo === undefined) return;

        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { target, verify } = body as { target?: unknown; verify?: unknown };

        if (verify !== undefined && typeof verify !== 'boolean') {
            sendError(res, 400, 'Field verify, when provided, must be a boolean.');
            return;
        }

        let cloneTarget: CloneTarget | undefined;
        if (target !== undefined) {
            cloneTarget = parseCloneTarget(target);
            if (cloneTarget === undefined) {
                sendError(res, 400, 'Field target, when provided, must be { kind: "main" } or { kind: "workspace", projectId, workspaceId }.');
                return;
            }
        }

        try {
            if (cloneTarget !== undefined) {
                sendJson(res, 200, await remoteRepointOrchestrator.repointClone(repo.Id, cloneTarget));
            } else {
                sendJson(res, 200, await remoteRepointOrchestrator.repointRepository(repo.Id, { verify: verify === true }));
            }
        } catch (err) {
            sendOrchestratorError(res, err, false);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/:id/switch-credential
    //   Body: { credentialId: string, url: string }
    //   Response: { repository, clones, skippedStores }
    //
    //   Validation failures (unknown credential, unsafe URL, credential/URL
    //   mismatch, duplicate URL) are 400 and leave registry and clones
    //   untouched; clone failures are reported per clone in the result.
    // ------------------------------------------------------------------
    router.post('/api/repositories/:id/switch-credential', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const repo = resolveRepository(res, params['id']);
        if (repo === undefined) return;

        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { credentialId, url } = body as { credentialId?: unknown; url?: unknown };

        if (typeof credentialId !== 'string' || credentialId === '') {
            sendError(res, 400, 'Missing required field: credentialId (non-empty string).');
            return;
        }
        if (typeof url !== 'string' || url.trim() === '') {
            sendError(res, 400, 'Missing required field: url (non-empty string).');
            return;
        }
        if (!(appConfig.gitCredentials ?? []).some((c) => c.id === credentialId)) {
            sendError(res, 400, `Credential with ID "${credentialId}" does not exist in the application configuration.`);
            return;
        }

        try {
            const result = await credentialSwitchOrchestrator.switchCredential(repo.Id, { url, credentialId });
            sendJson(res, 200, result);
        } catch (err) {
            // The orchestrator throws plain `Error` for rejected input (-> 400).
            sendOrchestratorError(res, err, true);
        }
    });
}
