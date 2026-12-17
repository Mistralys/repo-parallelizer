/**
 * Custom File "Save as template" Dialog.
 *
 * Modal form that saves a custom file as a new file template in a store the
 * user picks. The file's label and path are shown as read-only text; the
 * only input is the store select. Owner-agnostic: the caller supplies the
 * store choices and the `save` call, so the project and the workspace
 * sections share it.
 *
 * Built on `modal-shell.js` (focus trap, Escape/backdrop cancel, focus
 * restoration). Server rejections are shown inline in a `role="alert"` line
 * and the dialog stays open.
 *
 * @module custom-file-save-as-template-dialog
 */

import { createModalShell } from './modal-shell.js';
import { createFormField } from './form-helpers.js';

/**
 * @typedef {Object} SaveAsTemplateOptions
 * @property {{ label: string }} file - The normalised source file.
 * @property {string} path - The file's workspace-relative path, shown as read-only text.
 * @property {Array<{ value: string, label: string }>} stores - Writable, ready stores to choose from.
 * @property {string} [defaultStoreId] - Preselected store (when present in `stores`).
 * @property {function(string): Promise<Object>} save - Saves into the chosen store ID; must reject with an
 *   `Error` whose message is shown inline. Resolves with the created template.
 */

/**
 * Open the save-as-template dialog.
 *
 * @param {SaveAsTemplateOptions} options
 * @returns {Promise<{ storeId: string, storeLabel: string, template: Object }|null>}
 *   The store that was saved to and the created template, or `null` when cancelled.
 */
export function showCustomFileSaveAsTemplateDialog({ file, path, stores, defaultStoreId, save }) {
    return new Promise((resolve) => {
        const form = document.createElement('form');
        form.noValidate = true;

        const intro = document.createElement('p');
        intro.className = 'modal-body';
        intro.id = 'custom-file-save-as-template-body';
        intro.textContent = 'Saves a copy of this file as a reusable template. The template stays independent of the file.';
        form.appendChild(intro);

        form.appendChild(buildReadOnlyFact('File', file.label));
        form.appendChild(buildReadOnlyFact('Path', path));

        const storeGroup = createFormField('Store', 'select', 'store', {
            required: true,
            choices: stores.map((s) => ({ value: s.value, label: s.label })),
            value: stores.some((s) => s.value === defaultStoreId) ? defaultStoreId : stores[0]?.value,
        });
        form.appendChild(storeGroup);
        const storeSel = storeGroup.querySelector('select');

        const errorEl = document.createElement('p');
        errorEl.className = 'form-error';
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden = true;
        form.appendChild(errorEl);

        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-secondary';
        cancelBtn.textContent = 'Cancel';
        const submitBtn = document.createElement('button');
        submitBtn.type = 'submit';
        submitBtn.className = 'btn btn-primary';
        submitBtn.textContent = 'Save';
        actions.append(cancelBtn, submitBtn);
        form.appendChild(actions);

        function showError(message) {
            errorEl.textContent = message;
            errorEl.hidden = false;
        }

        if (stores.length === 0) {
            storeSel.disabled = true;
            submitBtn.disabled = true;
            showError('No writable store is available.');
        }

        function cancel() {
            shell.close();
            resolve(null);
        }

        const shell = createModalShell({
            titleText: 'Save as Template',
            ariaLabelledbyId: 'custom-file-save-as-template-title',
            ariaDescribedbyId: 'custom-file-save-as-template-body',
            className: 'modal--form',
            onCancel: cancel,
        });
        shell.modal.appendChild(form);
        cancelBtn.addEventListener('click', cancel);

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (storeSel.disabled) return;
            errorEl.textContent = '';
            errorEl.hidden = true;
            const storeId = storeSel.value;
            shell.setBusy(true);
            submitBtn.disabled = true;
            cancelBtn.disabled = true;
            let template;
            try {
                template = await save(storeId);
            } catch (err) {
                showError((err && err.message) || 'Could not save the template.');
                shell.setBusy(false);
                submitBtn.disabled = false;
                cancelBtn.disabled = false;
                return;
            }
            shell.close();
            const chosen = stores.find((s) => s.value === storeId);
            resolve({ storeId, storeLabel: chosen ? chosen.label : storeId, template });
        });

        shell.mount(storeSel.disabled ? cancelBtn : storeSel);
    });
}

/**
 * A labelled read-only text line.
 *
 * @param {string} label
 * @param {string} value
 * @returns {HTMLElement}
 */
function buildReadOnlyFact(label, value) {
    const p = document.createElement('p');
    p.className = 'modal-body';
    const strong = document.createElement('strong');
    strong.textContent = `${label}: `;
    p.append(strong, document.createTextNode(value));
    return p;
}
