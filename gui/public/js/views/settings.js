/**
 * Settings View — Repo Parallelizer GUI.
 *
 * Renders a tab shell with two tabs, reachable by deep link:
 *   - **General** (`#/settings`, default) — the four settings sections below
 *     plus the shared Save footer.
 *   - **Storage** (`#/settings/storage`) — project store management, see
 *     `settings-storage.js`. Built lazily on first activation; it has no Save footer.
 *
 * The General tab renders four settings sections:
 *   1. **Git Credentials** — table of labeled per-host credentials (Label, Host, Type,
 *      Details, Actions) with add/inline-edit/delete controls. The add form has a Type
 *      selector: Token (PAT field) or SSH (SSH user and Port fields, no secret). Details
 *      shows a masked token or `user@host[:port]`; the type is plain text in edit mode.
 *   2. **Repositories Refresh Delay** — number input for `gitPollingIntervalSeconds`
 *      with client-side validation (min 10) and save/feedback.
 *   3. **Webserver URL** — text input for the base URL of the local webserver
 *      that serves the workspace repositories, enabling the "Browse" button in
 *      the workspace-detail view.
 *   4. **Notes Display** — number inputs for card height (px) and column count
 *      with client-side range validation and save/feedback.
 *
 * The only side-effect is the Storage tab's in-flight requests; the view returns
 * a cleanup function that stops them from touching a detached DOM tree.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {Object}      _params   - Route params (`tab` on `#/settings/:tab`).
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { APP_NAME_SHORT } from '../utils/constants.js';
import { createFormField, validateRequired } from '../components/form-helpers.js';
import { clearElement } from '../utils/dom.js';
import { buildStorageTab } from './settings-storage.js';
import { buildTabs } from '../components/tabs.js';

// ---------------------------------------------------------------------------
// Credential kind helpers
// ---------------------------------------------------------------------------

/** Display text per credential kind (shown as plain text in the table). */
const KIND_LABELS = { token: 'Token', ssh: 'SSH' };

/** Helper text shown under the SSH fields. */
const SSH_HELPER_TEXT = 'No secret is stored. Git uses your ~/.ssh keys and ssh-agent.';

/** Default SSH user shown as placeholder; the server applies it when omitted. */
const DEFAULT_SSH_USER = 'git';

/**
 * Resolve the kind of a credential; a missing `kind` is a legacy token entry.
 *
 * @param {{ kind?: string }} cred
 * @returns {'token'|'ssh'}
 */
function credentialKind(cred) {
    return cred.kind === 'ssh' ? 'ssh' : 'token';
}

/**
 * Build the Details text for a credential: masked token, or `user@host[:port]`.
 *
 * @param {{ kind?: string, host: string, token?: string, maskedToken?: string, sshUser?: string, sshPort?: number }} cred
 * @returns {string}
 */
function formatCredentialDetails(cred) {
    if (credentialKind(cred) === 'ssh') {
        const port = cred.sshPort ? `:${cred.sshPort}` : '';
        return `${cred.sshUser || DEFAULT_SSH_USER}@${cred.host}${port}`;
    }
    return cred.maskedToken ?? cred.token ?? '';
}

/**
 * Parse a Port input value into a valid port number.
 *
 * @param {string} raw
 * @returns {number|null|undefined} `null` when blank, `undefined` when invalid.
 */
function parsePort(raw) {
    const text = raw.trim();
    if (text === '') return null;
    if (!/^\d+$/.test(text)) return undefined;
    const n = Number(text);
    return n >= 1 && n <= 65535 ? n : undefined;
}

/**
 * Create a Port `<input>` with numeric constraints.
 *
 * @returns {HTMLInputElement}
 */
function createPortInput() {
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'form-input';
    input.setAttribute('inputmode', 'numeric');
    input.min = '1';
    input.max = '65535';
    return input;
}

// ---------------------------------------------------------------------------
// Table rendering
// ---------------------------------------------------------------------------

/**
 * Build the `<thead>` for the credentials table.
 *
 * @returns {HTMLElement}
 */
function buildTableHead() {
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');

    ['Label', 'Host', 'Type', 'Details', 'Actions'].forEach((label) => {
        const th = document.createElement('th');
        th.textContent = label;
        tr.appendChild(th);
    });

    thead.appendChild(tr);
    return thead;
}

/**
 * Build a single `<tr>` for one credential entry.
 *
 * The row starts in read mode. Clicking "Edit" switches the Label cell to an
 * `<input>` and reveals the kind's fields (Token `<input type="password">`, or
 * SSH user and Port inputs). Host and Type are always read-only. Clicking "Save"
 * calls PUT /api/config/credentials with the credential id, `kind` and the
 * updated fields of that kind only.
 *
 * @param {{ id: string, kind?: 'token'|'ssh', label: string, host: string, maskedToken?: string, token?: string, sshUser?: string, sshPort?: number }} cred
 * @param {function(): void} onDeleted  - Callback invoked after a successful
 *   credential deletion. Triggers a full re-render of the credentials table by
 *   calling `renderCredentialsTable()` internally. Not called on error or when
 *   the user cancels the confirmation dialog.
 * @returns {HTMLTableRowElement}
 */
function buildCredentialRow(cred, onDeleted) {
    const tr = document.createElement('tr');
    tr.dataset.credId = cred.id;

    // ---- Label cell (editable) ----
    const labelCell = document.createElement('td');
    labelCell.className = 'cred-label-cell';

    const labelDisplay = document.createElement('span');
    labelDisplay.className = 'cred-label-display';
    labelDisplay.textContent = cred.label;
    labelCell.appendChild(labelDisplay);

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'form-input cred-label-input';
    labelInput.value = cred.label;
    labelInput.hidden = true;
    labelInput.setAttribute('aria-label', `Label for credential ${cred.id}`);
    labelCell.appendChild(labelInput);

    tr.appendChild(labelCell);

    // ---- Host cell (always read-only) ----
    const hostCell = document.createElement('td');
    hostCell.className = 'cred-host-cell';
    hostCell.textContent = cred.host;
    tr.appendChild(hostCell);

    // ---- Type cell (always plain text) ----
    const kind = credentialKind(cred);
    const typeCell = document.createElement('td');
    typeCell.className = 'cred-type-cell';
    typeCell.textContent = KIND_LABELS[kind];
    tr.appendChild(typeCell);

    // ---- Details cell ----
    const detailsCell = document.createElement('td');
    detailsCell.className = 'cred-details-cell text-muted';

    const detailsDisplay = document.createElement('span');
    detailsDisplay.className = 'cred-details-display';
    detailsDisplay.textContent = formatCredentialDetails(cred);
    detailsCell.appendChild(detailsDisplay);

    const editFields = document.createElement('div');
    editFields.className = 'cred-edit-fields';
    editFields.hidden = true;

    let tokenInput = null;
    let sshUserInput = null;
    let sshPortInput = null;

    if (kind === 'ssh') {
        sshUserInput = document.createElement('input');
        sshUserInput.type = 'text';
        sshUserInput.className = 'form-input cred-ssh-user-input';
        sshUserInput.placeholder = DEFAULT_SSH_USER;
        sshUserInput.setAttribute('aria-label', `SSH user for credential ${cred.id}`);
        editFields.appendChild(sshUserInput);

        sshPortInput = createPortInput();
        sshPortInput.classList.add('cred-ssh-port-input');
        sshPortInput.placeholder = '22';
        sshPortInput.setAttribute('aria-label', `Port for credential ${cred.id}`);
        editFields.appendChild(sshPortInput);
    } else {
        tokenInput = document.createElement('input');
        tokenInput.type = 'password';
        tokenInput.className = 'form-input cred-token-input';
        tokenInput.placeholder = 'New token (leave blank to keep current)';
        tokenInput.setAttribute('aria-label', `Token for credential ${cred.id}`);
        editFields.appendChild(tokenInput);
    }
    detailsCell.appendChild(editFields);

    tr.appendChild(detailsCell);

    /** Show or hide the edit-mode fields in place of the read-only details. */
    const setFieldsEditing = (editing) => {
        detailsDisplay.hidden = editing;
        editFields.hidden = !editing;
    };

    // ---- Actions cell ----
    const actionsCell = document.createElement('td');
    actionsCell.className = 'cred-actions-cell';

    // Read-mode buttons
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-secondary btn-sm';
    editBtn.textContent = 'Edit';

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn btn-danger btn-sm';
    deleteBtn.textContent = 'Delete';

    // Edit-mode buttons (hidden initially)
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-primary btn-sm';
    saveBtn.textContent = 'Save';
    saveBtn.hidden = true;

    const cancelEditBtn = document.createElement('button');
    cancelEditBtn.type = 'button';
    cancelEditBtn.className = 'btn btn-secondary btn-sm';
    cancelEditBtn.textContent = 'Cancel';
    cancelEditBtn.hidden = true;

    actionsCell.appendChild(editBtn);
    actionsCell.appendChild(deleteBtn);
    actionsCell.appendChild(saveBtn);
    actionsCell.appendChild(cancelEditBtn);
    tr.appendChild(actionsCell);

    // ---- Inline edit behaviour ----

    // Enter edit mode
    editBtn.addEventListener('click', () => {
        labelDisplay.hidden = true;
        labelInput.hidden = false;
        labelInput.value = cred.label;
        labelInput.focus();
        labelInput.select();

        if (tokenInput) tokenInput.value = '';
        if (sshUserInput) sshUserInput.value = cred.sshUser || '';
        if (sshPortInput) sshPortInput.value = cred.sshPort ? String(cred.sshPort) : '';
        setFieldsEditing(true);

        editBtn.hidden = true;
        deleteBtn.hidden = true;
        saveBtn.hidden = false;
        cancelEditBtn.hidden = false;
    });

    // Cancel edit mode
    cancelEditBtn.addEventListener('click', () => {
        labelInput.hidden = true;
        labelDisplay.hidden = false;

        setFieldsEditing(false);

        editBtn.hidden = false;
        deleteBtn.hidden = false;
        saveBtn.hidden = true;
        cancelEditBtn.hidden = true;
    });

    // Save inline edit
    saveBtn.addEventListener('click', async () => {
        const updatedLabel = labelInput.value.trim();

        // Payload carries only the fields of this credential's kind.
        const updateData = { kind, label: updatedLabel };
        if (kind === 'ssh') {
            const port = parsePort(sshPortInput.value);
            if (port === undefined) {
                showToast('Port must be a whole number between 1 and 65535.', 'error');
                return;
            }
            // `null` clears an optional field on the server.
            updateData.sshUser = sshUserInput.value.trim() || null;
            updateData.sshPort = port;
        } else {
            const updatedToken = tokenInput.value.trim();
            if (updatedToken) {
                updateData.token = updatedToken;
            }
        }

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';

        try {
            await api.config.credentials.update(cred.id, updateData);
            cred.label = updatedLabel;
            labelDisplay.textContent = updatedLabel;
            if (kind === 'ssh') {
                cred.sshUser = updateData.sshUser || undefined;
                cred.sshPort = updateData.sshPort || undefined;
                detailsDisplay.textContent = formatCredentialDetails(cred);
            }
            showToast(`Credential "${updatedLabel}" updated.`, 'success');

            // Return to read mode
            labelInput.hidden = true;
            labelDisplay.hidden = false;
            setFieldsEditing(false);
            editBtn.hidden = false;
            deleteBtn.hidden = false;
            saveBtn.hidden = true;
            cancelEditBtn.hidden = true;
        } catch (err) {
            showToast(err.message || 'Failed to update credential.', 'error');
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save';
        }
    });

    // Allow Enter/Escape in label input
    labelInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveBtn.click();
        } else if (e.key === 'Escape') {
            cancelEditBtn.click();
        }
    });

    // ---- Delete behaviour ----

    deleteBtn.addEventListener('click', async () => {
        // Fetch repositories to check for references to this credential.
        let repos = [];
        try {
            repos = await api.repositories.list();
        } catch {
            // Non-fatal — proceed without count; show generic warning.
        }

        const referencingRepos = Array.isArray(repos)
            ? repos.filter((r) => (r.credentialId || r.CredentialId) === cred.id)
            : [];

        let confirmMessage;
        if (referencingRepos.length > 0) {
            const n = referencingRepos.length;
            const noun = n === 1 ? 'repository' : 'repositories';
            confirmMessage = `Remove credential '${cred.label}'? ${n} ${noun} currently use this credential and will lose their credential association.`;
        } else {
            confirmMessage = `Remove credential '${cred.label}' for host '${cred.host}'? This action cannot be undone.`;
        }

        try {
            await showConfirm('Remove Credential', confirmMessage);
        } catch {
            // User cancelled — do nothing.
            return;
        }

        deleteBtn.disabled = true;
        deleteBtn.textContent = 'Deleting…';

        try {
            await api.config.credentials.remove(cred.id);
            showToast(`Credential "${cred.label}" deleted.`, 'success');
            onDeleted();
        } catch (err) {
            showToast(err.message || 'Failed to delete credential.', 'error');
            deleteBtn.disabled = false;
            deleteBtn.textContent = 'Delete';
        }
    });

    return tr;
}

// ---------------------------------------------------------------------------
// Credentials table rendering
// ---------------------------------------------------------------------------

/**
 * Render a loading indicator into `tableContainer`.
 *
 * @param {HTMLElement} tableContainer
 */
function showLoading(tableContainer) {
    tableContainer.innerHTML = `
        <div class="loading-indicator" aria-live="polite" aria-label="Loading credentials…">
            <span class="spinner" aria-hidden="true"></span>
            <span>Loading credentials…</span>
        </div>
    `;
}

/**
 * Fetch all credentials and render them into `tableContainer`.
 *
 * @param {HTMLElement} tableContainer
 */
async function renderCredentialsTable(tableContainer) {
    showLoading(tableContainer);

    let credentials;
    try {
        credentials = await api.config.credentials.list();
    } catch (err) {
        clearElement(tableContainer);
        const errorP = document.createElement('p');
        errorP.className = 'error-message';
        errorP.setAttribute('role', 'alert');
        errorP.textContent = `Failed to load credentials: ${err.message || 'Unknown error'}`;
        tableContainer.appendChild(errorP);
        return;
    }

    const credList = Array.isArray(credentials) ? credentials : [];

    if (credList.length === 0) {
        tableContainer.innerHTML = `
            <p class="empty-state">No credentials configured. Use the form below to add one.</p>
        `;
        return;
    }

    const table = document.createElement('table');
    table.className = 'credentials-table';
    table.setAttribute('role', 'table');
    table.setAttribute('aria-label', 'Git credentials');

    table.appendChild(buildTableHead());

    const tbody = document.createElement('tbody');

    for (const cred of credList) {
        tbody.appendChild(buildCredentialRow(cred, () => {
            renderCredentialsTable(tableContainer);
        }));
    }

    table.appendChild(tbody);
    clearElement(tableContainer);
    tableContainer.appendChild(table);
}

// ---------------------------------------------------------------------------
// Add credential form
// ---------------------------------------------------------------------------

/**
 * Build the "Add Credential" section with a toggle button and inline form.
 *
 * @param {HTMLElement} tableContainer - Used to trigger a refresh after a successful save.
 * @returns {HTMLElement} The wrapper element containing the toggle button and form.
 */
function buildAddCredentialForm(tableContainer) {
    const section = document.createElement('div');
    section.className = 'add-credential-section';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn btn-primary';
    toggleBtn.textContent = 'Add / Update Credential';

    const formWrapper = document.createElement('div');
    formWrapper.className = 'form-wrapper';
    formWrapper.hidden = true;

    const form = document.createElement('form');
    form.noValidate = true;

    form.appendChild(createFormField('Label', 'text', 'label', {
        placeholder: 'e.g. My GitHub Token',
        required: true,
    }));

    form.appendChild(createFormField('Host', 'text', 'host', {
        placeholder: 'e.g. github.com',
        required: true,
    }));

    form.appendChild(createFormField('Type', 'select', 'kind', {
        choices: [
            { value: 'token', label: 'Token' },
            { value: 'ssh', label: 'SSH (uses your ~/.ssh keys)' },
        ],
    }));

    // ---- Token fields ----
    const tokenFields = document.createElement('div');
    tokenFields.className = 'cred-kind-fields cred-kind-token';
    tokenFields.appendChild(createFormField('Token', 'password', 'token', {
        placeholder: 'Personal access token',
        required: true,
    }));
    form.appendChild(tokenFields);

    // ---- SSH fields ----
    const sshFields = document.createElement('div');
    sshFields.className = 'cred-kind-fields cred-kind-ssh';
    sshFields.hidden = true;
    sshFields.appendChild(createFormField('SSH user', 'text', 'sshUser', {
        placeholder: DEFAULT_SSH_USER,
    }));

    const portGroup = document.createElement('div');
    portGroup.className = 'form-group';
    const portLabel = document.createElement('label');
    portLabel.textContent = 'Port';
    const portInput = createPortInput();
    portInput.name = 'sshPort';
    portInput.id = `field-sshPort-${Math.random().toString(36).slice(2, 7)}`;
    portInput.placeholder = '22';
    portLabel.htmlFor = portInput.id;
    portGroup.appendChild(portLabel);
    portGroup.appendChild(portInput);
    sshFields.appendChild(portGroup);

    const sshHelper = document.createElement('span');
    sshHelper.className = 'hint';
    sshHelper.textContent = SSH_HELPER_TEXT;
    sshFields.appendChild(sshHelper);
    form.appendChild(sshFields);

    const kindSelect = form.querySelector('[name="kind"]');
    const syncKindFields = () => {
        const isSsh = kindSelect.value === 'ssh';
        tokenFields.hidden = isSsh;
        sshFields.hidden = !isSsh;
    };
    kindSelect.addEventListener('change', syncKindFields);

    const actions = document.createElement('div');
    actions.className = 'form-actions';

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'btn btn-primary';
    submitBtn.textContent = 'Add Credential';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';

    actions.appendChild(submitBtn);
    actions.appendChild(cancelBtn);
    form.appendChild(actions);
    formWrapper.appendChild(form);

    section.appendChild(toggleBtn);
    section.appendChild(formWrapper);

    // ---- Behaviour ----

    toggleBtn.addEventListener('click', () => {
        formWrapper.hidden = !formWrapper.hidden;
        if (!formWrapper.hidden) {
            const labelInput = form.querySelector('[name="label"]');
            if (labelInput) labelInput.focus();
        }
    });

    cancelBtn.addEventListener('click', () => {
        form.reset();
        syncKindFields();
        formWrapper.hidden = true;
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        const kind = kindSelect.value === 'ssh' ? 'ssh' : 'token';
        if (!validateRequired(form, kind === 'ssh' ? ['label', 'host'] : ['label', 'host', 'token'])) return;

        const label = form.querySelector('[name="label"]').value.trim();
        const host  = form.querySelector('[name="host"]').value.trim();

        // Payload carries only the selected kind's fields.
        const payload = { kind, label, host };
        if (kind === 'ssh') {
            const sshUser = form.querySelector('[name="sshUser"]').value.trim();
            const port = parsePort(form.querySelector('[name="sshPort"]').value);
            if (port === undefined) {
                showToast('Port must be a whole number between 1 and 65535.', 'error');
                return;
            }
            if (sshUser) payload.sshUser = sshUser;
            if (port !== null) payload.sshPort = port;
        } else {
            payload.token = form.querySelector('[name="token"]').value.trim();
        }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving…';

        try {
            await api.config.credentials.add(payload);
            showToast(`Credential "${label}" added.`, 'success');
            form.reset();
            syncKindFields();
            formWrapper.hidden = true;
            renderCredentialsTable(tableContainer);
        } catch (err) {
            showToast(err.message || 'Failed to add credential.', 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Add Credential';
        }
    });

    return section;
}

// ---------------------------------------------------------------------------
// Credentials section factory
// ---------------------------------------------------------------------------

/**
 * Build the "Git Credentials" settings section.
 *
 * Renders the section heading, description, credentials table (columns:
 * Label, Host, Type, Details, Actions), the "Add / Update Credential" form, and
 * per-row inline edit / delete controls. Kicks off the initial table load.
 *
 * Unlike other `build*Section()` factories, this one does **not** expose a
 * `save()` function. Credentials are saved immediately when the inline form is
 * submitted — they do not participate in the shared "Save Settings" footer
 * button workflow. This is intentional: PATs are sensitive and should be
 * committed on their own, not batched with other settings.
 *
 * Side-effect on mount: `renderCredentialsTable()` is called synchronously
 * inside this factory to initiate the initial async table load. Callers do
 * not need to trigger the first render separately.
 *
 * @returns {{ element: HTMLElement }} The section element, ready to be mounted
 *   in the DOM. **Side-effect:** `renderCredentialsTable()` is called
 *   synchronously as part of this factory to initiate the initial async table
 *   load — callers do not need to trigger the first render separately.
 */
function buildCredentialsSection() {
    const credSection = document.createElement('section');
    credSection.className = 'settings-section';

    const credHeadingRow = document.createElement('div');
    credHeadingRow.className = 'settings-section-heading-row';

    const credHeading = document.createElement('h2');
    credHeading.textContent = 'Git Credentials';
    credHeadingRow.appendChild(credHeading);

    const helpLink = document.createElement('a');
    helpLink.href = '#/docs/git-tokens';
    helpLink.className = 'settings-help-link';
    helpLink.textContent = 'How to set up Git credentials →';
    helpLink.setAttribute('aria-label', 'How to set up Git credentials — documentation');
    credHeadingRow.appendChild(helpLink);

    credSection.appendChild(credHeadingRow);

    const credDescription = document.createElement('p');
    credDescription.textContent =
        'Manage per-host personal access tokens used for authenticating with private repositories. Tokens are stored masked — only the last 4 characters are visible.';
    credSection.appendChild(credDescription);

    const tableContainer = document.createElement('div');
    tableContainer.className = 'credentials-table-container';
    credSection.appendChild(tableContainer);

    credSection.appendChild(buildAddCredentialForm(tableContainer));

    // Initial data load
    renderCredentialsTable(tableContainer);

    return { element: credSection };
}

// ---------------------------------------------------------------------------
// Repositories Refresh Delay section
// ---------------------------------------------------------------------------

/**
 * Build the "Repositories Refresh Delay" section.
 *
 * Fetches the current server-side `gitPollingIntervalSeconds` value on mount,
 * populates a number input, and exposes a `save()` function for the shared
 * settings footer button.
 *
 * @returns {{ element: HTMLElement, save: () => Promise<boolean> }}
 */
function buildRefreshDelaySection() {
    const section = document.createElement('section');
    section.className = 'settings-section refresh-delay-section';

    const heading = document.createElement('h2');
    heading.textContent = 'Repositories Refresh Delay';
    section.appendChild(heading);

    const description = document.createElement('p');
    description.textContent =
        'How often (in seconds) the server polls remote repositories for new commits. ' +
        'Changes take effect immediately — the current polling cycle is restarted with the new interval. ' +
        'Minimum value is 10 seconds.';
    section.appendChild(description);

    // ---- Input row ----
    const inputRow = document.createElement('div');
    inputRow.className = 'refresh-delay-input-row';

    const label = document.createElement('label');
    label.htmlFor = 'refresh-delay-input';
    label.textContent = 'Interval';
    label.className = 'refresh-delay-label';

    const input = document.createElement('input');
    input.type = 'number';
    input.id = 'refresh-delay-input';
    input.name = 'refreshDelay';
    input.className = 'form-input refresh-delay-input';
    input.min = '10';
    // Maximum matches server-side MAX_POLLING_INTERVAL_SECONDS in src/config/config.constants.ts
    input.max = '86400';
    input.step = '1';
    input.placeholder = '30';
    input.setAttribute('aria-label', 'Polling interval in seconds');

    const unitLabel = document.createElement('span');
    unitLabel.className = 'refresh-delay-unit';
    unitLabel.textContent = 'seconds';

    inputRow.appendChild(label);
    inputRow.appendChild(input);
    inputRow.appendChild(unitLabel);
    section.appendChild(inputRow);

    // ---- Inline error message ----
    const errorMsg = document.createElement('p');
    errorMsg.className = 'error-message';
    errorMsg.setAttribute('role', 'alert');
    errorMsg.hidden = true;
    section.appendChild(errorMsg);

    // ---- Populate current value on mount ----
    (async () => {
        try {
            const cfg = await api.config.polling.get();
            if (cfg && typeof cfg.gitPollingIntervalSeconds === 'number') {
                input.value = String(cfg.gitPollingIntervalSeconds);
            }
        } catch {
            // Non-fatal — leave the placeholder in place.
        }
    })();

    // ---- Save function (called by the shared footer button) ----
    async function save() {
        const raw   = input.value.trim();
        const value = Number(raw);

        if (!raw || !Number.isFinite(value) || !Number.isInteger(value) || value < 10) {
            errorMsg.textContent = 'Please enter a whole number of 10 or more.';
            errorMsg.hidden = false;
            input.focus();
            return false;
        }

        if (value > 86400) {
            errorMsg.textContent = 'Please enter a value of 86400 or less (24 hours maximum).';
            errorMsg.hidden = false;
            input.focus();
            return false;
        }

        errorMsg.hidden = true;

        try {
            await api.config.polling.set(value);
            return true;
        } catch (err) {
            showToast(err.message || 'Failed to save refresh delay.', 'error');
            return false;
        }
    }

    return { element: section, save };
}

// ---------------------------------------------------------------------------
// Webserver URL section
// ---------------------------------------------------------------------------

/**
 * Build the "Webserver URL" section.
 *
 * Fetches the current server-side `webserverUrl` value on mount, populates a
 * text input, and exposes a `save()` function for the shared settings footer
 * button.
 *
 * @returns {{ element: HTMLElement, save: () => Promise<boolean> }}
 */
function buildWebserverUrlSection() {
    const section = document.createElement('section');
    section.className = 'settings-section webserver-url-section';

    const heading = document.createElement('h2');
    heading.textContent = 'Webserver URL';
    section.appendChild(heading);

    const description = document.createElement('p');
    description.textContent =
        'Base URL of the local webserver serving your workspace repositories. ' +
        'When set, a "Browse" button appears in the workspace-detail view for each ' +
        'repository. The URL should point to the root of your projects folder ' +
        '(e.g. http://localhost:8080). Leave empty to hide the Browse button.';
    section.appendChild(description);

    // ---- Input row ----
    const inputRow = document.createElement('div');
    inputRow.className = 'webserver-url-input-row';

    const label = document.createElement('label');
    label.htmlFor = 'webserver-url-input';
    label.textContent = 'URL';
    label.className = 'webserver-url-label';

    const input = document.createElement('input');
    input.type = 'url';
    input.id = 'webserver-url-input';
    input.name = 'webserverUrl';
    input.className = 'form-input webserver-url-input';
    input.placeholder = 'http://localhost:8080';
    input.setAttribute('aria-label', 'Webserver base URL');

    inputRow.appendChild(label);
    inputRow.appendChild(input);
    section.appendChild(inputRow);

    // ---- Inline error message ----
    const errorMsg = document.createElement('p');
    errorMsg.className = 'error-message';
    errorMsg.setAttribute('role', 'alert');
    errorMsg.hidden = true;
    section.appendChild(errorMsg);

    // ---- Populate current value on mount ----
    (async () => {
        try {
            const cfg = await api.config.webserverUrl.get();
            if (cfg && typeof cfg.webserverUrl === 'string') {
                input.value = cfg.webserverUrl;
            }
        } catch {
            // Non-fatal — leave the placeholder in place.
        }
    })();

    // ---- Save function (called by the shared footer button) ----
    async function save() {
        errorMsg.hidden = true;

        try {
            await api.config.webserverUrl.set(input.value.trim());
            return true;
        } catch (err) {
            showToast(err.message || 'Failed to save webserver URL.', 'error');
            return false;
        }
    }

    return { element: section, save };
}

// ---------------------------------------------------------------------------
// Notes Display section
// ---------------------------------------------------------------------------

/**
 * Build the "Notes Display" section.
 *
 * Fetches the current `notesCardHeight` and `notesColumns` values from
 * GET /api/config/notes-display on mount, populates number inputs, and
 * exposes a `save()` function for the shared settings footer button.
 *
 * Card height range : 120–800 px (step 10, default 220).
 * Columns range     : 1–6 (step 1, default 2).
 *
 * @returns {{ element: HTMLElement, save: () => Promise<boolean> }}
 */
function buildNotesDisplaySection() {
    const section = document.createElement('section');
    section.className = 'settings-section notes-display-section';

    const heading = document.createElement('h2');
    heading.textContent = 'Notes Display';
    section.appendChild(heading);

    const description = document.createElement('p');
    description.textContent =
        'Control how notes are presented in the Notes view. ' +
        'Card Height sets the pixel height of each note card; ' +
        'Columns sets how many cards appear side-by-side in the grid.';
    section.appendChild(description);

    // ---- Card Height input row ----
    const cardHeightRow = document.createElement('div');
    cardHeightRow.className = 'notes-display-input-row';

    const cardHeightLabel = document.createElement('label');
    cardHeightLabel.htmlFor = 'notes-card-height-input';
    cardHeightLabel.textContent = 'Card Height';
    cardHeightLabel.className = 'notes-display-label';

    const cardHeightInput = document.createElement('input');
    cardHeightInput.type = 'number';
    cardHeightInput.id = 'notes-card-height-input';
    cardHeightInput.name = 'notesCardHeight';
    cardHeightInput.className = 'form-input notes-display-input';
    cardHeightInput.min = '120';
    cardHeightInput.max = '800';
    cardHeightInput.step = '10';
    cardHeightInput.placeholder = '220';
    cardHeightInput.setAttribute('aria-label', 'Note card height in pixels');

    const cardHeightUnit = document.createElement('span');
    cardHeightUnit.className = 'notes-display-unit';
    cardHeightUnit.textContent = 'px';

    cardHeightRow.appendChild(cardHeightLabel);
    cardHeightRow.appendChild(cardHeightInput);
    cardHeightRow.appendChild(cardHeightUnit);
    section.appendChild(cardHeightRow);

    // ---- Card Height inline error ----
    const cardHeightError = document.createElement('p');
    cardHeightError.className = 'error-message';
    cardHeightError.setAttribute('role', 'alert');
    cardHeightError.hidden = true;
    section.appendChild(cardHeightError);

    // ---- Columns input row ----
    const columnsRow = document.createElement('div');
    columnsRow.className = 'notes-display-input-row';

    const columnsLabel = document.createElement('label');
    columnsLabel.htmlFor = 'notes-columns-input';
    columnsLabel.textContent = 'Columns';
    columnsLabel.className = 'notes-display-label';

    const columnsInput = document.createElement('input');
    columnsInput.type = 'number';
    columnsInput.id = 'notes-columns-input';
    columnsInput.name = 'notesColumns';
    columnsInput.className = 'form-input notes-display-input';
    columnsInput.min = '1';
    columnsInput.max = '6';
    columnsInput.step = '1';
    columnsInput.placeholder = '2';
    columnsInput.setAttribute('aria-label', 'Number of columns in the notes grid');

    columnsRow.appendChild(columnsLabel);
    columnsRow.appendChild(columnsInput);
    section.appendChild(columnsRow);

    // ---- Columns inline error ----
    const columnsError = document.createElement('p');
    columnsError.className = 'error-message';
    columnsError.setAttribute('role', 'alert');
    columnsError.hidden = true;
    section.appendChild(columnsError);

    // ---- Populate current values on mount ----
    (async () => {
        try {
            const cfg = await api.config.notesDisplay.get();
            if (cfg && typeof cfg.notesCardHeight === 'number') {
                cardHeightInput.value = String(cfg.notesCardHeight);
            }
            if (cfg && typeof cfg.notesColumns === 'number') {
                columnsInput.value = String(cfg.notesColumns);
            }
        } catch {
            // Non-fatal — leave the placeholders in place.
        }
    })();

    // ---- Save function (called by the shared footer button) ----
    async function save() {
        let valid = true;

        // Validate card height
        const rawHeight  = cardHeightInput.value.trim();
        const heightVal  = Number(rawHeight);

        if (!rawHeight || !Number.isFinite(heightVal) || !Number.isInteger(heightVal) ||
            heightVal < 120 || heightVal > 800) {
            cardHeightError.textContent = 'Please enter a whole number between 120 and 800.';
            cardHeightError.hidden = false;
            valid = false;
        } else {
            cardHeightError.hidden = true;
        }

        // Validate columns
        const rawColumns = columnsInput.value.trim();
        const columnsVal = Number(rawColumns);

        if (!rawColumns || !Number.isFinite(columnsVal) || !Number.isInteger(columnsVal) ||
            columnsVal < 1 || columnsVal > 6) {
            columnsError.textContent = 'Please enter a whole number between 1 and 6.';
            columnsError.hidden = false;
            valid = false;
        } else {
            columnsError.hidden = true;
        }

        if (!valid) {
            // Focus the first invalid field
            if (!cardHeightError.hidden) {
                cardHeightInput.focus();
            } else {
                columnsInput.focus();
            }
            return false;
        }

        try {
            await api.config.notesDisplay.set({
                notesCardHeight: heightVal,
                notesColumns: columnsVal,
            });
            return true;
        } catch (err) {
            showToast(err.message || 'Failed to save notes display settings.', 'error');
            return false;
        }
    }

    return { element: section, save };
}

// ---------------------------------------------------------------------------
// Tab shell
// ---------------------------------------------------------------------------

/** Settings tabs; `hash` is the deep link each tab owns. */
const SETTINGS_TABS = [
    { id: 'general', label: 'General', hash: '#/settings' },
    { id: 'storage', label: 'Storage', hash: '#/settings/storage' },
];

// ---------------------------------------------------------------------------
// View entry point
// ---------------------------------------------------------------------------

/**
 * Build the General tab content: the four settings sections and the shared
 * Save footer. The DOM is exactly what the view rendered before tabs existed.
 *
 * @param {HTMLElement} panel - The General tab panel to fill.
 */
function buildGeneralPanel(panel) {
    // Credentials section
    const credentials = buildCredentialsSection();
    panel.appendChild(credentials.element);

    // ---- Remaining sections ----
    const refreshDelay = buildRefreshDelaySection();
    panel.appendChild(refreshDelay.element);

    const webserverUrl = buildWebserverUrlSection();
    panel.appendChild(webserverUrl.element);

    const notesDisplay = buildNotesDisplaySection();
    panel.appendChild(notesDisplay.element);

    // ---- Form footer ----
    const footer = document.createElement('footer');
    footer.className = 'settings-footer';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-primary';
    saveBtn.textContent = 'Save Settings';
    footer.appendChild(saveBtn);
    panel.appendChild(footer);

    saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';

        try {
            const results = await Promise.all([
                refreshDelay.save(),
                webserverUrl.save(),
                notesDisplay.save(),
            ]);

            if (results.every(Boolean)) {
                showToast('Settings saved.', 'success');
            }
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save Settings';
        }
    });
}

/**
 * Render the Settings view into `container`.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {{ tab?: string }} [params] - Route params; `tab` selects the initial tab
 *   (`general` or `storage`, anything else falls back to `general`).
 * @returns {function(): void} Cleanup function for the Storage tab.
 */
export function renderSettings(container, params) {
    document.title = 'Settings - ' + APP_NAME_SHORT;
    clearElement(container);

    // Page heading
    const heading = document.createElement('h1');
    heading.textContent = 'Settings';
    container.appendChild(heading);

    const requestedTab = params && typeof params.tab === 'string' ? params.tab : 'general';
    const initialTab = SETTINGS_TABS.some((t) => t.id === requestedTab) ? requestedTab : 'general';

    // ---- Tab navigation ----
    const { nav: tabNav, panels } = buildTabs({
        tabs: SETTINGS_TABS,
        activeId: initialTab,
        idPrefix: 'settings-tab',
        ariaLabel: 'Settings sections',
        onSelect: (tabId) => {
            if (tabId === 'storage') ensureStorageTab();
            // replaceState neither fires hashchange nor re-renders the view.
            history.replaceState(null, '', SETTINGS_TABS.find((t) => t.id === tabId).hash);
        },
    });
    container.appendChild(tabNav);

    // ---- General panel (always built) ----
    buildGeneralPanel(panels.general);
    container.appendChild(panels.general);

    // ---- Storage panel (built on first activation) ----
    container.appendChild(panels.storage);
    let storageTab = null;

    function ensureStorageTab() {
        if (storageTab) return;
        storageTab = buildStorageTab();
        panels.storage.appendChild(storageTab.element);
    }

    if (initialTab === 'storage') ensureStorageTab();

    return () => {
        if (storageTab) storageTab.cleanup();
    };
}
