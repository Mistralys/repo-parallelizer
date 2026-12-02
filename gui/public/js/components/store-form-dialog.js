/**
 * Store Create/Edit Dialog.
 *
 * One modal for creating a new folder store (path, ID, name, description) and
 * for editing an existing one (name, description; the ID is immutable).
 * Built on the shared `modal-shell.js` primitive.
 *
 * The description is sent trimmed; an empty description clears it on edit and
 * is omitted on create. Duplicate display names are legal, so the only
 * client-side checks are the required fields and, on create, the kebab-case
 * format of the ID (fast feedback only; the server stays authoritative and its
 * validation messages are shown inside the dialog).
 *
 * Usage:
 *   const summary = await showStoreFormDialog({ mode: 'create' });
 *   const summary = await showStoreFormDialog({ mode: 'edit', store });
 *
 * Rejects with `Error('User cancelled')` on Cancel/Escape/backdrop-click.
 */

import { createModalShell } from './modal-shell.js';
import { createFormField, validateRequired, showFieldError } from './form-helpers.js';
import { api } from '../api.js';
import { KEBAB_CASE_PATTERN } from '../utils/constants.js';

const INVALID_ID_TEXT = 'Use lowercase letters, digits and single hyphens (for example "team-a").';

/**
 * @param {Object} config
 * @param {'create'|'edit'} config.mode
 * @param {{ id: string, name: string, description?: string }} [config.store] - Required for `edit`.
 * @returns {Promise<Object>} The store summary returned by the API.
 */
export function showStoreFormDialog({ mode, store }) {
    return new Promise((resolve, reject) => {
        const isEdit = mode === 'edit';

        const form = document.createElement('form');
        form.noValidate = true;

        if (!isEdit) {
            form.appendChild(createFormField('Folder path', 'text', 'path', {
                required: true,
                placeholder: '/absolute/path/to/store-folder',
                hint: 'Absolute path of the folder that will hold the store (.workspace/).',
            }));
        }

        const idField = createFormField('ID', 'text', 'id', {
            required: !isEdit,
            placeholder: 'kebab-case-id',
            hint: isEdit ? 'The store ID cannot be changed.' : 'Lower-case kebab-case; "default" is reserved.',
            value: isEdit ? store.id : '',
        });
        if (isEdit) idField.querySelector('input').disabled = true;
        form.appendChild(idField);

        form.appendChild(createFormField('Name', 'text', 'name', {
            required: true,
            placeholder: 'Display name',
            value: isEdit ? store.name : '',
        }));

        form.appendChild(createFormField('Description', 'textarea', 'description', {
            placeholder: 'Optional — short description.',
            value: isEdit ? (store.description || '') : '',
            rows: 3,
        }));

        const errorEl = document.createElement('p');
        errorEl.className = 'error-message';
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
        submitBtn.textContent = isEdit ? 'Save' : 'Create';

        actions.appendChild(cancelBtn);
        actions.appendChild(submitBtn);
        form.appendChild(actions);

        function cancel() {
            shell.close();
            reject(new Error('User cancelled'));
        }

        const shell = createModalShell({
            titleText: isEdit ? 'Edit Store' : 'Create Store',
            ariaLabelledbyId: 'store-form-dialog-title',
            className: 'modal--form',
            onCancel: cancel,
        });
        shell.modal.appendChild(form);
        cancelBtn.addEventListener('click', cancel);

        function setBusy(busy) {
            shell.setBusy(busy);
            submitBtn.disabled = busy;
            cancelBtn.disabled = busy;
        }

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            errorEl.hidden = true;

            const required = isEdit ? ['name'] : ['path', 'id', 'name'];
            if (!validateRequired(form, required)) return;

            if (!isEdit) {
                const idInput = form.querySelector('[name="id"]');
                if (!KEBAB_CASE_PATTERN.test(idInput.value.trim())) {
                    showFieldError(idInput.closest('.form-group'), INVALID_ID_TEXT);
                    idInput.focus();
                    return;
                }
            }

            const name = form.querySelector('[name="name"]').value.trim();
            const description = form.querySelector('[name="description"]').value.trim();

            setBusy(true);
            try {
                let result;
                if (isEdit) {
                    result = await api.stores.update(store.id, { name, description });
                } else {
                    result = await api.stores.create({
                        path: form.querySelector('[name="path"]').value.trim(),
                        id: form.querySelector('[name="id"]').value.trim(),
                        name,
                        ...(description ? { description } : {}),
                    });
                }
                shell.close();
                resolve(result);
            } catch (err) {
                errorEl.textContent = err.message || 'Failed to save the store.';
                errorEl.hidden = false;
                setBusy(false);
            }
        });

        shell.mount(form.querySelector('input:not(:disabled)'));
    });
}
