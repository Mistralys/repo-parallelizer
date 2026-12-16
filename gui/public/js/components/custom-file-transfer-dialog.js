/**
 * Custom File Transfer Dialog.
 *
 * Modal form for copying or moving a custom file to another owner of the same
 * hierarchy level (another project, or another workspace of the same project).
 * Owner-agnostic: the caller supplies the target choices and the `transfer`
 * call, so the project and the workspace sections share it and a future
 * template source can reuse it.
 *
 * Built on `modal-shell.js` (focus trap, Escape/backdrop cancel, focus
 * restoration). Server rejections are shown inline in a `role="alert"` line
 * and the dialog stays open.
 *
 * @module custom-file-transfer-dialog
 */

import { createModalShell } from './modal-shell.js';
import { createFormField } from './form-helpers.js';

/**
 * @typedef {Object} TransferTarget
 * @property {string}  value - Target owner ID.
 * @property {string}  label - Text shown in the select.
 * @property {boolean} [self] - `true` for the file's own owner: offered for a copy (needs a new path), never for a move.
 */

/**
 * @typedef {Object} TransferDialogOptions
 * @property {{ label: string, directory: string, fileName: string }} file - The normalised source file.
 * @property {string} targetLabel - Field label, e.g. `"Target project"`.
 * @property {TransferTarget[]} targets - Possible target owners.
 * @property {function({ mode: 'copy'|'move', targetId: string, directory: string, fileName: string }): Promise<void>} transfer
 *   Performs the transfer; must reject with an `Error` whose message is shown inline.
 */

/**
 * Open the transfer dialog.
 *
 * @param {TransferDialogOptions} options
 * @returns {Promise<'copy'|'move'|null>} The mode that was performed, or `null` when cancelled.
 */
export function showCustomFileTransferDialog({ file, targetLabel, targets, transfer }) {
    return new Promise((resolve) => {
        const form = document.createElement('form');
        form.noValidate = true;

        const intro = document.createElement('p');
        intro.className = 'modal-body';
        intro.id = 'custom-file-transfer-body';
        intro.textContent = `"${file.label}" — the content and settings are transferred; the path can be changed below.`;
        form.appendChild(intro);

        const modeGroup = createFormField('Action', 'select', 'mode', {
            choices: [
                { value: 'copy', label: 'Copy (keep the original)' },
                { value: 'move', label: 'Move (remove the original)' },
            ],
            value: 'copy',
        });
        const targetGroup = createFormField(targetLabel, 'select', 'target', { required: true });
        const dirGroup = createFormField('Directory', 'text', 'directory', { value: file.directory });
        const nameGroup = createFormField('File name', 'text', 'fileName', { value: file.fileName, required: true });
        form.append(modeGroup, targetGroup, dirGroup, nameGroup);

        const modeSel = modeGroup.querySelector('select');
        const targetSel = targetGroup.querySelector('select');
        const dirInput = dirGroup.querySelector('input');
        const nameInput = nameGroup.querySelector('input');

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
        actions.append(cancelBtn, submitBtn);
        form.appendChild(actions);

        /** Rebuilds the target options for the current mode (a move cannot target its own owner). */
        function syncTargets() {
            const isMove = modeSel.value === 'move';
            const previous = targetSel.value;
            const choices = targets.filter((t) => !(isMove && t.self));
            targetSel.replaceChildren();
            choices.forEach((t) => {
                const opt = document.createElement('option');
                opt.value = t.value;
                opt.textContent = t.self ? `${t.label} (this one)` : t.label;
                targetSel.appendChild(opt);
            });
            // Keep the user's pick; otherwise default to the first *other* owner (the own one is a same-path copy trap).
            const fallback = choices.find((t) => !t.self) ?? choices[0];
            if (choices.some((t) => t.value === previous)) targetSel.value = previous;
            else if (fallback) targetSel.value = fallback.value;
            targetSel.disabled = choices.length === 0;
            submitBtn.disabled = choices.length === 0;
            submitBtn.textContent = isMove ? 'Move' : 'Copy';
            if (choices.length === 0) {
                showError('There is nothing to move the file to.');
            } else {
                hideError();
            }
        }

        function showError(message) {
            errorEl.textContent = message;
            errorEl.hidden = false;
        }
        function hideError() {
            errorEl.textContent = '';
            errorEl.hidden = true;
        }

        function cancel() {
            shell.close();
            resolve(null);
        }

        const shell = createModalShell({
            titleText: 'Copy or Move Custom File',
            ariaLabelledbyId: 'custom-file-transfer-title',
            ariaDescribedbyId: 'custom-file-transfer-body',
            className: 'modal--form',
            onCancel: cancel,
        });
        shell.modal.appendChild(form);

        modeSel.addEventListener('change', syncTargets);
        cancelBtn.addEventListener('click', cancel);

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            if (nameInput.value.trim() === '') {
                showError('File name is required.');
                nameInput.focus();
                return;
            }
            hideError();
            const mode = modeSel.value;
            shell.setBusy(true);
            submitBtn.disabled = true;
            cancelBtn.disabled = true;
            try {
                await transfer({ mode, targetId: targetSel.value, directory: dirInput.value, fileName: nameInput.value });
            } catch (err) {
                showError((err && err.message) || 'Could not transfer the file.');
                shell.setBusy(false);
                submitBtn.disabled = false;
                cancelBtn.disabled = false;
                return;
            }
            shell.close();
            resolve(mode);
        });

        syncTargets();
        shell.mount(targetSel.disabled ? cancelBtn : targetSel);
    });
}
