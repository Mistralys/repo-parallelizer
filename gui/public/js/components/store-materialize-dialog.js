/**
 * Store Materialize Dialog.
 *
 * Shows the materialize preview of one store (how each store project's
 * repository references resolve against this machine's repositories), lets
 * the user pick a resolution for blocked, unresolvable and `create` rows, and
 * applies it. The six row statuses are:
 *
 *   - `match`                 the same ID and URL already exist locally
 *   - `aliased`               an alias maps the store ID to a local repository
 *   - `create`                not present locally; will be registered
 *   - `blocked-id-conflict`   the ID exists locally with a different URL
 *   - `blocked-url-conflict`  the URL exists locally under another ID
 *   - `unresolvable`          the reference has no usable URL
 *
 * Resolution controls are prefilled with the server's first suggestion.
 * Blocked and unresolvable rows without a chosen resolution stay blocked; a
 * `create` row sends a resolution only when the user overrides the default.
 *
 * Usage:
 *   await showStoreMaterializeDialog({ store });
 *
 * Resolves with the apply result (or `null` when closed without applying).
 */

import { createModalShell } from './modal-shell.js';
import { api } from '../api.js';
import { clearElement } from '../utils/dom.js';
import { KEBAB_CASE_PATTERN } from '../utils/constants.js';

/** Row status to explanatory text. */
export const MATERIALIZE_STATUS_TEXT = {
    'match': 'Matches a local repository (same ID and URL). Nothing to do.',
    'aliased': 'Mapped to a local repository through an alias. Nothing to do.',
    'create': 'Not registered here yet. It will be registered under the store\'s ID unless you choose otherwise.',
    'blocked-id-conflict': 'Blocked: a local repository already uses this ID with a different URL. Alias it to another local repository or register it under a different ID.',
    'blocked-url-conflict': 'Blocked: this URL is already registered locally under another ID. Alias it to that repository or register it under a different ID.',
    'unresolvable': 'Unresolvable: the reference has no usable clone URL. Alias it to an existing local repository or register it under a different ID.',
};

const ACTION_LABELS = {
    'alias': 'Alias to local repository',
    'create-as': 'Register under local ID',
};

/** Statuses that offer resolution controls. */
const RESOLVABLE = new Set(['create', 'blocked-id-conflict', 'blocked-url-conflict', 'unresolvable']);

/** Inline message shown for a local ID that is not kebab-case. */
const INVALID_LOCAL_ID_TEXT = 'Use lowercase letters, digits and single hyphens (for example "my-app").';

/**
 * Build the resolution controls of one row.
 *
 * @param {Object} row - A `RepositoryResolutionRow`.
 * @param {() => void} [onValidityChange] - Called whenever the validity of the local ID may have changed.
 * @returns {{ element: HTMLElement, getResolution: () => (Object|null), isValid: () => boolean }}
 */
function buildResolutionControls(row, onValidityChange = () => {}) {
    const wrap = document.createElement('div');
    wrap.className = 'store-resolution';

    const allowed = row.allowedActions || [];
    const actionSelect = document.createElement('select');
    actionSelect.className = 'form-select store-resolution-action';
    actionSelect.setAttribute('aria-label', `Resolution for ${row.storeRepositoryId}`);

    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = row.status === 'create' ? 'Register as new (default)' : 'Leave blocked';
    actionSelect.appendChild(noneOpt);

    allowed.forEach((action) => {
        const opt = document.createElement('option');
        opt.value = action;
        opt.textContent = ACTION_LABELS[action] || action;
        actionSelect.appendChild(opt);
    });

    const localInput = document.createElement('input');
    localInput.type = 'text';
    localInput.className = 'form-input store-resolution-local';
    localInput.placeholder = 'local repository ID';
    localInput.setAttribute('aria-label', `Local ID for ${row.storeRepositoryId}`);

    // Prefill from the suggestion (blocked rows only; a create row keeps its default).
    const suggestion = (row.suggestions || [])[0];
    if (suggestion && row.status !== 'create' && allowed.includes(suggestion.action)) {
        actionSelect.value = suggestion.action;
        localInput.value = suggestion.localId;
    }

    const inputError = document.createElement('p');
    inputError.className = 'error-message store-resolution-error';
    inputError.setAttribute('role', 'alert');
    inputError.hidden = true;

    /** A hidden or empty local ID is ignored; a non-empty one must be kebab-case. */
    function isValid() {
        const value = localInput.value.trim();
        return actionSelect.value === '' || value === '' || KEBAB_CASE_PATTERN.test(value);
    }

    function syncInput() {
        localInput.hidden = actionSelect.value === '';
        const valid = isValid();
        inputError.hidden = valid;
        inputError.textContent = valid ? '' : INVALID_LOCAL_ID_TEXT;
        localInput.setAttribute('aria-invalid', valid ? 'false' : 'true');
        onValidityChange();
    }
    actionSelect.addEventListener('change', syncInput);
    localInput.addEventListener('input', syncInput);
    syncInput();

    wrap.appendChild(actionSelect);
    wrap.appendChild(localInput);
    wrap.appendChild(inputError);

    return {
        element: wrap,
        isValid,
        getResolution() {
            const action = actionSelect.value;
            const localId = localInput.value.trim();
            if (action === '' || localId === '') return null;
            return { storeRepositoryId: row.storeRepositoryId, action, localId };
        },
    };
}

/**
 * Render the apply result.
 *
 * @param {HTMLElement} target
 * @param {Object} result - A `MaterializeApplyResult`.
 */
function renderResult(target, result) {
    clearElement(target);

    const table = document.createElement('table');
    table.className = 'store-materialize-result';
    const thead = document.createElement('thead');
    const hr = document.createElement('tr');
    ['Store repository', 'Outcome', 'Local ID / reason'].forEach((t) => {
        const th = document.createElement('th');
        th.textContent = t;
        hr.appendChild(th);
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    (result.rows || []).forEach((r) => {
        const tr = document.createElement('tr');
        tr.dataset.outcome = r.outcome;
        [r.storeRepositoryId, r.outcome, r.localId || r.reason || ''].forEach((t) => {
            const td = document.createElement('td');
            td.textContent = t;
            tr.appendChild(td);
        });
        tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    target.appendChild(table);

    if (result.regenerateError) {
        const p = document.createElement('p');
        p.className = 'error-message';
        p.setAttribute('role', 'alert');
        p.textContent = `Regeneration did not run: ${result.regenerateError}`;
        target.appendChild(p);
    }

    const notSetUp = result.notSetUp || [];
    if (notSetUp.length > 0) {
        const p = document.createElement('p');
        p.className = 'store-materialize-notsetup';
        p.textContent = 'Workspaces still to be set up on this machine: ' +
            notSetUp.map((w) => `${w.projectId}/${w.workspaceId}`).join(', ') + '.';
        target.appendChild(p);
    }
}

/**
 * @param {Object} config
 * @param {{ id: string, name: string }} config.store
 * @returns {Promise<Object|null>}
 */
export function showStoreMaterializeDialog({ store }) {
    return new Promise((resolve) => {
        let applied = null;
        let controls = [];
        let previewReady = false;

        const body = document.createElement('div');
        body.className = 'store-materialize-body';

        const loading = document.createElement('p');
        loading.className = 'text-muted';
        loading.textContent = 'Loading preview…';
        body.appendChild(loading);

        const errorEl = document.createElement('p');
        errorEl.className = 'error-message';
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden = true;

        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'btn btn-secondary';
        closeBtn.textContent = 'Close';
        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'btn btn-primary';
        applyBtn.textContent = 'Apply';
        applyBtn.disabled = true;
        actions.appendChild(closeBtn);
        actions.appendChild(applyBtn);

        let destroyed = false;
        function close() {
            destroyed = true;
            shell.close();
            resolve(applied);
        }

        const shell = createModalShell({
            titleText: `Materialize: ${store.name}`,
            ariaLabelledbyId: 'store-materialize-dialog-title',
            className: 'modal--form modal--wide',
            onCancel: close,
        });
        shell.modal.appendChild(body);
        shell.modal.appendChild(errorEl);
        shell.modal.appendChild(actions);
        closeBtn.addEventListener('click', close);

        /** Apply stays disabled while any resolution carries an invalid local ID. */
        function syncApplyEnabled() {
            applyBtn.disabled = !previewReady || controls.some((c) => !c.isValid());
        }

        function renderPreview(preview) {
            clearElement(body);
            controls = [];

            const help = document.createElement('p');
            help.className = 'hint';
            help.textContent = preview.help || '';
            if (preview.help) body.appendChild(help);

            (preview.warnings || []).forEach((w) => {
                const p = document.createElement('p');
                p.className = 'store-materialize-warning';
                p.textContent = `${w.storeRepositoryId}: ${w.message}`;
                body.appendChild(p);
            });

            const rowCount = (preview.projects || []).reduce((n, p) => n + p.rows.length, 0);
            if (rowCount === 0) {
                const empty = document.createElement('p');
                empty.className = 'empty-state';
                empty.textContent = 'No repository references in this store.';
                body.appendChild(empty);
                return;
            }

            (preview.projects || []).forEach((project) => {
                if (project.rows.length === 0) return;
                const h = document.createElement('h3');
                h.textContent = project.projectId;
                body.appendChild(h);

                const table = document.createElement('table');
                table.className = 'store-materialize-table';
                const thead = document.createElement('thead');
                const hr = document.createElement('tr');
                ['Repository', 'URL', 'Status', 'Resolution'].forEach((t) => {
                    const th = document.createElement('th');
                    th.textContent = t;
                    hr.appendChild(th);
                });
                thead.appendChild(hr);
                table.appendChild(thead);

                const tbody = document.createElement('tbody');
                project.rows.forEach((row) => {
                    const tr = document.createElement('tr');
                    tr.dataset.status = row.status;
                    tr.dataset.storeRepositoryId = row.storeRepositoryId;

                    const idTd = document.createElement('td');
                    idTd.textContent = row.storeRepositoryId;
                    const urlTd = document.createElement('td');
                    urlTd.textContent = row.reference.Url || '';
                    const statusTd = document.createElement('td');
                    const badge = document.createElement('span');
                    badge.className = `store-status-badge store-resolution-status store-resolution-status--${row.status}`;
                    badge.textContent = row.status;
                    statusTd.appendChild(badge);
                    const explain = document.createElement('p');
                    explain.className = 'hint store-resolution-explanation';
                    explain.textContent = MATERIALIZE_STATUS_TEXT[row.status] || '';
                    statusTd.appendChild(explain);

                    const resTd = document.createElement('td');
                    if (RESOLVABLE.has(row.status) && (row.allowedActions || []).length > 0) {
                        const ctl = buildResolutionControls(row, syncApplyEnabled);
                        controls.push(ctl);
                        resTd.appendChild(ctl.element);
                    } else {
                        resTd.textContent = row.localId ? `→ ${row.localId}` : '—';
                    }

                    [idTd, urlTd, statusTd, resTd].forEach((td) => tr.appendChild(td));
                    tbody.appendChild(tr);
                });
                table.appendChild(tbody);
                body.appendChild(table);
            });

            previewReady = true;
            syncApplyEnabled();
        }

        applyBtn.addEventListener('click', async () => {
            errorEl.hidden = true;
            const resolutions = controls.map((c) => c.getResolution()).filter(Boolean);

            applyBtn.disabled = true;
            closeBtn.disabled = true;
            shell.setBusy(true);
            try {
                applied = await api.stores.materializeApply(store.id, resolutions);
                if (destroyed) return;
                renderResult(body, applied);
                applyBtn.hidden = true;
            } catch (err) {
                if (destroyed) return;
                errorEl.textContent = err.message || 'Could not materialize the store.';
                errorEl.hidden = false;
                syncApplyEnabled();
            } finally {
                closeBtn.disabled = false;
                shell.setBusy(false);
            }
        });

        shell.mount(closeBtn);

        api.stores.materializePreview(store.id).then((preview) => {
            if (destroyed) return;
            renderPreview(preview);
        }).catch((err) => {
            if (destroyed) return;
            clearElement(body);
            errorEl.textContent = err.message || 'Could not load the materialize preview.';
            errorEl.hidden = false;
        });
    });
}
