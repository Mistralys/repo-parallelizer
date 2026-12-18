/**
 * API Client for Repo Parallelizer GUI.
 *
 * Centralises all HTTP communication with the backend REST API.
 * All methods return Promises. Non-2xx responses throw an Error whose
 * message is taken from the `error` field in the JSON response body.
 *
 * Usage:
 *   import { api } from './api.js';
 *
 *   const repos = await api.repositories.list();
 *   const project = await api.projects.get('my-project');
 *
 * Naming rule for removal methods:
 *   - Top-level entities (a project, a workspace, a repository) are removed
 *     with `delete(id)`.
 *   - Items of a nested collection (custom files, directives, aliases,
 *     credentials, files) are removed with `remove(...)`.
 *   - Exception by meaning: `api.stores.disconnect(id)` only unregisters a
 *     store; its folder is left untouched, so it is not a delete.
 */

// ---------------------------------------------------------------------------
// Internal HTTP helper
// ---------------------------------------------------------------------------

/**
 * Perform a fetch request and return the parsed JSON body.
 *
 * For 204 No Content responses the Promise resolves with `undefined`.
 * For non-2xx responses, an Error is thrown whose message comes from
 * the `error` field in the JSON response body (falling back to the HTTP
 * status text if the body cannot be parsed).
 *
 * @param {string} method - HTTP method (GET, POST, PUT, DELETE, …).
 * @param {string} url    - Absolute or relative URL.
 * @param {Object} [body] - Optional request body (serialised as JSON).
 * @returns {Promise<*>}
 */
async function request(method, url, body) {
    /** @type {RequestInit} */
    const options = {
        method,
        headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        },
    };

    if (body !== undefined) {
        options.body = JSON.stringify(body);
    }

    const response = await fetch(url, options);

    // 204 No Content — nothing to parse.
    if (response.status === 204) {
        return undefined;
    }

    // Attempt to parse JSON for all other responses.
    let json;
    const contentType = response.headers.get('Content-Type') || '';
    if (contentType.includes('application/json')) {
        json = await response.json();
    }

    if (!response.ok) {
        const message =
            (json && json.error) ? json.error : response.statusText;
        const err = new Error(message);
        err.status = response.status;
        if (json && typeof json.code === 'string') err.code = json.code;
        if (json && Array.isArray(json.issues)) err.issues = json.issues;
        throw err;
    }

    return json;
}

// ---------------------------------------------------------------------------
// Shared type definitions
// ---------------------------------------------------------------------------

/**
 * A project object as returned by the backend REST API.
 *
 * The Go backend serialises struct fields using their Go-style capitalised
 * names (`Id`, `Name`, `Description`, `Repositories`). Future serialiser
 * changes may emit lowercase equivalents (`id`, `name`, `description`,
 * `repositories`). View code **must** normalise both casings:
 *
 * ```js
 * const id   = project.Id   || project.id   || '';
 * const name = project.Name || project.name || id;
 * ```
 *
 * @typedef {Object} ProjectResponse
 * @property {string}   [Id]            - Project ID (Go-capitalised key).
 * @property {string}   [id]            - Project ID (lowercase key).
 * @property {string}   [Name]          - Human-readable project name (Go-capitalised key).
 * @property {string}   [name]          - Human-readable project name (lowercase key).
 * @property {string}   [Description]   - Optional project description (Go-capitalised key).
 * @property {string}   [description]   - Optional project description (lowercase key).
 * @property {Array}    [Repositories]  - Array of associated repository objects (Go-capitalised key).
 * @property {Array}    [repositories]  - Array of associated repository objects (lowercase key).
 */

/**
 * Response shape for the notes display configuration endpoints
 * (`GET /api/config/notes-display` and `PUT /api/config/notes-display`).
 *
 * Both fields are always present in the response. `PUT` responses reflect
 * the full current settings after applying any changes from the request body.
 *
 * @typedef {Object} NotesDisplayConfig
 * @property {number} notesCardHeight - Height of each note card in pixels. Range: [120, 800]. Default: 220.
 * @property {number} notesColumns    - Number of columns in the notes view grid. Range: [1, 6]. Default: 2.
 */

/**
 * Status/health shape returned by every `api.repositories.infoSync` method
 * except `importPreview()`. Mirrors `RepositoryInfoSyncStatus` in
 * `src/orchestration/repository-info-sync.ts`.
 *
 * @typedef {Object} InfoSyncStatus
 * @property {boolean} enabled - Whether info sync is enabled for this repository.
 * @property {Object|null} mainFolder - Managed main-folder inspection result, `null` only when sync is disabled.
 * @property {string} state - One of `'disabled' | 'main-folder-unavailable' | 'in-sync' | 'write-required' | 'incoming' | 'conflict' | 'invalid-file' | 'id-mismatch' | 'unsupported-schema'`.
 * @property {string[]} pendingChanges - Paths with uncommitted changes in the managed main folder.
 * @property {string} [lastSyncedAt] - ISO 8601 timestamp of the most recent sync write, absent until the first one.
 * @property {string} defaultCommitMessage - Server-suggested commit message for `commitPush()`.
 * @property {Object} health - Health report (see `HealthReport` in `src/orchestration/health.types.ts`).
 */

/**
 * `InfoSyncStatus` plus an optional partial-clone filter fallback flag.
 * Returned by `saveSettings()` (on enable), `refresh()` and
 * `recreateMainFolder()` — each of these performs its own clone/fetch of the
 * managed main folder and so can detect and surface the fallback, unlike
 * `status()`/`importPreview()`, which never clone or fetch. Mirrors
 * `RepositoryInfoSyncRemoteStatus` in `src/orchestration/repository-info-sync.ts`.
 *
 * @typedef {InfoSyncStatus & { filterFallback?: boolean }} InfoSyncRemoteStatus
 */

// ---------------------------------------------------------------------------
// API namespaces
// ---------------------------------------------------------------------------

/**
 * Repository endpoints.
 *
 * @namespace api.repositories
 */
const repositories = {
    /**
     * List all registered repositories.
     * @returns {Promise<Object[]>}
     */
    list() {
        return request('GET', '/api/repositories');
    },

    /**
     * Get a single repository by ID.
     * @param {string} id
     * @returns {Promise<Object>}
     */
    get(id) {
        return request('GET', `/api/repositories/${encodeURIComponent(id)}`);
    },

    /**
     * Register a new repository.
     * @param {{ url: string, name?: string, id?: string, description?: string }} data
     * @returns {Promise<Object>} The created repository (HTTP 201).
     */
    create(data) {
        return request('POST', '/api/repositories', data);
    },

    /**
     * Update a repository's metadata.
     * @param {string} id
     * @param {{ name?: string, url?: string, description?: string }} data - `url` and `description` are optional; when `url` is omitted, the repository's URL is left unchanged.
     * @returns {Promise<Object>}
     */
    update(id, data) {
        return request('PUT', `/api/repositories/${encodeURIComponent(id)}`, data);
    },

    /**
     * Delete a repository.
     * @param {string} id
     * @returns {Promise<void>}
     */
    delete(id) {
        return request('DELETE', `/api/repositories/${encodeURIComponent(id)}`);
    },

    /**
     * Record a manual refresh timestamp for a repository.
     * Writes the current server-side UTC timestamp to `LastRefreshedAt`.
     * @param {string} id
     * @returns {Promise<Object>} The updated repository.
     */
    touchRefreshTimestamp(id) {
        return request('POST', `/api/repositories/${encodeURIComponent(id)}/refresh-timestamp`);
    },

    /**
     * Fetch the list of credentials that can be associated with a repository.
     *
     * The server returns `{ credentials: GitCredentialEntry[], autoSelected?: string }`.
     * This method transforms that into the array shape `{ credentialId, label, host, auto }`
     * expected by the GUI's credential-selector components.
     *
     * `auto` is `true` only on the entry whose `id` matches `autoSelected` (i.e. exactly
     * one credential matches the repository's host). When multiple credentials match, no
     * entry has `auto: true`.
     *
     * @param {string} id - Repository ID.
     * @returns {Promise<Array<{ credentialId: string, label: string, host: string, auto: boolean }>>}
     */
    credentialOptions(id) {
        return request('GET', `/api/repositories/${encodeURIComponent(id)}/credential-options`)
            .then((response) => {
                const creds       = Array.isArray(response?.credentials) ? response.credentials : [];
                const autoSelected = response?.autoSelected;
                return creds.map((c) => ({
                    credentialId: c.id,
                    label:        c.label,
                    host:         c.host,
                    auto:         c.id === autoSelected,
                }));
            });
    },

    /**
     * Fetch the list of credentials that can be associated with an arbitrary
     * (not-yet-registered or in-edit) repository URL.
     *
     * Returns all credentials whose host matches the URL's hostname, plus an
     * `autoSelected` credential ID when exactly one matches. Used by the
     * create/edit repository modal to populate the credential selector before
     * a repository exists, or live as the URL field is edited.
     *
     * @param {string} url - The Git remote URL to match credentials against.
     * @returns {Promise<Array<{ credentialId: string, label: string, host: string, auto: boolean }>>}
     */
    credentialOptionsForUrl(url) {
        return request('GET', `/api/repositories/credential-options?url=${encodeURIComponent(url)}`)
            .then(({ credentials, autoSelected }) => credentials.map((c) => ({
                credentialId: c.id,
                label: c.label,
                host: c.host,
                auto: c.id === autoSelected,
            })));
    },

    /**
     * Associate (or disassociate) a credential with a repository.
     *
     * Pass an empty string for `credentialId` to clear the association; it is
     * normalized to `null` before being sent, which is what the server expects
     * to clear the association (an empty string is rejected as invalid).
     *
     * **Important:** `credentialId` must be a string. Passing `undefined` will
     * cause `JSON.stringify` to silently omit the key from the request body,
     * producing an empty `{}` payload instead of `{ credentialId: null }`. Always
     * pass `''` (empty string) when the intent is to clear the association.
     *
     * @param {string} id             - Repository ID.
     * @param {string} credentialId   - The credential ID to associate, or '' to clear.
     *                                  Must be a string — `undefined` is not supported.
     * @returns {Promise<Object>} The updated repository.
     */
    updateCredential(id, credentialId) {
        return request('PUT', `/api/repositories/${encodeURIComponent(id)}/credential`, {
            credentialId: credentialId === '' ? null : credentialId,
        });
    },

    /**
     * List the repository's local clones and the state of each `origin`.
     *
     * @param {string} id - Repository ID.
     * @returns {Promise<{ clones: Array<Object>, skippedStores: string[] }>}
     */
    remotes(id) {
        return request('GET', `/api/repositories/${encodeURIComponent(id)}/remotes`);
    },

    /**
     * Re-point clone `origin` remotes to the registered URL.
     *
     * With `target` only that clone is re-pointed (returns a single
     * clone result); without it every clone is (returns `{ clones, skippedStores, probe? }`).
     *
     * @param {string} id - Repository ID.
     * @param {{ target?: Object, verify?: boolean }} [options]
     * @returns {Promise<Object>}
     */
    repoint(id, { target, verify } = {}) {
        const body = {};
        if (target !== undefined) body.target = target;
        if (verify !== undefined) body.verify = verify;
        return request('POST', `/api/repositories/${encodeURIComponent(id)}/repoint`, body);
    },

    /**
     * Switch a repository's credential and URL, rewriting the registry and every clone.
     *
     * @param {string} id - Repository ID.
     * @param {{ credentialId: string, url: string }} data
     * @returns {Promise<{ repository: Object, clones: Array<Object>, skippedStores: string[] }>}
     */
    switchCredential(id, { credentialId, url }) {
        return request('POST', `/api/repositories/${encodeURIComponent(id)}/switch-credential`, {
            credentialId,
            url,
        });
    },

    /**
     * Probe a remote with `git ls-remote`. Pass `{ url, credentialId? }` or `{ repositoryId }`.
     * A failed probe resolves normally with `ok: false`.
     *
     * @param {{ url?: string, credentialId?: string, repositoryId?: string }} data
     * @returns {Promise<{ ok: boolean, category?: string, hint?: string, message: string }>}
     */
    connectionTest(data) {
        return request('POST', '/api/repositories/connection-test', data);
    },

    /**
     * Dry-run a credential switch for several repositories.
     *
     * @namespace api.repositories.credentialSwitch
     */
    credentialSwitch: {
        /**
         * @param {{ repositoryIds: string[], credentialId: string, pathRewrite?: { from: string, to: string } }} data
         * @returns {Promise<{ rows: Array<Object> }>}
         */
        preview(data) {
            return request('POST', '/api/repositories/credential-switch/preview', data);
        },
    },

    /**
     * Per-repository `.workspace/info.json` sync endpoints.
     *
     * @namespace api.repositories.infoSync
     */
    infoSync: {
        /**
         * Fetch the current info-sync status/health report for a repository.
         *
         * @param {string} id - Repository ID.
         * @returns {Promise<InfoSyncStatus>}
         */
        status(id) {
            return request('GET', `/api/repositories/${encodeURIComponent(id)}/info-sync`);
        },

        /**
         * Enable or disable info sync for a repository, optionally discarding
         * pending changes on disable.
         *
         * @param {string} id - Repository ID.
         * @param {{ enabled: boolean, discardPendingChanges?: boolean }} data
         * @returns {Promise<InfoSyncRemoteStatus>}
         */
        saveSettings(id, data) {
            return request('PUT', `/api/repositories/${encodeURIComponent(id)}/info-sync`, data);
        },

        /**
         * Re-evaluate the sync state against the managed main folder on disk.
         *
         * @param {string} id - Repository ID.
         * @returns {Promise<InfoSyncRemoteStatus>}
         */
        refresh(id) {
            return request('POST', `/api/repositories/${encodeURIComponent(id)}/info-sync/refresh`);
        },

        /**
         * Recreate the managed main-folder clone from scratch.
         *
         * @param {string} id - Repository ID.
         * @param {boolean} [discardPendingChanges] - Opt in to discarding pending changes.
         * @returns {Promise<InfoSyncRemoteStatus>}
         */
        recreateMainFolder(id, discardPendingChanges) {
            return request(
                'POST',
                `/api/repositories/${encodeURIComponent(id)}/info-sync/recreate-main-folder`,
                discardPendingChanges === undefined ? {} : { discardPendingChanges },
            );
        },

        /**
         * Fetch the per-field diff preview for an incoming (or conflicting) import.
         *
         * @param {string} id - Repository ID.
         * @returns {Promise<{ state: string, fields: Array<{ field: string, current: string, incoming: string }> }>}
         */
        importPreview(id) {
            return request('GET', `/api/repositories/${encodeURIComponent(id)}/info-sync/import`);
        },

        /**
         * Apply the selected fields and/or per-file actions from the incoming
         * file onto the repository's data.
         *
         * Accepts either a bare `fields` array (the pre-Milestone-2 call shape,
         * kept for existing callers) or a `{ fields, files }` selections object.
         * Only the keys actually supplied end up in the request body — passing
         * neither sends `{}`, which the server treats as "keep everything".
         *
         * @param {string} id - Repository ID.
         * @param {Array<'Name'|'Description'>|{ fields?: Array<'Name'|'Description'>, files?: Array<{ path: string, action: string }> }} selections
         *   Either a bare `fields` array, or a selections object: `fields` is an array of
         *   `'Name'` and/or `'Description'`; `files` is an array of `{ path, action }`
         *   selections for the incoming `files/` diff (Milestone 2). Each `action` must be
         *   one of `'add'`, `'discard'`, `'keep'`, `'delete'`, `'overwrite'`. Both are
         *   optional — omitting either key keeps everything for that half of the import.
         * @returns {Promise<InfoSyncStatus>}
         */
        applyImport(id, selections) {
            const { fields, files } = Array.isArray(selections) ? { fields: selections } : (selections || {});
            const body = {};
            if (fields !== undefined) body.fields = fields;
            if (files !== undefined) body.files = files;
            return request('POST', `/api/repositories/${encodeURIComponent(id)}/info-sync/import`, body);
        },

        /**
         * Commit and push the managed main folder's pending changes.
         *
         * @param {string} id - Repository ID.
         * @param {string} [message] - Optional commit message; server supplies a default when omitted.
         * @returns {Promise<{ committed: boolean, pushed: boolean, commitSha?: string, filterFallback?: boolean }>}
         */
        commitPush(id, message) {
            return request(
                'POST',
                `/api/repositories/${encodeURIComponent(id)}/info-sync/commit-push`,
                message === undefined ? {} : { message },
            );
        },
    },

    /**
     * Repository-level custom-file endpoints (Milestone 2) — the
     * repository-scoped counterpart of `api.projects.customFiles`. Every
     * mutation requires info sync to be enabled for the repository (the
     * server responds `409` otherwise); request bodies are camelCase,
     * responses use the stored PascalCase `RepositoryFile` shape.
     *
     * @namespace api.repositories.files
     */
    files: {
        /**
         * @param {string} id - Repository ID.
         * @returns {Promise<Object[]>}
         */
        list(id) {
            return request('GET', `/api/repositories/${encodeURIComponent(id)}/files`);
        },

        /**
         * @param {string} id - Repository ID.
         * @param {{ directory?: string, fileName: string, label: string, description?: string, content: string, listInAgents?: boolean, executable?: boolean }} data
         * @returns {Promise<Object>} The created repository file (HTTP 201).
         */
        create(id, data) {
            return request('POST', `/api/repositories/${encodeURIComponent(id)}/files`, data);
        },

        /**
         * @param {string} id - Repository ID.
         * @param {string} fileId
         * @param {{ directory?: string, fileName: string, label: string, description?: string, content: string, listInAgents?: boolean, executable?: boolean }} data
         * @returns {Promise<Object>} The updated repository file.
         */
        update(id, fileId, data) {
            return request(
                'PUT',
                `/api/repositories/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`,
                data,
            );
        },

        /**
         * @param {string} id - Repository ID.
         * @param {string} fileId
         * @returns {Promise<void>}
         */
        remove(id, fileId) {
            return request(
                'DELETE',
                `/api/repositories/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`,
            );
        },
    },
};

/**
 * Project endpoints.
 *
 * @namespace api.projects
 */
const projects = {
    /**
     * List all projects.
     * @returns {Promise<ProjectResponse[]>}
     */
    list() {
        return request('GET', '/api/projects');
    },

    /**
     * Get a single project by ID.
     * @param {string} id
     * @returns {Promise<ProjectResponse>}
     */
    get(id) {
        return request('GET', `/api/projects/${encodeURIComponent(id)}`);
    },

    /**
     * Create a new project.
     * @param {{ name: string, repositoryIds?: string[], description?: string, id?: string }} data
     * @returns {Promise<ProjectResponse>} The created project (HTTP 201).
     */
    create(data) {
        return request('POST', '/api/projects', data);
    },

    /**
     * Update a project's metadata.
     * @param {string} id
     * @param {{ name?: string, description?: string }} data
     * @returns {Promise<ProjectResponse>}
     */
    update(id, data) {
        return request('PUT', `/api/projects/${encodeURIComponent(id)}`, data);
    },

    /**
     * Rename a project (changes its ID).
     * @param {string} id    - Current project ID.
     * @param {string} newId - Desired new project ID.
     * @returns {Promise<ProjectResponse>}
     */
    rename(id, newId) {
        return request('PUT', `/api/projects/${encodeURIComponent(id)}/rename`, { newId });
    },

    /**
     * Delete a project.
     * @param {string} id
     * @returns {Promise<void>}
     */
    delete(id) {
        return request('DELETE', `/api/projects/${encodeURIComponent(id)}`);
    },

    /**
     * Move a project to another store (no artefact regeneration).
     * @param {string} id
     * @param {string} storeId
     * @returns {Promise<ProjectResponse>} The project data plus `StoreId`.
     */
    moveToStore(id, storeId) {
        return request('PUT', `/api/projects/${encodeURIComponent(id)}/store`, { storeId });
    },

    /**
     * Add a repository to a project.
     * @param {string} projectId
     * @param {string} repoId
     * @returns {Promise<ProjectResponse>} The updated project.
     */
    addRepository(projectId, repoId) {
        return request(
            'POST',
            `/api/projects/${encodeURIComponent(projectId)}/repositories`,
            { repositoryId: repoId },
        );
    },

    /**
     * Remove a repository from a project.
     * @param {string} projectId
     * @param {string} repoId
     * @returns {Promise<void>}
     */
    removeRepository(projectId, repoId) {
        return request(
            'DELETE',
            `/api/projects/${encodeURIComponent(projectId)}/repositories/${encodeURIComponent(repoId)}`,
        );
    },

    /**
     * Set or clear the "Role / relations" text of a repository in a project.
     * Empty text clears the role.
     * @param {string} projectId
     * @param {string} repoId
     * @param {string} role
     * @returns {Promise<{ role: string }>} The stored (normalised) role.
     */
    setRepositoryRole(projectId, repoId, role) {
        return request(
            'PUT',
            `/api/projects/${encodeURIComponent(projectId)}/repositories/${encodeURIComponent(repoId)}/role`,
            { role },
        );
    },

    /**
     * Custom-file endpoints — files copied into every workspace of a project.
     * Request bodies are camelCase; responses use the stored PascalCase shape.
     * @namespace api.projects.customFiles
     */
    customFiles: {
        /**
         * @param {string} projectId
         * @returns {Promise<Object[]>}
         */
        list(projectId) {
            return request('GET', `/api/projects/${encodeURIComponent(projectId)}/custom-files`);
        },

        /**
         * @param {string} projectId
         * @param {{ directory?: string, fileName: string, label: string, description?: string, content: string, listInAgents?: boolean }} data
         * @returns {Promise<Object>} The created custom file.
         */
        create(projectId, data) {
            return request('POST', `/api/projects/${encodeURIComponent(projectId)}/custom-files`, data);
        },

        /**
         * @param {string} projectId
         * @param {string} fileId
         * @param {{ directory?: string, fileName: string, label: string, description?: string, content: string, listInAgents?: boolean }} data
         * @returns {Promise<Object>} The updated custom file.
         */
        update(projectId, fileId, data) {
            return request(
                'PUT',
                `/api/projects/${encodeURIComponent(projectId)}/custom-files/${encodeURIComponent(fileId)}`,
                data,
            );
        },

        /**
         * @param {string} projectId
         * @param {string} fileId
         * @returns {Promise<void>}
         */
        remove(projectId, fileId) {
            return request(
                'DELETE',
                `/api/projects/${encodeURIComponent(projectId)}/custom-files/${encodeURIComponent(fileId)}`,
            );
        },

        /**
         * Copy or move a file to another project (a copy may target the same
         * project with a different path). The server re-syncs the workspaces.
         * @param {string} projectId - Source project.
         * @param {string} fileId
         * @param {{ mode: 'copy'|'move', targetProjectId: string, directory?: string, fileName?: string }} data
         * @returns {Promise<Object>} The created custom file in the target.
         */
        transfer(projectId, fileId, data) {
            return request(
                'POST',
                `/api/projects/${encodeURIComponent(projectId)}/custom-files/${encodeURIComponent(fileId)}/transfer`,
                data,
            );
        },

        /**
         * Render unsaved content for one workspace of the project; writes nothing.
         * @param {string} projectId
         * @param {{ workspaceId: string, fileName: string, content: string, directory?: string, lineEnding?: 'lf'|'crlf' }} data
         * @returns {Promise<{ ok: true, content: string, executable: boolean, lineEnding: ('lf'|'crlf'|null) } | { ok: false, issues: Object[] }>}
         */
        previewCustomFile(projectId, data) {
            return request('POST', `/api/projects/${encodeURIComponent(projectId)}/custom-files/preview`, data);
        },

        /**
         * Copy a template into this project as an independent custom file.
         * @param {string} projectId
         * @param {{ templateStoreId: string, templateId: string, directory?: string, fileName?: string, acknowledgeRisk?: boolean }} data
         * @returns {Promise<Object>} The created custom file plus `notices: { executable, autoExecuting, crossStore }`.
         */
        fromTemplate(projectId, data) {
            return request('POST', `/api/projects/${encodeURIComponent(projectId)}/custom-files/from-template`, data);
        },
    },

    /**
     * Project-wide agent directives — owner-defined rules rendered into the
     * generated AGENTS.md of every workspace of the project. Request bodies
     * are `{ text }`; responses use the stored PascalCase shape
     * (`{ Id, Text }`). The server re-renders the generated files after
     * every mutation.
     * @namespace api.projects.directives
     */
    directives: {
        /**
         * @param {string} projectId
         * @returns {Promise<Array<{ Id: string, Text: string }>>}
         */
        list(projectId) {
            return request('GET', `/api/projects/${encodeURIComponent(projectId)}/directives`);
        },

        /**
         * @param {string} projectId
         * @param {string} text - Directive text (single paragraph).
         * @returns {Promise<{ Id: string, Text: string }>} The created directive (HTTP 201).
         */
        create(projectId, text) {
            return request('POST', `/api/projects/${encodeURIComponent(projectId)}/directives`, { text });
        },

        /**
         * @param {string} projectId
         * @param {string} directiveId
         * @param {string} text - The replacement text.
         * @returns {Promise<{ Id: string, Text: string }>} The updated directive.
         */
        update(projectId, directiveId, text) {
            return request(
                'PUT',
                `/api/projects/${encodeURIComponent(projectId)}/directives/${encodeURIComponent(directiveId)}`,
                { text },
            );
        },

        /**
         * @param {string} projectId
         * @param {string} directiveId
         * @returns {Promise<void>}
         */
        remove(projectId, directiveId) {
            return request(
                'DELETE',
                `/api/projects/${encodeURIComponent(projectId)}/directives/${encodeURIComponent(directiveId)}`,
            );
        },
    },
};

/**
 * Workspace endpoints.
 *
 * External-application launchers are grouped under the {@link api.workspaces.launch}
 * sub-namespace rather than as flat methods on this namespace. Add any new
 * launcher methods (e.g. "Open in Terminal") to `api.workspaces.launch` to
 * keep the top-level namespace from growing unwieldy. This mirrors the
 * `api.config.credentials` / `api.config.polling` sub-namespace pattern.
 *
 * @namespace api.workspaces
 */
const workspaces = {
    /**
     * List all workspaces for a project.
     * @param {string} projectId
     * @returns {Promise<Object[]>}
     */
    list(projectId) {
        return request('GET', `/api/projects/${encodeURIComponent(projectId)}/workspaces`);
    },

    /**
     * Get a single workspace.
     * @param {string} projectId
     * @param {string} wid - Workspace ID.
     * @returns {Promise<Object>}
     */
    get(projectId, wid) {
        return request(
            'GET',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}`,
        );
    },

    /**
     * Create a new workspace inside a project.
     * @param {string} projectId
     * @param {{ workspaceId: string, description?: string }} data
     * @returns {Promise<Object>} The created workspace (HTTP 201).
     */
    create(projectId, data) {
        return request(
            'POST',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces`,
            data,
        );
    },

    /**
     * Update a workspace's metadata.
     * @param {string} projectId
     * @param {string} wid
     * @param {{ description: string }} data
     * @returns {Promise<Object>}
     */
    update(projectId, wid, data) {
        return request(
            'PUT',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}`,
            data,
        );
    },

    /**
     * Rename a workspace (changes its ID).
     * @param {string} projectId
     * @param {string} wid    - Current workspace ID.
     * @param {string} newId  - Desired new workspace ID.
     * @returns {Promise<Object>}
     */
    rename(projectId, wid, newId) {
        return request(
            'PUT',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/rename`,
            { newId },
        );
    },

    /**
     * Delete a workspace.
     * @param {string} projectId
     * @param {string} wid
     * @returns {Promise<void>}
     */
    delete(projectId, wid) {
        return request(
            'DELETE',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}`,
        );
    },

    /**
     * Set up a workspace on disk (create folder, clone repos, generate .code-workspace file).
     * @param {string} projectId
     * @param {string} wid
     * @returns {Promise<Object>}
     */
    setup(projectId, wid) {
        return request(
            'POST',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/setup`,
        );
    },

    /**
     * Fetch the health report for an initialized workspace.
     *
     * Returns a {@link WorkspaceHealthReport} describing any structural issues
     * (missing .code-workspace file, uncloned repositories, etc.).
     *
     * @param {string} projectId
     * @param {string} wid
     * @returns {Promise<{ healthy: boolean, issues: Array<{ type: string, severity: string, message: string, fixAction: string, repositoryId?: string }> }>}
     */
    health(projectId, wid) {
        return request(
            'GET',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/health`,
        );
    },

    /**
     * Regenerate the VS Code .code-workspace file from the current project
     * repository list without performing any git cloning.
     *
     * @param {string} projectId
     * @param {string} wid
     * @returns {Promise<{ success: boolean }>}
     */
    regenerateFile(projectId, wid) {
        return request(
            'POST',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/regenerate-workspace-file`,
        );
    },

    /**
     * External-application launch methods.
     *
     * @namespace api.workspaces.launch
     */
    launch: {
        /**
         * Launch VS Code for the given workspace.
         *
         * Sends a POST to the backend launch endpoint which opens VS Code
         * with the workspace's `.code-workspace` file. No request body is sent.
         *
         * @memberof api.workspaces.launch
         * @param {string} projectId
         * @param {string} wid - Workspace ID.
         * @returns {Promise<{ success: boolean }>}
         */
        vscode(projectId, wid) {
            return request(
                'POST',
                `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/launch/vscode`,
            );
        },

        /**
         * Launch GitHub Desktop for a specific repository within the workspace.
         *
         * Sends a POST to the backend launch endpoint which opens GitHub Desktop
         * pointed at the repository's local clone directory. No request body is sent.
         *
         * @memberof api.workspaces.launch
         * @param {string} projectId
         * @param {string} wid    - Workspace ID.
         * @param {string} repoId - Repository ID.
         * @returns {Promise<{ success: boolean }>}
         */
        githubDesktop(projectId, wid, repoId) {
            return request(
                'POST',
                `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/launch/github-desktop/${encodeURIComponent(repoId)}`,
            );
        },

        /**
         * Launch a native terminal window for the given workspace.
         *
         * Sends a POST to the backend launch endpoint which opens a terminal
         * window at the workspace's root folder. No request body is sent.
         *
         * @memberof api.workspaces.launch
         * @param {string} projectId
         * @param {string} wid - Workspace ID.
         * @returns {Promise<{ success: boolean }>}
         */
        terminal(projectId, wid) {
            return request(
                'POST',
                `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/launch/terminal`,
            );
        },
    },

    /**
     * Workspace-scoped agent directives — rendered into the generated
     * AGENTS.md of that one workspace only. Same request/response shapes as
     * {@link api.projects.directives}.
     * @namespace api.workspaces.directives
     */
    directives: {
        /**
         * @param {string} projectId
         * @param {string} wid - Workspace ID.
         * @returns {Promise<Array<{ Id: string, Text: string }>>}
         */
        list(projectId, wid) {
            return request('GET', workspaceDirectivesUrl(projectId, wid));
        },

        /**
         * @param {string} projectId
         * @param {string} wid
         * @param {string} text
         * @returns {Promise<{ Id: string, Text: string }>} The created directive (HTTP 201).
         */
        create(projectId, wid, text) {
            return request('POST', workspaceDirectivesUrl(projectId, wid), { text });
        },

        /**
         * @param {string} projectId
         * @param {string} wid
         * @param {string} directiveId
         * @param {string} text
         * @returns {Promise<{ Id: string, Text: string }>} The updated directive.
         */
        update(projectId, wid, directiveId, text) {
            return request(
                'PUT',
                `${workspaceDirectivesUrl(projectId, wid)}/${encodeURIComponent(directiveId)}`,
                { text },
            );
        },

        /**
         * @param {string} projectId
         * @param {string} wid
         * @param {string} directiveId
         * @returns {Promise<void>}
         */
        remove(projectId, wid, directiveId) {
            return request(
                'DELETE',
                `${workspaceDirectivesUrl(projectId, wid)}/${encodeURIComponent(directiveId)}`,
            );
        },
    },

    /**
     * Workspace-scoped custom files — written into that one workspace's
     * folder only. Same request/response shapes as
     * {@link api.projects.customFiles}.
     * @namespace api.workspaces.customFiles
     */
    customFiles: {
        /**
         * @param {string} projectId
         * @param {string} wid - Workspace ID.
         * @returns {Promise<Object[]>}
         */
        list(projectId, wid) {
            return request('GET', workspaceCustomFilesUrl(projectId, wid));
        },

        /**
         * @param {string} projectId
         * @param {string} wid
         * @param {{ directory?: string, fileName: string, label: string, description?: string, content: string, listInAgents?: boolean }} data
         * @returns {Promise<Object>} The created custom file (HTTP 201).
         */
        create(projectId, wid, data) {
            return request('POST', workspaceCustomFilesUrl(projectId, wid), data);
        },

        /**
         * @param {string} projectId
         * @param {string} wid
         * @param {string} fileId
         * @param {{ directory?: string, fileName: string, label: string, description?: string, content: string, listInAgents?: boolean }} data
         * @returns {Promise<Object>} The updated custom file.
         */
        update(projectId, wid, fileId, data) {
            return request('PUT', `${workspaceCustomFilesUrl(projectId, wid)}/${encodeURIComponent(fileId)}`, data);
        },

        /**
         * @param {string} projectId
         * @param {string} wid
         * @param {string} fileId
         * @returns {Promise<void>}
         */
        remove(projectId, wid, fileId) {
            return request('DELETE', `${workspaceCustomFilesUrl(projectId, wid)}/${encodeURIComponent(fileId)}`);
        },

        /**
         * Copy or move a file to another workspace of the same project (a copy
         * may target the same workspace with a different path).
         * @param {string} projectId
         * @param {string} wid - Source workspace.
         * @param {string} fileId
         * @param {{ mode: 'copy'|'move', targetWorkspaceId: string, directory?: string, fileName?: string }} data
         * @returns {Promise<Object>} The created custom file in the target.
         */
        transfer(projectId, wid, fileId, data) {
            return request('POST', `${workspaceCustomFilesUrl(projectId, wid)}/${encodeURIComponent(fileId)}/transfer`, data);
        },

        /**
         * Render unsaved content for this workspace; writes nothing.
         * @param {string} projectId
         * @param {string} wid
         * @param {{ fileName: string, content: string, directory?: string, lineEnding?: 'lf'|'crlf' }} data
         * @returns {Promise<{ ok: true, content: string, executable: boolean, lineEnding: ('lf'|'crlf'|null) } | { ok: false, issues: Object[] }>}
         */
        previewWorkspaceCustomFile(projectId, wid, data) {
            return request('POST', `${workspaceCustomFilesUrl(projectId, wid)}/preview`, data);
        },

        /**
         * Copy a template into this workspace as an independent custom file.
         * @param {string} projectId
         * @param {string} wid
         * @param {{ templateStoreId: string, templateId: string, directory?: string, fileName?: string, acknowledgeRisk?: boolean }} data
         * @returns {Promise<Object>} The created custom file plus `notices: { executable, autoExecuting, crossStore }`.
         */
        fromTemplate(projectId, wid, data) {
            return request('POST', `${workspaceCustomFilesUrl(projectId, wid)}/from-template`, data);
        },
    },
};

/**
 * Base URL of a workspace's custom-file collection.
 * @param {string} projectId
 * @param {string} wid
 * @returns {string}
 */
function workspaceCustomFilesUrl(projectId, wid) {
    return `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/custom-files`;
}

/**
 * Base URL of a workspace's directive collection.
 * @param {string} projectId
 * @param {string} wid
 * @returns {string}
 */
function workspaceDirectivesUrl(projectId, wid) {
    return `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/directives`;
}

/**
 * Branch endpoints.
 *
 * @namespace api.branches
 */
const branches = {
    /**
     * List branches for all repositories in a workspace.
     *
     * @param {string} projectId
     * @param {string} wid
     * @returns {Promise<{
     *   branches: Record<string, Array<{name: string, isCurrent: boolean, isRemote: boolean, upstream?: string}>>,
     *   suggestions: string[]
     * }>}
     */
    list(projectId, wid) {
        return request(
            'GET',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/branches`,
        );
    },

    /**
     * Switch branches across repositories in a workspace.
     *
     * @param {string} projectId
     * @param {string} wid
     * @param {Record<string, string>} assignments - Map of repoId → branchName.
     * @returns {Promise<{results: Record<string, {success: boolean, conflict: boolean, error?: string}>}>}
     */
    switch(projectId, wid, assignments) {
        return request(
            'POST',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/branches/switch`,
            { assignments },
        );
    },
};

/**
 * Status endpoints.
 *
 * @namespace api.status
 */
const status = {
    /**
     * Get the current git status for all repositories in a workspace.
     *
     * @param {string} projectId
     * @param {string} wid
     * @returns {Promise<Record<string, {
     *   currentBranch: string|null,
     *   localCommits: number,
     *   unfetchedCommits: number,
     *   modifiedFiles: number,
     *   lastActivity: string|null,
     *   hasConflicts: boolean
     * }|null>>} Keyed by repository ID.
     */
    get(projectId, wid) {
        return request(
            'GET',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/status`,
        );
    },

    /**
     * Force-refresh git status for all repositories in a workspace.
     * Returns the same shape as {@link api.status.get} but with freshly polled data.
     *
     * @param {string} projectId
     * @param {string} wid
     * @returns {Promise<Record<string, Object|null>>}
     */
    refresh(projectId, wid) {
        return request(
            'POST',
            `/api/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/status/refresh`,
        );
    },
};

/**
 * Error Log endpoints.
 *
 * @namespace api.errorLog
 */
const errorLog = {
    /**
     * List error log entries, with optional filters.
     *
     * @param {{ severity?: string, source?: string, limit?: number, offset?: number }} [params]
     * @returns {Promise<Object>} Paginated result containing `entries` and `total`.
     */
    list(params) {
        let url = '/api/error-log';
        if (params && Object.keys(params).length > 0) {
            const qs = new URLSearchParams();
            if (params.severity !== undefined) qs.set('severity', params.severity);
            if (params.source   !== undefined) qs.set('source',   params.source);
            if (params.limit    !== undefined) qs.set('limit',    String(params.limit));
            if (params.offset   !== undefined) qs.set('offset',   String(params.offset));
            const qsString = qs.toString();
            if (qsString) url += '?' + qsString;
        }
        return request('GET', url);
    },

    /**
     * Get a single error log entry by ID.
     *
     * @param {number} id
     * @returns {Promise<Object>}
     */
    get(id) {
        return request('GET', `/api/error-log/${encodeURIComponent(id)}`);
    },

    /**
     * Clear all error log entries.
     *
     * @returns {Promise<void>} Resolves with `undefined` on HTTP 204.
     */
    clear() {
        return request('DELETE', '/api/error-log');
    },

    /**
     * Return the distinct Source values present in the error log, sorted
     * alphabetically. Useful for populating filter dropdowns dynamically.
     *
     * @returns {Promise<{ sources: string[] }>}
     */
    sources() {
        return request('GET', '/api/error-log/sources');
    },

    /**
     * Return only the total count of error log entries (no entry payload).
     * Useful for badge/counter display.
     *
     * @returns {Promise<Object>} Object containing at least a `total` field.
     */
    count() {
        return request('GET', '/api/error-log?limit=0');
    },
};

/**
 * @typedef {Object} GitCredential
 * @property {string} id
 * @property {'token'|'ssh'} [kind] - Missing on legacy entries; treat as `token`.
 * @property {string} label
 * @property {string} host
 * @property {string} [token]       - Masked token (token kind only).
 * @property {string} [maskedToken] - Legacy alias for the masked token.
 * @property {string} [sshUser]     - ssh kind only.
 * @property {number} [sshPort]     - ssh kind only.
 */

/**
 * Config / credentials endpoints.
 *
 * @namespace api.config
 */
const config = {
    credentials: {
        /**
         * List all configured git credentials (tokens masked; ssh credentials carry no secret).
         *
         * @returns {Promise<Array<GitCredential>>}
         */
        list() {
            return request('GET', '/api/config/credentials');
        },

        /**
         * Add a new credential (no `id` in the request body).
         *
         * @param {{ kind: 'token', label: string, host: string, token: string }
         *   | { kind: 'ssh', label: string, host: string, sshUser?: string, sshPort?: number }} data
         *   `kind` selects the credential type; send only that kind's fields.
         * @returns {Promise<Array<GitCredential>>} Updated credentials list.
         */
        add(data) {
            return request('PUT', '/api/config/credentials', data);
        },

        /**
         * Update an existing credential by ID.
         *
         * @param {string} id   - The credential ID to update.
         * @param {{ kind?: 'token'|'ssh', label: string, host?: string, token?: string,
         *   sshUser?: string|null, sshPort?: number|null }} data - Fields to update.
         *   `kind` must match the existing credential (a kind change is rejected).
         *   Omit `host` to keep the existing host unchanged.
         *   Omit `token` to keep the existing token unchanged.
         *   For ssh, `null` clears `sshUser` / `sshPort`; omitting keeps the value.
         * @returns {Promise<Array<GitCredential>>} Updated credentials list.
         */
        update(id, data) {
            return request('PUT', '/api/config/credentials', { id, ...data });
        },

        /**
         * Remove a credential by ID.
         *
         * @param {string} id - The credential ID to remove.
         * @returns {Promise<void>}
         */
        remove(id) {
            return request('DELETE', `/api/config/credentials/${encodeURIComponent(id)}`);
        },
    },

    polling: {
        /**
         * Get the current polling configuration.
         *
         * @returns {Promise<{ gitPollingIntervalSeconds: number }>}
         */
        get() {
            return request('GET', '/api/config/polling');
        },

        /**
         * Update the git polling interval.
         *
         * @param {number} seconds - New interval in seconds (minimum 10).
         * @returns {Promise<{ gitPollingIntervalSeconds: number }>}
         */
        set(seconds) {
            return request('PUT', '/api/config/polling', { seconds });
        },
    },

    webserverUrl: {
        /**
         * Get the current webserver URL.
         *
         * @returns {Promise<{ webserverUrl: string|null }>}
         */
        get() {
            return request('GET', '/api/config/webserver-url');
        },

        /**
         * Update the webserver URL.
         *
         * @param {string} url - The new webserver base URL. Pass an empty string to clear.
         * @returns {Promise<{ webserverUrl: string|null }>}
         */
        set(url) {
            return request('PUT', '/api/config/webserver-url', { url });
        },
    },

    notesDisplay: {
        /**
         * Get the current notes display settings.
         *
         * @returns {Promise<NotesDisplayConfig>} The stored notes display configuration.
         */
        get() {
            return request('GET', '/api/config/notes-display');
        },

        /**
         * Update the notes display settings.
         *
         * All fields are optional — omitting a field leaves its current value
         * unchanged. An empty body `{}` is valid and returns the current settings
         * with no modifications.
         *
         * @param {{ notesCardHeight?: number, notesColumns?: number }} data - Display settings to persist.
         * @returns {Promise<NotesDisplayConfig>} The full updated notes display configuration.
         */
        set(data) {
            return request('PUT', '/api/config/notes-display', data);
        },
    },
};

// ---------------------------------------------------------------------------
// Notes type definition
// ---------------------------------------------------------------------------

/**
 * A workspace entry within a {@link NotesResponse} project group.
 *
 * The Go backend serialises struct fields using their Go-style capitalised
 * names (`WorkspaceId`, `Notes`). Future serialiser changes may emit
 * lowercase equivalents (`workspaceId`, `notes`). View code **must**
 * normalise both casings:
 *
 * ```js
 * const wid   = ws.WorkspaceId || ws.workspaceId || '';
 * const notes = ws.Notes       ?? ws.notes       ?? '';
 * ```
 *
 * @typedef {Object} NotesWorkspace
 * @property {string} [WorkspaceId] - Workspace ID (Go-capitalised key).
 * @property {string} [workspaceId] - Workspace ID (lowercase key).
 * @property {string} [Notes]       - Free-text notes; empty string when none (Go-capitalised key).
 * @property {string} [notes]       - Free-text notes; empty string when none (lowercase key).
 */

/**
 * A project entry within a {@link NotesResponse}.
 *
 * The Go backend serialises struct fields using their Go-style capitalised
 * names (`ProjectId`, `ProjectName`, `Workspaces`). Future serialiser changes
 * may emit lowercase equivalents. View code **must** normalise both casings:
 *
 * ```js
 * const id   = p.ProjectId   || p.projectId   || '';
 * const name = p.ProjectName || p.projectName || id;
 * ```
 *
 * @typedef {Object} NotesProject
 * @property {string}           [ProjectId]   - Project ID (Go-capitalised key).
 * @property {string}           [projectId]   - Project ID (lowercase key).
 * @property {string}           [ProjectName] - Human-readable project name (Go-capitalised key).
 * @property {string}           [projectName] - Human-readable project name (lowercase key).
 * @property {NotesWorkspace[]} [Workspaces]  - Per-workspace note entries (Go-capitalised key).
 * @property {NotesWorkspace[]} [workspaces]  - Per-workspace note entries (lowercase key).
 */

/**
 * Response shape returned by `GET /api/notes`.
 *
 * The top-level `Projects` key reflects current Go serialisation. Future
 * serialiser changes may also emit a lowercase `projects` key. View code
 * should prefer `normaliseNotesResponse()` from `utils/normalise.js` rather
 * than accessing these keys directly.
 *
 * @typedef {Object} NotesResponse
 * @property {NotesProject[]} [Projects]  - Array of project groups (Go-capitalised key).
 * @property {NotesProject[]} [projects]  - Array of project groups (lowercase key).
 */

/**
 * Variable help endpoints.
 *
 * @namespace api.variables
 */
const variables = {
    /**
     * List the built-in variables and variable commands (for the editor's help).
     * Variable names come without the `$`.
     * @returns {Promise<{ variables: Array<{ name: string, description: string, safety: string }>, commands: Array<{ name: string, usage: string }> }>}
     */
    builtins() {
        return request('GET', '/api/variables/builtins');
    },
};

/**
 * Notes endpoints.
 *
 * @namespace api.notes
 */
const notes = {
    /**
     * List all notes across all projects and workspaces.
     *
     * Returns a {@link NotesResponse}. All keys in the response are
     * Go-capitalised (`Projects`, `ProjectId`, `ProjectName`, `WorkspaceId`,
     * `Notes`). Use `normaliseNotesResponse()` from `utils/normalise.js` to
     * convert the response to camelCase before passing it to view code.
     *
     * @returns {Promise<NotesResponse>}
     */
    list() {
        return request('GET', '/api/notes');
    },
};

// ---------------------------------------------------------------------------
// Public export
// ---------------------------------------------------------------------------

/**
 * File template endpoints (`/api/templates`, `/api/stores/:storeId/templates`).
 * A template is a reusable file definition kept in a store. Request bodies
 * are camelCase; responses carry templates as stored (PascalCase), with
 * `StoreId`, `StoreName`, `Executable` and `AutoExecuting` added on lists.
 * @namespace api.templates
 */
const templates = {
    /**
     * Merged list over all available stores, without `Content`. Unavailable
     * stores are skipped and named in `unavailableStores`.
     * @returns {Promise<{ templates: Object[], unavailableStores: Array<{ id: string, name: string }> }>}
     */
    list() {
        return request('GET', '/api/templates');
    },

    /**
     * Templates of one store (no `Content`).
     * @param {string} storeId
     * @returns {Promise<Object>}
     */
    listForStore(storeId) {
        return request('GET', templatesUrl(storeId));
    },

    /**
     * Read one template including `Content`.
     * @param {string} storeId
     * @param {string} templateId
     * @returns {Promise<Object>}
     */
    get(storeId, templateId) {
        return request('GET', `${templatesUrl(storeId)}/${encodeURIComponent(templateId)}`);
    },

    /**
     * Create a template in a store.
     * @param {string} storeId
     * @param {{ fileName: string, label: string, content: string, directory?: string, description?: string, listInAgents?: boolean }} data
     * @returns {Promise<Object>}
     */
    create(storeId, data) {
        return request('POST', templatesUrl(storeId), data);
    },

    /**
     * Replace the editable fields of a template (ID and store are kept).
     * @param {string} storeId
     * @param {string} templateId
     * @param {Object} data - Same body as {@link api.templates.create}.
     * @returns {Promise<Object>}
     */
    update(storeId, templateId, data) {
        return request('PUT', `${templatesUrl(storeId)}/${encodeURIComponent(templateId)}`, data);
    },

    /**
     * Delete a template (a top-level entity, so `delete`, not `remove`).
     * @param {string} storeId
     * @param {string} templateId
     * @returns {Promise<Object>} The removed template.
     */
    delete(storeId, templateId) {
        return request('DELETE', `${templatesUrl(storeId)}/${encodeURIComponent(templateId)}`);
    },

    /**
     * Save a custom file as a new template (fresh ID, no back-reference).
     * @param {string} storeId
     * @param {{ projectId: string, workspaceId?: string, fileId: string }} data
     * @returns {Promise<Object>}
     */
    fromCustomFile(storeId, data) {
        return request('POST', `${templatesUrl(storeId)}/from-custom-file`, data);
    },

    /**
     * Read-only preview of copying a template into a project. Advisory only:
     * the from-template calls re-resolve on submit and stay the risk gate.
     * @param {string} storeId
     * @param {string} templateId
     * @param {{ projectId: string, directory?: string, fileName?: string }} data
     * @returns {Promise<{ directory: string, fileName: string, notices: Object, riskAcknowledgementRequired: boolean }>}
     */
    resolve(storeId, templateId, data) {
        return request('POST', `${templatesUrl(storeId)}/${encodeURIComponent(templateId)}/resolve`, data);
    },
};

/**
 * Base URL of a store's template collection.
 * @param {string} storeId
 * @returns {string}
 */
function templatesUrl(storeId) {
    return `/api/stores/${encodeURIComponent(storeId)}/templates`;
}

// ---------------------------------------------------------------------------
// Public export
// ---------------------------------------------------------------------------

/**
 * Project store endpoints (`/api/stores`): lifecycle, review, repository
 * aliases, materialize and regeneration. Responses are passed through as
 * returned by the server.
 * @namespace api.stores
 */
const stores = {
    /** @returns {Promise<Object[]>} All stores, built-in default first. */
    list() {
        return request('GET', '/api/stores');
    },

    /**
     * Preview a folder as a store without registering it.
     * @param {string} path
     * @returns {Promise<Object>}
     */
    preview(path) {
        return request('POST', '/api/stores/preview', { path });
    },

    /**
     * Create and register a new folder store.
     * @param {{ path: string, id: string, name: string, description?: string }} data
     * @returns {Promise<Object>}
     */
    create(data) {
        return request('POST', '/api/stores/create', data);
    },

    /**
     * Connect an existing folder store (trust-gated by the server).
     * @param {string} path
     * @param {boolean} trustAcknowledged
     * @returns {Promise<Object>}
     */
    connect(path, trustAcknowledged) {
        return request('POST', '/api/stores/connect', { path, trustAcknowledged });
    },

    /**
     * Edit a store. The body is forwarded unchanged, so an optional
     * `trustAcknowledged` (needed by the server when re-pointing with `path`)
     * reaches it as given.
     * @param {string} id
     * @param {{ name?: string, description?: string, path?: string, trustAcknowledged?: boolean }} data
     * @returns {Promise<Object>}
     */
    update(id, data) {
        return request('PUT', `/api/stores/${encodeURIComponent(id)}`, data);
    },

    /**
     * Disconnect a store (registration only; the folder is left untouched).
     * @param {string} id
     * @returns {Promise<Object>}
     */
    disconnect(id) {
        return request('DELETE', `/api/stores/${encodeURIComponent(id)}`);
    },

    /**
     * Re-read a store from disk and report changes.
     * @param {string} id
     * @returns {Promise<Object>}
     */
    refresh(id) {
        return request('POST', `/api/stores/${encodeURIComponent(id)}/refresh`);
    },

    /**
     * Acknowledge the store's current content as reviewed.
     * @param {string} id
     * @returns {Promise<Object>}
     */
    acknowledge(id) {
        return request('POST', `/api/stores/${encodeURIComponent(id)}/acknowledge`);
    },

    /**
     * Repository aliases of a store.
     * @namespace api.stores.aliases
     */
    aliases: {
        /**
         * @param {string} storeId
         * @returns {Promise<Object[]>}
         */
        list(storeId) {
            return request('GET', `/api/stores/${encodeURIComponent(storeId)}/aliases`);
        },

        /**
         * Map a store repository ID to a local repository.
         * @param {string} storeId
         * @param {string} storeRepositoryId
         * @param {string} localId
         * @returns {Promise<Object>}
         */
        set(storeId, storeRepositoryId, localId) {
            return request(
                'PUT',
                `/api/stores/${encodeURIComponent(storeId)}/aliases/${encodeURIComponent(storeRepositoryId)}`,
                { localId },
            );
        },

        /**
         * @param {string} storeId
         * @param {string} storeRepositoryId
         * @returns {Promise<Object>}
         */
        remove(storeId, storeRepositoryId) {
            return request(
                'DELETE',
                `/api/stores/${encodeURIComponent(storeId)}/aliases/${encodeURIComponent(storeRepositoryId)}`,
            );
        },
    },

    /**
     * Materialize preview: classify each store project's repository
     * references against local repositories.
     * @param {string} id
     * @returns {Promise<Object>}
     */
    materializePreview(id) {
        return request('GET', `/api/stores/${encodeURIComponent(id)}/materialize`);
    },

    /**
     * Apply materialize.
     * @param {string} id
     * @param {Object[]} [resolutions]
     * @returns {Promise<Object>}
     */
    materializeApply(id, resolutions = []) {
        return request('POST', `/api/stores/${encodeURIComponent(id)}/materialize`, { resolutions });
    },

    /**
     * Regenerate workspace artefacts of every project in the store.
     * @param {string} id
     * @returns {Promise<Object>}
     */
    regenerate(id) {
        return request('POST', `/api/stores/${encodeURIComponent(id)}/regenerate`);
    },
};

/**
 * Namespaced API client.
 *
 * @type {{
 *   repositories: typeof repositories,
 *   projects:     typeof projects,
 *   stores:       typeof stores,
 *   templates:    typeof templates,
 *   workspaces:   typeof workspaces,
 *   branches:     typeof branches,
 *   status:       typeof status,
 *   config:       typeof config,
 *   errorLog:     typeof errorLog,
 *   notes:        typeof notes,
 *   variables:    typeof variables,
 *   version:      { get: () => Promise<{ appVersion: string, guiVersion: string }> },
 * }}
 */
export const api = {
    repositories,
    projects,
    stores,
    templates,
    variables,
    workspaces,
    branches,
    status,
    config,
    errorLog,
    notes,
    version: {
        /**
         * Fetch the application and GUI version strings from the server.
         *
         * @returns {Promise<{ appVersion: string, guiVersion: string }>}
         */
        get() {
            return request('GET', '/api/version');
        },
    },
};
