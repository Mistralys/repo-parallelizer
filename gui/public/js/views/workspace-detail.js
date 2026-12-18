/**
 * Workspace Detail View — Repo Parallelizer GUI.
 *
 * Renders the full detail page for a single workspace inside a project:
 *   - Workspace header: ID, description, full breadcrumb (Projects / project / workspace).
 *   - Repository status table: one row per repository, showing current branch,
 *     a color-coded Git status badge, an error/loading indicator for repos
 *     with no status data yet, and an Actions column containing an "Open"
 *     button that opens the repository in GitHub Desktop via
 *     `api.workspaces.launch.githubDesktop(projectId, wid, repoId)`.
 *   - Live polling: status badges refresh in-place via a 1-second countdown
 *     interval that triggers a poll every 10 seconds. A visible countdown
 *     label and a "Refresh Now" button provide user control. The interval
 *     is cleared via the cleanup function returned from
 *     `renderWorkspaceDetail`, which the router calls before navigating
 *     away.
 *   - Actions: "Open in VS Code" button (shown only when workspace is
 *     initialised, dynamically added after a successful Setup — calls
 *     `api.workspaces.launch.vscode`), "Switch Branches" navigation button,
 *     "Rename Workspace" (disabled for STABLE), "Delete Workspace" (disabled
 *     for STABLE).
 *
 * ## Credential-error display
 *
 * When a repository's clone fails because no credential is configured for its
 * host, the setup orchestrators emit an error message containing the sentinel
 * text defined by `CREDENTIAL_MISSING_SENTINEL` ("requires a credential for
 * host"). The view detects this via `applySetupResultCredentialErrors()` and
 * replaces the generic "No data" badge in the status table with an amber
 * "Missing Credential" badge (`.status-badge-credential`) that links directly
 * to `#/repositories/:id` so the user can assign a credential without leaving
 * the workflow.
 *
 * Key helpers in this subsystem:
 *   - `CREDENTIAL_MISSING_SENTINEL` — the exact string matched against error
 *     messages. Defined in `gui/public/js/utils/constants.js`; imported here.
 *     Must stay in sync with the orchestrator error templates.
 *   - `buildMissingCredentialBadge(repoId)` — renders the amber `<a>` badge
 *     (`.status-badge-credential`) and wires SPA navigation via `_router`
 *     (with `href` as a fallback). **Distinct from `buildCredentialBadge()`
 *     in `utils/dom.js`:** this badge is an `<a>` element that signals a
 *     *clone failure* in the workspace status table and links to the
 *     repository settings page; `buildCredentialBadge()` is a `<span>` that
 *     shows the *assignment status* of a credential in the repository list
 *     (`.credential-badge--set` / `.credential-badge--none`). The two badges
 *     serve different views and must not be conflated.
 *   - `applySetupResultCredentialErrors(setupResult)` — called after every
 *     setup invocation (Setup button, Retry Setup, health alert) to add or
 *     remove repos from the in-memory `credentialErrorRepoIds` Set and update
 *     their badge cell in the DOM immediately.
 *   - `applyStatusMapUpdate()` — clears the credential-error flag when a repo
 *     transitions from no-data to having live status data (i.e. after a
 *     successful re-clone following credential assignment).
 *
 * **Known limitation:** `credentialErrorRepoIds` is an in-memory Set populated
 * only by explicit `setup()` calls during the current page session. If the page
 * is reloaded after a prior credential-missing failure, the badge will not
 * appear until the next Setup run because the error state is not persisted in
 * the workspace health report or the status map. Surfacing this on page load
 * would require a new API endpoint or server-side persistence — out of scope
 * for the current implementation.
 *
 * ## Router integration
 *
 * The view uses the same router-injection pattern as `project-detail.js`:
 * `app.js` calls `setRouter(router)` before `router.start()`. The `_router`
 * variable is null-guarded at every navigation site so the view remains
 * functional in test contexts.
 *
 * ## Cleanup contract
 *
 * `renderWorkspaceDetail` returns a cleanup function. The router's `_render`
 * method already stores and calls any function returned by a view. No changes
 * to `router.js` are needed.
 *
 * @module workspace-detail
 */

import { api }               from '../api.js';
import { showToast }         from '../components/toast.js';
import { showConfirm }       from '../components/confirm-dialog.js';
import { buildRepoStatusCells, makeBranchTrigger, updateRepoStatusCells } from '../components/repo-status-cells.js';
import { buildHealthAlert } from '../components/health-alert.js';
import { createFormField, validateRequired, WORKSPACE_ID_PATTERN } from '../components/form-helpers.js';
import { normaliseProject, normaliseWorkspace } from '../utils/normalise.js';
import { STABLE_WS_ID, APP_NAME_SHORT, CREDENTIAL_MISSING_SENTINEL, REPOSITORY_UNREGISTERED_SENTINEL } from '../utils/constants.js';
import { clearElement } from '../utils/dom.js';
import { buildWorkspaceDirectivesSection } from './workspace-directives.js';
import { buildWorkspaceCustomFilesSection } from './workspace-custom-files.js';
import { buildTabs } from '../components/tabs.js';
import { buildBreadcrumb } from '../components/breadcrumb.js';

// ---------------------------------------------------------------------------
// Router reference — injected from app.js via setRouter()
// ---------------------------------------------------------------------------

/** @type {import('../router.js').Router|null} */
let _router = null;

/**
 * Inject the router instance so workspace-detail can navigate on rename/delete.
 * Called from app.js before the router starts.
 *
 * @param {import('../router.js').Router} router
 */
export function setRouter(router) {
    _router = router;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default polling interval in milliseconds (fallback when config fetch fails). */
const DEFAULT_POLL_INTERVAL_MS = 10_000;

/** Sections of the workspace page, in tab order. The first is the default. */
const WORKSPACE_TABS = [
    { id: 'repositories', label: 'Repositories' },
    { id: 'notes', label: 'Notes' },
    { id: 'directives', label: 'Directives' },
    { id: 'custom-files', label: 'Custom Files' },
];

/**
 * The tab last used on a workspace page. A new render of the same workspace
 * (including coming back to it) reopens that tab; another workspace starts on
 * the default tab.
 * @type {{ projectId: string, workspaceId: string, tabId: string } | null}
 */
let _activeTab = null;

// ---------------------------------------------------------------------------
// Normalisation helpers — imported from utils/normalise.js
// extractRepoId and extractRepoName remain local (workspace-detail only).
// ---------------------------------------------------------------------------

/**
 * Extract a repository's ID from either a plain string or an object.
 * The backend may return Repositories as an array of strings, an array of
 * objects with `Id`/`id`, or an array of objects with `repositoryId`.
 *
 * @param {string|Object} repo
 * @returns {string}
 */
function extractRepoId(repo) {
    if (typeof repo === 'string') return repo;
    return repo.Id || repo.id || repo.RepositoryId || repo.repositoryId || '';
}

/**
 * Extract a human-readable repository name from a repository entry.
 * Falls back to the ID when no name is available.
 *
 * @param {string|Object} repo
 * @returns {string}
 */
function extractRepoName(repo) {
    if (typeof repo === 'string') return repo;
    return repo.Name || repo.name || extractRepoId(repo);
}

// ---------------------------------------------------------------------------
// Loading helper
// ---------------------------------------------------------------------------

/**
 * Render a loading spinner into `el`.
 *
 * @param {HTMLElement} el
 * @param {string} [label]
 */
function showLoading(el, label = 'Loading…') {
    clearElement(el);
    const wrapper = document.createElement('div');
    wrapper.className = 'loading-indicator';
    wrapper.setAttribute('aria-live', 'polite');

    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    wrapper.appendChild(spinner);

    const labelEl = document.createElement('span');
    labelEl.textContent = label;
    wrapper.appendChild(labelEl);

    el.appendChild(wrapper);
}

// ---------------------------------------------------------------------------
// Credential-missing badge helper
// ---------------------------------------------------------------------------

/**
 * Build a "Missing Credential" badge element for a repository row.
 *
 * Rendered in the Status (badge) cell when a clone failed because no credential
 * was associated with the repository.  The badge links to the repository detail
 * view (`#/repositories/:id`) where the user can assign a credential.
 *
 * @param {string} repoId - Repository ID used to build the link target.
 * @returns {HTMLElement} A wrapper `<div>` containing the badge `<a>` element.
 */
function buildMissingCredentialBadge(repoId) {
    const wrapper = document.createElement('div');
    wrapper.className = 'status-badge-wrapper';

    const badge = document.createElement('a');
    badge.className = 'status-badge status-badge-credential';
    badge.href      = `#/repositories/${encodeURIComponent(repoId)}`;
    badge.title     = 'This repository has no credential assigned. Click to open repository settings.';
    badge.setAttribute('aria-label', `Missing credential for ${repoId} — click to configure`);

    // Wire SPA navigation when a router is available so the hash-change is
    // handled by the router rather than a full page reload.
    if (_router) {
        badge.addEventListener('click', (e) => {
            e.preventDefault();
            _router.navigate(`#/repositories/${encodeURIComponent(repoId)}`);
        });
    }

    const dot = document.createElement('span');
    dot.className = 'status-badge-dot';
    dot.setAttribute('aria-hidden', 'true');

    badge.appendChild(dot);
    badge.appendChild(document.createTextNode('Missing Credential'));

    wrapper.appendChild(badge);
    return wrapper;
}

// ---------------------------------------------------------------------------
// Setup helper
// ---------------------------------------------------------------------------

/**
 * Run workspace setup and show appropriate toast notification.
 *
 * When one or more clone failures are caused by missing credentials (detected
 * via {@link CREDENTIAL_MISSING_SENTINEL}), the toast message specifically
 * mentions the credential issue so the user knows where to go to fix it.
 * Repositories that are referenced by the project but not registered in the
 * repository store (detected via {@link REPOSITORY_UNREGISTERED_SENTINEL}) are
 * reported as "not registered" rather than as clone failures, since no clone
 * was ever attempted.
 * Other failures continue to show the generic "Failed to clone" message.
 *
 * @param {string} projectId
 * @param {string} workspaceId
 * @param {string} successMessage - Toast message shown when all repos succeed.
 * @returns {Promise<Object>} The setup result from the API.
 * @throws {Error} Re-throws API errors for the caller to handle.
 */
async function runSetup(projectId, workspaceId, successMessage) {
    const result = await api.workspaces.setup(projectId, workspaceId);
    const failures = (result && result.results || []).filter((r) => !r.success);
    if (failures.length > 0) {
        const hasError = (f, sentinel) => typeof f.error === 'string' && f.error.includes(sentinel);
        const unregisteredFailures = failures.filter((f) => hasError(f, REPOSITORY_UNREGISTERED_SENTINEL));
        const credentialFailures = failures.filter(
            (f) => !hasError(f, REPOSITORY_UNREGISTERED_SENTINEL) && hasError(f, CREDENTIAL_MISSING_SENTINEL),
        );
        const otherFailures = failures.filter(
            (f) => !hasError(f, REPOSITORY_UNREGISTERED_SENTINEL) && !hasError(f, CREDENTIAL_MISSING_SENTINEL),
        );

        if (unregisteredFailures.length > 0) {
            // At least one repository is not registered: explain that, and
            // append any other failure categories as extra clauses.
            const ids = (list) => list.map((f) => f.repositoryId).join(', ');
            const parts = [
                `Repository not registered: ${ids(unregisteredFailures)}. ` +
                'The project references it, but it is missing from the repository list. ' +
                'Register it under Repositories (or remove it from the project), then run setup again.',
            ];
            if (credentialFailures.length > 0) {
                parts.push(`Missing credentials for: ${ids(credentialFailures)}.`);
            }
            if (otherFailures.length > 0) {
                parts.push(`Failed to clone: ${ids(otherFailures)}.`);
            }
            showToast(`Setup complete with errors. ${parts.join(' ')}`, 'warning', 12000);
        } else if (credentialFailures.length > 0 && otherFailures.length === 0) {
            // All failures are credential-related.
            const names = credentialFailures.map((f) => f.repositoryId).join(', ');
            showToast(
                `Setup complete with credential errors. Missing credentials for: ${names}. ` +
                'Select a credential in each repository\'s settings.',
                'warning',
                10000,
            );
        } else if (credentialFailures.length > 0) {
            // Mixed: some credential failures, some generic failures.
            const credNames  = credentialFailures.map((f) => f.repositoryId).join(', ');
            const otherNames = otherFailures.map((f) => f.repositoryId).join(', ');
            showToast(
                `Setup complete with errors. Missing credentials for: ${credNames}. ` +
                `Failed to clone: ${otherNames}.`,
                'warning',
                10000,
            );
        } else {
            // No credential failures — generic message.
            const names = otherFailures.map((f) => f.repositoryId).join(', ');
            showToast(`Setup complete with errors. Failed to clone: ${names}`, 'warning', 8000);
        }
    } else {
        showToast(successMessage, 'success');
    }
    return result;
}

// ---------------------------------------------------------------------------
// Status table helpers
// ---------------------------------------------------------------------------

/**
 * Build the status `<tbody>` row for a single repository.
 *
 * Constructs only the name `<td>` locally; delegates the branch, badge, and
 * actions cells to {@link buildRepoStatusCells} in `repo-status-cells.js`.
 * That shared component sets `data-repo-id` on the badge wrapper so that
 * {@link updateRepoStatusCells} can locate and replace badge contents in-place
 * without touching the rest of the row.
 *
 * When `statusInfo` is `null` and `credentialErrorRepoIds` contains `repoId`,
 * the generic "No data" badge is replaced with a "Missing Credential" badge
 * that links to the repository detail view.
 *
 * @param {Object} opts
 * @param {string} opts.repoId      - Unique repository identifier (e.g. `"my-repo"`).
 * @param {string} opts.repoName    - Human-readable display name; falls back to
 *                                    `repoId` when no name is available.
 * @param {Object|null} opts.statusInfo - GitStatusInfo object from the API, or
 *                                    `null` when status data is not yet available.
 * @param {string} opts.projectId   - ID of the parent project.
 * @param {string} opts.wid         - ID of the parent workspace.
 * @param {boolean} [opts.isStable] - When `true`, the branch cell is rendered as
 *                                    plain text (no clickable trigger).
 * @param {function(HTMLElement, string, string): void} [opts.onBranchCellClick]
 *                                  - Callback invoked with `(anchorEl, repoId,
 *                                    currentBranch)` when the branch cell trigger is
 *                                    clicked. Only wired when `!isStable`.
 * @param {string|null} [opts.webserverUrl] - Base URL of the local webserver. When
 *                                    truthy, a "Browse" button is prepended before
 *                                    the "Git GUI" button.
 * @param {Set<string>} [opts.credentialErrorRepoIds] - Set of repository IDs whose
 *                                    last clone attempt failed due to a missing
 *                                    credential.  When `statusInfo` is `null` and the
 *                                    repo is in this set, a "Missing Credential" badge
 *                                    with a link to the repository detail view is
 *                                    shown instead of the generic "No data" badge.
 * @returns {HTMLTableRowElement}
 */
function buildRepoStatusRow({ repoId, repoName, statusInfo, projectId, wid, isStable, onBranchCellClick, webserverUrl, credentialErrorRepoIds }) {
    const tr = document.createElement('tr');
    tr.dataset.repoId   = repoId;
    tr.dataset.repoName = repoName;

    // Repository name / ID
    const nameCell = document.createElement('td');
    nameCell.className = 'repo-name-cell';
    const nameEl = document.createElement('span');
    nameEl.className = 'repo-name';
    nameEl.textContent = repoName;
    if (repoName !== repoId) {
        const idHint = document.createElement('span');
        idHint.className = 'text-muted repo-id-hint';
        idHint.textContent = ` (${repoId})`;
        nameEl.appendChild(idHint);
    }
    nameCell.appendChild(nameEl);
    tr.appendChild(nameCell);

    // Branch, badge, and actions cells — delegated to shared component.
    const { branchCell, badgeCell, actionsCell } = buildRepoStatusCells({
        repoId,
        repoName,
        statusInfo,
        projectId,
        wid,
        isStable,
        onBranchCellClick,
        webserverUrl,
        onError: (msg) => showToast(msg, 'error'),
    });
    tr.appendChild(branchCell);

    // Replace the generic "No data" badge with a "Missing Credential" badge
    // when the repo has no status data because its clone failed due to a
    // missing credential.
    if (!statusInfo && credentialErrorRepoIds && credentialErrorRepoIds.has(repoId)) {
        const badgeWrapper = badgeCell.querySelector(`div[data-repo-id]`);
        if (badgeWrapper) {
            clearElement(badgeWrapper);
            badgeWrapper.appendChild(buildMissingCredentialBadge(repoId));
        }
    }

    tr.appendChild(badgeCell);
    tr.appendChild(actionsCell);

    return tr;
}

// ---------------------------------------------------------------------------
// Section builders
// ---------------------------------------------------------------------------

/**
 * Build the rename workspace inline form and wire up its event handlers.
 *
 * @param {string} projectId
 * @param {{ id: string }} workspace
 * @param {HTMLButtonElement} renameBtn - The "Rename" button that toggles form visibility.
 * @returns {HTMLElement}
 */
function buildRenameForm(projectId, workspace, renameBtn) {
    const wrapper = document.createElement('div');
    wrapper.className = 'rename-workspace-form-wrapper card';
    wrapper.hidden = true;

    const formTitle = document.createElement('h4');
    formTitle.className   = 'form-section-title';
    formTitle.textContent = 'Rename Workspace';
    wrapper.appendChild(formTitle);

    const newIdField = createFormField('New Workspace ID', 'text', 'newWorkspaceId', {
        required:    true,
        placeholder: 'e.g. DEV or FEATURE',
        hint:        'Must be 2–10 uppercase letters (A-Z only).',
    });
    wrapper.appendChild(newIdField);

    const newIdInput   = newIdField.querySelector('[name="newWorkspaceId"]');
    const newIdErrorEl = newIdField.querySelector('.field-error');

    const formActions = document.createElement('div');
    formActions.className = 'form-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type      = 'button';
    saveBtn.className = 'btn btn-primary btn-sm';
    saveBtn.textContent = 'Save';

    const cancelFormBtn = document.createElement('button');
    cancelFormBtn.type      = 'button';
    cancelFormBtn.className = 'btn btn-secondary btn-sm';
    cancelFormBtn.textContent = 'Cancel';

    formActions.appendChild(saveBtn);
    formActions.appendChild(cancelFormBtn);
    wrapper.appendChild(formActions);

    // Behaviour
    renameBtn.addEventListener('click', () => {
        wrapper.hidden = false;
        if (newIdInput) newIdInput.focus();
    });

    cancelFormBtn.addEventListener('click', () => {
        wrapper.hidden = true;
        if (newIdInput) newIdInput.value = '';
        if (newIdErrorEl) newIdErrorEl.hidden = true;
    });

    saveBtn.addEventListener('click', async () => {
        if (newIdErrorEl) newIdErrorEl.hidden = true;
        if (newIdInput) {
            newIdInput.classList.remove('error');
            newIdInput.removeAttribute('aria-invalid');
        }

        if (!validateRequired(wrapper, ['newWorkspaceId'])) return;

        const newId = newIdInput ? newIdInput.value.trim() : '';

        if (!WORKSPACE_ID_PATTERN.test(newId)) {
            if (newIdErrorEl) {
                newIdErrorEl.textContent = 'Must be 2–10 uppercase letters (A-Z only).';
                newIdErrorEl.hidden      = false;
            }
            if (newIdInput) {
                newIdInput.classList.add('error');
                newIdInput.setAttribute('aria-invalid', 'true');
                newIdInput.focus();
            }
            return;
        }

        try {
            await showConfirm(
                'Rename Workspace',
                `Rename workspace "${workspace.id}" to "${newId}"? The page will navigate to the new workspace URL.`,
            );
        } catch {
            return;
        }

        saveBtn.disabled    = true;
        saveBtn.textContent = 'Saving…';

        try {
            await api.workspaces.rename(projectId, workspace.id, newId);
            showToast(`Workspace renamed to "${newId}".`, 'success');
            const target = `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(newId)}`;
            if (_router) {
                _router.navigate(target);
            } else {
                location.hash = target;
            }
        } catch (err) {
            showToast(err.message || 'Failed to rename workspace.', 'error');
            saveBtn.disabled    = false;
            saveBtn.textContent = 'Save';
        }
    });

    return wrapper;
}

/**
 * Build the "Open in VS Code" button and wire its click handler.
 *
 * The button calls `api.workspaces.launch.vscode` and shows a success or error
 * toast based on the API response. It is only rendered when the workspace is
 * initialised (`workspace.initialized === true`).
 *
 * @param {string} projectId
 * @param {string} workspaceId
 * @returns {HTMLButtonElement}
 */
function buildOpenVscodeButton(projectId, workspaceId) {
    const btn = document.createElement('button');
    btn.type      = 'button';
    btn.className = 'btn btn-secondary btn-sm';
    btn.textContent = 'Open in VS Code';
    btn.title = 'Open this workspace folder in Visual Studio Code.';

    btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Opening…';

        try {
            await api.workspaces.launch.vscode(projectId, workspaceId);
            showToast('VS Code launched for this workspace.', 'success');
        } catch (err) {
            showToast(err.message || 'Failed to open VS Code.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Open in VS Code';
        }
    });

    return btn;
}

/**
 * Build the "Open in Terminal" button and wire its click handler.
 *
 * The button calls `api.workspaces.launch.terminal` and shows a success or
 * error toast based on the API response. It is only rendered when the
 * workspace is initialised (`workspace.initialized === true`).
 *
 * @param {string} projectId
 * @param {string} workspaceId
 * @returns {HTMLButtonElement}
 */
function buildOpenTerminalButton(projectId, workspaceId) {
    const btn = document.createElement('button');
    btn.type      = 'button';
    btn.className = 'btn btn-secondary btn-sm';
    btn.textContent = 'Open in Terminal';
    btn.title = 'Open this workspace folder in a terminal window.';

    btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Opening…';

        try {
            await api.workspaces.launch.terminal(projectId, workspaceId);
            showToast('Terminal launched for this workspace.', 'success');
        } catch (err) {
            showToast(err.message || 'Failed to open terminal.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Open in Terminal';
        }
    });

    return btn;
}

/**
 * Build the workspace header section — compact layout with breadcrumb,
 * workspace name, and a meta card for description + management actions.
 *
 * @param {string} projectId
 * @param {{ id: string, description: string, initialized: boolean, folderPath: string }} workspace
 * @param {boolean} isStable
 * @param {function(Object): void} [onSetupSuccess] - Called after a successful workspace setup, *after*
 *   the DOM mutation is complete (setupBtn removed from mgmtRow, vscodeBtn and terminalBtn inserted
 *   before renameBtn, and `workspace.initialized` set to `true`). Receives the raw setup result from the API.
 *   Intended to trigger a status refresh and apply credential error tracking in the caller.
 * @returns {HTMLElement}
 */
function buildHeaderSection(projectId, workspace, isStable, onSetupSuccess) {
    const wrapper = document.createElement('div');
    wrapper.className = 'workspace-detail-header';

    // Breadcrumb: Projects / {project} / {workspace}
    wrapper.appendChild(buildBreadcrumb([
        { label: 'Projects', href: '#/' },
        { label: projectId, href: `#/projects/${encodeURIComponent(projectId)}` },
        { label: workspace.id },
    ], _router));

    // Title row: workspace ID
    const titleRow = document.createElement('div');
    titleRow.className = 'workspace-meta-top-row';

    const titleEl = document.createElement('h1');
    titleEl.className   = 'project-meta-name';
    titleEl.textContent = workspace.id;
    titleRow.appendChild(titleEl);

    // Description (inline, muted)
    if (workspace.description) {
        const descEl = document.createElement('span');
        descEl.className   = 'project-meta-id text-muted';
        descEl.textContent = workspace.description;
        titleRow.appendChild(descEl);
    }

    wrapper.appendChild(titleRow);

    // Folder path row (shown when path is available)
    if (workspace.folderPath) {
        const pathRow = document.createElement('div');
        pathRow.className = 'workspace-folder-path-row';

        const pathLabel = document.createElement('span');
        pathLabel.className = 'text-muted';
        pathLabel.textContent = 'Path: ';

        const pathValue = document.createElement('code');
        pathValue.className = 'workspace-folder-path font-mono';
        pathValue.textContent = workspace.folderPath;

        pathRow.appendChild(pathLabel);
        pathRow.appendChild(pathValue);
        wrapper.appendChild(pathRow);
    }

    // Management row: rename, delete, setup
    const mgmtRow = document.createElement('div');
    mgmtRow.className = 'workspace-mgmt-row';

    // Rename button — declared early so the setupBtn click handler can reference
    // it without a forward reference. Appended to mgmtRow after conditional buttons
    // (Setup / VS Code / Terminal) so the visual order is:
    // [Setup | VS Code | Terminal] → Rename → Delete.
    const renameBtn = document.createElement('button');
    renameBtn.type      = 'button';
    renameBtn.className = 'btn btn-secondary btn-sm';
    renameBtn.textContent = 'Rename';

    if (isStable) {
        renameBtn.disabled = true;
        renameBtn.title    = 'The STABLE workspace cannot be renamed.';
    }

    // Setup button (if not initialized)
    if (!workspace.initialized) {
        const setupBtn = document.createElement('button');
        setupBtn.type      = 'button';
        setupBtn.className = 'btn btn-primary btn-sm';
        setupBtn.textContent = 'Setup Workspace';
        setupBtn.title = 'Initialize workspace on disk (create folder, clone repos).';

        setupBtn.addEventListener('click', async () => {
            setupBtn.disabled = true;
            setupBtn.textContent = 'Setting up…';

            try {
                const result = await runSetup(projectId, workspace.id,
                    `Workspace "${workspace.id}" set up successfully.`);

                // Update DOM in-place — remove setup button, insert "Open in VS Code",
                // update state flag, and notify caller.
                setupBtn.remove();
                workspace.initialized = true;
                const vscodeBtn = buildOpenVscodeButton(projectId, workspace.id);
                mgmtRow.insertBefore(vscodeBtn, renameBtn);
                const terminalBtn = buildOpenTerminalButton(projectId, workspace.id);
                mgmtRow.insertBefore(terminalBtn, renameBtn);
                if (onSetupSuccess) onSetupSuccess(result);
            } catch (err) {
                showToast(err.message || 'Failed to set up workspace.', 'error');
                setupBtn.disabled = false;
                setupBtn.textContent = 'Setup Workspace';
            }
        });
        mgmtRow.appendChild(setupBtn);
    }

    // "Open in VS Code" / "Open in Terminal" buttons — shown only when the workspace is initialized
    if (workspace.initialized) {
        mgmtRow.appendChild(buildOpenVscodeButton(projectId, workspace.id));
        mgmtRow.appendChild(buildOpenTerminalButton(projectId, workspace.id));
    }

    mgmtRow.appendChild(renameBtn);

    // Delete button (disabled for STABLE)
    const deleteBtn = document.createElement('button');
    deleteBtn.type      = 'button';
    deleteBtn.className = 'btn btn-danger btn-sm';
    deleteBtn.textContent = 'Delete';

    if (isStable) {
        deleteBtn.disabled = true;
        deleteBtn.title    = 'The STABLE workspace cannot be deleted.';
    }
    mgmtRow.appendChild(deleteBtn);

    wrapper.appendChild(mgmtRow);

    // Rename inline form + delete handler (non-STABLE only)
    if (!isStable) {
        wrapper.appendChild(buildRenameForm(projectId, workspace, renameBtn));

        deleteBtn.addEventListener('click', async () => {
            try {
                await showConfirm(
                    'Delete Workspace',
                    `Delete workspace "${workspace.id}"? All cloned repositories in this workspace will be permanently removed. This action cannot be undone.`,
                );
            } catch {
                return;
            }

            deleteBtn.disabled    = true;
            deleteBtn.textContent = 'Deleting…';

            try {
                await api.workspaces.delete(projectId, workspace.id);
                showToast(`Workspace "${workspace.id}" deleted.`, 'success');
                if (_router) {
                    _router.navigate(`#/projects/${encodeURIComponent(projectId)}`);
                } else {
                    location.hash = `#/projects/${encodeURIComponent(projectId)}`;
                }
            } catch (err) {
                showToast(err.message || 'Failed to delete workspace.', 'error');
                deleteBtn.disabled    = false;
                deleteBtn.textContent = 'Delete';
            }
        });
    }

    return wrapper;
}

/**
 * Build the repository status table section.
 *
 * @param {Array<{ repoId: string, repoName: string }>} repos
 * @param {Record<string, Object|null>} statusMap
 * @param {string} projectId - Project ID, threaded to each row's "Open" button.
 * @param {string} wid - Workspace ID, threaded to each row's "Open" button.
 * @param {boolean} [isStable] - When `true`, branch cells render as plain text.
 * @param {function(HTMLElement, string, string): void} [onBranchCellClick]
 *   Callback forwarded to each `buildRepoStatusRow()` call.
 * @param {string|null} [webserverUrl] - Base URL for the Browse button. When
 *   truthy, each row gains a "Browse" button before the "Git GUI" button.
 * @param {Set<string>} [credentialErrorRepoIds] - Set of repository IDs whose
 *   clone failed due to a missing credential. Forwarded to each row builder.
 * @returns {{ section: HTMLElement, tbody: HTMLTableSectionElement }}
 */
function buildStatusTableSection(repos, statusMap, projectId, wid, isStable, onBranchCellClick, webserverUrl, credentialErrorRepoIds) {
    const section = document.createElement('section');
    section.className = 'workspace-status-section';

    if (repos.length === 0) {
        const empty = document.createElement('p');
        empty.className   = 'empty-state-inline text-secondary';
        empty.textContent = 'No repositories in this project.';
        section.appendChild(empty);
        return { section, tbody: null };
    }

    const table = document.createElement('table');
    table.className = 'data-table workspace-status-table';

    const thead = document.createElement('thead');
    const htr   = document.createElement('tr');
    ['Repository', 'Branch', 'Status', 'Actions'].forEach((label) => {
        const th = document.createElement('th');
        th.textContent = label;
        htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    repos.forEach(({ repoId, repoName }) => {
        const statusInfo = statusMap[repoId] ?? null;
        tbody.appendChild(buildRepoStatusRow({ repoId, repoName, statusInfo, projectId, wid, isStable, onBranchCellClick, webserverUrl, credentialErrorRepoIds }));
    });

    table.appendChild(tbody);
    section.appendChild(table);

    return { section, tbody };
}

/**
 * Build the Switch Branches button.
 *
 * @param {string} projectId
 * @param {string} wid        - Workspace ID.
 * @returns {HTMLElement}
 */
function buildSwitchBranchesButton(projectId, wid) {
    const switchBtn = document.createElement('button');
    switchBtn.type      = 'button';
    switchBtn.className = 'btn btn-primary';
    switchBtn.textContent = 'Switch Branches';
    switchBtn.addEventListener('click', () => {
        const target = `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/branch-switch`;
        if (_router) {
            _router.navigate(target);
        } else {
            location.hash = target;
        }
    });
    return switchBtn;
}

/**
 * Build the refresh toolbar row with progress bar and "Refresh Now" button.
 *
 * @returns {HTMLElement}
 */
function buildRefreshToolbar() {
    const toolbar = document.createElement('div');
    toolbar.className = 'workspace-refresh-toolbar';

    const btn = document.createElement('button');
    btn.type      = 'button';
    btn.className = 'btn btn-secondary btn-sm refresh-now-btn';
    btn.textContent = 'Refresh Now';
    toolbar.appendChild(btn);

    const track = document.createElement('div');
    track.className = 'refresh-progress-track';
    const bar = document.createElement('div');
    bar.className = 'refresh-progress-bar';
    track.appendChild(bar);
    toolbar.appendChild(track);

    return toolbar;
}

// ---------------------------------------------------------------------------
// Health alert section
// ---------------------------------------------------------------------------

/**
 * Build a health alert section element from a workspace health report.
 * Returns `null` when the workspace is healthy (no issues to display).
 *
 * Thin wrapper around the shared {@link buildHealthAlert} component: maps
 * this view's three known fix actions onto the component's action registry.
 * Fix-action buttons are wired via the `callbacks` argument so the
 * caller can inject async handlers that match the surrounding view's
 * closure state (project/workspace IDs, toast helper, etc.).
 *
 * **When to use a callback vs. direct navigation:**
 * Use a callback (i.e., add a property to `callbacks`) when the fix action
 * must coordinate with the parent view's async state — for example, it needs
 * access to IDs held in the view's closure, triggers a loading indicator, or
 * awaits a network request. Use direct navigation (e.g., `window.location.hash`)
 * when the action is self-contained and requires no view-level coordination.
 * The `configure-credential` entry is an example of the latter: it navigates
 * directly to `#/repositories` without involving `callbacks` at all.
 *
 * @param {{ healthy: boolean, issues: Array<{ type: string, severity: string, message: string, fixAction: string, repositoryId?: string }> }|null} healthReport
 * @param {{ onRegenerate: function(): Promise<void>, onSetup: function(): Promise<void> }} callbacks
 *   Async handlers for fix actions that require parent-view coordination.
 *   Self-contained fix actions (e.g. `configure-credential`) bypass this
 *   object and handle navigation directly.
 * @returns {HTMLElement|null}
 */
function buildHealthAlertSection(healthReport, callbacks) {
    return buildHealthAlert(healthReport, {
        actions: {
            'regenerate-workspace-file': {
                label: 'Regenerate Files',
                loadingLabel: 'Regenerating\u2026',
                onClick: () => callbacks.onRegenerate(),
            },
            'setup-workspace': {
                label: 'Fix Setup',
                loadingLabel: 'Setting up\u2026',
                onClick: () => callbacks.onSetup(),
            },
            'configure-credential': {
                label: 'Configure',
                onClick: () => { window.location.hash = '#/repositories'; },
            },
        },
    });
}

// ---------------------------------------------------------------------------
// Debounced text-field section builder
// ---------------------------------------------------------------------------

/**
 * Build a debounced-textarea field section with auto-save and a status
 * indicator. Shared by the Notes and Description sections \u2014 both are plain
 * string fields on the same workspace resource, saved through the same
 * `api.workspaces.update()` call.
 *
 * DOM structure and class names are generated from `idSuffix` as
 * `workspace-{idSuffix}-section` / `-label` / `-textarea` / `-status`, and
 * the textarea's `id` is `workspace-{idSuffix}-textarea`. Passing `'notes'`
 * reproduces the original `buildNotesSection()` output byte-for-byte.
 *
 * @param {string} label - Visible label text for the field (e.g. `'Notes'`).
 * @param {string} idSuffix - Kebab-case suffix used to derive element IDs and
 *   class names (e.g. `'notes'`, `'description'`).
 * @param {string} initialValue - Pre-populated value from the workspace.
 * @param {function(string): Promise<void>} onSave - Called with the current
 *   textarea value after the 1000 ms debounce; should persist the field.
 * @returns {HTMLElement}
 */
function buildTextFieldSection(label, idSuffix, initialValue, onSave) {
    const section = document.createElement('section');
    section.className = `workspace-${idSuffix}-section`;

    const labelEl = document.createElement('label');
    labelEl.htmlFor = `workspace-${idSuffix}-textarea`;
    labelEl.className = `workspace-${idSuffix}-label`;
    labelEl.textContent = label;
    section.appendChild(labelEl);

    const textarea = document.createElement('textarea');
    textarea.id = `workspace-${idSuffix}-textarea`;
    textarea.className = `workspace-${idSuffix}-textarea`;
    textarea.value = initialValue;
    section.appendChild(textarea);

    const statusEl = document.createElement('span');
    statusEl.className = `workspace-${idSuffix}-status`;
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.hidden = true;
    section.appendChild(statusEl);

    let debounceTimer = null;

    textarea.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
            statusEl.textContent = 'Saving\u2026';
            statusEl.hidden = false;
            try {
                await onSave(textarea.value);
                statusEl.textContent = 'Saved';
                setTimeout(() => { statusEl.hidden = true; }, 3000);
            } catch {
                statusEl.textContent = 'Save failed.';
            }
        }, 1000);
    });

    return section;
}

/**
 * Build the Notes textarea section with debounced auto-save and status indicator.
 *
 * @param {string} initialNotes - Pre-populated notes value from the workspace.
 * @param {function(string): Promise<void>} onSave - Called with the current
 *   textarea value after the 1000 ms debounce; should persist the notes.
 * @returns {HTMLElement}
 */
function buildNotesSection(initialNotes, onSave) {
    return buildTextFieldSection('Notes', 'notes', initialNotes, onSave);
}

// ---------------------------------------------------------------------------
// Public view entry point
// ---------------------------------------------------------------------------

/**
 * Render the workspace detail view.
 *
 * Fetches workspace metadata, project (for the repositories list), polling
 * configuration, and initial Git status in parallel. Then starts a polling
 * interval that updates badges in-place using the server-configured interval
 * (falls back to {@link DEFAULT_POLL_INTERVAL_MS} if the config fetch fails).
 *
 * @param {HTMLElement} container - The `#app` DOM element provided by the router.
 * @param {{ id: string, wid: string }} params - Route parameters.
 * @returns {function(): void} Cleanup function — clears the polling interval.
 *   The router stores and calls this before rendering the next view.
 */
export function renderWorkspaceDetail(container, params) {
    const projectId = params.id;
    const wid       = params.wid;

    let countdownInterval = null;

    // Return the cleanup function immediately so the router can register it
    // even if the async bootstrap hasn't resolved yet.
    const cleanup = () => {
        if (countdownInterval !== null) {
            clearInterval(countdownInterval);
            countdownInterval = null;
        }
    };

    // Show loading state immediately.
    showLoading(container, 'Loading workspace…');

    // Kick off parallel data fetch.
    Promise.all([
        api.workspaces.get(projectId, wid),
        api.projects.get(projectId),
        api.status.refresh(projectId, wid).catch(() => null),
        api.config.polling.get().catch(() => null),
        api.workspaces.health(projectId, wid).catch(() => null),
        api.config.webserverUrl.get().catch(() => null),
    ]).then((results) => {
        const [rawWorkspace, rawProject, statusMap, pollingConfig, healthReport, webserverUrlConfig] = results;
        // Guard: if the container was cleared by navigation before we resolved,
        // do nothing and let the cleanup function handle the interval.
        if (!container.isConnected) return;

        const workspace = normaliseWorkspace(rawWorkspace);
        const project   = normaliseProject(rawProject);
        document.title = `${project.name || projectId} ${wid} - ${APP_NAME_SHORT}`;

        // Build repo list: [{ repoId, repoName }, …]
        const repos = project.repositories.map((r) => ({
            repoId:   extractRepoId(r),
            repoName: extractRepoName(r),
        })).filter((r) => r.repoId !== '');

        // Render the view.
        clearElement(container);

        const isStable = wid === STABLE_WS_ID;

        // Resolve the effective poll interval from server config, with fallback.
        const pollIntervalMs = (
            pollingConfig &&
            typeof pollingConfig.gitPollingIntervalSeconds === 'number' &&
            Number.isFinite(pollingConfig.gitPollingIntervalSeconds) &&
            pollingConfig.gitPollingIntervalSeconds > 0
        )
            ? pollingConfig.gitPollingIntervalSeconds * 1000
            : DEFAULT_POLL_INTERVAL_MS;

        // Resolve webserver URL (null when not configured or fetch failed).
        const webserverUrl = (
            webserverUrlConfig &&
            typeof webserverUrlConfig.webserverUrl === 'string' &&
            webserverUrlConfig.webserverUrl !== ''
        )
            ? webserverUrlConfig.webserverUrl
            : null;

        // Set of repository IDs whose last clone attempt failed due to a missing
        // credential.  Populated from the health report on initial load (persists
        // across page reloads) and updated on every setup invocation.  Cleared
        // per-repo when that repo starts reporting live status data (indicating a
        // successful re-clone after credential assignment).
        const credentialErrorRepoIds = new Set();

        // Populate from the initial health report so the badge persists across
        // page reloads without requiring a new Setup run.
        if (healthReport && Array.isArray(healthReport.issues)) {
            for (const issue of healthReport.issues) {
                if (issue.type === 'credential-missing' && issue.repositoryId) {
                    credentialErrorRepoIds.add(issue.repositoryId);
                }
            }
        }

        // Build status table first to obtain tbody reference for helpers.
        const { section: statusSection, tbody } = buildStatusTableSection(repos, statusMap || {}, projectId, wid, isStable, onBranchCellClick, webserverUrl, credentialErrorRepoIds);

        // -------------------------------------------------------------------
        // Refresh helpers (referenced by toolbar, polling, and setup)
        // -------------------------------------------------------------------

        let remainingSeconds = pollIntervalMs / 1000;
        let refreshInProgress = false;

        // Retry row reference — kept so polling can update/hide it.
        let retryRow = null;
        let retryHint = null;

        // Toolbar elements — built now, wired after helpers are defined.
        const toolbar = buildRefreshToolbar();
        const progressBar = toolbar.querySelector('.refresh-progress-bar');
        const refreshNowBtn = toolbar.querySelector('.refresh-now-btn');

        // Health section container — always in DOM between header and toolbar;
        // empty when the workspace is healthy.
        const healthContainerEl = document.createElement('div');

        // Latest health report — kept in sync by renderHealthSection so that
        // updateMissingReposRow can exclude repos already covered by health alerts.
        let currentHealthReport = healthReport;

        /**
         * Re-evaluate missing repos after a status update and hide/update
         * the retry row accordingly.
         *
         * Repos flagged by a `repository-not-cloned` health alert (fixAction:
         * `setup-workspace`) are excluded from the missing-repos count here
         * because the health alert already surfaces a fix button for them.
         * This row is therefore reserved for the transient polling-lag case
         * where `.git/` is present but status data has not arrived yet.
         */
        function updateMissingReposRow(freshStatusMap) {
            const notClonedIds = new Set(
                (currentHealthReport && Array.isArray(currentHealthReport.issues)
                    ? currentHealthReport.issues : [])
                    .filter((i) => i.fixAction === 'setup-workspace' && i.repositoryId)
                    .map((i) => i.repositoryId),
            );
            const currentMissing = repos.filter(
                (r) => !freshStatusMap[r.repoId] && !notClonedIds.has(r.repoId),
            );
            if (currentMissing.length === 0) {
                if (retryRow) {
                    retryRow.remove();
                    retryRow = null;
                    retryHint = null;
                }
            } else if (retryHint) {
                retryHint.textContent = `${currentMissing.length} ${currentMissing.length === 1 ? 'repository has' : 'repositories have'} no data \u2014 clone may have failed.`;
            }
        }

        /**
         * Rebuild the health alert container from the given health report.
         * Updates `currentHealthReport` first so subsequent
         * `updateMissingReposRow` calls reflect the latest health state.
         *
         * @param {{ healthy: boolean, issues: Array }|null} report
         */
        function renderHealthSection(report) {
            currentHealthReport = report;
            clearElement(healthContainerEl);
            const el = buildHealthAlertSection(report, {
                onRegenerate: async () => {
                    try {
                        await api.workspaces.regenerateFile(projectId, wid);
                        showToast('Workspace file regenerated.', 'success');
                        await fetchAndRenderHealth();
                    } catch (err) {
                        showToast(err.message || 'Failed to regenerate workspace file.', 'error');
                    }
                },
                onSetup: async () => {
                    try {
                        const result = await runSetup(projectId, wid, 'Workspace setup complete.');
                        applySetupResultCredentialErrors(result);
                        doRefresh();
                        await fetchAndRenderHealth();
                    } catch (err) {
                        showToast(err.message || 'Failed to set up workspace.', 'error');
                    }
                },
            });
            if (el) {
                healthContainerEl.appendChild(el);
            }
        }

        /**
         * Fetch the latest health report from the API and re-render the
         * health alert section in-place. Silently ignores network errors.
         */
        async function fetchAndRenderHealth() {
            try {
                const fresh = await api.workspaces.health(projectId, wid);
                if (container.isConnected) {
                    renderHealthSection(fresh);
                }
            } catch {
                // Silently ignore health fetch errors — stale UI remains.
            }
        }

        /**
         * Apply a fresh status map to the status table rows.
         *
         * For each repo in `freshStatusMap`:
         *  - Updates branch and badge cells via `updateRepoStatusCells`.
         *  - When a repo that previously had a credential error now has status
         *    data (i.e. it was successfully re-cloned), removes it from
         *    `credentialErrorRepoIds` so the generic status badge is used from
         *    that point on.
         *
         * For repos in `credentialErrorRepoIds` that are still absent from
         * `freshStatusMap` the credential badge is left in place (it was already
         * rendered correctly by `buildRepoStatusRow`).
         *
         * @param {Record<string, Object|null>} freshStatusMap
         */
        function applyStatusMapUpdate(freshStatusMap) {
            for (const [repoId, statusInfo] of Object.entries(freshStatusMap)) {
                const row = tbody ? tbody.querySelector(`tr[data-repo-id="${CSS.escape(repoId)}"]`) : null;
                if (!row) continue;

                // If this repo had a credential error but now has status data,
                // clear the error flag so the next badge update uses the regular badge.
                if (statusInfo && credentialErrorRepoIds.has(repoId)) {
                    credentialErrorRepoIds.delete(repoId);
                }

                updateRepoStatusCells(row, repoId, statusInfo, isStable, onBranchCellClick);
            }
        }

        /**
         * Automatic poll — uses cached status endpoint.
         */
        async function doPoll() {
            if (refreshInProgress) return;
            refreshInProgress = true;
            try {
                const [fresh, freshHealth] = await Promise.all([
                    api.status.get(projectId, wid),
                    api.workspaces.health(projectId, wid).catch(() => null),
                ]);
                if (container.isConnected) {
                    renderHealthSection(freshHealth);
                    if (fresh) {
                        applyStatusMapUpdate(fresh);
                        updateMissingReposRow(fresh);
                    }
                }
            } catch {
                // Silently ignore polling errors — stale badges remain.
            } finally {
                refreshInProgress = false;
                remainingSeconds = pollIntervalMs / 1000;
                progressBar.classList.remove('refreshing');
                progressBar.style.width = '0%';
            }
        }

        /**
         * Manual force-refresh — calls the live git-fetch endpoint.
         */
        async function doRefresh() {
            if (refreshInProgress) return;
            refreshInProgress = true;
            refreshNowBtn.disabled = true;
            progressBar.classList.add('refreshing');
            try {
                const [fresh, freshHealth] = await Promise.all([
                    api.status.refresh(projectId, wid),
                    api.workspaces.health(projectId, wid).catch(() => null),
                ]);
                if (container.isConnected) {
                    renderHealthSection(freshHealth);
                    if (fresh) {
                        applyStatusMapUpdate(fresh);
                        updateMissingReposRow(fresh);
                    }
                }
            } catch {
                // Silently ignore — stale badges remain.
            } finally {
                refreshInProgress = false;
                refreshNowBtn.disabled = false;
                remainingSeconds = pollIntervalMs / 1000;
                progressBar.classList.remove('refreshing');
                progressBar.style.width = '0%';
            }
        }

        /**
         * Start the 1-second countdown interval.
         */
        function startCountdown() {
            if (countdownInterval) return;
            countdownInterval = setInterval(() => {
                if (!container.isConnected) {
                    cleanup();
                    return;
                }
                remainingSeconds--;
                if (remainingSeconds <= 0) {
                    progressBar.classList.add('refreshing');
                    doPoll();
                } else {
                    const totalSeconds = pollIntervalMs / 1000;
                    const pct = ((totalSeconds - remainingSeconds) / totalSeconds) * 100;
                    progressBar.style.width = `${pct}%`;
                }
            }, 1000);
        }

        refreshNowBtn.addEventListener('click', doRefresh);

        /**
         * Handle a click on a branch cell trigger in the status table.
         *
         * Dynamically imports the branch-quick-switch component (avoiding
         * loading it in STABLE workspaces or on initial page load), shows the
         * popover anchored below `anchorEl`, then triggers a status refresh on
         * a successful switch.
         *
         * @param {HTMLElement} anchorEl      - The clicked trigger button.
         * @param {string}      repoId        - Repository ID to switch.
         * @param {string}      currentBranch - Currently checked-out branch name.
         */
        function onBranchCellClick(anchorEl, repoId, currentBranch) {
            import('../components/branch-quick-switch.js')
                .then(({ showBranchQuickSwitch }) =>
                    showBranchQuickSwitch({ anchorEl, projectId, wid, repoId, currentBranch }),
                )
                .then((result) => { if (result.switched) doRefresh(); })
                .catch(() => { showToast('Failed to load branch switcher.', 'error'); });
        }

        /**
         * Populate `credentialErrorRepoIds` from a setup API result.
         *
         * Any repository result that was unsuccessful and whose error message
         * contains the credential-missing sentinel text is added to the set.
         * Repos that succeeded (or failed for other reasons) are removed from
         * the set so their badges revert to the standard state on the next poll.
         *
         * @param {Object|null} setupResult - The value returned by `runSetup()`.
         */
        function applySetupResultCredentialErrors(setupResult) {
            const results = setupResult && Array.isArray(setupResult.results)
                ? setupResult.results
                : [];

            for (const r of results) {
                if (
                    !r.success &&
                    typeof r.error === 'string' &&
                    r.error.includes(CREDENTIAL_MISSING_SENTINEL)
                ) {
                    credentialErrorRepoIds.add(r.repositoryId);

                    // Update the badge cell in-place for this repo so the
                    // "Missing Credential" badge appears immediately (without
                    // waiting for the next poll cycle).
                    if (tbody) {
                        const row = tbody.querySelector(`tr[data-repo-id="${CSS.escape(r.repositoryId)}"]`);
                        if (row) {
                            const badgeWrapper = row.querySelector(`div[data-repo-id="${CSS.escape(r.repositoryId)}"]`);
                            if (badgeWrapper) {
                                clearElement(badgeWrapper);
                                badgeWrapper.appendChild(buildMissingCredentialBadge(r.repositoryId));
                            }
                        }
                    }
                } else {
                    // Success or non-credential failure — clear any prior
                    // credential-error flag for this repo.
                    credentialErrorRepoIds.delete(r.repositoryId);
                }
            }
        }

        // Setup success callback — hides setup button, triggers refresh.
        // Receives the raw setup result so credential errors can be tracked.
        const onSetupSuccess = (result) => {
            applySetupResultCredentialErrors(result);
            doRefresh();
            if (!countdownInterval && tbody && repos.length > 0) {
                startCountdown();
            }
        };

        // -------------------------------------------------------------------
        // Assemble DOM
        // -------------------------------------------------------------------

        container.appendChild(buildHeaderSection(projectId, workspace, isStable, onSetupSuccess));

        // Health alert section — sits between the header and the refresh toolbar.
        // Populated by renderHealthSection(); empty div when workspace is healthy.
        container.appendChild(healthContainerEl);
        renderHealthSection(healthReport);

        // Tabs: the header and the health alert stay above them, always visible.
        // Panels are hidden, never removed, so the status polling, the refresh
        // countdown and the auto-saving text fields keep running in the background.
        const { nav: tabNav, panels } = buildTabs({
            tabs: WORKSPACE_TABS,
            activeId: _activeTab && _activeTab.projectId === projectId && _activeTab.workspaceId === wid
                ? _activeTab.tabId
                : undefined,
            idPrefix: 'workspace-tab',
            ariaLabel: 'Workspace sections',
            onSelect: (tabId) => { _activeTab = { projectId, workspaceId: wid, tabId }; },
        });
        container.appendChild(tabNav);
        for (const tab of WORKSPACE_TABS) container.appendChild(panels[tab.id]);
        const repositoriesPanel = panels.repositories;

        // Refresh toolbar (between header and status table)
        if (repos.length > 0) {
            repositoriesPanel.appendChild(toolbar);
        }

        repositoriesPanel.appendChild(statusSection);

        // Show "Retry Setup" when the workspace is initialized but some repos
        // have no status data AND are not already covered by a health alert.
        // Health alerts handle the missing-.git/ case (fixAction: setup-workspace);
        // this block targets the transient polling-lag case where .git/ is present
        // but the background status sweep hasn't returned data yet.
        const safeStatusMap = statusMap || {};
        const notClonedRepoIds = new Set(
            (healthReport && Array.isArray(healthReport.issues) ? healthReport.issues : [])
                .filter((i) => i.fixAction === 'setup-workspace' && i.repositoryId)
                .map((i) => i.repositoryId),
        );
        const missingRepos = repos.filter(
            (r) => !safeStatusMap[r.repoId] && !notClonedRepoIds.has(r.repoId),
        );
        if (workspace.initialized && missingRepos.length > 0) {
            retryRow = document.createElement('div');
            retryRow.className = 'workspace-mgmt-row';

            retryHint = document.createElement('span');
            retryHint.className = 'text-secondary text-sm';
            retryHint.textContent = `${missingRepos.length} ${missingRepos.length === 1 ? 'repository has' : 'repositories have'} no data \u2014 clone may have failed.`;
            retryRow.appendChild(retryHint);

            const retryBtn = document.createElement('button');
            retryBtn.type      = 'button';
            retryBtn.className = 'btn btn-secondary btn-sm';
            retryBtn.textContent = 'Retry Setup';
            retryBtn.title = 'Re-run workspace setup to clone missing repositories.';

            retryBtn.addEventListener('click', async () => {
                retryBtn.disabled = true;
                retryBtn.textContent = 'Setting up\u2026';

                try {
                    const result = await runSetup(projectId, workspace.id,
                        'All repositories cloned successfully.');

                    // Track credential errors from this setup run, then trigger
                    // an immediate refresh to update the status table.
                    applySetupResultCredentialErrors(result);
                    doRefresh();
                } catch (err) {
                    showToast(err.message || 'Failed to set up workspace.', 'error');
                    retryBtn.disabled = false;
                    retryBtn.textContent = 'Retry Setup';
                }
            });

            retryRow.appendChild(retryBtn);
            repositoriesPanel.appendChild(retryRow);
        }

        if (!isStable) {
            repositoriesPanel.appendChild(buildSwitchBranchesButton(projectId, wid));
        }

        // Notes tab: Description, then Notes.
        panels.notes.appendChild(buildTextFieldSection('Description', 'description', workspace.description, async (description) => {
            await api.workspaces.update(projectId, wid, { description });
            workspace.description = description;
        }));

        panels.notes.appendChild(buildNotesSection(workspace.notes, async (notes) => {
            await api.workspaces.update(projectId, wid, { notes });
        }));

        // Workspace directives — rules rendered into this workspace's AGENTS.md.
        panels.directives.appendChild(buildWorkspaceDirectivesSection(projectId, wid));

        // Workspace custom files — files written into this workspace's folder only.
        panels['custom-files'].appendChild(buildWorkspaceCustomFilesSection(projectId, wid));

        // Start polling countdown when there are repos to update.
        if (tbody && repos.length > 0) {
            startCountdown();
        }
    }).catch((err) => {
        if (!container.isConnected) return;
        clearElement(container);
        const errEl = document.createElement('div');
        errEl.className = 'empty-state';

        const errTitle = document.createElement('h2');
        errTitle.textContent = 'Failed to load workspace';
        errEl.appendChild(errTitle);

        const errMsg = document.createElement('p');
        errMsg.className   = 'text-secondary';
        errMsg.textContent = err.message || 'An unexpected error occurred.';
        errEl.appendChild(errMsg);

        const backLink = document.createElement('a');
        backLink.href      = `#/projects/${encodeURIComponent(projectId)}`;
        backLink.className = 'btn btn-secondary';
        backLink.textContent = '← Back to Project';
        if (_router) {
            backLink.addEventListener('click', (e) => {
                e.preventDefault();
                _router.navigate(`#/projects/${encodeURIComponent(projectId)}`);
            });
        }
        errEl.appendChild(backLink);

        container.appendChild(errEl);
    });

    // Return cleanup so the router can call it on navigation away.
    return cleanup;
}
