# Server - Architecture Routes
_SOURCE: REST API route handlers_
# REST API route handlers
```
// Structure of documents
└── src/
    └── server/
        └── routes/
            └── branches.ts
            └── config.ts
            └── error-log.ts
            └── notes.ts
            └── projects.ts
            └── repositories.ts
            └── repository-files.ts
            └── repository-info-sync.ts
            └── status.ts
            └── stores.ts
            └── version.ts
            └── workspaces.ts

```
###  Path: `/src/server/routes/branches.ts`

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { BranchOrchestrator } from '../../orchestration/branch-orchestrator.js';
import type { WorkspaceManager } from '../../models/workspace/workspace.manager.js';
import { errorStatus, sendJson, sendError, isPlainObject, readObjectBody } from '../requestUtils.js';
import type { BranchInfo } from '../../git/git.types.js';
import type { WorkspaceInfo } from '../../models/workspace/workspace.types.js';

// ---------------------------------------------------------------------------
// Response shape for the GET branches endpoint
// ---------------------------------------------------------------------------

export interface BranchesResponse {
    /** Branches grouped by repository ID. */
    branches: Record<string, BranchInfo[]>;
    /** Compiled, sorted, deduplicated branch name suggestions for UI. */
    suggestions: string[];
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Registers the two branch-related routes nested under a workspace on the
 * provided `Router` instance.
 *
 * | Method | Path                                                      | Success | Failure |
 * |--------|-----------------------------------------------------------|---------|---------|
 * | GET    | /api/projects/:id/workspaces/:wid/branches               | 200     | 404     |
 * | POST   | /api/projects/:id/workspaces/:wid/branches/switch        | 200     | 400/404 |
 *
 * @param router           - The Router to register routes on.
 * @param orchestrator     - Provides `getAvailableBranches()`, `compileBranchSuggestions()`,
 *                           and `switchBranches()`.
 * @param workspaceManager - Used to verify that the requested workspace exists before
 *                           delegating to the orchestrator.
 */
export function registerBranchRoutes(
    router: Router,
    orchestrator: BranchOrchestrator,
    workspaceManager: WorkspaceManager,
): void {
    /**
     * Look up a workspace by project and workspace ID.
     *
     * Sends a `404` response and returns `undefined` when the workspace
     * (or its parent project) cannot be found.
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
    // GET /api/projects/:id/workspaces/:wid/branches
    //   Returns available branches per repository + compiled suggestions.
    // ------------------------------------------------------------------
    router.get('/api/projects/:id/workspaces/:wid/branches', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const { id: projectId, wid: workspaceId } = params;

        // Validate workspace existence before issuing git operations.
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        try {
            const branchMap = await orchestrator.getAvailableBranches(projectId, workspaceId);
            const suggestions = orchestrator.compileBranchSuggestions(branchMap);

            // Convert the Map to a plain object for JSON serialisation.
            const branches: Record<string, BranchInfo[]> = {};
            for (const [repoId, infos] of branchMap) {
                branches[repoId] = infos;
            }

            const payload: BranchesResponse = { branches, suggestions };
            sendJson(res, 200, payload);
        } catch (err) {
            const status = errorStatus(err, 500);
            sendError(res, status, status === 500 || !(err instanceof Error) ? 'Internal server error.' : err.message);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/projects/:id/workspaces/:wid/branches/switch
    //   Executes branch-switch assignments, returns per-repo results.
    // ------------------------------------------------------------------
    router.post('/api/projects/:id/workspaces/:wid/branches/switch', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const { id: projectId, wid: workspaceId } = params;

        // Validate workspace existence before touching the filesystem.
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { assignments } = body as { assignments?: unknown };

        if (!isPlainObject(assignments)) {
            sendError(res, 400, 'Missing or invalid field: assignments must be a non-empty object.');
            return;
        }

        if (Object.keys(assignments).length === 0) {
            sendError(res, 400, 'Field assignments must not be empty.');
            return;
        }

        // Ensure all values are strings.
        for (const [key, value] of Object.entries(assignments)) {
            if (typeof value !== 'string') {
                sendError(res, 400, `Assignment value for repository "${key}" must be a string branch name.`);
                return;
            }
        }

        const branchAssignments = assignments as Record<string, string>;

        try {
            const result = await orchestrator.switchBranches(projectId, workspaceId, branchAssignments);
            sendJson(res, 200, result);
        } catch (err) {
            sendError(res, 500, err instanceof Error ? err.message : 'Branch switch failed.');
        }
    });
}

```
###  Path: `/src/server/routes/config.ts`

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { AppConfig, GitCredentialEntry } from '../../config/config.types.js';
import type { PollingManager } from '../pollingManager.js';
import type { ErrorLogManager } from '../../error-log/error-log.manager.js';
import { saveConfigField } from '../../config/config.js';
import { sendJson, sendError, readObjectBody } from '../requestUtils.js';
import { toKebabCase } from '../../utils/slug.js';

// Polling-interval bounds — shared with settings UI (gui/public/js/views/settings.js).
import {
    MIN_POLLING_INTERVAL_SECONDS,
    MAX_POLLING_INTERVAL_SECONDS,
    MIN_NOTES_CARD_HEIGHT,
    MAX_NOTES_CARD_HEIGHT,
    MIN_NOTES_COLUMNS,
    MAX_NOTES_COLUMNS,
    MAX_CREDENTIAL_ID_LENGTH,
    MAX_CREDENTIAL_LABEL_LENGTH,
    MAX_CREDENTIAL_HOST_LENGTH,
    MAX_CREDENTIAL_TOKEN_LENGTH,
} from '../../config/config.constants.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Masks a credential token for display in API responses.
 * Shows the last 4 characters of the token prefixed with `****`.
 * Tokens shorter than 4 characters are fully masked as `****`.
 */
function maskToken(token: string): string {
    return token.length < 4 ? '****' : '****' + token.slice(-4);
}

/**
 * Extracts and lowercases the scheme from a URL string (the part before the
 * first `:`). Returns an empty string when no colon is present.
 *
 * @example extractScheme('https://example.com') // → 'https'
 * @example extractScheme('javascript:alert(1)') // → 'javascript'
 */
function extractScheme(url: string): string {
    const colonIdx = url.indexOf(':');
    return colonIdx !== -1 ? url.slice(0, colonIdx).toLowerCase() : '';
}

/**
 * Type guard that returns `true` when `value` is a finite integer number.
 * Used by PUT route handlers to validate numeric config fields.
 *
 * @param value - The value to test (any type accepted).
 * @returns `true` when `value` is of type `number`, finite, and an integer; `false` otherwise.
 */
function isValidFiniteInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

/**
 * Returns a copy of the credentials array with all tokens masked.
 */
function buildMaskedCredentials(
    credentials: GitCredentialEntry[] | undefined,
): GitCredentialEntry[] {
    if (!credentials) return [];
    return credentials.map((entry) => ({ ...entry, token: maskToken(entry.token) }));
}

/**
 * Generates a unique kebab-case ID from a label, appending a numeric suffix
 * (-2, -3, ...) when the base ID is already taken.
 *
 * @param label - The human-readable label to derive an ID from.
 * @param existingIds - The set of IDs already in use; the returned ID is
 *   guaranteed not to be a member of this set.
 * @returns A kebab-case string ID that is unique within `existingIds`.
 *
 * @remarks
 * When `toKebabCase(label)` returns an empty string (e.g. because `label`
 * consists entirely of special characters such as `"!!!"`), the function falls
 * back to `"credential"` as the base ID. Suffix disambiguation (-2, -3, …)
 * is still applied when needed, so labels like `"!!!"` and `"???"` resolve to
 * `"credential"` and `"credential-2"` respectively.
 *
 * @example
 * generateUniqueId('GitHub Personal', new Set())       // → 'github-personal'
 * generateUniqueId('GitHub Personal', new Set(['github-personal'])) // → 'github-personal-2'
 * generateUniqueId('!!!', new Set())                   // → 'credential'
 */
function generateUniqueId(label: string, existingIds: Set<string>): string {
    const baseId = toKebabCase(label) || 'credential';
    let candidateId = baseId;
    let suffix = 2;
    while (existingIds.has(candidateId)) {
        candidateId = `${baseId}-${suffix}`;
        suffix++;
    }
    return candidateId;
}

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Named-options interface
// ---------------------------------------------------------------------------

export interface ConfigRoutesOptions {
    router: Router;
    appConfig: AppConfig;
    /** Optional absolute path to `config.json`. Defaults to the tool-root `config.json`. */
    configPath?: string;
    /** Optional `PollingManager`. When provided, PUT /api/config/polling restarts the loop. */
    pollingManager?: PollingManager;
    /** Optional `ErrorLogManager`. When provided, credential mutations are audit-logged. */
    errorLogManager?: ErrorLogManager;
}

/**
 * Registers REST endpoints for managing application configuration in
 * `config.json`.
 *
 * **Credentials endpoints:**
 *
 * | Method | Path                              | Description               |
 * |--------|-----------------------------------|---------------------------|
 * | GET    | /api/config/credentials           | List credentials (masked) |
 * | PUT    | /api/config/credentials           | Add / update an entry     |
 * | DELETE | /api/config/credentials/:id       | Remove an entry           |
 *
 * `GET` returns a `GitCredentialEntry[]` array with tokens masked (`****` + last 4 chars).
 *
 * `PUT` request body: `{ id?: string, label: string, host?: string, token?: string }`.
 * When `id` is omitted (create): `host` and `token` are required; an ID is
 * auto-generated from `label` as a kebab-case string with a numeric suffix
 * (-2, -3, …) appended on collision.
 * When `id` matches an existing entry (update): `host` and `token` are optional;
 * omitting either retains the existing stored value. Only `label` is always required.
 * Response: the updated `GitCredentialEntry[]` array with tokens masked.
 *
 * `DELETE` response: the remaining `GitCredentialEntry[]` array with tokens masked
 * (empty array `[]` when the last entry is removed). Returns 404 when the `id` is unknown.
 *
 * **Polling endpoints:**
 *
 * | Method | Path                    | Description                                          |
 * |--------|-------------------------|------------------------------------------------------|
 * | GET    | /api/config/polling     | Return current `gitPollingIntervalSeconds`           |
 * | PUT    | /api/config/polling     | Update the polling interval (min 10 s, max 86400 s)  |
 *
 * **Webserver URL endpoints:**
 *
 * | Method | Path                         | Description                              |
 * |--------|------------------------------|------------------------------------------|
 * | GET    | /api/config/webserver-url    | Return current `webserverUrl` (or null)  |
 * | PUT    | /api/config/webserver-url    | Update the webserver URL                 |
 *
 * **Notes display endpoints:**
 *
 * | Method | Path                          | Description                                                                                                         |
 * |--------|-------------------------------|---------------------------------------------------------------------------------------------------------------------|
 * | GET    | /api/config/notes-display     | Return current `notesCardHeight` and `notesColumns`                                                                 |
 * | PUT    | /api/config/notes-display     | Update notes display settings (partial updates — all fields optional). Fields: `notesCardHeight` ∈ [120, 800] (integer px), `notesColumns` ∈ [1, 6] (integer) |
 *
 * Changes take effect immediately (the in-memory `appConfig` is mutated) and
 * are persisted to `config.json` via `saveConfigField()`.
 *
 * **Security:** tokens are never returned in full — only the last 4 characters
 * are exposed. The `host` field is validated to reject `/`, `\`, null bytes,
 * and whitespace (see WP-004 / constraints.md § Hostname Format).
 *
 * @param options - Named-options bag.
 * @param options.router - Express-style router to register routes on.
 * @param options.appConfig - Live application config object (mutated in-place on PUT).
 * @param options.configPath - Optional absolute path to `config.json`. Defaults to the tool-root `config.json`.
 * @param options.pollingManager - Optional `PollingManager`; when provided, `PUT /api/config/polling` restarts the polling loop.
 * @param options.errorLogManager - Optional `ErrorLogManager`; when provided, credential mutations (create, update, delete) are audit-logged at `Severity: 'audit'`, `Source: 'credential-audit'`.
 */
export function registerConfigRoutes(options: ConfigRoutesOptions): void {
    const { router, appConfig, configPath, pollingManager, errorLogManager } = options;
    // ------------------------------------------------------------------
    // GET /api/config/credentials — list all (tokens masked)
    // Returns GitCredentialEntry[] with tokens masked.
    // ------------------------------------------------------------------
    router.get('/api/config/credentials', (
        _req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        sendJson(res, 200, buildMaskedCredentials(appConfig.gitCredentials));
    });

    // ------------------------------------------------------------------
    // PUT /api/config/credentials — add or update a single entry
    //
    // Request body: { id?: string, label: string, host?: string, token?: string }
    //
    // - When `id` is omitted (create path): `host` and `token` are required.
    //   Auto-generates a kebab-case ID from `label`, appending a numeric suffix
    //   (-2, -3, …) if needed to avoid collisions.
    // - When `id` is provided and matches an existing entry (update path):
    //   `host` and `token` are optional — omitting them retains the existing
    //   values. Only `label` is always required.
    // - When `id` is provided and does NOT match any existing entry: treated as
    //   a create with an explicit ID; `host` and `token` are required.
    //
    // Returns 400 when the resulting ID would collide with an existing entry
    // that is NOT the one being updated (duplicate-ID rejection).
    // ------------------------------------------------------------------
    router.put('/api/config/credentials', async (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { id, label, host, token } = body as {
            id?: unknown;
            label?: unknown;
            host?: unknown;
            token?: unknown;
        };

        // Validate label — always required.
        if (typeof label !== 'string' || label.trim() === '') {
            sendError(res, 400, 'Missing or invalid field "label": must be a non-empty string.');
            return;
        }

        // Validate optional `id` field when provided.
        if (id !== undefined && (typeof id !== 'string' || id.trim() === '')) {
            sendError(res, 400, 'Field "id", when provided, must be a non-empty string.');
            return;
        }

        const existingCredentials: GitCredentialEntry[] = appConfig.gitCredentials ?? [];

        // Resolve the existing entry early — needed to determine whether host/token
        // may be omitted (update path) or are required (create path).
        let resolvedExistingIndex = -1;
        let resolvedExistingEntry: GitCredentialEntry | undefined;
        if (typeof id === 'string' && id.trim() !== '') {
            const cleanIdEarly = id.trim();
            resolvedExistingIndex = existingCredentials.findIndex((e) => e.id === cleanIdEarly);
            if (resolvedExistingIndex !== -1) {
                resolvedExistingEntry = existingCredentials[resolvedExistingIndex];
            }
        }
        const isUpdatePath = resolvedExistingEntry !== undefined;

        // Validate host: required for create, optional for update (retains existing value).
        if (!isUpdatePath && (typeof host !== 'string' || host.trim() === '')) {
            sendError(res, 400, 'Missing or invalid field "host": must be a non-empty string.');
            return;
        }
        // Reject unsafe host values when host is explicitly provided.
        if (typeof host === 'string' && host.trim() !== '' && /[/\\\0\s]/.test(host)) {
            sendError(res, 400, 'Invalid field "host": must not contain /, \\, null bytes, or whitespace.');
            return;
        }

        // Validate token: required for create, optional for update (retains existing value).
        if (!isUpdatePath && (typeof token !== 'string' || token.trim() === '')) {
            sendError(res, 400, 'Missing or invalid field "token": must be a non-empty string.');
            return;
        }

        // Per-field length limits.
        if (typeof id === 'string' && id.trim().length > MAX_CREDENTIAL_ID_LENGTH) {
            sendError(res, 400, `"id" exceeds maximum length of ${MAX_CREDENTIAL_ID_LENGTH} characters.`);
            return;
        }
        if (label.trim().length > MAX_CREDENTIAL_LABEL_LENGTH) {
            sendError(res, 400, `"label" exceeds maximum length of ${MAX_CREDENTIAL_LABEL_LENGTH} characters.`);
            return;
        }
        if (typeof host === 'string' && host.trim().length > MAX_CREDENTIAL_HOST_LENGTH) {
            sendError(res, 400, `"host" exceeds maximum length of ${MAX_CREDENTIAL_HOST_LENGTH} characters.`);
            return;
        }
        if (typeof token === 'string' && token.trim().length > MAX_CREDENTIAL_TOKEN_LENGTH) {
            sendError(res, 400, `"token" exceeds maximum length of ${MAX_CREDENTIAL_TOKEN_LENGTH} characters.`);
            return;
        }

        const cleanLabel = label.trim();
        // Use the provided value; on the update path fall back to the existing entry's value.
        // Lowercased — hostnames are case-insensitive, and matching elsewhere compares
        // against a URL-derived host that is always lowercase (extractHost()).
        const cleanHost = (typeof host === 'string' && host.trim() !== '')
            ? host.trim().toLowerCase()
            : resolvedExistingEntry!.host;
        const cleanToken = (typeof token === 'string' && token.trim() !== '')
            ? token.trim()
            : resolvedExistingEntry!.token;

        let savedEntry: GitCredentialEntry;
        let auditOperation: string;

        if (id !== undefined) {
            // --- Upsert path: id is explicitly provided ---
            const cleanId = (id as string).trim();

            if (resolvedExistingIndex === -1) {
                // New entry with an explicit ID — no existing entry matches, so create.
                // host and token were validated as required above (isUpdatePath === false).
                savedEntry = { id: cleanId, label: cleanLabel, host: cleanHost, token: cleanToken };
                appConfig.gitCredentials = [...existingCredentials, savedEntry];
                auditOperation = 'create-credential';
            } else {
                // Replace the existing entry at the same position.
                savedEntry = { id: cleanId, label: cleanLabel, host: cleanHost, token: cleanToken };
                const updated = [...existingCredentials];
                updated[resolvedExistingIndex] = savedEntry;
                appConfig.gitCredentials = updated;
                auditOperation = 'update-credential';
            }
        } else {
            // --- Create path: no id provided — auto-generate from label ---
            const existingIds = new Set(existingCredentials.map((e) => e.id));
            const newId = generateUniqueId(cleanLabel, existingIds);
            savedEntry = { id: newId, label: cleanLabel, host: cleanHost, token: cleanToken };
            appConfig.gitCredentials = [...existingCredentials, savedEntry];
            auditOperation = 'create-credential';
        }

        // Persist to disk.
        saveConfigField('gitCredentials', appConfig.gitCredentials, configPath);

        // Audit log — never include the token value.
        errorLogManager?.append({
            Severity: 'audit',
            Source: 'credential-audit',
            Operation: auditOperation,
            Context: {},
            Message: `Credential "${savedEntry.id}" (label: "${savedEntry.label}", host: "${savedEntry.host}") was ${auditOperation === 'create-credential' ? 'created' : 'updated'}.`,
        });

        sendJson(res, 200, buildMaskedCredentials(appConfig.gitCredentials));
    });

    // ------------------------------------------------------------------
    // DELETE /api/config/credentials/:id — remove a single entry by id
    // Sync handler (no request body to parse — unlike the async PUT above).
    // ------------------------------------------------------------------
    router.delete('/api/config/credentials/:id', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        let credId: string;
        try {
            credId = decodeURIComponent(params['id']);
        } catch {
            sendError(res, 400, 'Malformed id parameter.');
            return;
        }

        const existing = appConfig.gitCredentials ?? [];
        const idx = existing.findIndex((e) => e.id === credId);

        if (idx === -1) {
            sendError(res, 404, `No credential entry found with id "${credId}".`);
            return;
        }

        const deletedEntry = existing[idx];
        const updated = existing.filter((_, i) => i !== idx);

        // When the array is empty, remove the field entirely.
        appConfig.gitCredentials = updated.length > 0 ? updated : undefined;

        saveConfigField('gitCredentials', appConfig.gitCredentials, configPath);

        // Audit log — never include the token value.
        errorLogManager?.append({
            Severity: 'audit',
            Source: 'credential-audit',
            Operation: 'delete-credential',
            Context: {},
            Message: `Credential "${deletedEntry.id}" (label: "${deletedEntry.label}", host: "${deletedEntry.host}") was deleted.`,
        });

        sendJson(res, 200, buildMaskedCredentials(appConfig.gitCredentials));
    });

    // ------------------------------------------------------------------
    // GET /api/config/polling — return the current polling interval
    // ------------------------------------------------------------------
    router.get('/api/config/polling', (
        _req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        sendJson(res, 200, {
            gitPollingIntervalSeconds: appConfig.gitPollingIntervalSeconds,
        });
    });

    // ------------------------------------------------------------------
    // PUT /api/config/polling — update the polling interval
    // Validates: must be a finite integer >= 10.
    // ------------------------------------------------------------------
    router.put('/api/config/polling', async (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { seconds } = body as { seconds?: unknown };

        if (!isValidFiniteInteger(seconds)) {
            sendError(res, 400, 'Missing or invalid field "seconds": must be a finite integer.');
            return;
        }

        if (seconds < MIN_POLLING_INTERVAL_SECONDS) {
            sendError(
                res,
                400,
                `Field "seconds" must be at least ${MIN_POLLING_INTERVAL_SECONDS}. Received: ${seconds}.`,
            );
            return;
        }

        if (seconds > MAX_POLLING_INTERVAL_SECONDS) {
            sendError(
                res,
                400,
                `Field "seconds" must be at most ${MAX_POLLING_INTERVAL_SECONDS} (24 hours). Received: ${seconds}.`,
            );
            return;
        }

        // Update in-memory config.
        appConfig.gitPollingIntervalSeconds = seconds;

        // Persist to disk.
        saveConfigField('gitPollingIntervalSeconds', seconds, configPath);

        // Restart the polling loop with the new interval (if a manager was provided).
        if (pollingManager !== undefined) {
            pollingManager.restart(seconds);
        }

        sendJson(res, 200, { gitPollingIntervalSeconds: appConfig.gitPollingIntervalSeconds });
    });

    // ------------------------------------------------------------------
    // GET /api/config/webserver-url — return the current webserver URL
    // ------------------------------------------------------------------
    router.get('/api/config/webserver-url', (
        _req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        sendJson(res, 200, { webserverUrl: appConfig.webserverUrl ?? null });
    });

    // ------------------------------------------------------------------
    // PUT /api/config/webserver-url — update the webserver URL
    // ------------------------------------------------------------------
    router.put('/api/config/webserver-url', async (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { url } = body as { url?: unknown };

        if (typeof url !== 'string') {
            sendError(res, 400, 'Missing or invalid field "url": must be a string.');
            return;
        }

        const trimmed = url.trim();

        if (trimmed !== '') {
            // Defence-in-depth: reject dangerous URL schemes.
            const scheme = extractScheme(trimmed);
            if (['javascript', 'data', 'vbscript'].includes(scheme)) {
                sendError(res, 400, `URL scheme "${scheme}:" is not permitted.`);
                return;
            }
        }

        // Strip trailing slashes to prevent double-slash in constructed URLs.
        const cleanUrl = trimmed !== '' ? trimmed.replace(/\/+$/, '') : undefined;

        // Update in-memory config.
        appConfig.webserverUrl = cleanUrl;

        // Persist to disk.
        saveConfigField('webserverUrl', cleanUrl, configPath);

        sendJson(res, 200, { webserverUrl: appConfig.webserverUrl ?? null });
    });

    // ------------------------------------------------------------------
    // GET /api/config/notes-display — return current notes display settings
    // ------------------------------------------------------------------
    router.get('/api/config/notes-display', (
        _req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        sendJson(res, 200, {
            notesCardHeight: appConfig.notesCardHeight,
            notesColumns: appConfig.notesColumns,
        });
    });

    // ------------------------------------------------------------------
    // PUT /api/config/notes-display — update notes display settings
    // Accepts partial updates: only provided fields are modified.
    // Validates: notesCardHeight ∈ [MIN_NOTES_CARD_HEIGHT, MAX_NOTES_CARD_HEIGHT]
    //            notesColumns    ∈ [MIN_NOTES_COLUMNS,    MAX_NOTES_COLUMNS]
    // ------------------------------------------------------------------
    router.put('/api/config/notes-display', async (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const { notesCardHeight, notesColumns } = body as {
            notesCardHeight?: unknown;
            notesColumns?: unknown;
        };

        // Validate notesCardHeight if provided.
        if (notesCardHeight !== undefined) {
            if (!isValidFiniteInteger(notesCardHeight)) {
                sendError(res, 400, 'Field "notesCardHeight" must be a finite integer.');
                return;
            }
            if (notesCardHeight < MIN_NOTES_CARD_HEIGHT) {
                sendError(
                    res,
                    400,
                    `Field "notesCardHeight" must be at least ${MIN_NOTES_CARD_HEIGHT}. Received: ${notesCardHeight}.`,
                );
                return;
            }
            if (notesCardHeight > MAX_NOTES_CARD_HEIGHT) {
                sendError(
                    res,
                    400,
                    `Field "notesCardHeight" must be at most ${MAX_NOTES_CARD_HEIGHT}. Received: ${notesCardHeight}.`,
                );
                return;
            }
        }

        // Validate notesColumns if provided.
        if (notesColumns !== undefined) {
            if (!isValidFiniteInteger(notesColumns)) {
                sendError(res, 400, 'Field "notesColumns" must be a finite integer.');
                return;
            }
            if (notesColumns < MIN_NOTES_COLUMNS) {
                sendError(
                    res,
                    400,
                    `Field "notesColumns" must be at least ${MIN_NOTES_COLUMNS}. Received: ${notesColumns}.`,
                );
                return;
            }
            if (notesColumns > MAX_NOTES_COLUMNS) {
                sendError(
                    res,
                    400,
                    `Field "notesColumns" must be at most ${MAX_NOTES_COLUMNS}. Received: ${notesColumns}.`,
                );
                return;
            }
        }

        // Apply and persist only the fields that were provided.
        if (notesCardHeight !== undefined) {
            appConfig.notesCardHeight = notesCardHeight;
            saveConfigField('notesCardHeight', notesCardHeight, configPath);
        }

        if (notesColumns !== undefined) {
            appConfig.notesColumns = notesColumns;
            saveConfigField('notesColumns', notesColumns, configPath);
        }

        sendJson(res, 200, {
            notesCardHeight: appConfig.notesCardHeight,
            notesColumns: appConfig.notesColumns,
        });
    });
}

```
###  Path: `/src/server/routes/error-log.ts`

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { ErrorLogManager } from '../../error-log/error-log.manager.js';
import type { ErrorSeverity } from '../../error-log/error-log.types.js';
import { sendJson, sendError } from '../requestUtils.js';

// ---------------------------------------------------------------------------
// Module-scope constants
// ---------------------------------------------------------------------------

/** All accepted values for the `severity` query parameter. */
const VALID_SEVERITIES = new Set<ErrorSeverity>(['error', 'warning', 'audit', 'info']);

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Registers the error-log REST routes on the provided `Router` instance.
 *
 * | Method | Path                  | Success | Failure    |
 * |--------|-----------------------|---------|------------|
 * | GET    | /api/error-log        | 200     | —          |
 * | GET    | /api/error-log/:id    | 200     | 400 / 404  |
 * | DELETE | /api/error-log        | 204     | —          |
 *
 * @param router           - The Router to register routes on.
 * @param errorLogManager  - Provides `list()`, `sources()`, `getById()`, and `clear()`.
 */
export function registerErrorLogRoutes(
    router: Router,
    errorLogManager: ErrorLogManager,
): void {
    // ------------------------------------------------------------------
    // GET /api/error-log — list entries with optional filtering/pagination
    //
    // Query parameters (all optional):
    //
    //   severity  "error" | "warning" | "audit" | "info"
    //             Filter by severity level. Any other value is silently
    //             ignored (treated as no filter).
    //
    //   source    string
    //             Exact-match filter on the entry's Source field.
    //             Case-sensitive; no allowlist — intended for internal use.
    //
    //   limit     integer >= 0  (default: 100)
    //             Maximum number of entries to return. Defaults to 100 to
    //             prevent unbounded result sets. Passing limit=0 returns an
    //             empty `entries` array while still populating `total` — useful
    //             for polling the current count without fetching entry data.
    //             Non-numeric and negative values are clamped to 0.
    //
    //   offset    integer >= 0  (default: 0 / omitted)
    //             Zero-based offset into the filtered result set for
    //             pagination. Negative values are treated as 0.
    //
    // Response shape (HTTP 200):
    //
    //   {
    //     "entries": [
    //       {
    //         "Id": 42,
    //         "Timestamp": "2026-04-11T09:00:00.000Z",
    //         "Severity": "error" | "warning" | "audit" | "info",
    //         "Source": "<string>",
    //         "Operation": "<string>",
    //         "Context": { ... },
    //         "Message": "<string>",
    //         "Details": "<string>" | undefined
    //       },
    //       ...
    //     ],
    //     "total": N   // post-filter, pre-pagination count
    //   }
    //
    // Entries are returned newest first (reverse-chronological order).
    // `total` reflects how many entries match the active filters before
    // `limit` / `offset` are applied — useful for building pagination UIs.
    // ------------------------------------------------------------------
    router.get('/api/error-log', (
        req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        // Parse query parameters from the URL.
        const rawUrl = req.url ?? '';
        const queryString = rawUrl.includes('?') ? rawUrl.split('?')[1] : '';
        const qs = new URLSearchParams(queryString);

        const severityRaw = qs.get('severity') ?? undefined;
        const source = qs.get('source') ?? undefined;
        const limitRaw = qs.get('limit');
        const offsetRaw = qs.get('offset');

        // Validate and cast severity to the union type.
        const severity: ErrorSeverity | undefined =
            severityRaw !== undefined && VALID_SEVERITIES.has(severityRaw as ErrorSeverity)
                ? (severityRaw as ErrorSeverity)
                : undefined;

        // Default limit to 100 to prevent unbounded query results.
        const limit = limitRaw !== null ? Math.max(0, parseInt(limitRaw, 10) || 0) : 100;
        const offset = offsetRaw !== null ? Math.max(0, parseInt(offsetRaw, 10) || 0) : undefined;

        const result = errorLogManager.list({ severity, source, limit, offset });
        sendJson(res, 200, result);
    });

    // ------------------------------------------------------------------
    // GET /api/error-log/sources — distinct source values in the store
    //
    // Returns the sorted list of unique Source values currently stored in
    // the error log. Useful for populating filter dropdowns dynamically.
    //
    // Response shape (HTTP 200):
    //   { "sources": ["branch-switch", "clone", "fetch", ...] }
    //
    // Note: this route MUST be registered before GET /api/error-log/:id so
    // that the literal path segment "sources" is not captured as an :id.
    // ------------------------------------------------------------------
    router.get('/api/error-log/sources', (
        _req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        const sources = errorLogManager.sources();
        sendJson(res, 200, { sources });
    });

    // ------------------------------------------------------------------
    // GET /api/error-log/:id — get a single entry by numeric ID
    // ------------------------------------------------------------------
    router.get('/api/error-log/:id', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const rawId = params['id'];

        // Reject non-numeric or otherwise invalid ID formats (e.g. "abc", "1.5", "12abc").
        if (!/^\d+$/.test(rawId)) {
            sendError(res, 400, `Invalid error log ID: "${rawId}". ID must be a positive integer.`);
            return;
        }

        const id = parseInt(rawId, 10);

        // The regex above guarantees `id` is a non-negative finite integer, so
        // we only need to guard `id <= 0` to reject "0" as an invalid ID (IDs start at 1).
        if (id <= 0) {
            sendError(res, 400, `Invalid error log ID: "${rawId}". ID must be a positive integer.`);
            return;
        }

        const entry = errorLogManager.getById(id);
        if (entry === undefined) {
            sendError(res, 404, `Error log entry with ID ${id} not found.`);
            return;
        }

        sendJson(res, 200, entry);
    });

    // ------------------------------------------------------------------
    // DELETE /api/error-log — clear all entries
    // ------------------------------------------------------------------
    router.delete('/api/error-log', (
        _req: IncomingMessage,
        res: ServerResponse,
        _params: Record<string, string>,
    ): void => {
        errorLogManager.clear();

        // 204 No Content — no body
        res.writeHead(204, {});
        res.end('');
    });
}

```
###  Path: `/src/server/routes/notes.ts`

```ts
import type { Router } from '../router.js';
import type { ProjectManager } from '../../models/project/project.manager.js';
import type { WorkspaceManager } from '../../models/workspace/workspace.manager.js';
import { sendJson, sendError } from '../requestUtils.js';

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Registers the notes aggregate endpoint on the provided `Router` instance.
 *
 * | Method | Path        | Success | Failure |
 * |--------|-------------|---------|---------|
 * | GET    | /api/notes  | 200     | 500     |
 *
 * Response shape:
 * ```json
 * {
 *   "Projects": [
 *     {
 *       "ProjectId": "my-project",
 *       "ProjectName": "My Project",
 *       "Workspaces": [
 *         { "WorkspaceId": "STABLE", "Notes": "" },
 *         { "WorkspaceId": "DEV",    "Notes": "some notes" }
 *       ]
 *     }
 *   ]
 * }
 * ```
 *
 * All projects and all their workspaces are always included.  Workspaces
 * without stored notes have `Notes: ""`.
 */
export function registerNotesRoutes(
    router: Router,
    projectManager: ProjectManager,
    workspaceManager: WorkspaceManager,
): void {
    router.get('/api/notes', (_req, res) => {
        try {
            const projects = projectManager.list();
            const result = projects.map((p) => {
                const workspaces = workspaceManager.list(p.Id);
                return {
                    ProjectId: p.Id,
                    ProjectName: p.Name,
                    Workspaces: workspaces.map((ws) => ({
                        WorkspaceId: ws.WorkspaceID,
                        Notes: ws.Notes,
                    })),
                };
            });
            sendJson(res, 200, { Projects: result });
        } catch {
            sendError(res, 500, 'Internal server error.');
        }
    });
}

```
###  Path: `/src/server/routes/projects.ts`

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { ProjectManager } from '../../models/project/project.manager.js';
import type { WorkspaceArtifactsOrchestrator } from '../../orchestration/workspace-artifacts.js';
import type { RepositoryOrchestrator } from '../../orchestration/repository-orchestrator.js';
import type { StoreOrchestrator } from '../../orchestration/store-orchestrator.js';
import type { ErrorLogManager } from '../../error-log/error-log.manager.js';
import { errorStatus, sendJson, sendError, readStringField, readObjectBody } from '../requestUtils.js';
import type { ProjectData } from '../../models/project/project.types.js';
import type { CustomFileInput } from '../../models/project/custom-file.js';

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

    /**
     * Parses and type-checks a custom file request body. Sends a 400 and
     * returns `undefined` when the shape is wrong; content rules (paths, size,
     * collisions) are enforced later by `ProjectManager`.
     */
    async function readCustomFileBody(
        req: IncomingMessage,
        res: ServerResponse,
    ): Promise<CustomFileInput | undefined> {
        const body = await readObjectBody(req, res);
        if (body === undefined) return undefined;

        const b = body as Record<string, unknown>;
        for (const key of ['fileName', 'label', 'content'] as const) {
            if (typeof b[key] !== 'string') {
                sendError(res, 400, `Missing required field: ${key} (string).`);
                return undefined;
            }
        }
        for (const key of ['directory', 'description'] as const) {
            if (b[key] !== undefined && typeof b[key] !== 'string') {
                sendError(res, 400, `Field ${key} must be a string.`);
                return undefined;
            }
        }
        if (b['listInAgents'] !== undefined && typeof b['listInAgents'] !== 'boolean') {
            sendError(res, 400, 'Field listInAgents must be a boolean.');
            return undefined;
        }

        return {
            Directory: (b['directory'] as string | undefined) ?? '',
            FileName: b['fileName'] as string,
            Label: b['label'] as string,
            Description: (b['description'] as string | undefined) ?? '',
            Content: b['content'] as string,
            ListInAgents: b['listInAgents'] === true,
        };
    }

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
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not add custom file.');
        }
    });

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
            sendError(res, errorStatus(err, 400), err instanceof Error ? err.message : 'Could not update custom file.');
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
            sendError(res, errorStatus(err, 404), err instanceof Error ? err.message : 'Custom file not found.');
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

```
###  Path: `/src/server/routes/repositories.ts`

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { RepositoryManager } from '../../models/repository/repository.manager.js';
import type { WorkspaceArtifactsOrchestrator } from '../../orchestration/workspace-artifacts.js';
import type { RepositoryOrchestrator } from '../../orchestration/repository-orchestrator.js';
import { errorStatus, sendJson, sendError, readObjectBody } from '../requestUtils.js';
import type { Repository } from '../../models/repository/repository.types.js';
import type { AppConfig, GitCredentialEntry } from '../../config/config.types.js';
import type { ErrorLogManager } from '../../error-log/error-log.manager.js';
import { extractHost, hostsEqual } from '../../git/git-credentials.js';
import { MAX_REPOSITORY_DESCRIPTION_LENGTH } from '../../config/config.constants.js';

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
     * Filters `credentials` down to those whose `host` matches `host`, masks
     * their tokens, and computes `autoSelected` when exactly one credential
     * matches. Shared by the by-ID and by-URL credential-options handlers so
     * the filter/mask/`autoSelected` computation cannot drift between them.
     *
     * @param host        - The hostname to match against, or `null` when the
     *                      source URL has no extractable host (e.g. SSH URLs),
     *                      in which case no credentials match.
     * @param credentials - The full set of configured Git credential entries.
     */
    function buildCredentialOptionsResponse(
        host: string | null,
        credentials: GitCredentialEntry[],
    ): { credentials: GitCredentialEntry[]; autoSelected?: string } {
        const matching = host !== null
            ? credentials.filter((c) => hostsEqual(c.host, host))
            : [];

        // Mask tokens before sending — never expose raw tokens over the API.
        const maskedCredentials: GitCredentialEntry[] = matching.map((c) => ({
            ...c,
            token: '***',
        }));

        const responseBody: { credentials: GitCredentialEntry[]; autoSelected?: string } = {
            credentials: maskedCredentials,
        };

        if (matching.length === 1) {
            responseBody.autoSelected = matching[0].id;
        }

        return responseBody;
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
        const host = extractHost(url.trim());

        const responseBody = buildCredentialOptionsResponse(host, credentials);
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

            // Host-incoherence auto-clear: a URL edit that moves the repository
            // to a different host can strand a pinned CredentialId pointing at
            // the old host. Mirrors PUT /:id/credential's host-coherence guard,
            // but clears rather than rejects since this is an incidental side
            // effect of an otherwise-valid name/URL edit.
            if (typeof url === 'string' && preUpdateRepo.CredentialId !== undefined) {
                const credentials: GitCredentialEntry[] = appConfig.gitCredentials ?? [];
                const credential = credentials.find((c) => c.id === preUpdateRepo.CredentialId);
                const newHost = extractHost(updated.Url);

                if (credential !== undefined && newHost !== null && !hostsEqual(credential.host, newHost)) {
                    updated = repoManager.updateCredential(id, null);
                    errorLogManager?.append({
                        Severity: 'audit',
                        Source: 'credential-audit',
                        Operation: 'clear-credential',
                        Context: { RepositoryId: id },
                        Message: `Credential association cleared for repository "${id}" after a URL edit changed its host.`,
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

            // Host-coherence guard: reject when the credential's host does not
            // match the repository URL's hostname. SSH URLs (null repoHost) are
            // exempt — SSH auth is not handled by credential tokens.
            const repoHost = extractHost(repo.Url);
            if (repoHost !== null && !hostsEqual(credential.host, repoHost)) {
                sendError(
                    res,
                    400,
                    `Credential "${credentialId}" is configured for host "${credential.host}" but repository URL resolves to "${repoHost}".`,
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
        const repoHost = extractHost(repo.Url);

        const responseBody = buildCredentialOptionsResponse(repoHost, credentials);
        sendJson(res, 200, responseBody);
    });
}

```
###  Path: `/src/server/routes/repository-files.ts`

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { RepositoryManager } from '../../models/repository/repository.manager.js';
import type { RepositoryFileManager } from '../../models/repository/repository-file.manager.js';
import type { RepositoryInfoSyncOrchestrator } from '../../orchestration/repository-info-sync.js';
import { SyncPreconditionError } from '../../orchestration/repository-info-sync.js';
import type { WorkspaceArtifactsOrchestrator } from '../../orchestration/workspace-artifacts.js';
import type { ErrorLogManager } from '../../error-log/error-log.manager.js';
import { NotFoundError } from '../../errors.js';
import { sendJson, sendError, readObjectBody } from '../requestUtils.js';
import type { RepositoryFileInput } from '../../models/repository/repository-file.js';

/**
 * Registers the `/api/repositories/:id/files*` routes on the provided
 * `Router` instance — repository-level custom files (Milestone 2), the
 * repository-scoped counterpart of `registerProjectRoutes()`'s
 * `/api/projects/:id/custom-files*` routes.
 *
 * | Method | Path                                      | Success | Errors  |
 * |--------|-------------------------------------------|---------|---------|
 * | GET    | /api/repositories/:id/files                | 200     | 404     |
 * | POST   | /api/repositories/:id/files                | 201     | 400/404/409 |
 * | PUT    | /api/repositories/:id/files/:fileId        | 200     | 400/404/409 |
 * | DELETE | /api/repositories/:id/files/:fileId        | 204     | 404/409 |
 *
 * **Enabled-only mutations:** `GET` always works (list/show), but every
 * mutation first calls `infoSync.assertSyncEnabled(id)` and maps the
 * resulting `SyncPreconditionError` to `409` — nothing is written while info
 * sync is disabled for the repository, matching the "files go through git"
 * contract (Approach §8 of the Milestone 2 plan).
 *
 * **Locking:** every mutation runs inside `infoSync.runLocked(id, fn)`
 * (the same per-repository async mutex the sync orchestrator itself uses for
 * `saveSettings`/`refresh`/`applyImport`/`commitAndPush`), so a file CRUD
 * call can never race a concurrent import/commit-and-push on the same
 * repository.
 *
 * **Artefact regeneration:** a successful mutation also calls
 * `workspaceArtifacts.regenerateForRepository(id)`, which runs
 * `RepositoryInfoSyncOrchestrator.syncRepository()` (writing/deleting the
 * file under the managed clone's `.workspace/files/`) and regenerates every
 * workspace's `AGENTS.md`. This call is best-effort: a failure is logged to
 * `errorLogManager` at `Severity: 'warning'` and does not change the
 * handler's own (already-successful) response — mirroring
 * `logArtifactWarning()` in `routes/projects.ts` and `routes/repository-info-sync.ts`.
 * Unlike the project custom-files routes, there is no separate "remove
 * copies" call on move/rename/delete — `syncRepository()`'s write-only-if-changed
 * pass already deletes any regular file under `files/` that is not in the
 * data (see the Milestone 2 plan's deletion-cascade rationale).
 */
export function registerRepositoryFileRoutes(
    router: Router,
    /**
     * Not read directly by any handler below — every repository lookup goes
     * through `fileManager` (which throws `NotFoundError` for an unknown
     * repository) and `infoSync` (whose `assertSyncEnabled()` does the same).
     * Kept as a parameter for signature symmetry with the other route
     * registrars (`registerRepositoryRoutes`, `registerRepositoryInfoSyncRoutes`, ...).
     */
    _repoManager: RepositoryManager,
    fileManager: RepositoryFileManager,
    infoSync: RepositoryInfoSyncOrchestrator,
    workspaceArtifacts: WorkspaceArtifactsOrchestrator,
    errorLogManager?: ErrorLogManager,
): void {
    /**
     * Records a `Severity: 'warning'` entry when the artefact choke-point call
     * fails after a successful mutation. The handler's own response is
     * unaffected. Mirrors `logArtifactWarning()` in `routes/repository-info-sync.ts`.
     */
    function logArtifactWarning(repositoryId: string, operation: string, err: unknown): void {
        const message = err instanceof Error ? err.message : String(err);
        errorLogManager?.append({
            Severity: 'warning',
            Source: 'workspace-index',
            Operation: operation,
            Context: { RepositoryId: repositoryId },
            Message: `Failed to update workspace artefacts after "${operation}": ${message}`,
        });
    }

    /** Best-effort `regenerateForRepository()` call shared by every mutation handler below. */
    function regenerateBestEffort(repositoryId: string, operation: string): void {
        try {
            workspaceArtifacts.regenerateForRepository(repositoryId);
        } catch (err) {
            logArtifactWarning(repositoryId, operation, err);
        }
    }

    /**
     * Maps an error thrown by `fileManager`/`infoSync.assertSyncEnabled()` onto
     * the appropriate HTTP status code and writes the response.
     *
     * @param fallbackStatus Status for anything else — `400` for the two
     *   body-mutating handlers (a validation failure from
     *   `validateRepositoryFileInput()`, e.g. an invalid path or a
     *   duplicate), `500` for `DELETE` (which has no body to get wrong).
     */
    function sendMappedError(res: ServerResponse, err: unknown, fallbackStatus: number): void {
        if (err instanceof NotFoundError) {
            sendError(res, 404, err.message);
            return;
        }

        if (err instanceof SyncPreconditionError) {
            sendError(res, 409, err.message);
            return;
        }

        sendError(res, fallbackStatus, err instanceof Error ? err.message : 'Internal server error.');
    }

    /**
     * Parses and type-checks a repository file request body. Sends a 400 and
     * returns `undefined` when the shape is wrong; content rules (paths,
     * size, collisions, the 64-file count limit) are enforced later by
     * `RepositoryFileManager` via `validateRepositoryFileInput()`.
     */
    async function readFileBody(
        req: IncomingMessage,
        res: ServerResponse,
    ): Promise<RepositoryFileInput | undefined> {
        const body = await readObjectBody(req, res);
        if (body === undefined) return undefined;

        const b = body;
        for (const key of ['fileName', 'label', 'content'] as const) {
            if (typeof b[key] !== 'string') {
                sendError(res, 400, `Missing required field: ${key} (string).`);
                return undefined;
            }
        }
        for (const key of ['directory', 'description'] as const) {
            if (b[key] !== undefined && typeof b[key] !== 'string') {
                sendError(res, 400, `Field ${key} must be a string.`);
                return undefined;
            }
        }
        if (b['listInAgents'] !== undefined && typeof b['listInAgents'] !== 'boolean') {
            sendError(res, 400, 'Field listInAgents must be a boolean.');
            return undefined;
        }
        if (b['executable'] !== undefined && typeof b['executable'] !== 'boolean') {
            sendError(res, 400, 'Field executable must be a boolean.');
            return undefined;
        }

        return {
            Directory: (b['directory'] as string | undefined) ?? '',
            FileName: b['fileName'] as string,
            Label: b['label'] as string,
            Description: (b['description'] as string | undefined) ?? '',
            Content: b['content'] as string,
            Executable: b['executable'] as boolean | undefined,
            ListInAgents: b['listInAgents'] === true,
        };
    }

    // ------------------------------------------------------------------
    // GET /api/repositories/:id/files — list
    // ------------------------------------------------------------------
    router.get('/api/repositories/:id/files', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        try {
            sendJson(res, 200, fileManager.list(params['id']));
        } catch (err) {
            sendMappedError(res, err, 500);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/:id/files — add
    // ------------------------------------------------------------------
    router.post('/api/repositories/:id/files', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const repositoryId = params['id'];

        const input = await readFileBody(req, res);
        if (input === undefined) return;

        try {
            infoSync.assertSyncEnabled(repositoryId);
            const created = await infoSync.runLocked(repositoryId, async () => fileManager.add(repositoryId, input));
            regenerateBestEffort(repositoryId, 'add-repository-file');
            sendJson(res, 201, created);
        } catch (err) {
            sendMappedError(res, err, 400);
        }
    });

    // ------------------------------------------------------------------
    // PUT /api/repositories/:id/files/:fileId — update
    // ------------------------------------------------------------------
    router.put('/api/repositories/:id/files/:fileId', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const repositoryId = params['id'];

        const input = await readFileBody(req, res);
        if (input === undefined) return;

        try {
            infoSync.assertSyncEnabled(repositoryId);
            const { updated } = await infoSync.runLocked(
                repositoryId,
                async () => fileManager.update(repositoryId, params['fileId'], input),
            );
            regenerateBestEffort(repositoryId, 'update-repository-file');
            sendJson(res, 200, updated);
        } catch (err) {
            sendMappedError(res, err, 400);
        }
    });

    // ------------------------------------------------------------------
    // DELETE /api/repositories/:id/files/:fileId — remove
    // ------------------------------------------------------------------
    router.delete('/api/repositories/:id/files/:fileId', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const repositoryId = params['id'];

        try {
            infoSync.assertSyncEnabled(repositoryId);
            await infoSync.runLocked(repositoryId, async () => fileManager.remove(repositoryId, params['fileId']));
            regenerateBestEffort(repositoryId, 'delete-repository-file');
            res.writeHead(204, {});
            res.end('');
        } catch (err) {
            sendMappedError(res, err, 500);
        }
    });
}

```
###  Path: `/src/server/routes/repository-info-sync.ts`

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { RepositoryManager } from '../../models/repository/repository.manager.js';
import type { WorkspaceArtifactsOrchestrator } from '../../orchestration/workspace-artifacts.js';
import type { ErrorLogManager } from '../../error-log/error-log.manager.js';
import {
    RepositoryInfoSyncOrchestrator,
    PendingChangesError,
    SyncPreconditionError,
    RemoteOperationError,
} from '../../orchestration/repository-info-sync.js';
import { MainFolderPreconditionError, MainFolderGitError } from '../../orchestration/repository-main-folder.js';
import type {
    RepositoryInfoImportField,
    RepositoryFileImportAction,
    RepositoryFileImportSelection,
} from '../../orchestration/repository-info.js';
import { NotFoundError } from '../../errors.js';
import { sendJson, sendError, isPlainObject, readObjectBody } from '../requestUtils.js';
import { MAX_INFO_COMMIT_MESSAGE_LENGTH } from '../../config/config.constants.js';

const IMPORTABLE_FIELDS: readonly RepositoryInfoImportField[] = ['Name', 'Description'];

/** Every per-file action value `validateFieldsInput()` accepts, independent of the diff it will eventually be resolved against (see `resolveFileImportAction()` in `repository-info.ts` for the kind-specific allowed subset). */
const VALID_FILE_IMPORT_ACTIONS: readonly RepositoryFileImportAction[] = ['add', 'discard', 'keep', 'delete', 'overwrite'];

/**
 * Registers the `/api/repositories/:id/info-sync*` routes on the provided
 * `Router` instance. Every handler delegates to `infoSync`
 * (`RepositoryInfoSyncOrchestrator`) and maps its thrown errors onto HTTP
 * status codes:
 *
 * | Error type                                                              | Status |
 * |--------------------------------------------------------------------------|--------|
 * | `NotFoundError`                                                          | 404    |
 * | Body validation failure (checked before calling the orchestrator)        | 400    |
 * | `PendingChangesError` / `SyncPreconditionError` / `MainFolderPreconditionError` | 409 |
 * | `RemoteOperationError` / `MainFolderGitError`                            | 502    |
 * | anything else                                                            | 500    |
 *
 * `POST /import` is the one exception to the "anything else → 500" row: a
 * plain `Error` thrown by `applyImport()` there (an unknown `files` path, an
 * action disallowed for that diff's kind, or a resulting file set that fails
 * `validateRepositoryFileSet()` — the 64-file cap, path uniqueness, or a
 * per-file rule, naming the offending file) is a client input mistake, not
 * a server fault, and is mapped to 400 instead — see that handler.
 *
 * | Method | Path                                                | Success |
 * |--------|-----------------------------------------------------|---------|
 * | GET    | /api/repositories/:id/info-sync                     | 200     |
 * | PUT    | /api/repositories/:id/info-sync                     | 200     |
 * | POST   | /api/repositories/:id/info-sync/refresh             | 200     |
 * | POST   | /api/repositories/:id/info-sync/recreate-main-folder| 200     |
 * | GET    | /api/repositories/:id/info-sync/import              | 200     |
 * | POST   | /api/repositories/:id/info-sync/import              | 200     |
 * | POST   | /api/repositories/:id/info-sync/commit-push         | 200     |
 *
 * A successful `POST /import` also triggers
 * `workspaceArtifacts.regenerateForRepository()` best-effort — a failure
 * there is logged as a warning and does not affect the handler's own
 * response (mirrors `logArtifactWarning()` in `routes/repositories.ts`).
 */
export function registerRepositoryInfoSyncRoutes(
    router: Router,
    /**
     * Not read directly by any handler below — every repository lookup goes
     * through `infoSync`, which already holds its own `RepositoryManager`
     * reference and is the sole source of the `NotFoundError` that maps to
     * 404. Kept as a parameter for signature symmetry with the other route
     * registrars (`registerRepositoryRoutes`, `registerProjectRoutes`, ...)
     * and in case a future endpoint on this module needs direct manager
     * access.
     */
    _repoManager: RepositoryManager,
    infoSync: RepositoryInfoSyncOrchestrator,
    workspaceArtifacts: WorkspaceArtifactsOrchestrator,
    errorLogManager?: ErrorLogManager,
): void {
    /**
     * Records a `Severity: 'warning'` entry when the artefact choke-point call
     * fails after a successful import. The handler's own response is
     * unaffected. Mirrors `logArtifactWarning()` in `routes/repositories.ts`.
     */
    function logArtifactWarning(repositoryId: string, err: unknown): void {
        const message = err instanceof Error ? err.message : String(err);
        errorLogManager?.append({
            Severity: 'warning',
            Source: 'workspace-index',
            Operation: 'info-sync-import',
            Context: { RepositoryId: repositoryId },
            Message: `Failed to update workspace artefacts after "info-sync-import": ${message}`,
        });
    }

    /**
     * Maps an error thrown by any `infoSync` call onto the appropriate HTTP
     * status code and writes the response. Shared by every handler below so
     * the mapping cannot drift between routes.
     */
    function sendMappedError(res: ServerResponse, err: unknown): void {
        if (err instanceof NotFoundError) {
            sendError(res, 404, err.message);
            return;
        }

        if (
            err instanceof PendingChangesError ||
            err instanceof SyncPreconditionError ||
            err instanceof MainFolderPreconditionError
        ) {
            sendError(res, 409, err.message);
            return;
        }

        if (err instanceof RemoteOperationError || err instanceof MainFolderGitError) {
            sendError(res, 502, err.message);
            return;
        }

        sendError(res, 500, err instanceof Error ? err.message : 'Internal server error.');
    }

    /**
     * Validates the `PUT /info-sync` body: `enabled` is required and must be
     * a boolean; `discardPendingChanges`, when present, must be a boolean.
     */
    function validateSettingsInput(
        res: ServerResponse,
        body: Record<string, unknown>,
    ): { enabled: boolean; discardPendingChanges?: boolean } | undefined {
        const { enabled, discardPendingChanges } = body;

        if (typeof enabled !== 'boolean') {
            sendError(res, 400, 'Field enabled is required and must be a boolean.');
            return undefined;
        }

        if (discardPendingChanges !== undefined && typeof discardPendingChanges !== 'boolean') {
            sendError(res, 400, 'Field discardPendingChanges, when provided, must be a boolean.');
            return undefined;
        }

        return discardPendingChanges === undefined
            ? { enabled }
            : { enabled, discardPendingChanges };
    }

    /**
     * Validates the `POST /recreate-main-folder` body: `discardPendingChanges`,
     * when present, must be a boolean. The whole body is optional.
     */
    function validateDiscardInput(
        res: ServerResponse,
        body: Record<string, unknown>,
    ): { discardPendingChanges?: boolean } | undefined {
        const { discardPendingChanges } = body;

        if (discardPendingChanges !== undefined && typeof discardPendingChanges !== 'boolean') {
            sendError(res, 400, 'Field discardPendingChanges, when provided, must be a boolean.');
            return undefined;
        }

        return discardPendingChanges === undefined ? {} : { discardPendingChanges };
    }

    /**
     * Validates the `POST /import` body: `{ fields?, files? }`. Both are
     * optional and independently allowed to be empty or omitted entirely — an
     * omitted/empty `fields` means "keep all local field values", and an
     * omitted/empty `files` means "keep all local files" (resolved per-diff by
     * {@link RepositoryInfoSyncOrchestrator.applyImport} via
     * `defaultFileImportAction()`). An empty body `{}` is therefore valid and
     * means "keep everything".
     *
     * `fields`, when present, must be an array containing only `'Name'`
     * and/or `'Description'` — any other value, including `'Url'`, is
     * rejected. `files`, when present, must be an array of
     * `{ path: string; action: string }` objects whose `action` is one of
     * {@link VALID_FILE_IMPORT_ACTIONS} (structural validation only — whether
     * a given path/action pair is actually valid for the current import diff,
     * e.g. an unknown path or an action disallowed for that diff's kind, is
     * resolved by `applyImport()` itself and mapped onto a `400` by the
     * `POST /import` handler below).
     */
    function validateFieldsInput(
        res: ServerResponse,
        body: Record<string, unknown>,
    ): { fields: RepositoryInfoImportField[]; files?: RepositoryFileImportSelection[] } | undefined {
        const { fields, files } = body;

        let validatedFields: RepositoryInfoImportField[];
        if (fields === undefined) {
            validatedFields = [];
        } else if (!Array.isArray(fields)) {
            sendError(res, 400, 'Field fields, when provided, must be an array.');
            return undefined;
        } else {
            for (const field of fields) {
                if (!IMPORTABLE_FIELDS.includes(field as RepositoryInfoImportField)) {
                    sendError(
                        res,
                        400,
                        `Field fields contains an unsupported value "${String(field)}". ` +
                        `Only ${IMPORTABLE_FIELDS.map((f) => `"${f}"`).join(', ')} are importable.`,
                    );
                    return undefined;
                }
            }
            validatedFields = fields as RepositoryInfoImportField[];
        }

        if (files === undefined) {
            return { fields: validatedFields };
        }

        if (!Array.isArray(files)) {
            sendError(res, 400, 'Field files, when provided, must be an array.');
            return undefined;
        }

        const validatedFiles: RepositoryFileImportSelection[] = [];
        for (const entry of files) {
            if (!isPlainObject(entry) || typeof entry['path'] !== 'string' || entry['path'].trim() === '') {
                sendError(res, 400, 'Each entry in files must be an object with a non-empty string path.');
                return undefined;
            }

            const action = entry['action'];
            if (typeof action !== 'string' || !VALID_FILE_IMPORT_ACTIONS.includes(action as RepositoryFileImportAction)) {
                sendError(
                    res,
                    400,
                    `File "${entry['path']}" has an unsupported action "${String(action)}". ` +
                    `Allowed actions: ${VALID_FILE_IMPORT_ACTIONS.join(', ')}.`,
                );
                return undefined;
            }

            validatedFiles.push({ path: entry['path'], action: action as RepositoryFileImportAction });
        }

        return { fields: validatedFields, files: validatedFiles };
    }

    /**
     * Validates the `POST /commit-push` body: `message`, when present, must
     * be a string whose trimmed length is between 1 and
     * `MAX_INFO_COMMIT_MESSAGE_LENGTH`.
     */
    function validateMessageInput(
        res: ServerResponse,
        body: Record<string, unknown>,
    ): { message?: string } | undefined {
        const { message } = body;

        if (message === undefined) {
            return {};
        }

        if (typeof message !== 'string') {
            sendError(res, 400, 'Field message, when provided, must be a string.');
            return undefined;
        }

        const trimmed = message.trim();
        if (trimmed.length < 1 || trimmed.length > MAX_INFO_COMMIT_MESSAGE_LENGTH) {
            sendError(
                res,
                400,
                `Field message, when provided, must have a trimmed length between 1 and ` +
                `${MAX_INFO_COMMIT_MESSAGE_LENGTH} characters.`,
            );
            return undefined;
        }

        return { message: trimmed };
    }

    // ------------------------------------------------------------------
    // GET /api/repositories/:id/info-sync — status + health
    // ------------------------------------------------------------------
    router.get('/api/repositories/:id/info-sync', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        try {
            const status = await infoSync.getStatus(params['id']);
            sendJson(res, 200, status);
        } catch (err) {
            sendMappedError(res, err);
        }
    });

    // ------------------------------------------------------------------
    // PUT /api/repositories/:id/info-sync — save settings (enable/disable)
    // ------------------------------------------------------------------
    router.put('/api/repositories/:id/info-sync', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const input = validateSettingsInput(res, body);
        if (input === undefined) return;

        try {
            const status = await infoSync.saveSettings(params['id'], input);
            sendJson(res, 200, status);
        } catch (err) {
            sendMappedError(res, err);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/:id/info-sync/refresh
    // ------------------------------------------------------------------
    router.post('/api/repositories/:id/info-sync/refresh', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        try {
            const status = await infoSync.refresh(params['id']);
            sendJson(res, 200, status);
        } catch (err) {
            sendMappedError(res, err);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/:id/info-sync/recreate-main-folder
    // ------------------------------------------------------------------
    router.post('/api/repositories/:id/info-sync/recreate-main-folder', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const input = validateDiscardInput(res, body);
        if (input === undefined) return;

        try {
            const status = await infoSync.recreateManagedClone(params['id'], input);
            sendJson(res, 200, status);
        } catch (err) {
            sendMappedError(res, err);
        }
    });

    // ------------------------------------------------------------------
    // GET /api/repositories/:id/info-sync/import — preview
    // ------------------------------------------------------------------
    router.get('/api/repositories/:id/info-sync/import', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        try {
            const preview = await infoSync.getImportPreview(params['id']);
            sendJson(res, 200, preview);
        } catch (err) {
            sendMappedError(res, err);
        }
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/:id/info-sync/import — apply
    // ------------------------------------------------------------------
    router.post('/api/repositories/:id/info-sync/import', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const input = validateFieldsInput(res, body);
        if (input === undefined) return;

        const repositoryId = params['id'];

        try {
            const status = await infoSync.applyImport(repositoryId, input);

            // Best-effort: the import itself already succeeded; a failure
            // here is logged, not surfaced to the caller.
            try {
                workspaceArtifacts.regenerateForRepository(repositoryId);
            } catch (err) {
                logArtifactWarning(repositoryId, err);
            }

            sendJson(res, 200, status);
        } catch (err) {
            // `applyImport()` throws a plain `Error` (not one of the named
            // error classes mapped by `sendMappedError()`) when `input.files`
            // names a path outside the current diff, requests an action
            // disallowed for that diff's kind/problem state, or the resulting
            // file set fails `validateRepositoryFileSet()` (e.g. the 64-file
            // cap, including on an untouched, already-stored file) — all are
            // client input mistakes, not server faults, so they resolve to
            // 400 rather than `sendMappedError()`'s 500 fallback.
            if (
                err instanceof NotFoundError ||
                err instanceof PendingChangesError ||
                err instanceof SyncPreconditionError ||
                err instanceof MainFolderPreconditionError ||
                err instanceof RemoteOperationError ||
                err instanceof MainFolderGitError
            ) {
                sendMappedError(res, err);
                return;
            }

            sendError(res, 400, err instanceof Error ? err.message : 'Could not apply the import.');
        }
    });

    // ------------------------------------------------------------------
    // POST /api/repositories/:id/info-sync/commit-push
    // ------------------------------------------------------------------
    router.post('/api/repositories/:id/info-sync/commit-push', async (
        req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const body = await readObjectBody(req, res);
        if (body === undefined) return;

        const input = validateMessageInput(res, body);
        if (input === undefined) return;

        try {
            const result = await infoSync.commitAndPush(params['id'], input);
            sendJson(res, 200, result);
        } catch (err) {
            sendMappedError(res, err);
        }
    });
}

```
###  Path: `/src/server/routes/status.ts`

```ts
import * as path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Router } from '../router.js';
import type { PollingManager } from '../pollingManager.js';
import type { ProjectManager } from '../../models/project/project.manager.js';
import type { WorkspaceManager } from '../../models/workspace/workspace.manager.js';
import type { AppConfig } from '../../config/config.types.js';
import type { GitStatusInfo } from '../../git/git.types.js';
import type { ProjectData } from '../../models/project/project.types.js';
import type { WorkspaceInfo } from '../../models/workspace/workspace.types.js';
import { errorStatus, sendJson, sendError } from '../requestUtils.js';

// ---------------------------------------------------------------------------
// Response shape
// ---------------------------------------------------------------------------

/**
 * Keyed by repository ID; values are the cached status snapshot (or null if
 * the repository has not been polled yet).
 */
export type WorkspaceStatusResponse = Record<string, GitStatusInfo | null>;

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Registers the two git-status routes nested under a workspace on the
 * provided `Router` instance.
 *
 * | Method | Path                                                 | Success | Failure |
 * |--------|------------------------------------------------------|---------|---------|
 * | GET    | /api/projects/:id/workspaces/:wid/status            | 200     | 404     |
 * | POST   | /api/projects/:id/workspaces/:wid/status/refresh    | 200     | 404     |
 *
 * @param router           - The Router to register routes on.
 * @param pollingManager   - Provides `getStatus(repoPath)` and `refreshWorkspace()`.
 * @param projectManager   - Used to resolve repository IDs for a project so that
 *                           repo paths can be computed for cache lookups.
 * @param workspaceManager - Used to verify that the requested workspace exists.
 * @param config           - Application configuration (provides `projectsFolder`).
 */
export function registerStatusRoutes(
    router: Router,
    pollingManager: PollingManager,
    projectManager: ProjectManager,
    workspaceManager: WorkspaceManager,
    config: AppConfig,
): void {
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
        const project = projectManager.getById(projectId);
        if (!project) {
            sendError(res, 404, `Project with ID "${projectId}" not found.`);
            return undefined;
        }
        return project;
    }

    /**
     * Look up a workspace by project and workspace ID.
     *
     * Sends a `404` response and returns `undefined` when the workspace
     * (or its parent project) cannot be found.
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
    // GET /api/projects/:id/workspaces/:wid/status
    //   Returns the cached GitStatusInfo for all repos in the workspace.
    //   No git subprocess is spawned — reads in-memory cache only.
    // ------------------------------------------------------------------
    router.get('/api/projects/:id/workspaces/:wid/status', (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): void => {
        const { id: projectId, wid: workspaceId } = params;

        // Validate project exists
        const project = resolveProject(res, projectId);
        if (project === undefined) return;

        // Validate workspace exists
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        // Build per-repo status map from cache — no git I/O.
        const statusMap: WorkspaceStatusResponse = {};
        for (const repoId of project.Repositories) {
            const repoPath = path.join(config.projectsFolder, projectId, workspaceId, repoId);
            statusMap[repoId] = pollingManager.getStatus(repoPath);
        }

        sendJson(res, 200, statusMap);
    });

    // ------------------------------------------------------------------
    // POST /api/projects/:id/workspaces/:wid/status/refresh
    //   Triggers an on-demand PollingManager.refreshWorkspace() call and
    //   returns 200 with the freshly updated cache snapshot.
    // ------------------------------------------------------------------
    router.post('/api/projects/:id/workspaces/:wid/status/refresh', async (
        _req: IncomingMessage,
        res: ServerResponse,
        params: Record<string, string>,
    ): Promise<void> => {
        const { id: projectId, wid: workspaceId } = params;

        // Validate project exists before doing any I/O.
        const project = resolveProject(res, projectId);
        if (project === undefined) return;

        // Validate workspace exists.
        if (resolveWorkspace(res, projectId, workspaceId) === undefined) return;

        // Refresh: pollingManager updates its cache with fresh git status.
        try {
            await pollingManager.refreshWorkspace(projectId, workspaceId);
        } catch (err) {
            const status = errorStatus(err, 500);
            sendError(res, status, status === 500 || !(err instanceof Error) ? 'Internal server error.' : err.message);
            return;
        }

        // Return the freshly cached status for all repos in the workspace.
        const statusMap: WorkspaceStatusResponse = {};
        for (const repoId of project.Repositories) {
            const repoPath = path.join(config.projectsFolder, projectId, workspaceId, repoId);
            statusMap[repoId] = pollingManager.getStatus(repoPath);
        }

        sendJson(res, 200, statusMap);
    });
}

```
###  Path: `/src/server/routes/stores.ts`

```ts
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

```
###  Path: `/src/server/routes/version.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Router } from '../router.js';
import { sendJson } from '../requestUtils.js';
import { getToolRoot } from '../../utils/paths.js';
import { getToolVersion } from '../../utils/version.js';

// ---------------------------------------------------------------------------
// Version resolution — read both package.json files once at module load time.
// ---------------------------------------------------------------------------

/**
 * Reads the `version` field from an arbitrary `package.json`.
 *
 * Kept path-taking (unlike `getToolVersion()`) because this route also needs
 * to read the GUI's distinct `package.json`, whose location is a concern
 * specific to this route rather than something shared across callers.
 */
function readVersion(pkgPath: string): string {
    try {
        const raw = fs.readFileSync(pkgPath, 'utf8');
        const pkg = JSON.parse(raw) as { version?: unknown };
        return typeof pkg.version === 'string' && pkg.version.length > 0
            ? pkg.version
            : 'unknown';
    } catch {
        return 'unknown';
    }
}

const toolRoot = getToolRoot();
const appVersion  = getToolVersion();
const guiVersion  = readVersion(path.join(toolRoot, 'gui', 'package.json'));

// ---------------------------------------------------------------------------
// Route registration
// ---------------------------------------------------------------------------

/**
 * Registers the version endpoint.
 *
 * | Method | Path          | Description                                      |
 * |--------|---------------|--------------------------------------------------|
 * | GET    | /api/version  | Return app and GUI version strings from package.json. |
 *
 * Response shape: `{ appVersion: string, guiVersion: string }`
 */
export function registerVersionRoute(router: Router): void {
    router.get('/api/version', (_req, res) => {
        sendJson(res, 200, { appVersion, guiVersion });
    });
}

```
###  Path: `/src/server/routes/workspaces.ts`

```ts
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
import { errorStatus, sendJson, sendError, readStringField, readObjectBody } from '../requestUtils.js';
import { getWorkspaceFilePath } from '../../orchestration/vscode-workspace.js';
import { checkWorkspaceHealth } from '../../orchestration/workspace-health.js';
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

```
---
**File Statistics**
- **Size**: 180.39 KB
- **Lines**: 4301
File: `modules/server/architecture-routes.md`
