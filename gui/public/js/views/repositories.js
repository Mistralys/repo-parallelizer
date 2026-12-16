/**
 * Repositories View — Repo Parallelizer GUI.
 *
 * Renders a full CRUD management page for all registered repositories:
 *   - Table listing all repositories (selection checkbox, ID, Name, URL, Description, Credential).
 *   - Leading checkbox column with a tri-state select-all; the selection survives refreshes.
 *   - "Change credential… ({count})" toolbar button opening the credential switch wizard
 *     for the selected repositories.
 *   - "+ Add Repository" button opening the create/edit modal in create mode.
 *   - Edit button per row opening the same modal in edit mode.
 *   - Delete per row with a confirmation dialog.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {Object}      _params   - Route params (none for this route).
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { showRepositoryModal } from '../components/repository-modal.js';
import { showCredentialSwitchWizard } from '../components/credential-switch-wizard.js';
import { normaliseRepo } from '../utils/normalise.js';
import { clearElement, buildCredentialBadge } from '../utils/dom.js';
import { APP_NAME_SHORT } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Table rendering
// ---------------------------------------------------------------------------

/**
 * Build the `<thead>` element for the repository table.
 *
 * @param {HTMLInputElement} selectAllCheckbox - Tri-state select-all checkbox for the leading column.
 * @returns {HTMLElement}
 */
function buildTableHead(selectAllCheckbox) {
    const thead = document.createElement('thead');
    const tr    = document.createElement('tr');

    const selectTh = document.createElement('th');
    selectTh.className = 'repo-select-cell';
    selectTh.appendChild(selectAllCheckbox);
    tr.appendChild(selectTh);

    ['ID', 'Name', 'URL', 'Description', 'Credential', 'Sync', 'Actions'].forEach((label) => {
        const th = document.createElement('th');
        th.textContent = label;
        tr.appendChild(th);
    });

    thead.appendChild(tr);
    return thead;
}

// ---------------------------------------------------------------------------
// Description truncation
// ---------------------------------------------------------------------------

/** Maximum number of characters shown inline in the Description column before truncating. */
const DESCRIPTION_TRUNCATE_LENGTH = 60;

/**
 * Truncate `text` to `DESCRIPTION_TRUNCATE_LENGTH` characters, appending an
 * ellipsis when truncated. The full, untruncated text is expected to be set
 * separately as a `title` attribute so it remains available on hover.
 *
 * @param {string} text
 * @returns {string}
 */
function truncateDescription(text) {
    if (text.length <= DESCRIPTION_TRUNCATE_LENGTH) return text;
    return `${text.slice(0, DESCRIPTION_TRUNCATE_LENGTH).trimEnd()}…`;
}

/**
 * Build the "Sync" column badge for a repository row, reflecting whether
 * workspace info sync is enabled. Sourced entirely from the already-
 * normalised `repo.infoSync?.enabled` field (see `utils/normalise.js`), so
 * rendering the list never issues a per-row `info-sync` status request.
 *
 * State is never conveyed by colour alone: the badge carries the visible
 * text "On"/"Off" in addition to its `aria-label`.
 *
 * @param {boolean} enabled
 * @returns {HTMLSpanElement}
 */
function buildSyncBadge(enabled) {
    const span = document.createElement('span');
    if (enabled) {
        span.className   = 'sync-badge sync-badge--on';
        span.textContent = 'On';
        span.setAttribute('aria-label', 'Workspace info sync enabled');
    } else {
        span.className   = 'sync-badge sync-badge--off';
        span.textContent = 'Off';
        span.setAttribute('aria-label', 'Workspace info sync off');
    }
    return span;
}

/**
 * Build a single `<tr>` for one repository.
 *
 * The row starts in read mode.  The Name cell renders as a clickable `<a>`
 * link navigating to `#/repositories/:id`.  Clicking Edit opens the
 * create/edit modal in edit mode, pre-filled with the row's current data.
 * Clicking Delete shows a confirmation dialog and calls the API on confirm.
 *
 * @param {{ id: string, name: string, url: string, description: string }} repo
 * @param {function(): void} onChanged - Callback to refresh the table after a change (edit save or delete).
 * @param {{ checked: boolean, onToggle: function(boolean): void }} selection - Selection state and callback for the row checkbox.
 * @returns {HTMLTableRowElement}
 */
function buildRepoRow(repo, onChanged, selection) {
    const tr = document.createElement('tr');
    tr.dataset.repoId = repo.id;

    // ---- Selection cell ----
    const selectCell = document.createElement('td');
    selectCell.className = 'repo-select-cell';
    const checkbox = document.createElement('input');
    checkbox.type      = 'checkbox';
    checkbox.className = 'repo-select-checkbox';
    checkbox.checked   = selection.checked;
    checkbox.setAttribute('aria-label', `Select ${repo.name || repo.id}`);
    checkbox.addEventListener('change', () => selection.onToggle(checkbox.checked));
    checkbox.addEventListener('click', (e) => e.stopPropagation());
    selectCell.appendChild(checkbox);
    tr.appendChild(selectCell);

    // ---- ID cell (read-only) ----
    const idCell = document.createElement('td');
    idCell.className = 'repo-id-cell text-muted';
    idCell.textContent = repo.id;
    tr.appendChild(idCell);

    // ---- Name cell ----
    const nameCell = document.createElement('td');
    nameCell.className = 'repo-name-cell';

    const nameLink = document.createElement('a');
    nameLink.className = 'repo-name-display repo-name-link';
    nameLink.href      = `#/repositories/${encodeURIComponent(repo.id)}`;
    nameLink.textContent = repo.name || '—';
    nameCell.appendChild(nameLink);

    tr.appendChild(nameCell);

    // ---- URL cell (read-only) ----
    const urlCell = document.createElement('td');
    urlCell.className = 'repo-url-cell';
    const urlLink = document.createElement('a');
    urlLink.href      = repo.url;
    urlLink.textContent = repo.url;
    urlLink.target    = '_blank';
    urlLink.rel       = 'noopener noreferrer';
    urlLink.className = 'repo-url-link';
    urlCell.appendChild(urlLink);
    tr.appendChild(urlCell);

    // ---- Description cell (truncated, full text on hover) ----
    const descriptionCell = document.createElement('td');
    descriptionCell.className = 'repo-description-cell';
    if (repo.description) {
        descriptionCell.textContent = truncateDescription(repo.description);
        descriptionCell.title = repo.description;
    } else {
        descriptionCell.textContent = '—';
    }
    tr.appendChild(descriptionCell);

    // ---- Credential status cell ----
    const credentialCell = document.createElement('td');
    credentialCell.className = 'repo-credential-cell';
    credentialCell.appendChild(buildCredentialBadge(repo.credentialId));
    tr.appendChild(credentialCell);

    // ---- Sync status cell ----
    const syncCell = document.createElement('td');
    syncCell.className = 'repo-sync-cell';
    syncCell.appendChild(buildSyncBadge(Boolean(repo.infoSync?.enabled)));
    tr.appendChild(syncCell);

    // ---- Actions cell ----
    const actionsCell = document.createElement('td');
    actionsCell.className = 'repo-actions-cell';

    const editBtn = document.createElement('button');
    editBtn.type      = 'button';
    editBtn.className = 'btn btn-secondary btn-sm';
    editBtn.textContent = 'Edit';

    const deleteBtn = document.createElement('button');
    deleteBtn.type      = 'button';
    deleteBtn.className = 'btn btn-danger btn-sm';
    deleteBtn.textContent = 'Delete';

    actionsCell.appendChild(editBtn);
    actionsCell.appendChild(deleteBtn);
    tr.appendChild(actionsCell);

    // -------------------------------------------------------------------------
    // Behaviour
    // -------------------------------------------------------------------------

    // Edit via modal
    editBtn.addEventListener('click', async () => {
        try {
            await showRepositoryModal({ mode: 'edit', repo });
        } catch {
            // User cancelled — do nothing.
            return;
        }
        onChanged();
    });

    // Delete with confirmation
    deleteBtn.addEventListener('click', async () => {
        try {
            await showConfirm(
                'Delete Repository',
                `Delete "${repo.name || repo.id}"? This repository will be removed from all projects. This action cannot be undone.`,
            );
        } catch {
            // User cancelled — do nothing.
            return;
        }

        deleteBtn.disabled = true;
        deleteBtn.textContent = 'Deleting…';

        try {
            await api.repositories.delete(repo.id);
            showToast(`Repository "${repo.name || repo.id}" deleted.`, 'success');
            onChanged();
        } catch (err) {
            showToast(err.message || 'Failed to delete repository.', 'error');
            deleteBtn.disabled = false;
            deleteBtn.textContent = 'Delete';
        }
    });

    return tr;
}

// ---------------------------------------------------------------------------
// Repository list rendering
// ---------------------------------------------------------------------------

/**
 * Render a loading indicator into `tableContainer`.
 *
 * @param {HTMLElement} tableContainer
 */
function showLoading(tableContainer) {
    tableContainer.innerHTML = `
        <div class="loading-indicator" aria-live="polite" aria-label="Loading repositories…">
            <span class="spinner" aria-hidden="true"></span>
            <span>Loading repositories…</span>
        </div>
    `;
}

/** Visible reason shown next to the toolbar button while nothing is selected. */
const CHANGE_CREDENTIAL_REASON = 'Select one or more repositories';

/**
 * Build the toolbar holding the "Change credential… (n)" button. The button is
 * created once and never replaced; `update(count)` only changes its label and
 * `aria-disabled` state, so it stays focusable and keeps focus across refreshes.
 *
 * @param {function(): void} onClick - Invoked when clicked with a non-empty selection.
 * @returns {{ element: HTMLElement, button: HTMLButtonElement, update: function(number): void }}
 */
function buildSelectionToolbar(onClick) {
    const element = document.createElement('div');
    element.className = 'repositories-toolbar';

    const button = document.createElement('button');
    button.type      = 'button';
    button.className = 'btn btn-secondary';
    element.appendChild(button);

    const reason = document.createElement('span');
    reason.className = 'text-muted repositories-toolbar-reason';
    reason.id        = 'repositories-change-credential-reason';
    element.appendChild(reason);

    button.addEventListener('click', () => {
        if (button.getAttribute('aria-disabled') === 'true') return;
        onClick();
    });

    function update(count) {
        button.textContent = `Change credential… (${count})`;
        if (count === 0) {
            button.setAttribute('aria-disabled', 'true');
            button.setAttribute('aria-describedby', reason.id);
            reason.textContent = CHANGE_CREDENTIAL_REASON;
        } else {
            button.removeAttribute('aria-disabled');
            button.removeAttribute('aria-describedby');
            reason.textContent = '';
        }
    }
    update(0);

    return { element, button, update };
}

/**
 * Fetch all repositories and render them into `tableContainer`.
 * On success renders a `<table>`; on failure shows an error state.
 *
 * @param {HTMLElement} tableContainer - Element to render the table into.
 * @param {Set<string>} selected       - Selected repository IDs; pruned of IDs that no longer exist.
 * @param {function(): void} onSelectionChange - Called whenever the selection changes or is pruned.
 */
async function renderRepoTable(tableContainer, selected, onSelectionChange) {
    showLoading(tableContainer);

    let repos;
    try {
        repos = await api.repositories.list();
    } catch (err) {
        clearElement(tableContainer);
        const errMsg = document.createElement('div');
        errMsg.className = 'empty-state error-state';
        errMsg.textContent = `Failed to load repositories: ${err.message}`;
        tableContainer.appendChild(errMsg);
        showToast(err.message || 'Failed to load repositories.', 'error');
        return;
    }

    clearElement(tableContainer);

    if (!Array.isArray(repos) || repos.length === 0) {
        selected.clear();
        onSelectionChange();
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = 'No repositories registered. Use the "Add Repository" button to add one.';
        tableContainer.appendChild(empty);
        return;
    }

    const normalised = repos.map((raw) => normaliseRepo(raw));
    const existingIds = new Set(normalised.map((r) => r.id));
    for (const id of [...selected]) {
        if (!existingIds.has(id)) selected.delete(id);
    }

    const selectAll = document.createElement('input');
    selectAll.type      = 'checkbox';
    selectAll.className = 'repo-select-all';
    selectAll.setAttribute('aria-label', 'Select all repositories');

    const rowCheckboxes = [];

    function syncSelectAll() {
        const count = selected.size;
        selectAll.checked       = count > 0 && count === normalised.length;
        selectAll.indeterminate = count > 0 && count < normalised.length;
    }

    selectAll.addEventListener('change', () => {
        const check = selectAll.checked;
        normalised.forEach((r) => { if (check) selected.add(r.id); else selected.delete(r.id); });
        rowCheckboxes.forEach((cb) => { cb.checked = check; });
        syncSelectAll();
        onSelectionChange();
    });

    const table = document.createElement('table');
    table.className = 'data-table repositories-table';
    table.appendChild(buildTableHead(selectAll));

    const tbody = document.createElement('tbody');
    normalised.forEach((repo) => {
        const tr = buildRepoRow(repo, () => renderRepoTable(tableContainer, selected, onSelectionChange), {
            checked: selected.has(repo.id),
            onToggle: (checked) => {
                if (checked) selected.add(repo.id); else selected.delete(repo.id);
                syncSelectAll();
                onSelectionChange();
            },
        });
        rowCheckboxes.push(tr.querySelector('.repo-select-checkbox'));
        tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    tableContainer.appendChild(table);
    syncSelectAll();
    onSelectionChange();
}

// ---------------------------------------------------------------------------
// Add Repository button
// ---------------------------------------------------------------------------

/**
 * Build the "+ Add Repository" button, opening the create/edit modal in
 * create mode. On success, `onSuccess` is called so the caller can
 * re-render the table.
 *
 * @param {function(): void} onSuccess
 * @returns {HTMLElement}
 */
function buildAddRepoButton(onSuccess) {
    const addBtn = document.createElement('button');
    addBtn.type      = 'button';
    addBtn.className = 'btn btn-primary';
    addBtn.textContent = '+ Add Repository';

    addBtn.addEventListener('click', async () => {
        try {
            await showRepositoryModal({ mode: 'create' });
        } catch {
            // User cancelled — do nothing.
            return;
        }
        onSuccess();
    });

    return addBtn;
}

// ---------------------------------------------------------------------------
// Public export — view function
// ---------------------------------------------------------------------------

/**
 * Render the Repositories view.
 *
 * @param {HTMLElement} container - The `#app` root element.
 * @param {Object}      _params   - Route params (unused).
 */
export async function renderRepositories(container, _params) {
    document.title = 'Repositories - ' + APP_NAME_SHORT;

    // -----------------------------------------------------------------------
    // Page header
    // -----------------------------------------------------------------------
    const header = document.createElement('div');
    header.className = 'page-header';

    const title = document.createElement('h1');
    title.textContent = 'Repositories';
    header.appendChild(title);

    container.appendChild(header);

    // -----------------------------------------------------------------------
    // Selection toolbar
    // -----------------------------------------------------------------------
    /** @type {Set<string>} */
    const selected = new Set();

    const toolbar = buildSelectionToolbar(() => {
        showCredentialSwitchWizard({
            repositoryIds: [...selected],
            onClosed: async ({ applied }) => {
                if (applied) selected.clear();
                await renderRepoTable(tableContainer, selected, onSelectionChange);
                toolbar.button.focus();
            },
        });
    });
    container.appendChild(toolbar.element);

    function onSelectionChange() {
        toolbar.update(selected.size);
    }

    // -----------------------------------------------------------------------
    // Table container
    // -----------------------------------------------------------------------
    const tableContainer = document.createElement('div');
    tableContainer.className = 'repositories-table-container';
    container.appendChild(tableContainer);

    // -----------------------------------------------------------------------
    // Add Repository button
    // -----------------------------------------------------------------------
    const addBtn = buildAddRepoButton(() => {
        renderRepoTable(tableContainer, selected, onSelectionChange);
    });
    container.appendChild(addBtn);

    // -----------------------------------------------------------------------
    // Initial load
    // -----------------------------------------------------------------------
    await renderRepoTable(tableContainer, selected, onSelectionChange);
}
