/**
 * Store Connect Dialog.
 *
 * Trust-gated flow for connecting an existing folder store:
 *   1. enter the folder path and request a preview (nothing is registered);
 *   2. review the preview (name, description, directive counts, executable
 *      files, repository URLs, local-state notice, ID conflicts);
 *   3. tick "I trust this store" (the Connect button stays disabled until then);
 *   4. connect. A server conflict (for example a project ID already held by
 *      another store) is shown inside the dialog.
 *
 * Usage:
 *   const summary = await showStoreConnectDialog();
 *
 * Rejects with `Error('User cancelled')` on Cancel/Escape/backdrop-click.
 */

import { createModalShell } from './modal-shell.js';
import { createFormField, validateRequired } from './form-helpers.js';
import { buildStoreTrustWarning } from './store-trust-warning.js';
import { api } from '../api.js';
import { clearElement } from '../utils/dom.js';

/**
 * Build a `<dl>`-less summary line "Label: value".
 *
 * @param {string} label
 * @param {string} value
 * @returns {HTMLParagraphElement}
 */
function buildFact(label, value) {
    const p = document.createElement('p');
    p.className = 'store-preview-fact';
    const strong = document.createElement('strong');
    strong.textContent = `${label}: `;
    p.appendChild(strong);
    p.appendChild(document.createTextNode(value));
    return p;
}

/**
 * Build a titled list; returns `null` when there are no items.
 *
 * @param {string} title
 * @param {string[]} items
 * @returns {HTMLElement|null}
 */
function buildList(title, items) {
    if (items.length === 0) return null;
    const wrap = document.createElement('div');
    const heading = document.createElement('p');
    heading.className = 'store-preview-list-title';
    heading.textContent = title;
    wrap.appendChild(heading);
    const ul = document.createElement('ul');
    ul.className = 'store-preview-list';
    items.forEach((text) => {
        const li = document.createElement('li');
        li.textContent = text;
        ul.appendChild(li);
    });
    wrap.appendChild(ul);
    return wrap;
}

/**
 * Build the hint explaining how to resolve a project ID conflict.
 *
 * @returns {HTMLParagraphElement}
 */
function buildConflictHint() {
    const p = document.createElement('p');
    p.className = 'store-conflict-hint hint';
    p.textContent = 'To resolve this, rename the conflicting project in its current store '
        + '(open the project and use Rename), then connect this store again. '
        + 'You can delete the renamed project afterwards once you no longer need it.';
    return p;
}

/**
 * Render a store preview into `target` (replacing its content).
 *
 * @param {HTMLElement} target
 * @param {Object} preview - A `StorePreview` as returned by `api.stores.preview`.
 */
export function renderStorePreview(target, preview) {
    clearElement(target);

    target.appendChild(buildFact('Name', preview.marker.name));
    if (preview.marker.description) {
        target.appendChild(buildFact('Description', preview.marker.description));
    }
    target.appendChild(buildFact('ID', preview.marker.id));
    target.appendChild(buildFact('Status', preview.status));

    const projects = preview.projects || [];
    if (projects.length === 0) {
        target.appendChild(buildFact('Projects', 'none'));
    }
    projects.forEach((project) => {
        const box = document.createElement('div');
        box.className = 'store-preview-project';

        const title = document.createElement('p');
        title.className = 'store-preview-project-title';
        title.textContent = `${project.name} (${project.id})`;
        box.appendChild(title);

        box.appendChild(buildFact(
            'Directives',
            `${project.directives.project} project-wide, ${project.directives.workspaces} across workspaces`,
        ));

        const executables = (project.customFiles || [])
            .filter((f) => f.executable)
            .map((f) => `${f.path} (${f.label})`);
        const execList = buildList('Executable files', executables);
        if (execList) box.appendChild(execList);

        const autoRuns = (project.customFiles || []).filter((f) => f.autoExecuting);
        if (autoRuns.length > 0) {
            const list = buildList('Auto-runs', autoRuns.map((f) => `${f.path} (${f.label})`));
            if (list) {
                list.classList.add('store-preview-auto-runs');
                const badge = document.createElement('span');
                badge.className = 'store-status-badge store-status-badge--auto-runs';
                badge.textContent = 'auto-runs';
                badge.title = 'This file is a configuration file that tools run automatically.';
                list.insertBefore(badge, list.firstChild);
                box.appendChild(list);
            }
        }

        const repoList = buildList(
            'Repositories to be cloned',
            (project.repositories || []).map((r) => `${r.name || r.id}: ${r.url}`),
        );
        if (repoList) box.appendChild(repoList);

        target.appendChild(box);
    });

    const conflictList = buildList(
        'Project ID conflicts',
        (preview.conflicts || []).map((c) => `${c.projectId} is already held by store "${c.ownerStoreId}"`),
    );
    if (conflictList) {
        target.appendChild(conflictList);
        target.appendChild(buildConflictHint());
    }

    const problemList = buildList('Problems', (preview.problems || []).map((p) => p.message));
    if (problemList) target.appendChild(problemList);

    const notice = document.createElement('p');
    notice.className = 'store-preview-local-state hint';
    notice.textContent = preview.hasLocalState
        ? 'This machine already has local state for this store (notes, activity, repository aliases); connecting restores it.'
        : 'Notes, activity and repository aliases stay on this machine and are never written to the store.';
    target.appendChild(notice);
}

/**
 * @returns {Promise<Object>} The connected store summary.
 */
export function showStoreConnectDialog() {
    return new Promise((resolve, reject) => {
        let previewedPath = null;

        const form = document.createElement('form');
        form.noValidate = true;

        const pathField = createFormField('Folder path', 'text', 'path', {
            required: true,
            placeholder: '/absolute/path/to/store-folder',
        });
        form.appendChild(pathField);

        const previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'btn btn-secondary';
        previewBtn.textContent = 'Preview';
        form.appendChild(previewBtn);

        const previewEl = document.createElement('div');
        previewEl.className = 'store-preview';
        previewEl.hidden = true;
        form.appendChild(previewEl);

        const connectBtn = document.createElement('button');
        connectBtn.type = 'submit';
        connectBtn.className = 'btn btn-primary';
        connectBtn.textContent = 'Connect';
        connectBtn.disabled = true;

        const trust = buildStoreTrustWarning({
            onChange: () => syncConnectButton(),
        });
        trust.element.hidden = true;
        form.appendChild(trust.element);

        const errorEl = document.createElement('p');
        errorEl.className = 'error-message';
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden = true;
        form.appendChild(errorEl);

        const conflictHintEl = buildConflictHint();
        conflictHintEl.hidden = true;
        form.appendChild(conflictHintEl);

        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-secondary';
        cancelBtn.textContent = 'Cancel';
        actions.appendChild(cancelBtn);
        actions.appendChild(connectBtn);
        form.appendChild(actions);

        let busy = false;

        function syncConnectButton() {
            connectBtn.disabled = busy || previewedPath === null || !trust.isAcknowledged();
        }

        function showError(message) {
            errorEl.textContent = message;
            errorEl.hidden = !message;
            conflictHintEl.hidden = !/already (in use|held)/i.test(message || '');
        }

        function cancel() {
            shell.close();
            reject(new Error('User cancelled'));
        }

        const shell = createModalShell({
            titleText: 'Connect Store',
            ariaLabelledbyId: 'store-connect-dialog-title',
            className: 'modal--form',
            onCancel: cancel,
        });
        shell.modal.appendChild(form);
        cancelBtn.addEventListener('click', cancel);

        function setBusy(next) {
            busy = next;
            shell.setBusy(next);
            previewBtn.disabled = next;
            cancelBtn.disabled = next;
            syncConnectButton();
        }

        const pathInput = pathField.querySelector('input');

        // A changed path invalidates the previous preview and acknowledgement.
        pathInput.addEventListener('input', () => {
            if (previewedPath !== null && pathInput.value.trim() !== previewedPath) {
                previewedPath = null;
                previewEl.hidden = true;
                trust.element.hidden = true;
                trust.checkbox.checked = false;
                syncConnectButton();
            }
        });

        previewBtn.addEventListener('click', async () => {
            showError('');
            if (!validateRequired(form, ['path'])) return;
            const path = pathInput.value.trim();

            setBusy(true);
            try {
                const preview = await api.stores.preview(path);
                renderStorePreview(previewEl, preview);
                previewEl.hidden = false;
                trust.element.hidden = false;
                trust.checkbox.checked = false;
                previewedPath = path;
            } catch (err) {
                previewedPath = null;
                previewEl.hidden = true;
                trust.element.hidden = true;
                showError(err.message || 'Could not preview the folder.');
            } finally {
                setBusy(false);
            }
        });

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (previewedPath === null || !trust.isAcknowledged()) return;
            showError('');

            setBusy(true);
            try {
                const summary = await api.stores.connect(previewedPath, true);
                shell.close();
                resolve(summary);
            } catch (err) {
                showError(err.message || 'Could not connect the store.');
                setBusy(false);
            }
        });

        shell.mount(pathInput);
    });
}
