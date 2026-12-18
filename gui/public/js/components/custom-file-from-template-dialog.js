/**
 * Custom File "New from template" Dialog.
 *
 * Modal form that copies a file template into a project or workspace as an
 * independent custom file. Owner-agnostic: the caller supplies the templates
 * and the `resolve`, `loadContent` and `submit` calls, so the project and the
 * workspace sections share it.
 *
 * Built on `modal-shell.js` (focus trap, Escape/backdrop cancel, focus
 * restoration to the opening button). DOM and focus order: template select,
 * directory, file name, notices, content preview, review checkbox, actions.
 *
 * Risk handling lives on the server: after every template or path change the
 * dialog asks the (advisory, read-only) resolve route what the copy would
 * be and shows the answer. It contains no path classifier. Responses that
 * arrive out of order are ignored. The submit route re-resolves and stays the
 * only gate; its rejection is shown inline. The dialog decides on the error's
 * machine-readable `code` (`risk-acknowledgement-required`, `variable-usage`),
 * never on message text. A `variable-usage` rejection (the template content
 * uses variable commands incorrectly) lists every issue persistently, keeps
 * Create disabled and is cleared when another template is chosen.
 *
 * @module custom-file-from-template-dialog
 */

import { createModalShell } from './modal-shell.js';
import { createFormField } from './form-helpers.js';

/** Default delay between the last edit and the resolve call. */
export const RESOLVE_DEBOUNCE_MS = 300;

/**
 * @typedef {Object} TemplateChoice
 * @property {string} id
 * @property {string} storeId
 * @property {string} storeLabel - Display name of the template's store.
 * @property {string} label
 * @property {string} directory - Default directory of the template.
 * @property {string} fileName - Default file name of the template.
 */

/**
 * @typedef {Object} ResolveResult
 * @property {string} directory
 * @property {string} fileName
 * @property {{ executable: boolean, autoExecuting: boolean, crossStore: boolean }} notices
 * @property {boolean} riskAcknowledgementRequired
 */

/**
 * @typedef {Object} FromTemplateDialogOptions
 * @property {string} contextLabel - What the copy goes into, e.g. `Project "My Project"`.
 * @property {TemplateChoice[]} templates
 * @property {Array<{ id: string, name: string }>} [unavailableStores] - Stores that could not be read.
 * @property {function(TemplateChoice, { directory?: string, fileName?: string }): Promise<ResolveResult>} resolve
 * @property {function(TemplateChoice): Promise<string>} loadContent - Template content for the preview.
 * @property {function({ templateStoreId: string, templateId: string, directory?: string, fileName?: string, acknowledgeRisk?: boolean }): Promise<Object>} submit
 *   Must reject with an `Error` (carrying `status`, `code` and `issues` where known) whose message is shown inline.
 * @property {number} [debounceMs] - Resolve debounce; defaults to {@link RESOLVE_DEBOUNCE_MS}.
 */

/**
 * Open the dialog.
 *
 * @param {FromTemplateDialogOptions} options
 * @returns {Promise<Object|null>} The created custom file (with `notices`), or `null` when cancelled.
 */
export function showCustomFileFromTemplateDialog({
    contextLabel,
    templates,
    unavailableStores = [],
    resolve: resolveTemplate,
    loadContent,
    submit,
    debounceMs = RESOLVE_DEBOUNCE_MS,
}) {
    return new Promise((resolvePromise) => {
        const hasTemplates = templates.length > 0;

        const form = document.createElement('form');
        form.noValidate = true;

        const intro = document.createElement('p');
        intro.className = 'modal-body';
        intro.id = 'custom-file-from-template-body';
        intro.textContent = `${contextLabel} — the template is copied as an independent custom file; later changes to the template do not reach it.`;

        // Live notices: one polite region, always present so updates are announced.
        const notices = document.createElement('div');
        notices.className = 'template-notices';
        notices.setAttribute('aria-live', 'polite');
        notices.setAttribute('aria-atomic', 'true');

        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-secondary';
        cancelBtn.textContent = hasTemplates ? 'Cancel' : 'Close';
        const submitBtn = document.createElement('button');
        submitBtn.type = 'submit';
        submitBtn.className = 'btn btn-primary';
        submitBtn.textContent = 'Create';

        form.appendChild(intro);

        let templateSel = null;
        let dirInput = null;
        let nameInput = null;
        let previewEl = null;
        let ackGroup = null;
        let ackBox = null;
        let ackHint = null;

        if (hasTemplates) {
            templateSel = createFormField('Template', 'select', 'template', { required: true });
            const sel = templateSel.querySelector('select');
            buildTemplateOptions(sel, templates);
            const dirGroup = createFormField('Directory', 'text', 'directory');
            const nameGroup = createFormField('File name', 'text', 'fileName', { required: true });
            dirInput = dirGroup.querySelector('input');
            nameInput = nameGroup.querySelector('input');

            const previewLabel = document.createElement('p');
            previewLabel.className = 'form-label';
            previewLabel.id = 'custom-file-from-template-preview-label';
            previewLabel.textContent = 'Content (read-only preview)';
            previewEl = document.createElement('div');
            previewEl.className = 'scroll-region template-preview';
            previewEl.tabIndex = 0;
            previewEl.setAttribute('role', 'region');
            previewEl.setAttribute('aria-labelledby', previewLabel.id);
            const pre = document.createElement('pre');
            pre.className = 'template-preview-content';
            previewEl.appendChild(pre);

            ackGroup = document.createElement('div');
            ackGroup.className = 'form-group template-ack';
            ackGroup.hidden = true;
            const ackLabel = document.createElement('label');
            ackBox = document.createElement('input');
            ackBox.type = 'checkbox';
            ackBox.name = 'acknowledgeRisk';
            ackLabel.append(ackBox, ' I have reviewed this template and want to copy it.');
            ackHint = document.createElement('p');
            ackHint.className = 'hint';
            ackHint.id = 'custom-file-from-template-ack-hint';
            ackHint.textContent = 'This template comes from a folder store and would run code or configuration automatically. Review it above and tick the box to enable Create.';
            ackBox.setAttribute('aria-describedby', ackHint.id);
            ackGroup.append(ackLabel, ackHint);

            form.append(templateSel, dirGroup, nameGroup, notices, previewLabel, previewEl, ackGroup);
        } else {
            form.appendChild(notices);
        }

        const errorEl = document.createElement('p');
        errorEl.className = 'form-error';
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden = true;
        form.appendChild(errorEl);

        // Persistent explanation of a `variable-usage` rejection (separate from the transient error line).
        const usageEl = document.createElement('div');
        usageEl.className = 'template-variable-usage form-error';
        usageEl.setAttribute('role', 'alert');
        usageEl.hidden = true;
        form.appendChild(usageEl);

        actions.append(cancelBtn);
        if (hasTemplates) actions.append(submitBtn);
        form.appendChild(actions);

        const shell = createModalShell({
            titleText: 'New Custom File from Template',
            ariaLabelledbyId: 'custom-file-from-template-title',
            ariaDescribedbyId: 'custom-file-from-template-body',
            className: 'modal--wide',
            onCancel: cancel,
        });
        shell.modal.appendChild(form);

        // ------------------------------------------------------------------
        // State
        // ------------------------------------------------------------------
        let resolveSeq = 0;
        let previewSeq = 0;
        let debounceTimer = null;
        let ackRequired = false;
        let conflict = false; // a 409: the store is unavailable
        let variableUsage = false; // the template content uses variable commands incorrectly
        let busy = false;
        let destroyed = false;

        const select = () => (templateSel ? templateSel.querySelector('select') : null);
        const current = () => {
            const sel = select();
            return sel ? templates.find((t) => optionKey(t) === sel.value) ?? null : null;
        };

        function showError(message) {
            errorEl.textContent = message;
            errorEl.hidden = false;
        }
        function hideError() {
            errorEl.textContent = '';
            errorEl.hidden = true;
        }

        /**
         * Shows the variable-usage explanation: one entry per issue with its line.
         *
         * @param {Error & { issues?: Array<{ message: string, line?: number, column?: number, variable?: string }> }} err
         */
        function showVariableUsage(err) {
            variableUsage = true;
            const heading = document.createElement('p');
            heading.textContent = 'This template cannot be copied: its content uses variable commands incorrectly. Fix the template, or choose another one.';
            const issues = Array.isArray(err && err.issues) ? err.issues : [];
            const nodes = [heading];
            if (issues.length > 0) {
                const list = document.createElement('ul');
                for (const issue of issues) {
                    const li = document.createElement('li');
                    const where = issue.line !== undefined ? `Line ${issue.line}: ` : '';
                    const name = issue.variable ? ` (${issue.variable})` : '';
                    li.textContent = `${where}${issue.message}${name}`;
                    list.appendChild(li);
                }
                nodes.push(list);
            } else if (err && err.message) {
                const p = document.createElement('p');
                p.textContent = err.message;
                nodes.push(p);
            }
            usageEl.replaceChildren(...nodes);
            usageEl.hidden = false;
        }

        function clearVariableUsage() {
            variableUsage = false;
            usageEl.replaceChildren();
            usageEl.hidden = true;
        }

        function renderNotices(resolution) {
            const lines = [];
            if (resolution) {
                if (resolution.notices.executable) {
                    lines.push('[EXECUTABLE] The copy will be written as an executable file.');
                }
                if (resolution.notices.autoExecuting) {
                    lines.push('[AUTO-RUN CONFIG] The copy is a configuration file that tools run automatically.');
                }
                if (resolution.notices.crossStore) {
                    lines.push('This template comes from another store than the project; it is copied in full and keeps no link to its source.');
                }
            }
            if (unavailableStores.length > 0) {
                lines.push(`Unavailable stores (their templates are not listed): ${unavailableStores.map((s) => s.name || s.id).join(', ')}.`);
            }
            notices.replaceChildren(...lines.map((text) => {
                const p = document.createElement('p');
                p.className = 'template-notice';
                p.textContent = text;
                return p;
            }));
        }

        /** Recomputes the checkbox visibility and the Create button state. */
        function syncControls() {
            if (!hasTemplates) return;
            ackGroup.hidden = !ackRequired;
            const needsAck = ackRequired && !ackBox.checked;
            submitBtn.disabled = busy || conflict || variableUsage || current() === null || needsAck;
            if (needsAck) submitBtn.setAttribute('aria-describedby', ackHint.id);
            else submitBtn.removeAttribute('aria-describedby');
        }

        function describeConflict(template, err) {
            const store = template ? template.storeLabel : 'the store';
            return `The store "${store}" is unavailable: ${(err && err.message) || 'it could not be read.'}`;
        }

        // ------------------------------------------------------------------
        // Resolve (advisory, debounced, stale-safe)
        // ------------------------------------------------------------------
        async function runResolve() {
            const template = current();
            if (!template) return;
            const seq = ++resolveSeq;
            const overrides = {};
            if (dirInput.value.trim() !== '') overrides.directory = dirInput.value;
            if (nameInput.value.trim() !== '') overrides.fileName = nameInput.value;
            try {
                const result = await resolveTemplate(template, overrides);
                if (destroyed || seq !== resolveSeq) return;
                conflict = false;
                hideError();
                ackRequired = result.riskAcknowledgementRequired === true;
                renderNotices(result);
            } catch (err) {
                if (destroyed || seq !== resolveSeq) return;
                if (err && err.status === 409) {
                    conflict = true;
                    showError(describeConflict(template, err));
                } else if (err && err.code === 'variable-usage') {
                    conflict = false;
                    hideError();
                    showVariableUsage(err);
                } else {
                    conflict = false;
                    showError((err && err.message) || 'Could not check the template.');
                }
                ackRequired = false;
                renderNotices(null);
            }
            syncControls();
        }

        function scheduleResolve() {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(runResolve, debounceMs);
        }

        async function loadPreview() {
            const template = current();
            const pre = previewEl.querySelector('pre');
            if (!template) {
                pre.textContent = '';
                return;
            }
            const seq = ++previewSeq;
            pre.textContent = 'Loading…';
            try {
                const content = await loadContent(template);
                if (destroyed || seq !== previewSeq) return;
                pre.textContent = content;
            } catch (err) {
                if (destroyed || seq !== previewSeq) return;
                if (err && err.status === 409) {
                    conflict = true;
                    showError(describeConflict(template, err));
                    syncControls();
                }
                pre.textContent = '';
            }
        }

        function onTemplateChange() {
            const template = current();
            if (!template) return;
            dirInput.value = template.directory;
            nameInput.value = template.fileName;
            ackBox.checked = false;
            ackRequired = false;
            conflict = false;
            hideError();
            clearVariableUsage();
            syncControls();
            clearTimeout(debounceTimer);
            runResolve();
            loadPreview();
        }

        // ------------------------------------------------------------------
        // Close / submit
        // ------------------------------------------------------------------
        function finish(value) {
            destroyed = true;
            clearTimeout(debounceTimer);
            shell.close();
            resolvePromise(value);
        }

        function cancel() {
            finish(null);
        }

        cancelBtn.addEventListener('click', cancel);

        if (hasTemplates) {
            select().addEventListener('change', onTemplateChange);
            dirInput.addEventListener('input', scheduleResolve);
            nameInput.addEventListener('input', scheduleResolve);
            ackBox.addEventListener('change', syncControls);

            form.addEventListener('submit', async (event) => {
                event.preventDefault();
                const template = current();
                if (!template || submitBtn.disabled) return;
                if (nameInput.value.trim() === '') {
                    showError('File name is required.');
                    nameInput.focus();
                    return;
                }
                hideError();
                busy = true;
                shell.setBusy(true);
                cancelBtn.disabled = true;
                syncControls();
                const payload = {
                    templateStoreId: template.storeId,
                    templateId: template.id,
                    directory: dirInput.value,
                    fileName: nameInput.value,
                };
                if (ackRequired && ackBox.checked) payload.acknowledgeRisk = true;
                try {
                    const created = await submit(payload);
                    finish(created ?? {});
                    return;
                } catch (err) {
                    const message = (err && err.message) || 'Could not create the custom file.';
                    if (err && err.status === 409) {
                        conflict = true;
                        showError(describeConflict(template, err));
                    } else if (err && err.code === 'variable-usage') {
                        showVariableUsage(err);
                    } else {
                        showError(message);
                        // The server demands a review the preview did not announce: reveal the checkbox.
                        if (err && err.code === 'risk-acknowledgement-required' && !ackRequired) {
                            ackRequired = true;
                            ackBox.checked = false;
                        }
                    }
                }
                busy = false;
                shell.setBusy(false);
                cancelBtn.disabled = false;
                syncControls();
            });
        }

        // ------------------------------------------------------------------
        // Initial state
        // ------------------------------------------------------------------
        if (hasTemplates) {
            shell.mount(select());
            onTemplateChange();
        } else {
            const empty = document.createElement('p');
            empty.className = 'empty-state-inline text-secondary';
            empty.append('There are no templates yet. ');
            const link = document.createElement('a');
            link.href = '#/templates';
            link.textContent = 'Create one on the Templates page';
            link.addEventListener('click', () => cancel());
            empty.append(link, '.');
            form.insertBefore(empty, notices);
            renderNotices(null);
            shell.mount(cancelBtn);
        }
    });
}

/**
 * Stable `<option>` value of a template (the ID alone is only unique per store).
 *
 * @param {TemplateChoice} t
 * @returns {string}
 */
function optionKey(t) {
    return `${t.storeId}\u0000${t.id}`;
}

/**
 * Fill the select with one `<optgroup>` per store; each option names its store too.
 *
 * @param {HTMLSelectElement} sel
 * @param {TemplateChoice[]} templates
 */
function buildTemplateOptions(sel, templates) {
    sel.replaceChildren();
    const groups = new Map();
    for (const t of templates) {
        if (!groups.has(t.storeId)) {
            const group = document.createElement('optgroup');
            group.label = t.storeLabel;
            groups.set(t.storeId, group);
            sel.appendChild(group);
        }
        const opt = document.createElement('option');
        opt.value = optionKey(t);
        opt.textContent = `${t.label} (${t.storeLabel})`;
        groups.get(t.storeId).appendChild(opt);
    }
    if (sel.options.length > 0) sel.selectedIndex = 0;
}
