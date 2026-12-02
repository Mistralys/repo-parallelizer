# GUI - Architecture Components
_SOURCE: Reusable UI components and utilities_
# Reusable UI components and utilities
```
// Structure of documents
└── gui/
    └── public/
        └── js/
            └── components/
                ├── branch-quick-switch.js
                ├── confirm-dialog.js
                ├── directive-list-editor.js
                ├── file-definition-editor.js
                ├── form-helpers.js
                ├── health-alert.js
                ├── info-commit-dialog.js
                ├── modal-shell.js
                ├── nav-badge.js
                ├── repo-status-cells.js
                ├── repository-info-import-modal.js
                ├── repository-modal.js
                ├── status-badge.js
                ├── store-connect-dialog.js
                ├── store-form-dialog.js
                ├── store-materialize-dialog.js
                ├── store-trust-warning.js
                ├── theme-toggle.js
                ├── toast.js
            └── utils/
                └── constants.js
                └── dom.js
                └── nav-highlight.js
                └── normalise.js
                └── time.js

```
###  Path: `/gui/public/js/components/branch-quick-switch.js`

```js
/**
 * Branch Quick Switch Component.
 *
 * Shows an inline popover anchored below a branch cell, letting the user pick
 * an existing local branch or type a new name, then switch that single
 * repository immediately — without navigating to the full branch-switch wizard.
 *
 * Usage:
 *   import { showBranchQuickSwitch } from './components/branch-quick-switch.js';
 *
 *   const result = await showBranchQuickSwitch({
 *     anchorEl: triggerButton,
 *     projectId: 'my-project',
 *     wid: 'DEV',
 *     repoId: 'my-repo',
 *     currentBranch: 'main',
 *   });
 *   if (result.switched) doRefresh();
 *
 * @module branch-quick-switch
 */

import { api }       from '../api.js';
import { showToast } from './toast.js';
import { clearElement } from '../utils/dom.js';

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

/**
 * Show the branch quick-switch popover anchored below `anchorEl`.
 *
 * Fetches available branches for the workspace via `api.branches.list()`,
 * renders a filterable list with an editable input, and calls
 * `api.branches.switch()` when the user confirms.
 *
 * @param {object}      options
 * @param {HTMLElement} options.anchorEl      - Element below which the popover is anchored.
 * @param {string}      options.projectId     - Parent project ID.
 * @param {string}      options.wid           - Workspace ID.
 * @param {string}      options.repoId        - Repository ID to switch.
 * @param {string}      options.currentBranch - Currently checked-out branch name.
 * @returns {Promise<{ switched: boolean, newBranch?: string }>}
 *   Resolves with `{ switched: true, newBranch }` on a successful switch,
 *   or `{ switched: false }` when cancelled or on error.
 */
export function showBranchQuickSwitch({ anchorEl, projectId, wid, repoId, currentBranch }) {
    return new Promise((resolve) => {
        // ------------------------------------------------------------------
        // Backdrop — transparent fixed overlay that catches outside clicks
        // ------------------------------------------------------------------
        const backdrop = document.createElement('div');
        backdrop.className = 'branch-quick-switch-backdrop';

        // ------------------------------------------------------------------
        // Popover container
        // ------------------------------------------------------------------
        const popover = document.createElement('div');
        popover.className = 'branch-quick-switch';
        popover.setAttribute('role', 'dialog');
        popover.setAttribute('aria-modal', 'true');
        popover.setAttribute('aria-label', 'Quick branch switch');

        document.body.appendChild(backdrop);
        document.body.appendChild(popover);

        // Reposition on scroll (any ancestor) and window resize.
        window.addEventListener('scroll', positionPopover, { capture: true, passive: true });
        window.addEventListener('resize', positionPopover, { passive: true });

        // Position below anchor immediately (re-positioned after content loads)
        positionPopover();

        // Show loading spinner while branch data is fetched
        const loadingSpinner = document.createElement('span');
        loadingSpinner.className = 'spinner';
        loadingSpinner.setAttribute('aria-hidden', 'true');
        popover.appendChild(loadingSpinner);

        // ------------------------------------------------------------------
        // Helpers
        // ------------------------------------------------------------------

        /**
         * Position the popover below the anchor element.
         * Flips above when there is not enough space below the viewport.
         */
        function positionPopover() {
            const rect        = anchorEl.getBoundingClientRect();
            const scrollY     = window.scrollY || document.documentElement.scrollTop;
            const scrollX     = window.scrollX || document.documentElement.scrollLeft;
            const popoverH    = popover.offsetHeight || 280; // estimate before content
            const spaceBelow  = window.innerHeight - rect.bottom;

            if (spaceBelow < popoverH + 8 && rect.top > popoverH + 8) {
                // Flip above anchor
                popover.style.top = `${rect.top + scrollY - popoverH - 4}px`;
            } else {
                popover.style.top = `${rect.bottom + scrollY + 4}px`;
            }
            popover.style.left = `${rect.left + scrollX}px`;
        }

        /** Remove popover and backdrop from the DOM; detach global listeners. */
        function cleanup() {
            document.removeEventListener('keydown', onKeydown);
            window.removeEventListener('scroll', positionPopover, { capture: true });
            window.removeEventListener('resize', positionPopover);
            if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
            if (popover.parentNode) popover.parentNode.removeChild(popover);
        }

        /** Dismiss without switching. */
        function dismiss() {
            cleanup();
            resolve({ switched: false });
        }

        function onKeydown(e) {
            if (e.key === 'Escape') {
                e.preventDefault();
                dismiss();
                return;
            }
            // Tab focus trap — keep focus cycling within the popover.
            if (e.key === 'Tab') {
                const focusable = Array.from(
                    popover.querySelectorAll('button:not([disabled]), input:not([disabled])'),
                );
                if (focusable.length === 0) return;
                const first = focusable[0];
                const last  = focusable[focusable.length - 1];
                if (e.shiftKey) {
                    if (document.activeElement === first) {
                        e.preventDefault();
                        last.focus();
                    }
                } else {
                    if (document.activeElement === last) {
                        e.preventDefault();
                        first.focus();
                    }
                }
            }
        }

        backdrop.addEventListener('click', dismiss);
        document.addEventListener('keydown', onKeydown);

        // ------------------------------------------------------------------
        // Fetch available branches
        // ------------------------------------------------------------------
        api.branches.list(projectId, wid).then((branchData) => {
            // Clear loading spinner
            clearElement(popover);

            // Only show local branches in the list; typing still allows any name.
            const allBranches   = (branchData && branchData.branches && branchData.branches[repoId]) || [];
            const localBranches = allBranches.filter((b) => !b.isRemote);

            // ---- Text input (pre-filled with current branch) ----
            const input = document.createElement('input');
            input.type  = 'text';
            input.className = 'form-input';
            input.value = currentBranch;
            input.setAttribute('spellcheck', 'false');
            input.setAttribute('autocomplete', 'off');
            input.setAttribute('aria-label', 'Branch name');

            // ---- Filterable branch list ----
            const list = document.createElement('ul');
            list.className = 'branch-quick-switch-list';
            list.setAttribute('aria-label', 'Available branches');

            /**
             * Re-render the branch list applying a case-insensitive substring
             * filter. Shows all branches when `filter` is empty.
             *
             * @param {string} filter
             */
            function renderList(filter) {
                clearElement(list);
                const f       = filter.toLowerCase();
                const visible = f
                    ? localBranches.filter((b) => b.name.toLowerCase().includes(f))
                    : localBranches;

                visible.forEach((branch) => {
                    const li = document.createElement('li');
                    if (branch.name === currentBranch) {
                        li.className = 'current';
                    }

                    const nameSpan = document.createElement('span');
                    nameSpan.textContent = branch.name;
                    li.appendChild(nameSpan);

                    if (branch.name === currentBranch) {
                        const hint = document.createElement('span');
                        hint.className   = 'branch-current-hint';
                        hint.textContent = ' (current)';
                        li.appendChild(hint);
                    }

                    // Clicking a list item populates the input
                    li.addEventListener('click', () => {
                        input.value = branch.name;
                        input.focus();
                    });

                    list.appendChild(li);
                });
            }

            renderList('');

            // Keep list in sync with typed input
            input.addEventListener('input', () => renderList(input.value));

            // ---- Inline error message ----
            const errorEl = document.createElement('div');
            errorEl.className = 'form-error';
            errorEl.setAttribute('aria-live', 'polite');
            errorEl.hidden = true;

            // ---- Action buttons ----
            const actions   = document.createElement('div');
            actions.className = 'form-actions';

            const switchBtn = document.createElement('button');
            switchBtn.type      = 'button';
            switchBtn.className = 'btn btn-primary btn-sm';
            switchBtn.textContent = 'Switch';

            const cancelBtn = document.createElement('button');
            cancelBtn.type      = 'button';
            cancelBtn.className = 'btn btn-secondary btn-sm';
            cancelBtn.textContent = 'Cancel';

            actions.appendChild(switchBtn);
            actions.appendChild(cancelBtn);

            // Assemble popover content
            popover.appendChild(input);
            popover.appendChild(list);
            popover.appendChild(errorEl);
            popover.appendChild(actions);

            // Re-position now that the full height is known
            requestAnimationFrame(positionPopover);

            input.focus();
            input.select();

            cancelBtn.addEventListener('click', dismiss);

            // ---- Switch handler ----
            switchBtn.addEventListener('click', async () => {
                errorEl.hidden = true;

                const newBranch = input.value.trim();
                if (!newBranch) {
                    errorEl.textContent = 'Branch name is required.';
                    errorEl.hidden = false;
                    return;
                }

                switchBtn.disabled    = true;
                cancelBtn.disabled    = true;
                switchBtn.textContent = 'Switching\u2026';

                try {
                    const result     = await api.branches.switch(projectId, wid, { [repoId]: newBranch });
                    const repoResult = result && result.results && result.results[repoId];

                    if (repoResult && repoResult.success) {
                        if (repoResult.conflict) {
                            showToast(`Switched to "${newBranch}" (conflicts detected).`, 'warning');
                        } else {
                            showToast(`Switched to "${newBranch}".`, 'success');
                        }
                        cleanup();
                        resolve({ switched: true, newBranch });
                    } else {
                        const msg = (repoResult && repoResult.error) || 'Failed to switch branch.';
                        showToast(msg, 'error');
                        cleanup();
                        resolve({ switched: false });
                    }
                } catch (err) {
                    showToast(err.message || 'Failed to switch branch.', 'error');
                    cleanup();
                    resolve({ switched: false });
                }
            });
        }).catch((err) => {
            // Show error state inside the popover
            clearElement(popover);

            const errMsg = document.createElement('p');
            errMsg.className   = 'text-secondary text-sm';
            errMsg.textContent = err.message || 'Failed to load branches.';
            popover.appendChild(errMsg);

            const closeBtn = document.createElement('button');
            closeBtn.type       = 'button';
            closeBtn.className  = 'btn btn-secondary btn-sm';
            closeBtn.textContent = 'Close';
            closeBtn.addEventListener('click', dismiss);
            popover.appendChild(closeBtn);

            requestAnimationFrame(positionPopover);
        });
    });
}

```
###  Path: `/gui/public/js/components/confirm-dialog.js`

```js
/**
 * Confirmation Dialog Component.
 *
 * Renders a modal overlay asking the user to confirm or cancel an action.
 * The overlay uses CSS classes defined in styles.css (`.modal-overlay`,
 * `.modal`, `.modal-title`, `.modal-body`, `.modal-actions`).
 *
 * Built on the shared `modal-shell.js` primitive, which supplies the
 * overlay/modal/ARIA DOM, focus trap, focus restoration, and
 * Escape/backdrop-cancel wiring — see `repository-modal.js` for the other
 * consumer of the same shell.
 *
 * Usage:
 *   import { showConfirm } from './components/confirm-dialog.js';
 *
 *   try {
 *     await showConfirm('Delete project', 'This action cannot be undone.');
 *     // User clicked Confirm → proceed
 *   } catch {
 *     // User clicked Cancel or pressed Escape → abort
 *   }
 */

import { createModalShell } from './modal-shell.js';

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

/**
 * Show a confirmation modal dialog.
 *
 * The dialog is appended to `document.body` and removed from the DOM when
 * the user dismisses it (via Confirm, Cancel, or Escape key).
 *
 * @param {string} title   - Short title shown at the top of the dialog.
 * @param {string} message - Explanatory message shown in the dialog body.
 * @returns {Promise<void>} Resolves when the user clicks Confirm; rejects
 *   when the user clicks Cancel or presses Escape.
 */
export function showConfirm(title, message) {
    return new Promise((resolve, reject) => {
        // ------------------------------------------------------------------
        // Build body/actions content (the shell builds overlay/modal/title)
        // ------------------------------------------------------------------
        const bodyEl = document.createElement('p');
        bodyEl.className = 'modal-body';
        bodyEl.id = 'confirm-dialog-body';
        bodyEl.textContent = message;

        const actionsEl = document.createElement('div');
        actionsEl.className = 'modal-actions';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-secondary';
        cancelBtn.textContent = 'Cancel';

        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = 'btn btn-primary';
        confirmBtn.textContent = 'Confirm';

        actionsEl.appendChild(cancelBtn);
        actionsEl.appendChild(confirmBtn);

        // ------------------------------------------------------------------
        // Shell — Escape/backdrop-cancel, focus trap, focus restoration
        // ------------------------------------------------------------------
        function onCancel() {
            shell.close();
            reject(new Error('User cancelled'));
        }

        const shell = createModalShell({
            titleText: title,
            ariaLabelledbyId: 'confirm-dialog-title',
            ariaDescribedbyId: 'confirm-dialog-body',
            onCancel,
        });

        shell.modal.appendChild(bodyEl);
        shell.modal.appendChild(actionsEl);

        function onConfirm() {
            shell.close();
            resolve();
        }

        // ------------------------------------------------------------------
        // Event listeners
        // ------------------------------------------------------------------
        confirmBtn.addEventListener('click', onConfirm);
        cancelBtn.addEventListener('click', onCancel);

        // ------------------------------------------------------------------
        // Mount & focus
        // ------------------------------------------------------------------
        // Confirm button (not Cancel or the dialog itself) receives initial
        // focus, matching pre-refactor behavior.
        shell.mount(confirmBtn);
    });
}


```
###  Path: `/gui/public/js/components/directive-list-editor.js`

```js
/**
 * Directive List Editor — shared GUI building block.
 *
 * Renders an ordered list of agent directives (single-paragraph rules that
 * paralizer writes into the generated AGENTS.md) with inline add, edit and
 * delete. It is used by the project "Directives" tab and is deliberately
 * scope-agnostic: the calling view decides which API namespace the callbacks
 * talk to (project-wide or workspace-scoped), so the same component serves
 * both.
 *
 * Behaviour:
 *   - A character counter under the textarea (`n / max`).
 *   - A rejected save/delete shows the server's message inline, next to the
 *     control that caused it (`role="alert"`); the editor stays open.
 *   - Delete asks for confirmation through `confirm-dialog.js`.
 *   - Success and failure of deletes are also announced through `toast.js`.
 *   - After every successful mutation the list is re-read through `reload()`
 *     and re-rendered in place; the host view does not need to re-render.
 *
 * The server is authoritative for validation (length, duplicates, count,
 * generated-marker text); the form only blocks empty text.
 *
 * @module directive-list-editor
 */

import { showToast } from './toast.js';
import { showConfirm } from './confirm-dialog.js';

/**
 * @typedef {Object} DirectiveListEditorOptions
 * @property {Array<{ Id: string, Text: string }>} directives - Initial list (PascalCase API shape).
 * @property {number} maxLength - Maximum directive length in characters (counter limit).
 * @property {number} maxCount - Maximum number of directives; the add button is disabled at the limit.
 * @property {string} scopeLabel - Human-readable scope used in labels (e.g. `"project"`).
 * @property {function(string): Promise<unknown>} onCreate - Creates a directive from text.
 * @property {function(string, string): Promise<unknown>} onUpdate - Replaces a directive's text (id, text).
 * @property {function(string): Promise<unknown>} onDelete - Deletes a directive (id).
 * @property {function(): Promise<Array<{ Id: string, Text: string }>>} reload - Re-reads the list.
 */

/**
 * Build the directive list editor.
 *
 * @param {DirectiveListEditorOptions} options
 * @returns {HTMLElement} The editor root element.
 */
export function buildDirectiveListEditor(options) {
    const root = document.createElement('div');
    root.className = 'directive-list-editor';

    let directives = Array.isArray(options.directives) ? options.directives : [];

    /** Re-reads the list from the server and re-renders. */
    async function reloadAndRender() {
        directives = await options.reload();
        render();
    }

    function render() {
        root.replaceChildren();

        if (directives.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'empty-state-inline text-secondary';
            empty.textContent = `No ${options.scopeLabel} directives yet.`;
            root.appendChild(empty);
        } else {
            const list = document.createElement('ul');
            list.className = 'directive-list';
            list.setAttribute('aria-label', `Directives of this ${options.scopeLabel}`);
            for (const directive of directives) {
                list.appendChild(buildItem(directive));
            }
            root.appendChild(list);
        }

        const slot = document.createElement('div');
        slot.className = 'directive-editor-slot';

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'btn btn-secondary btn-sm directive-add-btn';
        addBtn.textContent = '+ Add Directive';
        if (directives.length >= options.maxCount) {
            addBtn.disabled = true;
            addBtn.title = `At most ${options.maxCount} directives are allowed per scope.`;
        }
        addBtn.addEventListener('click', () => {
            slot.replaceChildren(buildForm(null, {
                onClose: () => {
                    slot.replaceChildren();
                    addBtn.hidden = false;
                    addBtn.focus();
                },
            }));
            addBtn.hidden = true;
            slot.querySelector('textarea')?.focus();
        });

        const toolbar = document.createElement('div');
        toolbar.className = 'directive-toolbar';
        toolbar.appendChild(addBtn);
        root.appendChild(toolbar);
        root.appendChild(slot);
    }

    /**
     * @param {{ Id: string, Text: string }} directive
     * @returns {HTMLLIElement}
     */
    function buildItem(directive) {
        const item = document.createElement('li');
        item.className = 'directive-item';
        item.dataset.directiveId = directive.Id;

        const text = document.createElement('p');
        text.className = 'directive-text';
        text.textContent = directive.Text;
        item.appendChild(text);

        const actions = document.createElement('div');
        actions.className = 'directive-actions';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-secondary btn-sm directive-edit-btn';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', () => {
            const form = buildForm(directive, {
                onClose: () => {
                    form.remove();
                    item.hidden = false;
                    editBtn.focus();
                },
            });
            item.hidden = true;
            item.after(form);
            form.querySelector('textarea')?.focus();
        });

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'btn btn-danger btn-sm directive-delete-btn';
        deleteBtn.textContent = 'Delete';
        deleteBtn.addEventListener('click', async () => {
            deleteBtn.disabled = true;
            try {
                await showConfirm(
                    'Delete Directive',
                    `Delete this directive? It is removed from the generated AGENTS.md. This cannot be undone.\n\n"${directive.Text}"`,
                );
            } catch {
                // Cancelled — nothing to report.
                deleteBtn.disabled = false;
                return;
            }
            try {
                await options.onDelete(directive.Id);
                showToast('Directive deleted.', 'success');
                await reloadAndRender();
            } catch (err) {
                showToast(err?.message || 'Failed to delete directive.', 'error');
                deleteBtn.disabled = false;
            }
        });

        actions.appendChild(editBtn);
        actions.appendChild(deleteBtn);
        item.appendChild(actions);
        return item;
    }

    /**
     * Builds the inline add/edit form.
     *
     * @param {{ Id: string, Text: string }|null} directive - `null` to add.
     * @param {{ onClose: function(): void }} cb
     * @returns {HTMLFormElement}
     */
    function buildForm(directive, cb) {
        const isEdit = directive !== null;
        const form = document.createElement('form');
        form.className = 'directive-form';
        form.noValidate = true;

        const textareaId = `directive-text-${Math.random().toString(36).slice(2, 10)}`;
        const label = document.createElement('label');
        label.htmlFor = textareaId;
        label.textContent = isEdit ? 'Directive text' : 'New directive';

        const textarea = document.createElement('textarea');
        textarea.id = textareaId;
        textarea.name = 'text';
        textarea.className = 'form-textarea directive-textarea';
        textarea.rows = 3;
        textarea.value = isEdit ? directive.Text : '';

        const counter = document.createElement('span');
        counter.className = 'directive-counter text-secondary';
        counter.setAttribute('aria-live', 'polite');

        const error = document.createElement('span');
        error.className = 'form-error directive-form-error';
        error.setAttribute('role', 'alert');

        const hint = document.createElement('p');
        hint.className = 'form-hint text-secondary';
        hint.textContent = 'A directive is a single paragraph; line breaks become spaces.';

        function updateCounter() {
            const length = textarea.value.length;
            counter.textContent = `${length} / ${options.maxLength}`;
            counter.classList.toggle('directive-counter--over', length > options.maxLength);
        }
        textarea.addEventListener('input', updateCounter);
        updateCounter();

        const actions = document.createElement('div');
        actions.className = 'form-actions';

        const saveBtn = document.createElement('button');
        saveBtn.type = 'submit';
        saveBtn.className = 'btn btn-primary btn-sm';
        saveBtn.textContent = isEdit ? 'Save' : 'Add';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-secondary btn-sm';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', cb.onClose);

        actions.appendChild(saveBtn);
        actions.appendChild(cancelBtn);

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            error.textContent = '';
            const value = textarea.value;
            if (value.trim() === '') {
                error.textContent = 'Directive text is required.';
                textarea.classList.add('error');
                return;
            }
            textarea.classList.remove('error');

            saveBtn.disabled = true;
            try {
                if (isEdit) {
                    await options.onUpdate(directive.Id, value);
                } else {
                    await options.onCreate(value);
                }
            } catch (err) {
                error.textContent = err?.message || 'Failed to save directive.';
                textarea.classList.add('error');
                saveBtn.disabled = false;
                return;
            }
            showToast(isEdit ? 'Directive saved.' : 'Directive added.', 'success');
            try {
                await reloadAndRender();
            } catch (err) {
                showToast(err?.message || 'Saved, but reloading the list failed.', 'error');
                saveBtn.disabled = false;
            }
        });

        form.appendChild(label);
        form.appendChild(textarea);
        form.appendChild(counter);
        form.appendChild(error);
        form.appendChild(hint);
        form.appendChild(actions);
        return form;
    }

    render();
    return root;
}

```
###  Path: `/gui/public/js/components/file-definition-editor.js`

```js
/**
 * File-Definition Table & Editor — shared GUI building blocks.
 *
 * Extracted from the project-level "Custom Files" tab (`views/project-custom-files.js`)
 * so a second consumer — the repository-level custom files section — can reuse
 * the same table/form without duplicating the markup, Tab-key handling,
 * dirty-change tracking, or accessibility wiring.
 *
 * Both exports are callback-driven and own no API binding of their own: the
 * calling view decides what "edit", "delete", and "save" mean (which
 * endpoint to call, what confirmation text to show, how to refresh). This
 * keeps the view's own section shell — busy/error state, delete
 * confirmation wording, and reload — with the view, where it differs
 * meaningfully between a project and a repository, while the form itself
 * (which is where most of the complexity lives) is written once.
 *
 * Both functions operate on the *normalised* (camelCase) file shape used by
 * the views — see `normaliseCustomFile()` in `views/project-custom-files.js`
 * for the PascalCase/camelCase bridge from the API.
 *
 * @module file-definition-editor
 */

import { showConfirm } from './confirm-dialog.js';
import { createFormField, validateRequired } from './form-helpers.js';

// ---------------------------------------------------------------------------
// buildFileDefinitionTable
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} FileDefinitionTableStatusColumn
 * @property {string} header - Column header text (e.g. `"In AGENTS.md"`).
 * @property {function(Object): string} render - Returns the cell's text for one file.
 * @property {function(Object): string} [ariaLabel] - Optional `aria-label` for the cell, when its
 *   rendered text alone would not be descriptive enough (e.g. an em dash for "not listed").
 */

/**
 * @typedef {Object} BuildFileDefinitionTableOptions
 * @property {Array<Object>} files - Normalised file objects (`{ id, label, description, directory, fileName, ... }`).
 * @property {function(Object): string} formatPath - Formats a file's workspace-relative display path.
 * @property {string} [caption] - Screen-reader-only table caption. Defaults to `"Files"`.
 * @property {string} [pathColumnHeader] - Header text for the path column. Defaults to `"Path"`.
 * @property {FileDefinitionTableStatusColumn} [statusColumn] - An optional extra status column
 *   rendered between the path and actions columns (e.g. the project view's "In AGENTS.md" state).
 *   Omit it for a table that has no such per-file status concept.
 * @property {function(Object): void} onEdit - Called with the file when its Edit button is clicked.
 * @property {function(Object): (void|Promise<void>)} onDelete - Called with the file when its Delete
 *   button is clicked. The row's Delete button is disabled for the duration of the returned promise
 *   and re-enabled only if it rejects — a resolution is assumed to be followed by the caller removing
 *   or re-rendering the row (e.g. via its own refresh), so the table never second-guesses the outcome.
 *   Any confirmation dialog belongs in this callback, not in the table.
 */

/**
 * Build a scrollable table listing `files`, with Edit/Delete actions per row.
 *
 * @param {BuildFileDefinitionTableOptions} options
 * @returns {HTMLElement} A scroll wrapper (`.custom-files-table-wrap`) containing the table.
 */
export function buildFileDefinitionTable({
    files,
    formatPath,
    caption = 'Files',
    pathColumnHeader = 'Path',
    statusColumn,
    onEdit,
    onDelete,
}) {
    const table = document.createElement('table');
    table.className = 'data-table custom-files-table';

    const captionEl = document.createElement('caption');
    captionEl.className = 'sr-only';
    captionEl.textContent = caption;
    table.appendChild(captionEl);

    const thead = document.createElement('thead');
    const htr = document.createElement('tr');
    const headers = ['Label', pathColumnHeader];
    if (statusColumn) headers.push(statusColumn.header);
    headers.push('Actions');
    headers.forEach((label) => {
        const th = document.createElement('th');
        th.scope = 'col';
        th.textContent = label;
        htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    files.forEach((file) => {
        const tr = document.createElement('tr');
        tr.dataset.fileId = file.id;

        const labelCell = document.createElement('td');
        const labelEl = document.createElement('strong');
        labelEl.textContent = file.label;
        labelCell.appendChild(labelEl);
        if (file.description) {
            const desc = document.createElement('div');
            desc.className = 'text-secondary custom-file-desc';
            desc.textContent = file.description;
            labelCell.appendChild(desc);
        }
        tr.appendChild(labelCell);

        const pathCell = document.createElement('td');
        pathCell.className = 'font-mono';
        pathCell.textContent = formatPath(file);
        tr.appendChild(pathCell);

        if (statusColumn) {
            const statusCell = document.createElement('td');
            statusCell.textContent = statusColumn.render(file);
            if (statusColumn.ariaLabel) {
                const label = statusColumn.ariaLabel(file);
                if (label) statusCell.setAttribute('aria-label', label);
            }
            tr.appendChild(statusCell);
        }

        const actionsCell = document.createElement('td');
        actionsCell.className = 'table-actions';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-secondary btn-sm';
        editBtn.textContent = 'Edit';
        editBtn.setAttribute('aria-label', `Edit ${file.label}`);
        editBtn.addEventListener('click', () => onEdit(file));

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-danger btn-sm';
        delBtn.textContent = 'Delete';
        delBtn.setAttribute('aria-label', `Delete ${file.label}`);
        delBtn.addEventListener('click', async () => {
            delBtn.disabled = true;
            try {
                await onDelete(file);
            } catch {
                delBtn.disabled = false;
            }
        });

        actionsCell.appendChild(editBtn);
        actionsCell.appendChild(delBtn);
        tr.appendChild(actionsCell);
        tbody.appendChild(tr);
    });
    table.appendChild(tbody);

    // Scroll the table itself (not the page) when the viewport is narrower than its columns.
    const wrap = document.createElement('div');
    wrap.className = 'custom-files-table-wrap';
    wrap.appendChild(table);
    return wrap;
}

// ---------------------------------------------------------------------------
// buildFileDefinitionEditor
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} BuildFileDefinitionEditorOptions
 * @property {Object|null} file - The normalised file being edited, or `null` for a new one.
 * @property {boolean} [showExecutable] - Whether to render a manual "Executable" checkbox.
 *   Omit (or pass `false`) for a form where the executable bit is decided purely by the
 *   content/extension heuristic, with no user override — the project view's current behaviour.
 * @property {string} [pathPrefixLabel] - Prefix shown before the resulting path in the live
 *   summary line (e.g. `'<workspace>/'`). Defaults to `''`.
 * @property {function(string, string): boolean} [computeExecutableHint] - Optional
 *   `(fileName, content) => boolean` heuristic used to append the "and marked executable." hint
 *   to the live summary. Omit it to leave that hint out of the summary entirely (e.g. when
 *   `showExecutable` lets the user decide explicitly instead).
 * @property {function(string, string): string} [formatPathPreview] - Formats the live
 *   "will be written to" path preview from the raw, not-yet-validated directory and file name
 *   field values. Defaults to a plain `directory/fileName` join with no tidying. Pass the view's
 *   own path-formatting helper (e.g. `formatCustomFilePath`) to match its exact tidying rules.
 * @property {function(Object): Promise<void>} onSave - Called with the save payload
 *   (`{ label, directory, fileName, description, content, listInAgents[, executable] }` —
 *   the `executable` key is present only when `showExecutable` is `true`). Must reject with
 *   an `Error` whose `message` is shown inline when the save is rejected by the server.
 * @property {function(Object): Promise<void>} [onDelete] - When provided, renders a Delete
 *   button in the form itself (in addition to any Delete action a table row may offer) and
 *   calls it with the file being edited. Omit it when the form should not offer a delete
 *   action of its own (the project view's current behaviour, where deletion is table-only).
 * @property {function(): void} onClose - Called after Cancel (confirmed if the form is dirty)
 *   or after a successful `onDelete`.
 */

/**
 * Build the add/edit form for a file definition.
 *
 * @param {BuildFileDefinitionEditorOptions} options
 * @returns {HTMLFormElement}
 */
export function buildFileDefinitionEditor({
    file,
    showExecutable = false,
    pathPrefixLabel = '',
    computeExecutableHint,
    formatPathPreview = defaultFormatPathPreview,
    onSave,
    onDelete,
    onClose,
}) {
    const isEdit = file !== null;
    const initial = file || {
        id: '', directory: '', fileName: '', label: '', description: '', content: '', listInAgents: false, executable: false,
    };

    const form = document.createElement('form');
    form.className = 'custom-file-form card';
    form.noValidate = true;

    const title = document.createElement('h4');
    title.className = 'form-section-title';
    title.textContent = isEdit ? `Edit "${initial.label}"` : 'New Custom File';
    form.appendChild(title);

    const labelField = createFormField('Label', 'text', 'label', {
        required: true, value: initial.label, placeholder: 'e.g. Start dev servers',
    });
    const dirField = createFormField('Directory', 'text', 'directory', {
        value: initial.directory, placeholder: 'e.g. scripts (empty = workspace root)',
        hint: 'Relative to the workspace root. Must stay inside the workspace.',
    });
    const nameField = createFormField('File name', 'text', 'fileName', {
        required: true, value: initial.fileName, placeholder: 'e.g. start.sh',
        hint: 'Including the extension.',
    });
    const descField = createFormField('Description', 'textarea', 'description', {
        value: initial.description, rows: 2, placeholder: 'What is this file for?',
    });
    const contentField = createFormField('Content', 'textarea', 'content', {
        value: initial.content, rows: 14,
        hint: 'Plain text (UTF-8). Tab inserts a tab character; press Esc, then Tab, to move to the next field.',
    });

    [labelField, dirField, nameField, descField, contentField].forEach((f) => form.appendChild(f));

    const inp = (name) => form.querySelector(`[name="${name}"]`);
    const content = inp('content');
    content.classList.add('custom-file-content');
    content.wrap = 'off';
    content.spellcheck = false;
    content.setAttribute('autocapitalize', 'off');
    content.setAttribute('autocomplete', 'off');

    // ---- Tab-key handling with an Escape escape hatch (no keyboard trap) ----
    let tabEscapes = false;
    content.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            tabEscapes = true;
            return;
        }
        if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !tabEscapes) {
            e.preventDefault();
            const { selectionStart: s, selectionEnd: en, value } = content;
            content.value = `${value.slice(0, s)}\t${value.slice(en)}`;
            content.selectionStart = content.selectionEnd = s + 1;
            content.dispatchEvent(new Event('input', { bubbles: true }));
            return;
        }
        if (e.key !== 'Shift') tabEscapes = false;
    });

    // ---- "List in AGENTS.md" switch ----
    const switchGroup = document.createElement('div');
    switchGroup.className = 'form-group custom-file-switch';
    const switchLabel = document.createElement('label');
    switchLabel.className = 'switch-label';
    const switchInput = document.createElement('input');
    switchInput.type = 'checkbox';
    switchInput.name = 'listInAgents';
    switchInput.setAttribute('role', 'switch');
    switchInput.checked = initial.listInAgents;
    const switchText = document.createElement('span');
    switchText.textContent = 'List in the workspace AGENTS.md';
    switchLabel.appendChild(switchInput);
    switchLabel.appendChild(switchText);
    const switchHint = document.createElement('span');
    switchHint.className = 'hint';
    switchHint.textContent =
        'Adds the path, label and description to a "Custom Files" section so agents can discover the file.';
    switchGroup.appendChild(switchLabel);
    switchGroup.appendChild(switchHint);
    form.appendChild(switchGroup);

    // ---- Optional "Executable" override switch ----
    let executableInput = null;
    if (showExecutable) {
        const execGroup = document.createElement('div');
        execGroup.className = 'form-group custom-file-switch';
        const execLabel = document.createElement('label');
        execLabel.className = 'switch-label';
        executableInput = document.createElement('input');
        executableInput.type = 'checkbox';
        executableInput.name = 'executable';
        executableInput.setAttribute('role', 'switch');
        executableInput.checked = initial.executable === true;
        const execText = document.createElement('span');
        execText.textContent = 'Executable';
        execLabel.appendChild(executableInput);
        execLabel.appendChild(execText);
        const execHint = document.createElement('span');
        execHint.className = 'hint';
        execHint.textContent = 'Marks the file with the executable permission bit on POSIX systems.';
        execGroup.appendChild(execLabel);
        execGroup.appendChild(execHint);
        form.appendChild(execGroup);
    }

    // ---- Live summary: resulting path + executable hint ----
    const summary = document.createElement('p');
    summary.className = 'custom-file-summary text-secondary';
    summary.setAttribute('aria-live', 'polite');
    form.appendChild(summary);

    function updateSummary() {
        const p = formatPathPreview(inp('directory').value, inp('fileName').value);
        if (p === '') {
            summary.textContent = '';
            return;
        }
        const exec = typeof computeExecutableHint === 'function'
            && computeExecutableHint(inp('fileName').value, content.value);
        summary.textContent = `Will be written to ${pathPrefixLabel}${p}` +
            (exec ? ' and marked executable.' : '.');
    }
    ['directory', 'fileName', 'content'].forEach((n) => inp(n).addEventListener('input', updateSummary));
    updateSummary();

    // ---- Form-level error (server rejections) ----
    const formError = document.createElement('p');
    formError.className = 'form-error custom-file-form-error';
    formError.setAttribute('role', 'alert');
    formError.hidden = true;
    form.appendChild(formError);

    // ---- Actions ----
    const actions = document.createElement('div');
    actions.className = 'form-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'submit';
    saveBtn.className = 'btn btn-primary btn-sm';
    saveBtn.textContent = isEdit ? 'Save' : 'Create';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary btn-sm';
    cancelBtn.textContent = 'Cancel';

    const dirtyMark = document.createElement('span');
    dirtyMark.className = 'unsaved-indicator text-secondary';
    dirtyMark.textContent = 'Unsaved changes';
    dirtyMark.hidden = true;

    actions.appendChild(saveBtn);
    actions.appendChild(cancelBtn);

    let deleteBtn = null;
    if (isEdit && typeof onDelete === 'function') {
        deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'btn btn-danger btn-sm';
        deleteBtn.textContent = 'Delete';
        deleteBtn.addEventListener('click', async () => {
            deleteBtn.disabled = true;
            try {
                await onDelete(initial);
                onClose();
            } catch (err) {
                formError.textContent = err?.message || 'Failed to delete.';
                formError.hidden = false;
                deleteBtn.disabled = false;
            }
        });
        actions.appendChild(deleteBtn);
    }

    actions.appendChild(dirtyMark);
    form.appendChild(actions);

    // ---- Dirty tracking ----
    function snapshot() {
        return JSON.stringify([
            inp('label').value, inp('directory').value, inp('fileName').value,
            inp('description').value, content.value, switchInput.checked,
            executableInput ? executableInput.checked : null,
        ]);
    }
    const initialSnapshot = snapshot();
    const isDirty = () => snapshot() !== initialSnapshot;
    const refreshDirty = () => { dirtyMark.hidden = !isDirty(); };
    form.addEventListener('input', refreshDirty);
    form.addEventListener('change', refreshDirty);

    cancelBtn.addEventListener('click', async () => {
        if (isDirty()) {
            try {
                await showConfirm('Discard Changes', 'Discard your unsaved changes to this custom file?');
            } catch {
                return;
            }
        }
        onClose();
    });

    // ---- Submit ----
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        formError.hidden = true;

        if (!validateRequired(form, ['label', 'fileName'])) return;

        const fileName = inp('fileName').value.trim();
        if (/[\\/]/.test(fileName)) {
            formError.textContent = 'File name must not contain path separators — use the directory field.';
            formError.hidden = false;
            inp('fileName').focus();
            return;
        }

        const payload = {
            label:        inp('label').value.trim(),
            directory:    inp('directory').value.trim(),
            fileName,
            description:  inp('description').value.trim(),
            content:      content.value,
            listInAgents: switchInput.checked,
        };
        if (showExecutable) payload.executable = executableInput.checked;

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
        try {
            await onSave(payload);
        } catch (err) {
            formError.textContent = err?.message || 'Failed to save custom file.';
            formError.hidden = false;
            saveBtn.disabled = false;
            saveBtn.textContent = isEdit ? 'Save' : 'Create';
        }
    });

    return form;
}

/**
 * Default `formatPathPreview`: a plain, untidied `directory/fileName` join.
 * Callers that want the same separator/`./`-tidying rules their view applies
 * to the final validated path should pass their own formatter instead (see
 * `formatPathPreview` in {@link buildFileDefinitionEditor}'s options).
 */
function defaultFormatPathPreview(directory, fileName) {
    const dir = (directory || '').trim();
    const name = (fileName || '').trim();
    return dir === '' ? name : `${dir}/${name}`;
}

```
###  Path: `/gui/public/js/components/form-helpers.js`

```js
/**
 * Form Helper Utilities.
 *
 * Provides two building blocks used throughout the application's forms:
 *
 *  - `createFormField(label, type, name, options)` — generates a labelled
 *    form control wrapped in a `.form-group` div.
 *  - `validateRequired(form, fields)` — checks that named fields in a form
 *    element are non-empty and shows inline error messages when they are not.
 *
 * All CSS classes used (`form-group`, `form-input`, `form-select`,
 * `form-textarea`, `form-error`) are defined in styles.css.
 *
 * This module also exports shared validation constants:
 *  - `WORKSPACE_ID_PATTERN` — the regex that workspace IDs must satisfy
 *    (`/^[A-Z]{2,10}$/`), used in both `project-detail.js` and
 *    `workspace-detail.js` to avoid duplicating the constraint.
 *
 * Usage:
 *   import { createFormField, validateRequired, WORKSPACE_ID_PATTERN } from './components/form-helpers.js';
 *
 *   const nameField = createFormField('Project Name', 'text', 'name', {
 *     required: true,
 *     placeholder: 'my-project',
 *   });
 *   form.appendChild(nameField);
 *
 *   form.addEventListener('submit', (e) => {
 *     e.preventDefault();
 *     if (!validateRequired(form, ['name', 'description'])) return;
 *     // … proceed
 *   });
 */

// ---------------------------------------------------------------------------
// Shared validation constants
// ---------------------------------------------------------------------------

/**
 * Workspace ID format constraint: 2–10 uppercase ASCII letters only.
 *
 * Exported so that all views that create or rename workspaces reference a
 * single authoritative pattern instead of duplicating the literal regex.
 *
 * @type {RegExp}
 */
export const WORKSPACE_ID_PATTERN = /^[A-Z]{2,10}$/;

// ---------------------------------------------------------------------------
// CSS.escape fallback — avoids reliance on the browser-only CSS.escape API
// (absent in jsdom and older environments).
// ---------------------------------------------------------------------------

const cssEscape = typeof CSS !== 'undefined' && CSS.escape
    ? CSS.escape
    : (s) => s.replace(/([^\w-])/g, '\\$1');

// ---------------------------------------------------------------------------
// createFormField
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} FormFieldOptions
 * @property {boolean}          [required]     - Whether the field is required.
 * @property {string}           [placeholder]  - Placeholder text (inputs only).
 * @property {string}           [value]        - Pre-populated value.
 * @property {string}           [hint]         - Optional hint text shown below the control.
 * @property {Array<{value: string, label: string}>|string[]} [choices]
 *   Options for `<select>` elements.  Each item may be a plain string or an
 *   object with `value` and `label` properties.
 * @property {number}           [rows]         - Row count for `<textarea>`.
 * @property {string}           [id]           - Override the auto-generated element ID.
 */

/**
 * Generate a labelled form control wrapped in a `.form-group` container.
 *
 * Supported `type` values:
 * - Any `<input>` type string (`'text'`, `'url'`, `'email'`, `'password'`,
 *   `'number'`, `'checkbox'`, …).
 * - `'select'` — renders a `<select>` populated from `options.choices`.
 * - `'textarea'` — renders a `<textarea>`.
 *
 * @param {string}           label   - Human-readable label text.
 * @param {string}           type    - Field type (see above).
 * @param {string}           name    - The `name` attribute for the control.
 * @param {FormFieldOptions} [opts]  - Optional configuration.
 * @returns {HTMLDivElement} The `.form-group` wrapper element.
 */
export function createFormField(label, type, name, opts = {}) {
    const {
        required = false,
        placeholder = '',
        value = '',
        hint = '',
        choices = [],
        rows = 3,
        id: overrideId,
    } = opts;

    const fieldId = overrideId || `field-${name}-${Math.random().toString(36).slice(2, 7)}`;

    // ------------------------------------------------------------------
    // Wrapper
    // ------------------------------------------------------------------
    const group = document.createElement('div');
    group.className = 'form-group';

    // ------------------------------------------------------------------
    // Label
    // ------------------------------------------------------------------
    const labelEl = document.createElement('label');
    labelEl.htmlFor = fieldId;
    labelEl.textContent = required ? `${label} *` : label;
    group.appendChild(labelEl);

    // ------------------------------------------------------------------
    // Control
    // ------------------------------------------------------------------
    let control;

    if (type === 'select') {
        control = document.createElement('select');
        control.className = 'form-select';

        choices.forEach((choice) => {
            const opt = document.createElement('option');
            if (typeof choice === 'string') {
                opt.value = choice;
                opt.textContent = choice;
            } else {
                opt.value = choice.value;
                opt.textContent = choice.label;
            }
            if (opt.value === value) opt.selected = true;
            control.appendChild(opt);
        });

    } else if (type === 'textarea') {
        control = document.createElement('textarea');
        control.className = 'form-textarea';
        control.rows = rows;
        if (placeholder) control.placeholder = placeholder;
        if (value)       control.value = value;

    } else {
        control = document.createElement('input');
        control.type = type;
        control.className = 'form-input';
        if (placeholder)        control.placeholder = placeholder;
        if (value)              control.value = value;
    }

    control.id = fieldId;
    control.name = name;
    if (required) control.required = true;

    // Clear the inline error on every change so feedback stays fresh.
    control.addEventListener('input', () => clearFieldError(group));

    group.appendChild(control);

    // ------------------------------------------------------------------
    // Hint text
    // ------------------------------------------------------------------
    if (hint) {
        const hintEl = document.createElement('span');
        hintEl.className = 'hint';
        hintEl.textContent = hint;
        group.appendChild(hintEl);
    }

    // ------------------------------------------------------------------
    // Error placeholder (hidden initially)
    // ------------------------------------------------------------------
    const errorEl = document.createElement('span');
    errorEl.className = 'form-error field-error';
    errorEl.setAttribute('aria-live', 'polite');
    errorEl.hidden = true;
    group.appendChild(errorEl);

    return group;
}

// ---------------------------------------------------------------------------
// validateRequired
// ---------------------------------------------------------------------------

/**
 * Show an inline error message inside a `.form-group` element.
 *
 * @param {HTMLElement} group
 * @param {string}      message
 */
export function showFieldError(group, message) {
    const control = group.querySelector('input, select, textarea');
    const errorEl = group.querySelector('.field-error');

    if (control) {
        control.classList.add('error');
        control.setAttribute('aria-invalid', 'true');
    }
    if (errorEl) {
        errorEl.textContent = message;
        errorEl.hidden = false;
    }
}

/**
 * Clear any inline error state inside a `.form-group` element.
 *
 * @param {HTMLElement} group
 */
export function clearFieldError(group) {
    const control = group.querySelector('input, select, textarea');
    const errorEl = group.querySelector('.field-error');

    if (control) {
        control.classList.remove('error');
        control.removeAttribute('aria-invalid');
    }
    if (errorEl) {
        errorEl.textContent = '';
        errorEl.hidden = true;
    }
}

/**
 * Validate that specified named fields in a form are non-empty.
 *
 * For each listed field name the function looks up the corresponding
 * `<input>`, `<select>`, or `<textarea>` element by `name` attribute,
 * checks whether its trimmed value is non-empty, and shows an inline
 * error message inside the parent `.form-group` when validation fails.
 *
 * Previously shown errors on *all* listed fields are cleared before
 * re-validation so stale messages do not linger.
 *
 * @param {HTMLFormElement} form   - The form element to validate.
 * @param {string[]}        fields - Array of field `name` attributes to check.
 * @returns {boolean} `true` if every listed field has a non-empty value;
 *   `false` if one or more fields failed validation (errors shown in UI).
 */
export function validateRequired(form, fields) {
    // First pass: clear all existing errors for the listed fields.
    fields.forEach((fieldName) => {
        const control = form.querySelector(`[name="${cssEscape(fieldName)}"]`);
        if (control) {
            const group = control.closest('.form-group');
            if (group) clearFieldError(group);
        }
    });

    // Second pass: validate and collect failures.
    let valid = true;
    let firstInvalidControl = null;

    fields.forEach((fieldName) => {
        const control = form.querySelector(`[name="${cssEscape(fieldName)}"]`);
        if (!control) return; // skip unknown field names

        const isEmpty = control.value.trim() === '';
        if (isEmpty) {
            const group = control.closest('.form-group');
            if (group) showFieldError(group, 'This field is required.');
            if (!firstInvalidControl) firstInvalidControl = control;
            valid = false;
        }
    });

    // Move focus to the first invalid field for accessibility.
    if (firstInvalidControl) {
        firstInvalidControl.focus();
    }

    return valid;
}

```
###  Path: `/gui/public/js/components/health-alert.js`

```js
/**
 * Health Alert Component — Repo Parallelizer GUI.
 *
 * Renders a `HealthReport` as a list of issue rows, each with an optional
 * fix-action button. Originally private to `workspace-detail.js`
 * (`buildHealthAlertSection()`), extracted so a second health-reporting view
 * (the repository info-sync section) can reuse the same rendering logic
 * instead of duplicating the markup and the `fixAction` dispatch.
 *
 * ## Action registry
 *
 * Callers no longer branch on `fixAction` with an if-chain. Instead they pass
 * an `actions` map keyed by `fixAction` string; each entry supplies the
 * button's idle `label` and an `onClick(issue)` handler. An issue whose
 * `fixAction` has no matching registry entry (including the explicit `'none'`
 * sentinel) renders as a message-only row with no button — this covers both
 * genuinely non-actionable issues and any `fixAction` the caller does not yet
 * recognise.
 *
 * `onClick` may return a `Promise`; the button is disabled and its label
 * swapped to `loadingLabel` (falling back to `label` when not supplied) for
 * the duration, then restored — mirroring the per-action loading text the
 * original if-chain hardcoded for each branch.
 *
 * @module components/health-alert
 */

/**
 * @typedef {Object} HealthAlertAction
 * @property {string} label - Button text shown while idle.
 * @property {string} [loadingLabel] - Button text shown while `onClick` is
 *   in flight. Falls back to `label` when omitted.
 * @property {function(Object): (void|Promise<void>)} onClick - Invoked with
 *   the full issue object when the button is clicked.
 */

/**
 * Build a health alert section element from a `HealthReport`.
 * Returns `null` when the report is absent, healthy, or carries no issues.
 *
 * @param {{ healthy: boolean, issues: Array<{ type: string, severity: string, message: string, fixAction: string, repositoryId?: string }> }|null} report
 * @param {Object} [options]
 * @param {string} [options.title] - Title text shown above the issue rows.
 *   Defaults to `'Workspace health issues detected'` to reproduce the
 *   original `workspace-detail.js` copy verbatim.
 * @param {Record<string, HealthAlertAction>} [options.actions] - Registry
 *   mapping a `fixAction` string to its button definition. An issue whose
 *   `fixAction` is absent from this map (including `'none'`) renders without
 *   a button.
 * @returns {HTMLElement|null}
 */
export function buildHealthAlert(report, options = {}) {
    if (
        !report ||
        report.healthy ||
        !Array.isArray(report.issues) ||
        report.issues.length === 0
    ) {
        return null;
    }

    const { title = 'Workspace health issues detected', actions = {} } = options;

    const section = document.createElement('div');
    section.className = 'health-alert';

    const titleEl = document.createElement('div');
    titleEl.className = 'health-alert-title';
    titleEl.textContent = title;
    section.appendChild(titleEl);

    for (const issue of report.issues) {
        section.appendChild(buildIssueRow(issue, actions));
    }

    return section;
}

/**
 * Build a single `.health-alert-issue` row for one issue.
 *
 * @param {{ message: string, fixAction: string }} issue
 * @param {Record<string, HealthAlertAction>} actions
 * @returns {HTMLElement}
 */
function buildIssueRow(issue, actions) {
    const row = document.createElement('div');
    row.className = 'health-alert-issue';

    const msg = document.createElement('span');
    msg.className = 'health-alert-issue__message';
    msg.textContent = issue.message;
    row.appendChild(msg);

    const action = actions[issue.fixAction];
    if (action) {
        row.appendChild(buildActionCell(issue, action));
    }
    // Issues with no registry entry for their fixAction (including the
    // explicit 'none' sentinel and any fixAction the caller does not
    // recognise) render the message row without a button.

    return row;
}

/**
 * Build the `.health-alert-issue__action` wrapper and its fix button.
 *
 * @param {Object} issue - Full issue object, forwarded to `onClick`.
 * @param {HealthAlertAction} action
 * @returns {HTMLElement}
 */
function buildActionCell(issue, action) {
    const actionWrap = document.createElement('span');
    actionWrap.className = 'health-alert-issue__action';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary btn-sm';
    btn.textContent = action.label;

    btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = action.loadingLabel || action.label;
        try {
            await action.onClick(issue);
        } catch (err) {
            // Defensive safety net: every current caller already catches its
            // own `onClick` rejections internally, but this component stays
            // free of imports (no toast.js/error-log dependency) by logging
            // instead — this still prevents an unhandled promise rejection
            // from a future caller that forgets to catch its own chain
            // (e.g. the import → discard-confirmation → apply chain this
            // plan lengthens).
            console.error('[health-alert] fix action failed:', err);
        } finally {
            btn.disabled = false;
            btn.textContent = action.label;
        }
    });

    actionWrap.appendChild(btn);
    return actionWrap;
}

```
###  Path: `/gui/public/js/components/info-commit-dialog.js`

```js
/**
 * Info Commit Dialog Component.
 *
 * Confirms (and performs) the "Commit & Push" action for a repository's
 * managed `.workspace/info.json` clone: an editable, pre-filled commit
 * message with inline validation, and the list of pending files about to be
 * committed. The dialog itself calls `api.repositories.infoSync.commitPush()`
 * — not just the caller — because a 409 (upstream changed the info folder)
 * or 502 (push failed, possibly with the credential write-access hint) must
 * be shown inline in the dialog's own `role="alert"` region per the plan's
 * step 16(c) ("Errors from Commit & Push … surface inside their modal").
 *
 * Built on the shared `modal-shell.js` primitive, which supplies the
 * overlay/modal/ARIA DOM, focus trap, focus restoration, and
 * Escape/backdrop-cancel wiring — see `confirm-dialog.js` and
 * `repository-modal.js` for the other consumers of the same shell.
 *
 * Usage:
 *   import { showInfoCommitDialog } from './components/info-commit-dialog.js';
 *
 *   const outcome = await showInfoCommitDialog({
 *     repoId: 'my-repo',
 *     pendingFiles: status.pendingChanges,
 *     defaultMessage: status.defaultCommitMessage,
 *   });
 *   if (outcome !== null) {
 *     // Commit & Push already happened — outcome.message, outcome.result;
 *     // re-fetch the section's status.
 *   }
 */

import { createModalShell } from './modal-shell.js';
import { api } from '../api.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * Maximum trimmed commit message length. Mirrors the server-side
 * `MAX_INFO_COMMIT_MESSAGE_LENGTH` constant in
 * `src/config/config.constants.ts` — duplicated here because the GUI has no
 * build step and does not import across the GUI/server boundary (see
 * `settings.js`'s `MAX_POLLING_INTERVAL_SECONDS` comment for the same
 * convention).
 *
 * @type {number}
 */
const MAX_COMMIT_MESSAGE_LENGTH = 500;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * @param {string} trimmedMessage
 * @returns {boolean} Whether the trimmed message's length is in [1, MAX_COMMIT_MESSAGE_LENGTH].
 */
function isValidMessage(trimmedMessage) {
    return trimmedMessage.length >= 1 && trimmedMessage.length <= MAX_COMMIT_MESSAGE_LENGTH;
}

// ---------------------------------------------------------------------------
// showInfoCommitDialog
// ---------------------------------------------------------------------------

/**
 * Show the Commit & Push confirmation dialog, which performs the commit
 * itself once the message validates and Commit is clicked.
 *
 * @param {Object} config
 * @param {string} config.repoId - Repository ID; forwarded to `commitPush()`.
 * @param {string[]} [config.pendingFiles] - Paths with uncommitted changes in
 *   the managed main folder, shown as a scrollable list.
 * @param {string} [config.defaultMessage] - Server-suggested commit message
 *   used to pre-fill the textarea.
 * @returns {Promise<{ message: string, result: Object }|null>} Resolves with
 *   the trimmed, committed message plus the `CommitPushResult` returned by
 *   `api.repositories.infoSync.commitPush()` (`{ committed, pushed,
 *   commitSha?, filterFallback? }`) after a successful Commit & Push;
 *   resolves with `null` on Cancel/Escape/backdrop-click. Never rejects.
 */
export function showInfoCommitDialog({ repoId, pendingFiles, defaultMessage }) {
    return new Promise((resolve) => {
        const files = Array.isArray(pendingFiles) ? pendingFiles : [];

        // ------------------------------------------------------------------
        // Body
        // ------------------------------------------------------------------
        const bodyEl = document.createElement('div');
        bodyEl.className = 'modal-body';

        const messageGroup = document.createElement('div');
        messageGroup.className = 'form-group';

        const messageLabel = document.createElement('label');
        messageLabel.htmlFor = 'info-commit-message';
        messageLabel.textContent = 'Commit message';
        messageGroup.appendChild(messageLabel);

        const messageInput = document.createElement('textarea');
        messageInput.id = 'info-commit-message';
        messageInput.className = 'form-textarea';
        messageInput.rows = 3;
        messageInput.value = defaultMessage || '';
        messageInput.setAttribute('aria-describedby', 'info-commit-message-counter info-commit-message-error');
        messageGroup.appendChild(messageInput);

        const counterEl = document.createElement('span');
        counterEl.className = 'hint';
        counterEl.id = 'info-commit-message-counter';
        messageGroup.appendChild(counterEl);

        const messageErrorEl = document.createElement('span');
        messageErrorEl.className = 'form-error field-error';
        messageErrorEl.id = 'info-commit-message-error';
        messageErrorEl.setAttribute('role', 'alert');
        messageErrorEl.hidden = true;
        messageGroup.appendChild(messageErrorEl);

        bodyEl.appendChild(messageGroup);

        const filesLabel = document.createElement('p');
        filesLabel.className = 'hint';
        filesLabel.textContent = files.length > 0 ? 'Pending files:' : 'No pending files.';
        bodyEl.appendChild(filesLabel);

        if (files.length > 0) {
            const filesList = document.createElement('ul');
            filesList.className = 'info-commit-pending-files';
            files.forEach((path) => {
                const item = document.createElement('li');
                item.textContent = path;
                filesList.appendChild(item);
            });
            bodyEl.appendChild(filesList);
        }

        const errorEl = document.createElement('p');
        errorEl.className = 'error-message';
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden = true;
        bodyEl.appendChild(errorEl);

        // ------------------------------------------------------------------
        // Actions
        // ------------------------------------------------------------------
        const actionsEl = document.createElement('div');
        actionsEl.className = 'modal-actions';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-secondary';
        cancelBtn.textContent = 'Cancel';

        const commitBtn = document.createElement('button');
        commitBtn.type = 'button';
        commitBtn.className = 'btn btn-primary';
        commitBtn.textContent = 'Commit & Push';

        actionsEl.appendChild(cancelBtn);
        actionsEl.appendChild(commitBtn);

        // ------------------------------------------------------------------
        // Live validation
        // ------------------------------------------------------------------
        function refreshValidation() {
            const trimmed = messageInput.value.trim();
            const remaining = MAX_COMMIT_MESSAGE_LENGTH - trimmed.length;
            counterEl.textContent = `${trimmed.length} / ${MAX_COMMIT_MESSAGE_LENGTH} characters`;

            const valid = isValidMessage(trimmed);
            if (valid) {
                messageInput.removeAttribute('aria-invalid');
                messageErrorEl.hidden = true;
                messageErrorEl.textContent = '';
            } else {
                messageInput.setAttribute('aria-invalid', 'true');
                messageErrorEl.hidden = false;
                messageErrorEl.textContent = trimmed.length === 0
                    ? 'A commit message is required.'
                    : `Commit message is too long by ${Math.abs(remaining)} characters.`;
            }

            commitBtn.disabled = !valid;
            return { trimmed, valid };
        }

        messageInput.addEventListener('input', refreshValidation);

        // ------------------------------------------------------------------
        // Shell — Escape/backdrop-cancel, focus trap, focus restoration
        // ------------------------------------------------------------------
        function onCancel() {
            shell.close();
            resolve(null);
        }

        const shell = createModalShell({
            titleText: 'Commit & Push',
            ariaLabelledbyId: 'info-commit-dialog-title',
            className: 'modal--form',
            onCancel,
        });

        shell.modal.appendChild(bodyEl);
        shell.modal.appendChild(actionsEl);

        cancelBtn.addEventListener('click', onCancel);

        function setBusy(busy) {
            shell.setBusy(busy);
            commitBtn.disabled = busy || !isValidMessage(messageInput.value.trim());
            cancelBtn.disabled = busy;
            messageInput.disabled = busy;
        }

        commitBtn.addEventListener('click', async () => {
            const { trimmed, valid } = refreshValidation();
            if (!valid) return;

            errorEl.hidden = true;
            errorEl.textContent = '';

            setBusy(true);
            try {
                const result = await api.repositories.infoSync.commitPush(repoId, trimmed);
                shell.close();
                resolve({ message: trimmed, result });
            } catch (err) {
                errorEl.textContent = err.message || 'Failed to commit and push.';
                errorEl.hidden = false;
                setBusy(false);
            }
        });

        // ------------------------------------------------------------------
        // Mount & focus — the message field.
        // ------------------------------------------------------------------
        refreshValidation();
        shell.mount(messageInput);
    });
}

```
###  Path: `/gui/public/js/components/modal-shell.js`

```js
/**
 * Modal Shell Primitive.
 *
 * Extracts the overlay/modal/ARIA DOM construction, Escape/backdrop-cancel
 * wiring, focus trap, focus restoration, and busy-gating logic shared by
 * every modal dialog in the application (`confirm-dialog.js`,
 * `repository-modal.js`). Centralizing this here means both dialogs get
 * identical accessibility behavior by construction and cannot silently
 * drift apart.
 *
 * Usage:
 *   import { createModalShell } from './components/modal-shell.js';
 *
 *   const shell = createModalShell({
 *     titleText: 'Add Repository',
 *     ariaLabelledbyId: 'repository-modal-title',
 *     className: 'modal--form',
 *     onCancel: () => { shell.close(); reject(new Error('User cancelled')); },
 *   });
 *   shell.modal.appendChild(bodyEl);
 *   shell.mount(initialFocusEl);
 *   // … later, on submit:
 *   shell.close();
 */

// ---------------------------------------------------------------------------
// Focusable-element query
// ---------------------------------------------------------------------------

/**
 * Selector matching elements considered part of the focus trap's tab order.
 * Excludes disabled controls, which are not focusable.
 */
const FOCUSABLE_SELECTOR =
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Returns all focusable elements inside `container`, in DOM order, excluding
 * `:disabled` controls.
 *
 * @param {HTMLElement} container
 * @returns {HTMLElement[]}
 */
function queryFocusable(container) {
    return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
        (el) => !el.disabled,
    );
}

// ---------------------------------------------------------------------------
// createModalShell
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} ModalShellOptions
 * @property {string}   titleText          - Text shown in the modal's title heading.
 * @property {string}   ariaLabelledbyId   - ID applied to the title heading and referenced by `aria-labelledby`.
 * @property {string}   [ariaDescribedbyId] - ID referenced by `aria-describedby`, when the caller has a description element.
 * @property {string}   [className]        - Additional class applied to the `.modal` element alongside the base `modal` class.
 * @property {() => void} onCancel         - Invoked when the user presses Escape or clicks the backdrop (while not busy).
 */

/**
 * @typedef {Object} ModalShell
 * @property {HTMLDivElement} overlay - The `.modal-overlay` element (not yet attached to the DOM).
 * @property {HTMLDivElement} modal   - The `.modal` element, already appended to `overlay`. Callers append their own body/actions content to this.
 * @property {(initialFocusEl?: HTMLElement) => void} mount - Attaches the overlay to `document.body` and wires all event listeners.
 * @property {() => void} close - Detaches the overlay, removes listeners, and restores focus.
 * @property {(busy: boolean) => void} setBusy - Toggles whether Escape/backdrop-cancel are currently no-ops.
 */

/**
 * Builds a modal overlay/dialog shell with focus trap, focus restoration,
 * Escape/backdrop-cancel wiring, and a busy gate — but does not itself
 * populate the modal body. Callers append their own content to `modal`.
 *
 * @param {ModalShellOptions} options
 * @returns {ModalShell}
 */
export function createModalShell({
    titleText,
    ariaLabelledbyId,
    ariaDescribedbyId,
    className,
    onCancel,
}) {
    // ------------------------------------------------------------------
    // Build DOM
    // ------------------------------------------------------------------
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', ariaLabelledbyId);
    if (ariaDescribedbyId) {
        overlay.setAttribute('aria-describedby', ariaDescribedbyId);
    }

    const modal = document.createElement('div');
    modal.className = className ? `modal ${className}` : 'modal';

    const titleEl = document.createElement('h2');
    titleEl.className = 'modal-title';
    titleEl.id = ariaLabelledbyId;
    titleEl.textContent = titleText;

    modal.appendChild(titleEl);
    overlay.appendChild(modal);

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------
    let previouslyFocusedEl = null;
    let busy = false;

    // ------------------------------------------------------------------
    // Focus trap / Escape / backdrop-cancel
    // ------------------------------------------------------------------

    function onKeydown(event) {
        if (event.key === 'Escape') {
            if (busy) return;
            onCancel();
            return;
        }

        if (event.key === 'Tab') {
            const focusable = queryFocusable(modal);
            if (focusable.length === 0) return;

            const first = focusable[0];
            const last = focusable[focusable.length - 1];

            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }
    }

    function onOverlayClick(event) {
        if (event.target === overlay && !busy) {
            onCancel();
        }
    }

    // ------------------------------------------------------------------
    // Public API
    // ------------------------------------------------------------------

    function mount(initialFocusEl) {
        previouslyFocusedEl = document.activeElement;

        document.body.appendChild(overlay);

        document.addEventListener('keydown', onKeydown);
        overlay.addEventListener('click', onOverlayClick);

        const focusTarget = initialFocusEl ?? queryFocusable(modal)[0];
        if (focusTarget) {
            focusTarget.focus();
        }
    }

    function close() {
        document.removeEventListener('keydown', onKeydown);
        overlay.removeEventListener('click', onOverlayClick);

        if (overlay.parentNode) {
            overlay.parentNode.removeChild(overlay);
        }

        if (previouslyFocusedEl && document.contains(previouslyFocusedEl)) {
            previouslyFocusedEl.focus();
        }
    }

    function setBusy(nextBusy) {
        busy = nextBusy;
    }

    return { overlay, modal, mount, close, setBusy };
}

```
###  Path: `/gui/public/js/components/nav-badge.js`

```js
/**
 * Nav Badge Component — polls the error-log count endpoint and updates the
 * badge element in the top navigation bar.
 *
 * Usage:
 *   import { initNavBadge, destroyNavBadge, refreshNavBadge } from './components/nav-badge.js';
 *
 *   initNavBadge();          // start polling
 *   refreshNavBadge();       // force an immediate refresh (e.g. after "Clear All")
 *   destroyNavBadge();       // stop polling
 */

import { api } from '../api.js';

const POLL_INTERVAL_MS = 30_000; // 30 seconds

/** @type {number|null} */
let intervalId = null;

/**
 * Fetch the current error-log count and update the badge element.
 */
async function updateBadge() {
    const badge = document.getElementById('error-log-badge');
    if (!badge) return;

    try {
        const result = await api.errorLog.count();
        const count = typeof result.total === 'number' ? result.total : 0;

        if (count > 0) {
            badge.textContent = String(count);
            badge.hidden = false;
        } else {
            badge.textContent = '';
            badge.hidden = true;
        }
    } catch {
        // Silently ignore — badge is a non-critical UI element.
    }
}

/**
 * Start the nav badge polling loop. Safe to call multiple times — subsequent
 * calls are no-ops if already running.
 */
export function initNavBadge() {
    if (intervalId !== null) return;

    // Immediate first fetch.
    updateBadge();

    intervalId = window.setInterval(updateBadge, POLL_INTERVAL_MS);
}

/**
 * Stop the nav badge polling loop and hide the badge.
 */
export function destroyNavBadge() {
    if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
    }
}

/**
 * Force an immediate badge refresh. Call this after actions that change the
 * error-log count (e.g. "Clear All").
 */
export function refreshNavBadge() {
    updateBadge();
}

```
###  Path: `/gui/public/js/components/repo-status-cells.js`

```js
/**
 * Repo Status Cells Component — Repo Parallelizer GUI.
 *
 * Encapsulates the reusable Branch, Status badge, and Actions `<td>` cell-building
 * logic shared between the workspace-detail and repository-detail views.
 *
 * ## Exported functions
 *
 * - `buildRepoStatusCells`   — Build the three `<td>` elements for a single
 *   repository row (branch, badge, actions). Callers assemble the full `<tr>`.
 * - `makeBranchTrigger`      — Build a `<button class="branch-switch-trigger">`.
 * - `updateRepoStatusCells`  — Update branch and badge cells in-place within a
 *   `<tr>`, locating them by CSS class (`.repo-branch-cell`,
 *   `div[data-repo-id]`) rather than by hardcoded cell indices. The
 *   branch-trigger aria-label is sourced from `row.dataset.repoName`
 *   when present, falling back to `repoId` when the attribute is absent.
 *
 * @module repo-status-cells
 */

import { api }               from '../api.js';
import { createStatusBadge } from './status-badge.js';
import { clearElement }      from '../utils/dom.js';

// ---------------------------------------------------------------------------
// Public exports
// ---------------------------------------------------------------------------

/**
 * Build a branch-switch trigger `<button>` styled as inline text.
 *
 * Extracted to avoid duplicating the element setup in both `buildRepoStatusCells`
 * (initial render) and `updateRepoStatusCells` (polling updates). The click
 * handler is wired by the caller so it can close over a fresh `trigger`
 * reference.
 *
 * @param {string} branchName - Branch name shown as the button label.
 * @param {string} ariaLabel  - Accessible label for screen-readers.
 * @returns {HTMLButtonElement}
 */
export function makeBranchTrigger(branchName, ariaLabel) {
    const btn = document.createElement('button');
    btn.type        = 'button';
    btn.className   = 'branch-switch-trigger';
    btn.textContent = branchName;
    btn.setAttribute('aria-label', ariaLabel);
    return btn;
}

/**
 * Build the three shared status `<td>` cells for a single repository row.
 *
 * Returns a plain object with `branchCell`, `badgeCell`, and `actionsCell`
 * so the caller can insert them into whatever `<tr>` it is constructing,
 * interleaving its own cells (e.g. a repository name cell) as needed.
 *
 * @param {Object} opts
 * @param {string}      opts.repoId      - Unique repository identifier.
 * @param {string}      opts.repoName    - Human-readable display name; used in
 *                                         aria-labels. Falls back to `repoId` when
 *                                         the caller has no richer name.
 * @param {Object|null} opts.statusInfo  - GitStatusInfo object from the API, or
 *                                         `null` when no status data is yet available.
 * @param {string}      opts.projectId   - ID of the parent project.
 * @param {string}      opts.wid         - ID of the parent workspace.
 * @param {boolean}    [opts.isStable]   - When `true`, the branch cell is rendered
 *                                         as plain text (no clickable trigger).
 * @param {function(HTMLElement, string, string): void} [opts.onBranchCellClick]
 *                                         Callback invoked with `(anchorEl, repoId,
 *                                         currentBranch)` when the branch trigger is
 *                                         clicked. Only wired when `isStable` is falsy.
 * @param {string|null} [opts.webserverUrl] - Base URL of the local webserver. When
 *                                         truthy, a "Browse" button is inserted
 *                                         before the "Git GUI" button inside
 *                                         `actionsCell`.
 * @param {function(string): void} [opts.onError] - Optional callback invoked with
 *                                         an error message string when the Git GUI
 *                                         button click handler fails. When omitted
 *                                         the error is silently swallowed.
 * @returns {{ branchCell: HTMLTableCellElement, badgeCell: HTMLTableCellElement, actionsCell: HTMLTableCellElement }}
 */
export function buildRepoStatusCells({ repoId, repoName, statusInfo, projectId, wid, isStable, onBranchCellClick, webserverUrl, onError }) {
    // ------------------------------------------------------------------
    // Branch cell
    // ------------------------------------------------------------------
    const branchCell = document.createElement('td');
    branchCell.className = 'repo-branch-cell';

    const currentBranch = (statusInfo && statusInfo.currentBranch) ? statusInfo.currentBranch : null;

    if (!isStable && currentBranch && onBranchCellClick) {
        const trigger = makeBranchTrigger(currentBranch, `Switch branch for ${repoName}`);
        trigger.addEventListener('click', () => onBranchCellClick(trigger, repoId, currentBranch));
        branchCell.appendChild(trigger);
    } else {
        branchCell.textContent = currentBranch || '—';
    }

    // ------------------------------------------------------------------
    // Badge cell — wrapper <div> keeps data-repo-id so polling updates can
    // locate and replace badge contents without touching the rest of the row.
    // ------------------------------------------------------------------
    const badgeCell = document.createElement('td');
    badgeCell.className = 'repo-badge-cell';

    const badgeWrapper = document.createElement('div');
    badgeWrapper.dataset.repoId = repoId;
    badgeWrapper.appendChild(createStatusBadge(statusInfo || null));
    badgeCell.appendChild(badgeWrapper);

    // ------------------------------------------------------------------
    // Actions cell — "Git GUI" button (always present) + optional "Browse"
    // ------------------------------------------------------------------
    const actionsCell = document.createElement('td');
    actionsCell.className = 'repo-actions-cell';

    const openBtn = document.createElement('button');
    openBtn.type        = 'button';
    openBtn.className   = 'btn btn-secondary btn-sm';
    openBtn.textContent = 'Git GUI';
    openBtn.title       = 'Open this repository in GitHub Desktop.';

    openBtn.addEventListener('click', async () => {
        openBtn.disabled    = true;
        openBtn.textContent = 'Opening…';
        try {
            await api.workspaces.launch.githubDesktop(projectId, wid, repoId);
        } catch (err) {
            if (onError) {
                onError(err.message || 'Failed to open GitHub Desktop.');
            }
        } finally {
            openBtn.disabled    = false;
            openBtn.textContent = 'Git GUI';
        }
    });

    actionsCell.appendChild(openBtn);

    // Browse button — shown only when webserverUrl is configured.
    if (webserverUrl) {
        const browseBtn = document.createElement('button');
        browseBtn.type        = 'button';
        browseBtn.className   = 'btn btn-secondary btn-sm';
        browseBtn.textContent = 'Browse';
        browseBtn.title       = 'Open this repository in the browser via the configured webserver URL.';

        browseBtn.addEventListener('click', () => {
            const url = `${webserverUrl}/${encodeURIComponent(projectId)}/${encodeURIComponent(wid)}/${encodeURIComponent(repoId)}/`;
            window.open(url, '_blank');
        });

        // Insert Browse before Git GUI so the visual order is: Browse → Git GUI.
        actionsCell.insertBefore(browseBtn, openBtn);
    }

    return { branchCell, badgeCell, actionsCell };
}

/**
 * Update an existing repository row's branch and badge cells in-place.
 *
 * Cells are located by CSS class (`.repo-branch-cell`) and by the badge
 * wrapper's `data-repo-id` attribute — **not** by hardcoded cell indices —
 * so callers are free to add additional cells before or between the shared
 * cells without breaking this function.
 *
 * @param {HTMLTableRowElement} row          - The `<tr>` to update.
 * @param {string}              repoId       - Repository identifier (used to
 *                                             find the badge wrapper div).
 * @param {Object|null}         statusInfo   - New GitStatusInfo from the API,
 *                                             or `null` when no data is available.
 * @param {boolean}            [isStable]    - When `true`, the branch cell is
 *                                             rebuilt as plain text.
 * @param {function(HTMLElement, string, string): void} [onBranchCellClick]
 *                                             Wired to the branch trigger button
 *                                             in non-STABLE workspaces.
 *
 * @remarks
 * The aria-label for the branch trigger button is constructed as
 * `"Switch branch for <name>"` where `<name>` is `row.dataset.repoName`
 * when that attribute is present on the `<tr>`, falling back to `repoId`
 * when the attribute is absent or empty.
 */
export function updateRepoStatusCells(row, repoId, statusInfo, isStable, onBranchCellClick) {
    // Update branch cell — locate by class, not by index.
    const branchCell = row.querySelector('.repo-branch-cell');
    if (branchCell) {
        const currentBranch = (statusInfo && statusInfo.currentBranch) ? statusInfo.currentBranch : null;
        // Clear existing content before rebuilding.
        clearElement(branchCell);
        if (!isStable && currentBranch && onBranchCellClick) {
            const repoName = row.dataset.repoName || repoId;
            const trigger  = makeBranchTrigger(currentBranch, `Switch branch for ${repoName}`);
            trigger.addEventListener('click', () => onBranchCellClick(trigger, repoId, currentBranch));
            branchCell.appendChild(trigger);
        } else {
            branchCell.textContent = currentBranch || '—';
        }
    }

    // Update badge wrapper — locate the <div data-repo-id="..."> inside the row.
    const badgeWrapper = row.querySelector(`div[data-repo-id="${CSS.escape(repoId)}"]`);
    if (badgeWrapper) {
        // Clear existing badge before replacing.
        clearElement(badgeWrapper);
        badgeWrapper.appendChild(createStatusBadge(statusInfo || null));
    }
}

```
###  Path: `/gui/public/js/components/repository-info-import-modal.js`

```js
/**
 * Repository Info Import Modal Component.
 *
 * Renders the per-field diff dialog offered when a repository's managed
 * `.workspace/info.json` file carries values that differ from Paralizer's
 * own data (info-sync states `incoming` and `conflict`). One row per
 * differing field lets the user choose to keep the local value or import
 * the incoming one; `Url` is never shown because it is informational only
 * and is not an importable field (see `repository-info.ts`
 * `diffRepositoryInfo()`, which already excludes it upstream — this module
 * filters defensively in case that invariant ever regresses).
 *
 * Milestone 2 widens the same dialog with a Files table: one row per
 * `RepositoryFileDiff` (`src/orchestration/repository-info.ts`), offering the
 * two actions allowed for that diff's `kind` (`add`/`discard` for
 * `incoming-only`, `keep`/`delete` for `local-only`, `overwrite`/`keep` for
 * `changed`), mirroring WP-006's server-side action table
 * (`ALLOWED_FILE_IMPORT_ACTIONS`). A `problem` file (binary, oversized,
 * unreadable, or an invalid path — never set for `local-only`) can only
 * resolve to the one safe, non-destructive action for its kind (`discard` for
 * `incoming-only`, `keep` for `changed`, matching `resolveFileImportAction()`
 * server-side) — its other radio is rendered but disabled so a selection the
 * server would reject can never be submitted.
 *
 * Default selections follow the same per-state pattern as the field rows:
 * state `incoming` defaults to the action that takes the incoming side
 * (`add`/`delete`/`overwrite`); state `conflict` defaults to the action that
 * keeps Paralizer's own data (`discard`/`keep`/`keep` — Open Question 7's
 * resolution), regardless of individual diff kind. A `problem` file always
 * defaults to (and is locked onto) the safe action, irrespective of state.
 *
 * `discard` is the one destructive action in the table — it removes an
 * incoming-only file from the managed clone, and the next Commit & Push
 * removes it from the repository. Whenever the current selection contains at
 * least one `discard`, clicking Apply first opens a `showConfirm()` dialog
 * listing the affected paths; cancelling leaves the modal open with the
 * selection untouched and sends nothing.
 *
 * Built on the shared `modal-shell.js` primitive, which supplies the
 * overlay/modal/ARIA DOM, focus trap, focus restoration, and
 * Escape/backdrop-cancel wiring — see `confirm-dialog.js` and
 * `repository-modal.js` for the other consumers of the same shell.
 *
 * Usage:
 *   import { showRepositoryInfoImportModal } from './components/repository-info-import-modal.js';
 *
 *   const { applied } = await showRepositoryInfoImportModal({
 *     repoId: 'my-repo',
 *     repoName: 'My Repository',
 *     preview: await api.repositories.infoSync.importPreview('my-repo'),
 *   });
 */

import { createModalShell } from './modal-shell.js';
import { showConfirm } from './confirm-dialog.js';
import { api } from '../api.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * Importable fields, in display order. Mirrors the server-side
 * `RepositoryInfoImportField` union (`src/orchestration/repository-info.ts`)
 * — kept as a literal list here (rather than importing across the
 * GUI/server boundary, which this project does not do) so a field never
 * accidentally slips past the modal's own filter even if the preview
 * payload ever carries something else.
 *
 * @type {ReadonlySet<string>}
 */
const IMPORTABLE_FIELDS = new Set(['Name', 'Description']);

/** Human-readable placeholder shown for an empty current/incoming value. */
const EMPTY_VALUE_PLACEHOLDER = '(empty)';

/**
 * Per-`RepositoryFileDiff.kind` action table — mirrors the server's
 * `ALLOWED_FILE_IMPORT_ACTIONS` (`src/orchestration/repository-info.ts`)
 * exactly, including display order (`add`/`discard`, `keep`/`delete`,
 * `overwrite`/`keep`).
 *
 * @type {Record<'incoming-only'|'local-only'|'changed', { actions: [string, string], labels: Record<string, string>, kindLabel: string }>}
 */
const FILE_ACTION_CONFIG = {
    'incoming-only': {
        actions: ['add', 'discard'],
        labels: { add: 'Add', discard: 'Discard' },
        kindLabel: 'Added in repository',
    },
    'local-only': {
        actions: ['keep', 'delete'],
        labels: { keep: 'Keep', delete: 'Delete' },
        kindLabel: 'Removed in repository',
    },
    changed: {
        actions: ['overwrite', 'keep'],
        labels: { overwrite: 'Overwrite with incoming', keep: 'Keep current' },
        kindLabel: 'Changed',
    },
};

/**
 * The action, per diff kind, that keeps Paralizer's own data — mirrors the
 * server's `defaultFileImportAction()`. Always the one safe action for a
 * `problem` diff.
 *
 * @param {'incoming-only'|'local-only'|'changed'} kind
 * @returns {string}
 */
function keepLocalAction(kind) {
    return kind === 'incoming-only' ? 'discard' : 'keep';
}

/**
 * The action, per diff kind, that takes the incoming (repository) side.
 *
 * @param {'incoming-only'|'local-only'|'changed'} kind
 * @returns {string}
 */
function takeIncomingAction(kind) {
    if (kind === 'incoming-only') return 'add';
    if (kind === 'local-only') return 'delete';
    return 'overwrite';
}

/**
 * Formats a `RepositoryFileFieldChange[]` (`diff.changes`, `kind === 'changed'`
 * only) into a short, human-readable summary of which fields differ.
 *
 * @param {Array<{ field: string }>|undefined} changes
 * @returns {string}
 */
function formatFileChanges(changes) {
    if (!Array.isArray(changes) || changes.length === 0) return '';
    return changes.map((c) => c.field).join(', ');
}

// ---------------------------------------------------------------------------
// DOM builders — field rows
// ---------------------------------------------------------------------------

/**
 * Build a single labelled, wrapping value block ("Current" or "Incoming").
 *
 * @param {string} labelText
 * @param {string} value
 * @returns {HTMLDivElement}
 */
function buildValueBlock(labelText, value) {
    const wrap = document.createElement('div');
    wrap.className = 'info-import-value';

    const label = document.createElement('span');
    label.className = 'info-import-value__label';
    label.textContent = labelText;
    wrap.appendChild(label);

    const text = document.createElement('div');
    text.className = 'info-import-value__text';
    text.textContent = value === '' ? EMPTY_VALUE_PLACEHOLDER : value;
    wrap.appendChild(text);

    return wrap;
}

/**
 * Build one field row: a `<fieldset>`/`<legend>` naming the field, the
 * current/incoming value blocks, and a Keep/Import radio pair.
 *
 * @param {{ field: string, current: string, incoming: string }} diff
 * @param {'incoming'|'conflict'} state
 * @returns {{ fieldset: HTMLFieldSetElement, field: string, importRadio: HTMLInputElement, keepRadio: HTMLInputElement, focusRadio: HTMLInputElement }}
 */
function buildFieldRow(diff, state) {
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'info-import-field';

    const legend = document.createElement('legend');
    legend.textContent = diff.field;
    fieldset.appendChild(legend);

    fieldset.appendChild(buildValueBlock('Current', diff.current));
    fieldset.appendChild(buildValueBlock('Incoming', diff.incoming));

    const radioGroup = document.createElement('div');
    radioGroup.className = 'info-import-field__choice';
    const radioName = `info-import-${diff.field}`;

    // Default: "import" for `incoming`, "keep" for `conflict` (plan step 15).
    const defaultChoice = state === 'incoming' ? 'import' : 'keep';

    const keepId = `${radioName}-keep`;
    const importId = `${radioName}-import`;

    const keepRadio = document.createElement('input');
    keepRadio.type = 'radio';
    keepRadio.name = radioName;
    keepRadio.id = keepId;
    keepRadio.value = 'keep';
    keepRadio.checked = defaultChoice === 'keep';

    const keepLabel = document.createElement('label');
    keepLabel.htmlFor = keepId;
    keepLabel.textContent = 'Keep current';

    const importRadio = document.createElement('input');
    importRadio.type = 'radio';
    importRadio.name = radioName;
    importRadio.id = importId;
    importRadio.value = 'import';
    importRadio.checked = defaultChoice === 'import';

    const importLabel = document.createElement('label');
    importLabel.htmlFor = importId;
    importLabel.textContent = 'Import incoming';

    radioGroup.appendChild(keepRadio);
    radioGroup.appendChild(keepLabel);
    radioGroup.appendChild(importRadio);
    radioGroup.appendChild(importLabel);
    fieldset.appendChild(radioGroup);

    return {
        fieldset,
        field: diff.field,
        importRadio,
        keepRadio,
        focusRadio: importRadio.checked ? importRadio : keepRadio,
    };
}

// ---------------------------------------------------------------------------
// DOM builders — file rows (Milestone 2)
// ---------------------------------------------------------------------------

/**
 * Build one file row: a `<fieldset>`/`<legend>` naming the path, the kind and
 * (for `changed`) the differing-field summary, optional problem text, and
 * the two radios allowed for the diff's `kind`.
 *
 * @param {{ path: string, kind: 'incoming-only'|'local-only'|'changed', changes?: Array<{field:string}>, problem?: string }} diff
 * @param {'incoming'|'conflict'} state
 * @param {number} index - Unique index, used to build a collision-free radio `name`.
 * @returns {{ fieldset: HTMLFieldSetElement, path: string, getSelectedAction: () => string, focusRadio: HTMLInputElement }}
 */
function buildFileRow(diff, state, index) {
    const config = FILE_ACTION_CONFIG[diff.kind];

    const fieldset = document.createElement('fieldset');
    fieldset.className = 'info-import-field info-import-file';

    const legend = document.createElement('legend');
    legend.textContent = diff.path;
    fieldset.appendChild(legend);

    const kindEl = document.createElement('div');
    kindEl.className = 'info-import-file__kind';
    kindEl.textContent = config.kindLabel;
    fieldset.appendChild(kindEl);

    if (diff.kind === 'changed') {
        const changesEl = document.createElement('div');
        changesEl.className = 'info-import-file__changes';
        changesEl.textContent = formatFileChanges(diff.changes);
        fieldset.appendChild(changesEl);
    }

    const hasProblem = typeof diff.problem === 'string' && diff.problem !== '';
    if (hasProblem) {
        const problemEl = document.createElement('p');
        problemEl.className = 'info-import-file__problem';
        problemEl.textContent = diff.problem;
        fieldset.appendChild(problemEl);
    }

    // A problem file always defaults to (and is locked onto) the safe
    // action, regardless of state — mirrors `resolveFileImportAction()`.
    const safeAction = keepLocalAction(diff.kind);
    const defaultAction = hasProblem
        ? safeAction
        : (state === 'incoming' ? takeIncomingAction(diff.kind) : safeAction);

    const radioGroup = document.createElement('div');
    radioGroup.className = 'info-import-field__choice';
    const radioName = `info-import-file-${index}`;

    /** @type {Record<string, HTMLInputElement>} */
    const radiosByAction = {};

    config.actions.forEach((action) => {
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = radioName;
        radio.id = `${radioName}-${action}`;
        radio.value = action;
        radio.checked = defaultAction === action;
        // The destructive (take-incoming) action is disabled on a problem
        // file — only the safe action can ever be submitted for it.
        radio.disabled = hasProblem && action !== safeAction;

        const label = document.createElement('label');
        label.htmlFor = radio.id;
        label.textContent = config.labels[action];

        radioGroup.appendChild(radio);
        radioGroup.appendChild(label);
        radiosByAction[action] = radio;
    });
    fieldset.appendChild(radioGroup);

    const checkedRadio = config.actions
        .map((action) => radiosByAction[action])
        .find((radio) => radio.checked);

    return {
        fieldset,
        path: diff.path,
        getSelectedAction() {
            return config.actions.find((action) => radiosByAction[action].checked);
        },
        focusRadio: checkedRadio,
    };
}

// ---------------------------------------------------------------------------
// showRepositoryInfoImportModal
// ---------------------------------------------------------------------------

/**
 * Show the per-field (and, as of Milestone 2, per-file) import diff modal.
 *
 * @param {Object} config
 * @param {string} config.repoId - Repository ID; forwarded to `applyImport()`.
 * @param {string} [config.repoName] - Human-readable repository name, shown
 *   in the modal title when present.
 * @param {{ state: 'incoming'|'conflict', fields: Array<{ field: string, current: string, incoming: string }>, files?: Array<{ path: string, kind: 'incoming-only'|'local-only'|'changed', changes?: Array<{field:string}>, problem?: string }> }} config.preview
 *   The diff preview, as returned by `api.repositories.infoSync.importPreview()`.
 *   `files` is optional for backward compatibility with a pre-Milestone-2
 *   preview payload; a missing or non-array value renders no file rows.
 * @returns {Promise<{ applied: boolean }>} Always resolves — `{ applied: true }`
 *   after a successful Apply, `{ applied: false }` on Cancel/Escape/backdrop-click.
 *   Never rejects, unlike `confirm-dialog.js`'s `showConfirm()`.
 */
export function showRepositoryInfoImportModal({ repoId, repoName, preview }) {
    return new Promise((resolve) => {
        const state = preview?.state;
        const fieldDiffs = (Array.isArray(preview?.fields) ? preview.fields : [])
            .filter((diff) => IMPORTABLE_FIELDS.has(diff.field));
        const fileDiffs = Array.isArray(preview?.files) ? preview.files : [];

        // ------------------------------------------------------------------
        // Body
        // ------------------------------------------------------------------
        const bodyEl = document.createElement('div');
        bodyEl.className = 'modal-body';

        if (state === 'conflict') {
            const explain = document.createElement('p');
            explain.textContent =
                'Both Paralizer and the repository have changed since the last sync. ' +
                'Choose which value to keep for each field below.';
            bodyEl.appendChild(explain);
        }

        const fieldRows = fieldDiffs.map((diff) => buildFieldRow(diff, state));
        fieldRows.forEach((row) => bodyEl.appendChild(row.fieldset));

        const fileRows = fileDiffs.map((diff, index) => buildFileRow(diff, state, index));
        if (fileRows.length > 0) {
            const filesHeading = document.createElement('h3');
            filesHeading.className = 'info-import-files-heading';
            filesHeading.textContent = 'Files';
            bodyEl.appendChild(filesHeading);
            fileRows.forEach((row) => bodyEl.appendChild(row.fieldset));
        }

        const errorEl = document.createElement('p');
        errorEl.className = 'error-message';
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden = true;
        bodyEl.appendChild(errorEl);

        // ------------------------------------------------------------------
        // Actions
        // ------------------------------------------------------------------
        const actionsEl = document.createElement('div');
        actionsEl.className = 'modal-actions';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-secondary';
        cancelBtn.textContent = 'Cancel';

        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'btn btn-primary';
        applyBtn.textContent = 'Apply';

        actionsEl.appendChild(cancelBtn);
        actionsEl.appendChild(applyBtn);

        // ------------------------------------------------------------------
        // Shell — Escape/backdrop-cancel, focus trap, focus restoration
        // ------------------------------------------------------------------
        function onCancel() {
            shell.close();
            resolve({ applied: false });
        }

        const shell = createModalShell({
            titleText: repoName ? `Import workspace info — ${repoName}` : 'Import workspace info',
            ariaLabelledbyId: 'repository-info-import-modal-title',
            className: 'modal--form',
            onCancel,
        });

        shell.modal.appendChild(bodyEl);
        shell.modal.appendChild(actionsEl);

        cancelBtn.addEventListener('click', onCancel);

        function setBusy(busy) {
            shell.setBusy(busy);
            applyBtn.disabled = busy;
            cancelBtn.disabled = busy;
        }

        applyBtn.addEventListener('click', async () => {
            // Guard against a rapid double-click firing two requests: disable
            // immediately, before the (possibly awaited) discard confirmation.
            if (applyBtn.disabled) return;

            errorEl.hidden = true;
            errorEl.textContent = '';
            setBusy(true);

            const selectedFields = fieldRows
                .filter((row) => row.importRadio.checked)
                .map((row) => row.field);
            const selectedFiles = fileRows.map((row) => ({ path: row.path, action: row.getSelectedAction() }));

            const discardPaths = selectedFiles
                .filter((f) => f.action === 'discard')
                .map((f) => f.path);

            if (discardPaths.length > 0) {
                try {
                    await showConfirm(
                        'Discard incoming files?',
                        'The following file(s) will be discarded and removed from the repository ' +
                        `on the next Commit & Push: ${discardPaths.join(', ')}`,
                    );
                } catch {
                    // Cancelled — leave the modal open with the selection intact, send nothing.
                    setBusy(false);
                    return;
                }
            }

            try {
                await api.repositories.infoSync.applyImport(repoId, { fields: selectedFields, files: selectedFiles });
                shell.close();
                resolve({ applied: true });
            } catch (err) {
                errorEl.textContent = err.message || 'Failed to apply import.';
                errorEl.hidden = false;
                setBusy(false);
            }
        });

        // ------------------------------------------------------------------
        // Mount & focus — the first row's currently-selected radio.
        // ------------------------------------------------------------------
        const firstRow = fieldRows[0] || fileRows[0];
        shell.mount(firstRow ? firstRow.focusRadio : undefined);
    });
}

```
###  Path: `/gui/public/js/components/repository-modal.js`

```js
/**
 * Repository Create/Edit Modal Component.
 *
 * Renders a modal form for either registering a new repository or editing an
 * existing one, sharing a single implementation between both modes since
 * they share every field — differing only in which fields are pre-filled and
 * which are disabled.
 *
 * Built on the shared `modal-shell.js` primitive, which supplies the
 * overlay/modal/ARIA DOM, focus trap, focus restoration, and
 * Escape/backdrop-cancel wiring — see `confirm-dialog.js` for the other
 * consumer of the same shell.
 *
 * Usage:
 *   import { showRepositoryModal } from './components/repository-modal.js';
 *
 *   // Create mode
 *   const repo = await showRepositoryModal({ mode: 'create' });
 *
 *   // Edit mode
 *   const repo = await showRepositoryModal({ mode: 'edit', repo: existingRepo });
 */

import { createModalShell } from './modal-shell.js';
import { createFormField, validateRequired, showFieldError, clearFieldError } from './form-helpers.js';
import { api } from '../api.js';
import { showToast } from './toast.js';
import { normaliseRepo } from '../utils/normalise.js';
import { clearElement } from '../utils/dom.js';
import { KEBAB_CASE_PATTERN } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Debounce delay (ms) applied to the URL field's credential re-fetch. */
const URL_CHANGE_DEBOUNCE_MS = 400;

const INVALID_ID_TEXT = 'Use lowercase letters, digits and single hyphens (for example "my-repo").';

// ---------------------------------------------------------------------------
// Credential select helpers
// ---------------------------------------------------------------------------

/**
 * Decide which credential option should be selected after a
 * `credentialOptionsForUrl()` fetch: the stored credential ID, when it is
 * still present among `options`; `''` (None) otherwise.
 *
 * Deliberately does *not* fall back to the single `auto: true` match — a
 * repository with no stored credential must keep showing "None" selected,
 * consistent with the "No credential configured" state shown in the
 * repositories list. The auto-detected match is still visually flagged in
 * its option label (see `rebuildCredentialSelect`) so the user can pick it
 * deliberately.
 *
 * @param {Array<{ credentialId: string }>} options
 * @param {string} storedCredentialId
 * @returns {string}
 */
function computeSelectedCredentialId(options, storedCredentialId) {
    if (storedCredentialId && options.some((o) => o.credentialId === storedCredentialId)) {
        return storedCredentialId;
    }
    return '';
}

/**
 * Clear and repopulate a credential `<select>` element with a "None" option
 * plus one option per entry in `options`, then apply the stored-ID/None
 * selection priority. The sole `auto: true` entry (when present) is labeled
 * as the recommended match, without being auto-selected.
 *
 * @param {HTMLSelectElement} selectEl
 * @param {Array<{ credentialId: string, label: string, auto: boolean }>} options
 * @param {string} storedCredentialId
 */
function rebuildCredentialSelect(selectEl, options, storedCredentialId) {
    clearElement(selectEl);

    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = 'None';
    selectEl.appendChild(noneOpt);

    options.forEach((opt) => {
        const optionEl = document.createElement('option');
        optionEl.value = opt.credentialId;
        optionEl.textContent = opt.auto ? `${opt.label} (recommended match)` : opt.label;
        selectEl.appendChild(optionEl);
    });

    selectEl.value = computeSelectedCredentialId(options, storedCredentialId);
}

/**
 * Whether `url` is an HTTPS URL, mirroring the server's `extractHost()` check
 * (only `https:` URLs carry a matchable host — SSH and plain HTTP URLs never do).
 *
 * @param {string} url
 * @returns {boolean}
 */
function isHttpsUrl(url) {
    try {
        return new URL(url).protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Explains why the credential select has no matching option(s) for `url`,
 * so an empty ("None"-only) select reads as expected behaviour rather than
 * a bug. Returns `''` when `options` is non-empty (no explanation needed).
 *
 * @param {string} url
 * @param {Array} options
 * @returns {string}
 */
function describeEmptyCredentialOptions(url, options) {
    if (options.length > 0) return '';
    return isHttpsUrl(url)
        ? 'No saved credential is configured for this URL\'s host.'
        : 'Credentials can only be matched to HTTPS URLs — this URL\'s scheme (e.g. SSH or HTTP) is not supported.';
}

// ---------------------------------------------------------------------------
// showRepositoryModal
// ---------------------------------------------------------------------------

/**
 * Show the repository create/edit modal.
 *
 * @param {Object} config
 * @param {'create'|'edit'} config.mode - Which mode to render.
 * @param {{ id: string, name: string, url: string, description?: string, credentialId?: string }} [config.repo]
 *   The repository being edited. Required (and only used) when `mode === 'edit'`.
 * @returns {Promise<Object>} Resolves with the normalised, saved repository;
 *   rejects with `Error('User cancelled')` on Cancel/Escape/backdrop-click.
 */
export function showRepositoryModal({ mode, repo }) {
    return new Promise((resolve, reject) => {
        const isEdit = mode === 'edit';
        const storedCredentialId = isEdit ? (repo.credentialId ?? '') : '';

        // ------------------------------------------------------------------
        // Fields
        // ------------------------------------------------------------------
        const urlField = createFormField('URL', 'url', 'url', {
            required: true,
            placeholder: 'https://github.com/org/repo.git',
            value: isEdit ? repo.url : '',
        });
        const urlInput = urlField.querySelector('input');

        const nameField = createFormField('Name', 'text', 'name', {
            placeholder: 'Optional — human-readable name.',
            value: isEdit ? repo.name : '',
        });

        const idField = createFormField('ID', 'text', 'id', {
            placeholder: 'Optional — auto-inferred from URL when left blank.',
            hint: isEdit
                ? 'Repository ID cannot be changed after creation.'
                : 'Leave blank to auto-infer from the repository URL.',
            value: isEdit ? repo.id : '',
        });
        if (isEdit) {
            idField.querySelector('input').disabled = true;
        }

        const descriptionField = createFormField('Description', 'textarea', 'description', {
            placeholder: 'Optional — short description.',
            value: isEdit ? (repo.description || '') : '',
            rows: 3,
        });

        const credentialField = createFormField('Credential', 'select', 'credentialId', {
            choices: [{ value: '', label: 'None' }],
        });
        const credentialSelect = credentialField.querySelector('select');

        const credentialHint = document.createElement('span');
        credentialHint.className = 'hint';
        credentialHint.id = `${credentialSelect.id}-hint`;
        credentialHint.hidden = true;
        credentialField.appendChild(credentialHint);
        credentialSelect.setAttribute('aria-describedby', credentialHint.id);

        const form = document.createElement('form');
        form.noValidate = true;
        form.appendChild(urlField);
        form.appendChild(nameField);
        form.appendChild(idField);
        form.appendChild(descriptionField);
        form.appendChild(credentialField);

        const actions = document.createElement('div');
        actions.className = 'modal-actions';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-secondary';
        cancelBtn.textContent = 'Cancel';

        const submitBtn = document.createElement('button');
        submitBtn.type = 'submit';
        submitBtn.className = 'btn btn-primary';
        submitBtn.textContent = isEdit ? 'Save' : 'Add';

        actions.appendChild(cancelBtn);
        actions.appendChild(submitBtn);
        form.appendChild(actions);

        // ------------------------------------------------------------------
        // Debounced credential re-fetch on URL edits (both modes)
        // ------------------------------------------------------------------
        let debounceTimer = null;

        function clearScheduledRefresh() {
            if (debounceTimer) {
                clearTimeout(debounceTimer);
                debounceTimer = null;
            }
        }

        // Monotonically-incrementing token guarding against out-of-order
        // responses: a URL edit that resolves after a *later* edit's fetch
        // must not overwrite the select with its now-stale options.
        let credentialRequestId = 0;

        function setCredentialHint(text) {
            credentialHint.textContent = text;
            credentialHint.hidden = !text;
        }

        async function refreshCredentialOptions(url) {
            const requestId = ++credentialRequestId;
            const trimmedUrl = url.trim();
            if (!trimmedUrl) {
                rebuildCredentialSelect(credentialSelect, [], storedCredentialId);
                setCredentialHint('');
                return;
            }
            let options;
            try {
                options = await api.repositories.credentialOptionsForUrl(trimmedUrl);
            } catch {
                // Background refresh — a failure here should not disrupt the form.
                return;
            }
            if (requestId !== credentialRequestId) {
                // A newer request has since started; discard this stale response.
                return;
            }
            rebuildCredentialSelect(credentialSelect, options, storedCredentialId);
            setCredentialHint(describeEmptyCredentialOptions(trimmedUrl, options));
        }

        urlInput.addEventListener('input', () => {
            clearScheduledRefresh();
            debounceTimer = setTimeout(() => {
                debounceTimer = null;
                refreshCredentialOptions(urlInput.value);
            }, URL_CHANGE_DEBOUNCE_MS);
        });

        // ------------------------------------------------------------------
        // Shell — Escape/backdrop-cancel, focus trap, focus restoration
        // ------------------------------------------------------------------
        function cancel() {
            clearScheduledRefresh();
            shell.close();
            reject(new Error('User cancelled'));
        }

        const shell = createModalShell({
            titleText: isEdit ? 'Edit Repository' : 'Add Repository',
            ariaLabelledbyId: 'repository-modal-title',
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

        // ------------------------------------------------------------------
        // Submit
        // ------------------------------------------------------------------
        form.addEventListener('submit', async (event) => {
            event.preventDefault();

            if (!validateRequired(form, ['url'])) return;

            // Create mode only: a non-empty ID must be kebab-case (an empty ID is
            // inferred from the URL). Fast feedback; the server stays authoritative.
            if (!isEdit) {
                const idInput = idField.querySelector('input');
                const idValue = idInput.value.trim();
                clearFieldError(idField);
                if (idValue !== '' && !KEBAB_CASE_PATTERN.test(idValue)) {
                    showFieldError(idField, INVALID_ID_TEXT);
                    idInput.focus();
                    return;
                }
            }

            const urlValue         = urlInput.value.trim();
            const nameValue        = form.querySelector('[name="name"]').value.trim();
            const descriptionValue = form.querySelector('[name="description"]').value.trim();
            const selectedCredentialId = credentialSelect.value;

            setBusy(true);

            try {
                let resolvedRepo;

                if (isEdit) {
                    const updated = await api.repositories.update(repo.id, {
                        name: nameValue,
                        url: urlValue,
                        description: descriptionValue,
                    });
                    resolvedRepo = normaliseRepo(updated);

                    if (selectedCredentialId !== storedCredentialId) {
                        try {
                            const withCredential = await api.repositories.updateCredential(repo.id, selectedCredentialId);
                            resolvedRepo = normaliseRepo(withCredential);
                        } catch (credErr) {
                            showToast(credErr.message || 'Failed to update credential.', 'error');
                        }
                    }
                } else {
                    const idValue = form.querySelector('[name="id"]').value.trim();
                    const created = await api.repositories.create({
                        url: urlValue,
                        ...(nameValue ? { name: nameValue } : {}),
                        ...(idValue ? { id: idValue } : {}),
                        ...(descriptionValue ? { description: descriptionValue } : {}),
                    });
                    resolvedRepo = normaliseRepo(created);

                    if (selectedCredentialId) {
                        try {
                            const withCredential = await api.repositories.updateCredential(resolvedRepo.id, selectedCredentialId);
                            resolvedRepo = normaliseRepo(withCredential);
                        } catch (credErr) {
                            showToast(credErr.message || 'Failed to set credential.', 'error');
                        }
                    }
                }

                clearScheduledRefresh();
                shell.close();
                resolve(resolvedRepo);
            } catch (err) {
                showToast(err.message || 'Failed to save repository.', 'error');
                setBusy(false);
            }
        });

        // ------------------------------------------------------------------
        // Mount & focus
        // ------------------------------------------------------------------
        shell.mount(urlInput);

        if (isEdit) {
            refreshCredentialOptions(repo.url);
        }
    });
}

```
###  Path: `/gui/public/js/components/status-badge.js`

```js
/**
 * Status Badge Component.
 *
 * Creates a DOM element summarising the git status of a single repository
 * inside a workspace.  CSS classes used here are all defined in styles.css.
 *
 * Usage:
 *   import { createStatusBadge } from './components/status-badge.js';
 *
 *   const badge = createStatusBadge(gitStatusInfo);
 *   container.appendChild(badge);
 *
 * @typedef {Object} GitStatusInfo
 * @property {string|null}  currentBranch     - Active branch name, or null for detached HEAD.
 * @property {number}       localCommits      - Commits ahead of remote.
 * @property {number}       unfetchedCommits  - Commits behind remote (unfetched).
 * @property {number}       modifiedFiles     - Number of modified/staged files.
 * @property {string|null}  lastActivity      - ISO timestamp of last commit, or null.
 * @property {boolean}      hasConflicts      - True when merge conflicts exist.
 */

import { formatLastActivity } from '../utils/time.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Determine the primary CSS modifier class for the badge based on status
 * priority: conflicts > modified > ahead/behind > clean.
 *
 * @param {GitStatusInfo} info
 * @returns {string} One of: 'status-badge-conflict' | 'status-badge-modified' |
 *   'status-badge-ahead' | 'status-badge-behind' | 'status-badge-clean'
 */
function resolveBadgeClass(info) {
    if (info.hasConflicts)                                 return 'status-badge-conflict';
    if (info.modifiedFiles > 0)                            return 'status-badge-modified';
    if (info.localCommits > 0)                             return 'status-badge-ahead';
    if (info.unfetchedCommits > 0)                         return 'status-badge-behind';
    return 'status-badge-clean';
}

// ---------------------------------------------------------------------------
// Public export
// ---------------------------------------------------------------------------

/**
 * Create a status badge DOM element for a git repository.
 *
 * The returned element is a `<div>` that contains:
 * - A coloured pill showing the branch name.
 * - Secondary detail chips: modified count, commits ahead/behind, last
 *   activity, and a conflict warning (each only shown when non-zero / present).
 *
 * When `gitStatusInfo` is `null` a compact "No data" element is returned.
 *
 * @param {GitStatusInfo|null} gitStatusInfo
 * @returns {HTMLElement}
 */
export function createStatusBadge(gitStatusInfo) {
    const wrapper = document.createElement('div');
    wrapper.className = 'status-badge-wrapper';

    // ------------------------------------------------------------------
    // Null / loading state
    // ------------------------------------------------------------------
    if (!gitStatusInfo) {
        const noData = document.createElement('span');
        noData.className = 'status-badge status-badge-error';

        const dot = document.createElement('span');
        dot.className = 'status-badge-dot';

        noData.appendChild(dot);
        noData.appendChild(document.createTextNode('No data'));
        wrapper.appendChild(noData);
        return wrapper;
    }

    // ------------------------------------------------------------------
    // Primary pill — branch name + colour coding
    // ------------------------------------------------------------------
    const pill = document.createElement('span');
    const primaryClass = resolveBadgeClass(gitStatusInfo);
    pill.className = `status-badge ${primaryClass}`;

    const dot = document.createElement('span');
    dot.className = 'status-badge-dot';

    const branchName = gitStatusInfo.currentBranch || 'detached HEAD';
    pill.appendChild(dot);
    pill.appendChild(document.createTextNode(branchName));

    wrapper.appendChild(pill);

    // ------------------------------------------------------------------
    // Detail row — secondary indicators
    // ------------------------------------------------------------------
    const detail = document.createElement('div');
    detail.className = 'status-detail';

    /** Helper: append a detail chip. */
    function addChip(text, extraClass) {
        const chip = document.createElement('span');
        chip.className = `status-detail-item${extraClass ? ` ${extraClass}` : ''}`;
        chip.textContent = text;
        detail.appendChild(chip);
    }

    // Modified files
    if (gitStatusInfo.modifiedFiles > 0) {
        addChip(`${gitStatusInfo.modifiedFiles} modified`);
    }

    // Commits ahead of remote
    if (gitStatusInfo.localCommits > 0) {
        addChip(`↑ ${gitStatusInfo.localCommits} ahead`);
    }

    // Commits behind remote (unfetched)
    if (gitStatusInfo.unfetchedCommits > 0) {
        addChip(`↓ ${gitStatusInfo.unfetchedCommits} behind`);
    }

    // Last activity timestamp
    const activityText = formatLastActivity(gitStatusInfo.lastActivity);
    if (activityText) {
        addChip(activityText);
    }

    // Conflict indicator
    if (gitStatusInfo.hasConflicts) {
        addChip('⚠ Conflicts', 'text-danger');
    }

    // Only append detail row if it has children.
    if (detail.hasChildNodes()) {
        wrapper.appendChild(detail);
    }

    return wrapper;
}

```
###  Path: `/gui/public/js/components/store-connect-dialog.js`

```js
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
    if (conflictList) target.appendChild(conflictList);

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

```
###  Path: `/gui/public/js/components/store-form-dialog.js`

```js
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

```
###  Path: `/gui/public/js/components/store-materialize-dialog.js`

```js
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

```
###  Path: `/gui/public/js/components/store-trust-warning.js`

```js
/**
 * Store Trust Warning Component.
 *
 * Renders the fixed trust warning shown before a folder store is connected,
 * together with the "I trust this store" acknowledgement checkbox. The
 * connect dialog keeps its Connect button disabled until the box is ticked
 * (the server enforces the same acknowledgement independently).
 *
 * The GUI cannot import across the GUI/server boundary, so the notice texts
 * are duplicated from `src/models/store/store-trust.ts`; `store-trust-warning.test.mjs`
 * guards against drift by comparing them with that file.
 *
 * Usage:
 *   const warning = buildStoreTrustWarning({ onChange: (ok) => { connectBtn.disabled = !ok; } });
 *   body.appendChild(warning.element);
 */

/** Duplicated from `STORE_TRUST_WARNING` in `src/models/store/store-trust.ts`. */
export const STORE_TRUST_WARNING =
    'A project store can push instructions to AI agents, write executable files into your workspaces ' +
    'and name repositories to be cloned. Only connect stores you trust.';

/** Duplicated from `STORE_DISCONNECT_NOTICE` in `src/models/store/store-trust.ts`. */
export const STORE_DISCONNECT_NOTICE =
    'Disconnecting removes only the registration of this store. The store folder, its project files, ' +
    'workspace folders, generated files and your local notes, activity and repository aliases are left ' +
    'untouched. Its projects disappear from this machine until the folder is connected again.';

/**
 * @typedef {Object} StoreTrustWarning
 * @property {HTMLDivElement}  element        - The warning block (text plus checkbox).
 * @property {HTMLInputElement} checkbox      - The "I trust this store" checkbox.
 * @property {() => boolean}   isAcknowledged - Whether the box is currently ticked.
 */

/**
 * Build the trust warning block.
 *
 * @param {Object} [options]
 * @param {(acknowledged: boolean) => void} [options.onChange] - Called whenever the checkbox toggles.
 * @returns {StoreTrustWarning}
 */
export function buildStoreTrustWarning({ onChange } = {}) {
    const element = document.createElement('div');
    element.className = 'store-trust-warning';
    element.setAttribute('role', 'note');

    const text = document.createElement('p');
    text.className = 'store-trust-warning-text';
    text.textContent = STORE_TRUST_WARNING;
    element.appendChild(text);

    const label = document.createElement('label');
    label.className = 'store-trust-warning-ack';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'trustAcknowledged';
    label.appendChild(checkbox);
    label.appendChild(document.createTextNode(' I trust this store'));
    element.appendChild(label);

    checkbox.addEventListener('change', () => {
        if (typeof onChange === 'function') onChange(checkbox.checked);
    });

    return { element, checkbox, isAcknowledged: () => checkbox.checked };
}

```
###  Path: `/gui/public/js/components/theme-toggle.js`

```js
/**
 * Theme toggle component.
 *
 * Renders a button that switches between light and dark mode by toggling
 * the `data-theme` attribute on `<html>`. The user's preference is persisted
 * in `localStorage` under the key `"theme"`.
 *
 * @module components/theme-toggle
 */

const STORAGE_KEY = 'theme';
const THEME_LIGHT = 'light';
const THEME_DARK = 'dark';

/**
 * Returns the stored theme preference, falling back to `"light"`.
 * @returns {'light' | 'dark'}
 */
function getStoredTheme() {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === THEME_DARK) return THEME_DARK;
    return THEME_LIGHT;
}

/**
 * Apply a theme to the document and persist it.
 * @param {'light' | 'dark'} theme
 */
function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(STORAGE_KEY, theme);
}

/**
 * Update the button label to reflect the current theme.
 * Shows a sun when in dark mode (click to go light) and a moon when in
 * light mode (click to go dark).
 * @param {HTMLButtonElement} button
 * @param {'light' | 'dark'} currentTheme
 */
/** Inline SVG icon for the sun (shown in dark mode). */
const SUN_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';

/** Inline SVG icon for the moon (shown in light mode). */
const MOON_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

function updateButtonLabel(button, currentTheme) {
    if (currentTheme === THEME_DARK) {
        button.innerHTML = SUN_SVG;
        button.setAttribute('aria-label', 'Switch to light mode');
        button.title = 'Switch to light mode';
    } else {
        button.innerHTML = MOON_SVG;
        button.setAttribute('aria-label', 'Switch to dark mode');
        button.title = 'Switch to dark mode';
    }
}

/**
 * Create a theme toggle button element.
 *
 * The button reads the initial theme from `localStorage` (defaulting to
 * `"light"`), applies it to `document.documentElement.dataset.theme`, and
 * toggles between light and dark on each click — persisting the choice.
 *
 * @returns {HTMLButtonElement} The toggle button, ready to be appended to the DOM.
 */
export function createThemeToggle() {
    const currentTheme = getStoredTheme();
    applyTheme(currentTheme);

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn-icon';
    updateButtonLabel(button, currentTheme);

    button.addEventListener('click', () => {
        const active = document.documentElement.dataset.theme === THEME_DARK
            ? THEME_LIGHT
            : THEME_DARK;
        applyTheme(active);
        updateButtonLabel(button, active);
    });

    return button;
}

```
###  Path: `/gui/public/js/components/toast.js`

```js
/**
 * Toast Notification Component.
 *
 * Appends transient notification banners to the `#toast-container` element
 * that already exists in index.html.  Each toast auto-dismisses after a
 * configurable timeout with a CSS slide-out transition.  Multiple toasts
 * stack vertically inside the container.
 *
 * CSS classes used: `toast`, `toast-success`, `toast-error`, `toast-info`,
 * `toast-warning`, `toast.removing` — all defined in styles.css.
 *
 * Usage:
 *   import { showToast } from './components/toast.js';
 *
 *   showToast('Repository saved.', 'success');
 *   showToast('Something went wrong.', 'error');
 *   showToast('Branch list refreshed.', 'info');
 */

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** How long (ms) a toast stays visible before the slide-out animation runs. */
const TOAST_DISPLAY_MS = 4_000;

/** Duration (ms) of the CSS slide-out animation — must match styles.css. */
const TOAST_ANIMATION_MS = 200;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Lazily retrieve (or create) the toast container element.
 * Logs a warning if `#toast-container` is absent from the DOM.
 *
 * @returns {HTMLElement|null}
 */
function getContainer() {
    const el = document.getElementById('toast-container');
    if (!el) {
        console.warn('[toast] #toast-container not found in the DOM. Toasts will not be displayed.');
    }
    return el;
}

/**
 * Remove a toast element with a CSS slide-out transition, then detach it
 * from the DOM.
 *
 * @param {HTMLElement} toastEl
 */
function dismissToast(toastEl) {
    // Guard against double-dismiss (e.g., user click + auto-timer firing).
    if (toastEl.dataset.dismissing === 'true') return;
    toastEl.dataset.dismissing = 'true';

    toastEl.classList.add('removing');

    setTimeout(() => {
        if (toastEl.parentNode) {
            toastEl.parentNode.removeChild(toastEl);
        }
    }, TOAST_ANIMATION_MS);
}

// ---------------------------------------------------------------------------
// Public export
// ---------------------------------------------------------------------------

/**
 * Display a toast notification.
 *
 * @param {string} message            - Text to display inside the toast.  The
 *   message is rendered via `textContent` (NOT `innerHTML`), so server-controlled
 *   strings (including git error output) are safe to pass here — they will be
 *   displayed as plain text and never interpreted as HTML.
 * @param {'success'|'error'|'info'|'warning'} type - Visual variant.
 * @param {number} [duration]         - Override the auto-dismiss delay in ms.
 * @returns {HTMLElement|null}        - The created toast element, or null if
 *   the container is unavailable.
 */
export function showToast(message, type, duration = TOAST_DISPLAY_MS) {
    const VALID_TYPES = new Set(['success', 'error', 'info', 'warning']);
    const safeType = VALID_TYPES.has(type) ? type : 'info';

    const container = getContainer();
    if (!container) return null;

    // ------------------------------------------------------------------
    // Build element
    // ------------------------------------------------------------------
    const toast = document.createElement('div');
    toast.className = `toast toast-${safeType}`;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    const text = document.createElement('span');
    text.className = 'toast-message';
    text.textContent = message;

    // Close button for manual dismissal.
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn-icon toast-close';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.textContent = '×';

    toast.appendChild(text);
    toast.appendChild(closeBtn);

    // ------------------------------------------------------------------
    // Mount
    // ------------------------------------------------------------------
    container.appendChild(toast);

    // ------------------------------------------------------------------
    // Auto-dismiss
    // ------------------------------------------------------------------
    const timer = setTimeout(() => dismissToast(toast), duration);

    closeBtn.addEventListener('click', () => {
        clearTimeout(timer);
        dismissToast(toast);
    });

    return toast;
}

```
###  Path: `/gui/public/js/utils/constants.js`

```js
/**
 * Shared GUI constants — Repo Parallelizer.
 *
 * Centralises values that must remain consistent across multiple views and
 * components. Import from here instead of re-declaring inline.
 *
 * @module utils/constants
 */

/**
 * The workspace ID that is always treated as the stable reference workspace.
 * This value is enforced at the storage layer and must never be changed here.
 *
 * @type {string}
 */
export const STABLE_WS_ID = 'STABLE';

/**
 * ID of the built-in (default) project store.
 *
 * Mirrors `DEFAULT_STORE_ID` in `src/models/store/store.types.ts`; the GUI has
 * no build step and cannot import across the GUI/server boundary.
 *
 * @type {string}
 */
export const DEFAULT_STORE_ID = 'default';

/**
 * Kebab-case ID rule: lowercase letters and digits in groups separated by
 * single hyphens. Mirrors `isValidKebabCase` in `src/utils/slug.ts`.
 *
 * @type {RegExp}
 */
export const KEBAB_CASE_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Short application name used in browser tab titles.
 *
 * @type {string}
 */
export const APP_NAME_SHORT = 'Paralizer';

/**
 * Sentinel substring present in credential-missing error messages emitted by
 * the workspace and repository orchestrators.
 *
 * When a clone failure's error string contains this text the workspace detail
 * view surfaces a "Missing Credential" badge instead of the generic "No data"
 * error badge.
 *
 * Must remain in sync with the error message template in:
 *   src/orchestration/workspace-orchestrator.ts
 *   src/orchestration/repository-orchestrator.ts
 *
 * @type {string}
 */
export const CREDENTIAL_MISSING_SENTINEL = 'requires a credential for host';

```
###  Path: `/gui/public/js/utils/dom.js`

```js
/**
 * Shared DOM utilities — Repo Parallelizer GUI.
 *
 * @module utils/dom
 */

/**
 * Remove all child nodes from a DOM element without using `innerHTML`.
 *
 * Preferred over `el.innerHTML = ''` because it avoids invoking the HTML
 * parser and is safe even when the element's children hold event listeners
 * that should be GC'd cleanly.
 *
 * @param {Element} el - The element to empty.
 */
export function clearElement(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
}

/**
 * Build a CSS-styled credential badge `<span>` for a repository.
 *
 * Replaces the previous emoji-based approach (`🔑` / `—`) with a CSS-styled
 * element that renders consistently across platforms and is accessible via
 * `aria-label`.
 *
 * The returned element always carries the base `.credential-badge` class plus
 * one of:
 *   - `.credential-badge--set`  — a credential is configured.
 *   - `.credential-badge--none` — no credential is configured.
 *
 * @param {string|null|undefined} credentialId - The credential ID, or null/undefined when absent.
 * @returns {HTMLSpanElement}
 *
 * @example
 * // Credential set
 * const badge = buildCredentialBadge('my-cred-id');
 * // badge.classList → ['credential-badge', 'credential-badge--set']
 *
 * @example
 * // No credential
 * const badge = buildCredentialBadge(null);
 * // badge.classList → ['credential-badge', 'credential-badge--none']
 */
export function buildCredentialBadge(credentialId) {
    const span = document.createElement('span');
    if (credentialId) {
        span.className   = 'credential-badge credential-badge--set';
        span.title       = `Credential: ${credentialId}`;
        span.textContent = '✓';
        span.setAttribute('aria-label', 'Credential configured');
    } else {
        span.className   = 'credential-badge credential-badge--none';
        span.title       = 'No credential configured';
        span.textContent = '—';
        span.setAttribute('aria-label', 'No credential configured');
    }
    return span;
}

```
###  Path: `/gui/public/js/utils/nav-highlight.js`

```js
/**
 * Active nav-link highlighting utility.
 *
 * Listens for hash changes and toggles the `.active` class on `.nav-link`
 * elements whose `href` matches the current location hash.
 *
 * @module utils/nav-highlight
 */

/**
 * Update the `active` class on all `.nav-link` elements to reflect the
 * current `location.hash`.
 */
function updateActiveNavLink() {
    const hash = location.hash || '#/';
    document.querySelectorAll('.nav-link').forEach((link) => {
        const linkHash = link.getAttribute('href');
        const isActive = hash === linkHash || (linkHash !== '#/' && hash.startsWith(linkHash));
        link.classList.toggle('active', isActive);
    });
}

/**
 * Initialise nav-link highlighting.
 *
 * Performs an immediate highlight pass and registers a `hashchange` listener
 * so the active state stays in sync with navigation.
 */
export function initNavHighlight() {
    window.addEventListener('hashchange', updateActiveNavLink);
    updateActiveNavLink();
}

```
###  Path: `/gui/public/js/utils/normalise.js`

```js
/**
 * Shared normalisation helpers for backend response objects.
 *
 * The Go backend serialises object fields with capitalised keys (`Id`, `Name`,
 * `Url`, etc.). These helpers accept either casing and return a consistently
 * lowercase-keyed object so view code can rely on a single shape.
 *
 * @module utils/normalise
 */

/**
 * Normalise a repository object from the backend.
 *
 * @param {Object} repo
 * @returns {{ id: string, name: string, url: string, description: string, credentialId: string|undefined, LastRefreshedAt: string|undefined, infoSync: { enabled: boolean, lastSyncedAt: string|undefined }|undefined }}
 *
 * @remarks
 * Unlike other normalised fields, `LastRefreshedAt` intentionally retains its
 * Go-capitalised casing in the returned object. This preserves compatibility
 * with existing consumers (e.g. `buildRepoStatusCells`) that already reference
 * it by that name. All other fields (`id`, `name`, `url`, `description`,
 * `credentialId`, `infoSync`) use camelCase as the normalised form.
 *
 * `infoSync` is only populated with `enabled` and `lastSyncedAt` — the
 * backend's `InfoSync.LastWrittenHash` is a machine-local sync-detection
 * detail with no GUI use and is intentionally never exposed here. `infoSync`
 * itself is `undefined` when the backend omits `InfoSync` (sync never
 * configured for this repository).
 */
export function normaliseRepo(repo) {
    const rawInfoSync = repo.InfoSync || repo.infoSync;
    return {
        id:              repo.Id   || repo.id   || '',
        name:            repo.Name || repo.name || '',
        url:             repo.Url  || repo.url  || repo.URL || '',
        description:     repo.Description || repo.description || '',
        credentialId:    repo.CredentialId || repo.credentialId || undefined,
        LastRefreshedAt: repo.LastRefreshedAt || repo.lastRefreshedAt || undefined,
        infoSync: rawInfoSync
            ? {
                enabled:      rawInfoSync.Enabled != null ? rawInfoSync.Enabled : !!rawInfoSync.enabled,
                lastSyncedAt: rawInfoSync.LastSyncedAt || rawInfoSync.lastSyncedAt || undefined,
            }
            : undefined,
    };
}

/**
 * Shallow copy of a plain object; `{}` for anything else (absent, array, null).
 *
 * @param {*} value
 * @returns {Object}
 */
function copyPlainObject(value) {
    return (value && typeof value === 'object' && !Array.isArray(value)) ? { ...value } : {};
}

/**
 * Normalise a project object from the backend (Go-style capitalised keys or
 * lowercase — both are supported).
 *
 * @param {Object} project
 * @returns {{ id: string, name: string, description: string, repositories: string[], storeId: string, repositoryRoles: Object<string, string>, customFiles: Object[] }}
 */
export function normaliseProject(project) {
    return {
        id:           project.Id          || project.id          || '',
        name:         project.Name        || project.name        || '',
        description:  project.Description || project.description || '',
        repositories: Array.isArray(project.Repositories)
            ? project.Repositories
            : (Array.isArray(project.repositories) ? project.repositories : []),
        storeId:      project.StoreId     || project.storeId     || '',
        repositoryRoles: copyPlainObject(project.RepositoryRoles ?? project.repositoryRoles),
        customFiles:  Array.isArray(project.CustomFiles)
            ? project.CustomFiles
            : (Array.isArray(project.customFiles) ? project.customFiles : []),
    };
}

/**
 * Normalise a workspace object from the backend.
 *
 * The backend returns `WorkspaceID` and `DateCreated` (not `Id` / `CreatedAt`),
 * so we must map both naming conventions.
 *
 * @param {Object} ws
 * @returns {{ id: string, description: string, createdAt: string, initialized: boolean, folderPath: string, notes: string }}
 */
export function normaliseWorkspace(ws) {
    return {
        id:          ws.WorkspaceID || ws.Id   || ws.id          || '',
        description: ws.Description || ws.description || '',
        createdAt:   ws.DateCreated || ws.CreatedAt || ws.createdAt || ws.created_at || '',
        initialized: ws.Initialized != null ? ws.Initialized : (ws.initialized != null ? ws.initialized : true),
        folderPath:  ws.FolderPath  || ws.folderPath  || '',
        notes:       ws.Notes       ?? ws.notes       ?? '',
    };
}

/**
 * Normalise the response from `GET /api/notes`.
 *
 * Transforms the PascalCase backend shape into camelCase for frontend use:
 *
 * Backend:
 * ```json
 * { "Projects": [{ "ProjectId": "x", "ProjectName": "X",
 *     "Workspaces": [{ "WorkspaceId": "STABLE", "Notes": "" }] }] }
 * ```
 *
 * Normalised:
 * ```json
 * { "projects": [{ "projectId": "x", "projectName": "X",
 *     "workspaces": [{ "workspaceId": "STABLE", "notes": "" }] }] }
 * ```
 *
 * @param {{ Projects: Array<{ ProjectId: string, ProjectName: string,
 *   Workspaces: Array<{ WorkspaceId: string, Notes: string }> }> }} response
 * @returns {{ projects: Array<{ projectId: string, projectName: string,
 *   workspaces: Array<{ workspaceId: string, notes: string }> }> }}
 */
export function normaliseNotesResponse(response) {
    const rawProjects = Array.isArray(response?.Projects) ? response.Projects : [];
    return {
        projects: rawProjects.map((p) => ({
            projectId:   p.ProjectId   || '',
            projectName: p.ProjectName || '',
            workspaces: Array.isArray(p.Workspaces)
                ? p.Workspaces.map((ws) => ({
                    workspaceId: ws.WorkspaceId || '',
                    notes:       ws.Notes ?? '',
                }))
                : [],
        })),
    };
}

/**
 * Normalise an error log entry from the backend.
 *
 * The Go backend serialises struct fields with capitalised keys (`Id`,
 * `Severity`, `Source`, `Message`, `Details`, `Timestamp`, `Project`,
 * `Workspace`, `Repository`). This helper accepts either casing and returns
 * a consistently camelCase-keyed object for use in view code.
 *
 * @param {Object} entry
 * @returns {{
 *   id:         number,
 *   severity:   string,
 *   source:     string,
 *   message:    string,
 *   details:    string,
 *   timestamp:  string,
 *   project:    string,
 *   workspace:  string,
 *   repository: string
 * }}
 */
export function normaliseErrorEntry(entry) {
    return {
        id:         entry.Id         ?? entry.id         ?? 0,
        severity:   entry.Severity   || entry.severity   || '',
        source:     entry.Source     || entry.source     || '',
        message:    entry.Message    || entry.message    || '',
        details:    entry.Details    || entry.details    || '',
        timestamp:  entry.Timestamp  || entry.timestamp  || '',
        project:    entry.Project    || entry.project    || '',
        workspace:  entry.Workspace  || entry.workspace  || '',
        repository: entry.Repository || entry.repository || '',
    };
}

/**
 * Normalise a repository file object from the backend (PascalCase or
 * camelCase `RepositoryFile`, Milestone 2). Mirrors `normaliseCustomFile()`
 * in `views/project-custom-files.js`: fills every field's default and drops
 * any unrecognised key from the input object.
 *
 * @param {Object} f
 * @returns {{ id: string, directory: string, fileName: string, label: string, description: string, content: string, executable: boolean, listInAgents: boolean, dateModified: string }}
 */
export function normaliseRepositoryFile(f) {
    return {
        id:           f.Id           || f.id           || '',
        directory:    f.Directory    ?? f.directory    ?? '',
        fileName:     f.FileName     ?? f.fileName     ?? '',
        label:        f.Label        ?? f.label        ?? '',
        description:  f.Description  ?? f.description  ?? '',
        content:      f.Content      ?? f.content      ?? '',
        executable:   (f.Executable   ?? f.executable)   === true,
        listInAgents: (f.ListInAgents ?? f.listInAgents) === true,
        dateModified: f.DateModified  || f.dateModified  || '',
    };
}

```
###  Path: `/gui/public/js/utils/time.js`

```js
/**
 * Shared time-formatting utilities for the GUI.
 *
 * Consolidates relative-time logic previously duplicated in:
 *   - views/error-log.js (relativeTime)
 *   - components/status-badge.js (formatLastActivity)
 */

// ---------------------------------------------------------------------------
// relativeTime — verbose relative timestamps for error-log entries
// ---------------------------------------------------------------------------

/**
 * Return a human-readable relative time string for the given ISO timestamp.
 * Falls back to the raw timestamp string if parsing fails.
 *
 * @param {string} isoString - ISO 8601 timestamp from the backend.
 * @returns {string}
 */
export function relativeTime(isoString) {
    if (!isoString) return '—';

    let date;
    try {
        date = new Date(isoString);
        if (isNaN(date.getTime())) return isoString;
    } catch {
        return isoString;
    }

    const diffMs  = Date.now() - date.getTime();
    const diffSec = Math.floor(diffMs / 1000);

    if (diffSec < 5)   return 'just now';
    if (diffSec < 60)  return `${diffSec} sec ago`;

    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60)  return `${diffMin} min ago`;

    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24)   return `${diffHr} hr ago`;

    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 30)  return `${diffDay} day${diffDay === 1 ? '' : 's'} ago`;

    const diffMo = Math.floor(diffDay / 30);
    if (diffMo < 12)   return `${diffMo} month${diffMo === 1 ? '' : 's'} ago`;

    const diffYr = Math.floor(diffMo / 12);
    return `${diffYr} yr${diffYr === 1 ? '' : 's'} ago`;
}

// ---------------------------------------------------------------------------
// formatLastActivity — compact relative timestamps for status badges
// ---------------------------------------------------------------------------

/**
 * Format an ISO timestamp into a human-readable relative or absolute string.
 * Returns an empty string when the input is falsy.
 *
 * @param {string|null} isoTimestamp
 * @returns {string}
 */
export function formatLastActivity(isoTimestamp) {
    if (!isoTimestamp) return '';

    const date = new Date(isoTimestamp);
    if (isNaN(date.getTime())) return isoTimestamp; // pass through if unparseable

    const now = Date.now();
    const diffMs = now - date.getTime();
    const diffMinutes = Math.floor(diffMs / 60_000);
    const diffHours = Math.floor(diffMinutes / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMinutes < 1)  return 'just now';
    if (diffMinutes < 60) return `${diffMinutes}m ago`;
    if (diffHours < 24)   return `${diffHours}h ago`;
    if (diffDays < 7)     return `${diffDays}d ago`;

    // Fall back to locale date string for older commits.
    return date.toLocaleDateString();
}

```
---
**File Statistics**
- **Size**: 186.69 KB
- **Lines**: 4945
File: `modules/gui/architecture-components.md`
