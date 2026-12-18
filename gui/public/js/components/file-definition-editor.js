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
import { api } from '../api.js';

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
 * @property {function(Object): void} [onTransfer] - When provided, each row's "More actions"
 *   disclosure menu gets a "Copy / Move" item that calls it with the file (the caller opens its own
 *   dialog). Omit it for a table whose files cannot be transferred.
 * @property {function(Object): void} [onSaveAsTemplate] - When provided, the disclosure menu gets a
 *   "Save as template" item that calls it with the file. The row has no menu when neither this nor
 *   `onTransfer` is given.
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
    onTransfer,
    onSaveAsTemplate,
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
        labelCell.className = 'wrap-anywhere';
        labelCell.appendChild(labelEl);
        if (file.description) {
            const desc = document.createElement('div');
            desc.className = 'text-secondary custom-file-desc';
            desc.textContent = file.description;
            labelCell.appendChild(desc);
        }
        tr.appendChild(labelCell);

        const pathCell = document.createElement('td');
        pathCell.className = 'font-mono wrap-anywhere';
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

        const menuItems = [];
        if (onTransfer) menuItems.push({ text: 'Copy / Move', run: () => onTransfer(file) });
        if (onSaveAsTemplate) menuItems.push({ text: 'Save as template', run: () => onSaveAsTemplate(file) });
        const moreMenu = menuItems.length > 0 ? buildRowActionsMenu(file, menuItems) : null;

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
        if (moreMenu) actionsCell.appendChild(moreMenu);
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
// Row actions disclosure menu
// ---------------------------------------------------------------------------

/** Counter giving every menu panel a unique id for `aria-controls`. */
let rowMenuSeq = 0;

/** Open row menus (at most one at a time): closer -> container element. */
const openRowMenus = new Map();
let outsideClickBound = false;

/** Closes every open row menu except `except`. */
function closeRowMenus(except) {
    for (const close of [...openRowMenus.keys()]) {
        if (close !== except) close();
    }
}

/**
 * Builds a disclosure menu: a `<button>` trigger (`aria-expanded` / `aria-controls`)
 * toggling a panel of plain buttons. Deliberately not `role="menu"` — that would
 * promise arrow-key handling this component does not implement — and the panel
 * stays in normal flow inside the actions cell (no absolute positioning), so the
 * table wrapper's `overflow-x: auto` can never clip it. The browser's native
 * button behaviour gives Enter / Space activation; Escape closes and refocuses
 * the trigger; a click outside, or opening another row's menu, closes it.
 *
 * @param {Object} file - Normalised file (its label names the trigger).
 * @param {Array<{ text: string, run: function(): void }>} items
 * @returns {HTMLElement}
 */
function buildRowActionsMenu(file, items) {
    if (!outsideClickBound) {
        outsideClickBound = true;
        document.addEventListener('click', (event) => {
            for (const [close, menu] of [...openRowMenus]) {
                if (!menu.contains(event.target)) close();
            }
        });
    }

    const container = document.createElement('div');
    container.className = 'row-actions-menu';

    const panelId = `row-actions-panel-${++rowMenuSeq}`;
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'btn btn-secondary btn-sm row-actions-trigger';
    trigger.textContent = 'More';
    trigger.setAttribute('aria-label', `More actions for ${file.label}`);
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', panelId);

    const panel = document.createElement('div');
    panel.id = panelId;
    panel.className = 'row-actions-panel';
    panel.hidden = true;

    function setOpen(open) {
        panel.hidden = !open;
        trigger.setAttribute('aria-expanded', String(open));
        if (open) openRowMenus.set(close, container);
        else openRowMenus.delete(close);
    }
    function close() { setOpen(false); }

    trigger.addEventListener('click', () => {
        const willOpen = panel.hidden;
        if (willOpen) closeRowMenus(close);
        setOpen(willOpen);
    });
    container.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !panel.hidden) {
            event.stopPropagation();
            close();
            trigger.focus();
        }
    });

    for (const item of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-secondary btn-sm';
        btn.textContent = item.text;
        btn.addEventListener('click', () => {
            close();
            // The clicked item is hidden now; park focus on the trigger so a dialog opened by
            // the item restores focus there when it closes.
            trigger.focus();
            item.run();
        });
        panel.appendChild(btn);
    }

    container.appendChild(trigger);
    container.appendChild(panel);
    return container;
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
 * @property {string} [noun] - What the form edits, in lower case. Defaults to `'custom file'`; the
 *   Templates view passes `'template'`. Drives the default new-file title (`"New Custom File"`),
 *   the discard confirmation and the save/delete fallback messages.
 * @property {string} [newTitle] - Heading of the form when `file` is `null`. Overrides the title
 *   derived from `noun`.
 * @property {function(Object): Promise<Object>} [previewContent] - When provided, a **Preview** button
 *   renders the unsaved content on the server. Called with `{ fileName, content, directory, lineEnding[, workspaceId] }`;
 *   resolves with the server's answer (`{ ok: true, content, executable, lineEnding }` or `{ ok: false, issues }`)
 *   and rejects with an `Error` whose `message` is shown in the preview region.
 * @property {string} [previewWorkspaceId] - The workspace the preview renders for when it is fixed
 *   (workspace level); names the preview region. Ignored when `loadPreviewWorkspaces` is given.
 * @property {function(): Promise<string[]>} [loadPreviewWorkspaces] - When provided together with
 *   `previewContent`, renders a **Preview for workspace** select over the returned workspace IDs
 *   (default `STABLE`, else the first) and sends the choice as `workspaceId`. An empty list disables Preview.
 * @property {function(Object): Promise<void>} onSave - Called with the save payload
 *   (`{ label, directory, fileName, description, content, listInAgents, lineEnding[, executable] }` —
 *   `lineEnding` is always `'lf'` or `'crlf'`; the `executable` key is present only when
 *   `showExecutable` is `true`). Must reject with an `Error` whose `message` is shown inline when
 *   the save is rejected by the server; a rejection carrying `code: 'variable-usage'` and an
 *   `issues` array is listed issue by issue, with line and column.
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
    noun = 'custom file',
    newTitle,
    previewContent,
    previewWorkspaceId,
    loadPreviewWorkspaces,
    onSave,
    onDelete,
    onClose,
}) {
    const isEdit = file !== null;
    const initial = file || {
        id: '', directory: '', fileName: '', label: '', description: '', content: '', listInAgents: false, executable: false,
    };
    const storedLineEnding = isLineEnding(initial.lineEnding) ? initial.lineEnding : null;

    const form = document.createElement('form');
    form.className = 'custom-file-form card';
    form.noValidate = true;

    const title = document.createElement('h4');
    title.className = 'form-section-title';
    title.textContent = isEdit ? `Edit "${initial.label}"` : (newTitle ?? `New ${titleCase(noun)}`);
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
    form.appendChild(buildVariablesHelp());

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

    // ---- Line endings ----
    // Files with a stored setting show it and never follow the file name. New files and
    // files without a stored setting follow `defaultLineEndingFor(fileName)` until touched.
    const lineEndingField = createFormField('Line endings', 'select', 'lineEnding', {
        value: storedLineEnding ?? defaultLineEndingFor(initial.fileName),
        choices: [
            { value: 'lf', label: 'Linux (LF)' },
            { value: 'crlf', label: 'Windows (CRLF)' },
        ],
    });
    const lineEndingSelect = lineEndingField.querySelector('select');
    const lineEndingHint = document.createElement('span');
    lineEndingHint.className = 'hint';
    lineEndingHint.id = `${lineEndingSelect.id}-hint`;
    lineEndingHint.textContent = isEdit && storedLineEnding === null
        ? 'This file has no line-ending setting yet: it is written with the default for its type. ' +
          'Saving stores the selected value, which can change how it is written.'
        : (storedLineEnding === null
            ? 'Follows the file name (Windows scripts use CRLF) until you choose a value.'
            : '');
    lineEndingHint.hidden = lineEndingHint.textContent === '';
    if (!lineEndingHint.hidden) lineEndingSelect.setAttribute('aria-describedby', lineEndingHint.id);
    lineEndingField.appendChild(lineEndingHint);
    const lineEndingWarning = document.createElement('span');
    lineEndingWarning.className = 'hint line-ending-warning';
    lineEndingWarning.id = `${lineEndingSelect.id}-warning`;
    lineEndingWarning.setAttribute('aria-live', 'polite');
    lineEndingWarning.hidden = true;
    lineEndingField.appendChild(lineEndingWarning);
    form.appendChild(lineEndingField);

    let lineEndingTouched = false;
    lineEndingSelect.addEventListener('change', () => { lineEndingTouched = true; });

    // The server's verdict from the last preview; replaces the client hint until the input changes.
    let previewedExecutable = null;

    function isExecutableNow() {
        if (executableInput && executableInput.checked) return true;
        if (previewedExecutable !== null) return previewedExecutable;
        return typeof computeExecutableHint === 'function'
            && computeExecutableHint(inp('fileName').value, content.value) === true;
    }
    function updateLineEndingWarning() {
        const warn = lineEndingSelect.value === 'crlf' && isExecutableNow();
        lineEndingWarning.textContent = warn
            ? 'Warning: Windows (CRLF) line endings break a Unix script (a CRLF shebang cannot run). You can still save.'
            : '';
        lineEndingWarning.hidden = !warn;
        if (warn) lineEndingSelect.setAttribute('aria-describedby',
            [lineEndingHint.hidden ? '' : lineEndingHint.id, lineEndingWarning.id].filter(Boolean).join(' '));
        else if (lineEndingHint.hidden) lineEndingSelect.removeAttribute('aria-describedby');
        else lineEndingSelect.setAttribute('aria-describedby', lineEndingHint.id);
    }
    function followFileName() {
        if (storedLineEnding === null && !lineEndingTouched) {
            lineEndingSelect.value = defaultLineEndingFor(inp('fileName').value);
        }
        updateLineEndingWarning();
    }
    inp('fileName').addEventListener('input', followFileName);
    content.addEventListener('input', updateLineEndingWarning);
    lineEndingSelect.addEventListener('change', updateLineEndingWarning);
    if (executableInput) executableInput.addEventListener('change', updateLineEndingWarning);
    updateLineEndingWarning();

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
        const exec = previewedExecutable !== null
            ? previewedExecutable
            : typeof computeExecutableHint === 'function'
                && computeExecutableHint(inp('fileName').value, content.value);
        summary.textContent = `Will be written to ${pathPrefixLabel}${p}` +
            (exec ? ' and marked executable.' : '.');
    }
    ['directory', 'fileName', 'content'].forEach((n) => inp(n).addEventListener('input', updateSummary));
    updateSummary();

    // ---- Preview (optional) ----
    let previewBtn = null;
    let previewSeq = 0;
    let previewShown = false;
    let previewStatus = null;
    let previewRegion = null;
    let previewSelect = null;
    let previewReady = true;
    let previewBusy = false;

    function refreshPreviewButton() {
        if (previewBtn) previewBtn.disabled = previewBusy || !previewReady;
    }

    /** Drops any in-flight answer and marks a shown result as out of date. */
    function markPreviewStale() {
        previewSeq += 1;
        previewBusy = false;
        if (previewBtn) {
            previewBtn.removeAttribute('aria-busy');
            refreshPreviewButton();
        }
        const hadExecutable = previewedExecutable !== null;
        previewedExecutable = null;
        if (hadExecutable) { updateSummary(); updateLineEndingWarning(); }
        if (previewShown && previewRegion) {
            previewRegion.classList.add('preview-stale');
            previewStatus.textContent = 'Out of date — preview again';
        }
    }

    if (typeof previewContent === 'function') {
        const previewGroup = document.createElement('div');
        previewGroup.className = 'form-group custom-file-preview';

        let previewHint = null;
        if (typeof loadPreviewWorkspaces === 'function') {
            const field = createFormField('Preview for workspace', 'select', 'previewWorkspace', { choices: [] });
            previewSelect = field.querySelector('select');
            previewSelect.disabled = true;
            previewHint = document.createElement('span');
            previewHint.className = 'hint';
            previewHint.id = `${previewSelect.id}-hint`;
            previewHint.hidden = true;
            field.appendChild(previewHint);
            previewGroup.appendChild(field);
            previewReady = false;
            previewSelect.addEventListener('change', markPreviewStale);

            const showNoWorkspaces = (message) => {
                previewSelect.replaceChildren();
                previewSelect.disabled = true;
                previewHint.textContent = message;
                previewHint.hidden = false;
                previewReady = false;
                refreshPreviewButton();
            };
            Promise.resolve()
                .then(() => loadPreviewWorkspaces())
                .then((ids) => {
                    const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id !== '') : [];
                    if (list.length === 0) {
                        showNoWorkspaces('This project has no workspaces to preview for.');
                        return;
                    }
                    previewSelect.replaceChildren(...list.map((id) => {
                        const opt = document.createElement('option');
                        opt.value = id;
                        opt.textContent = id;
                        return opt;
                    }));
                    previewSelect.value = list.includes('STABLE') ? 'STABLE' : list[0];
                    previewSelect.disabled = false;
                    previewReady = true;
                    refreshPreviewButton();
                })
                .catch(() => showNoWorkspaces('Could not load the workspaces to preview for.'));
        }

        previewStatus = document.createElement('p');
        previewStatus.className = 'text-secondary custom-file-preview-status';
        previewStatus.setAttribute('aria-live', 'polite');
        previewGroup.appendChild(previewStatus);

        previewRegion = document.createElement('div');
        previewRegion.className = 'scroll-region scroll-region--bounded custom-file-preview-region';
        previewRegion.tabIndex = 0;
        previewRegion.setAttribute('role', 'region');
        previewRegion.hidden = true;
        previewGroup.appendChild(previewRegion);

        const previewInfo = document.createElement('p');
        previewInfo.className = 'text-secondary custom-file-preview-info';
        previewInfo.hidden = true;
        previewGroup.appendChild(previewInfo);

        form.appendChild(previewGroup);

        ['content', 'fileName', 'directory'].forEach((n) => inp(n).addEventListener('input', markPreviewStale));
        lineEndingSelect.addEventListener('change', markPreviewStale);

        const lineEndingLabels = { lf: 'Linux (LF)', crlf: 'Windows (CRLF)' };

        function showPreviewResult(workspaceId, result) {
            previewShown = true;
            previewRegion.classList.remove('preview-stale');
            previewRegion.hidden = false;
            previewInfo.hidden = true;
            if (result && result.ok === true) {
                previewRegion.setAttribute('aria-label', `Rendered preview for workspace ${workspaceId}`);
                const pre = document.createElement('pre');
                pre.className = 'custom-file-preview-content';
                pre.textContent = typeof result.content === 'string' ? result.content : '';
                previewRegion.replaceChildren(pre);
                const parts = [`Line endings: ${lineEndingLabels[result.lineEnding] ?? 'As typed (no setting)'}`];
                if (result.executable === true) parts.push('Will be marked executable');
                previewInfo.textContent = parts.join('. ');
                previewInfo.hidden = false;
                previewedExecutable = result.executable === true;
                updateSummary();
                updateLineEndingWarning();
                previewStatus.textContent = 'Preview ready';
            } else {
                previewRegion.setAttribute('aria-label', `Preview problems for workspace ${workspaceId}`);
                const issues = Array.isArray(result && result.issues) ? result.issues : [];
                const list = document.createElement('ul');
                for (const issue of issues) {
                    const li = document.createElement('li');
                    const where = issue.line !== undefined
                        ? `Line ${issue.line}${issue.column !== undefined ? `, column ${issue.column}` : ''}: `
                        : '';
                    li.textContent = `${where}${issue.message}${issue.variable ? ` (${issue.variable})` : ''}`;
                    list.appendChild(li);
                }
                previewRegion.replaceChildren(list);
                previewStatus.textContent = `Preview found ${issues.length} ${issues.length === 1 ? 'problem' : 'problems'}`;
            }
        }

        function showPreviewFailure(workspaceId, err) {
            previewShown = true;
            previewRegion.classList.remove('preview-stale');
            previewRegion.hidden = false;
            previewInfo.hidden = true;
            previewRegion.setAttribute('aria-label', `Preview error for workspace ${workspaceId}`);
            const msg = document.createElement('p');
            msg.textContent = err?.message || 'The preview failed.';
            previewRegion.replaceChildren(msg);
            previewStatus.textContent = 'Preview failed';
        }

        previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'btn btn-secondary btn-sm';
        previewBtn.textContent = 'Preview';
        if (previewHint) previewBtn.setAttribute('aria-describedby', previewHint.id);
        refreshPreviewButton();

        previewBtn.addEventListener('click', async () => {
            if (previewBusy || !previewReady) return;
            const token = ++previewSeq;
            const workspaceId = previewSelect ? previewSelect.value : (previewWorkspaceId ?? '');
            const payload = {
                fileName:   inp('fileName').value.trim(),
                content:    content.value,
                directory:  inp('directory').value.trim(),
                lineEnding: lineEndingSelect.value,
            };
            if (previewSelect) payload.workspaceId = workspaceId;
            previewBusy = true;
            previewBtn.setAttribute('aria-busy', 'true');
            refreshPreviewButton();
            let result;
            let failure = null;
            try {
                result = await previewContent(payload);
            } catch (err) {
                failure = err;
            }
            if (token !== previewSeq) return; // an input change or a newer request superseded this one
            previewBusy = false;
            previewBtn.removeAttribute('aria-busy');
            refreshPreviewButton();
            if (failure) showPreviewFailure(workspaceId, failure);
            else showPreviewResult(workspaceId, result);
        });
    }

    // ---- Form-level error (server rejections) ----
    const formError = document.createElement('div');
    formError.className = 'form-error custom-file-form-error';
    formError.setAttribute('role', 'alert');
    formError.tabIndex = -1;
    formError.hidden = true;
    form.appendChild(formError);

    /** Shows a plain message in the form error. */
    function showFormError(message) {
        formError.textContent = message;
        formError.hidden = false;
    }

    /**
     * Shows a `variable-usage` refusal: one list entry per issue with line and column,
     * and moves focus to the alert.
     */
    function showVariableUsageIssues(err) {
        const heading = document.createElement('p');
        heading.textContent = `This ${noun} was not saved: its content uses variable commands incorrectly.`;
        const list = document.createElement('ul');
        for (const issue of err.issues) {
            const li = document.createElement('li');
            const where = issue.line !== undefined
                ? `Line ${issue.line}${issue.column !== undefined ? `, column ${issue.column}` : ''}: `
                : '';
            li.textContent = `${where}${issue.message}${issue.variable ? ` (${issue.variable})` : ''}`;
            list.appendChild(li);
        }
        formError.replaceChildren(heading, list);
        formError.hidden = false;
        formError.focus();
    }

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
    if (previewBtn) actions.appendChild(previewBtn);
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
                showFormError(err?.message || `Failed to delete ${noun}.`);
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
            lineEndingSelect.value,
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
                await showConfirm('Discard Changes', `Discard your unsaved changes to this ${noun}?`);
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
            showFormError('File name must not contain path separators — use the directory field.');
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
            lineEnding:   lineEndingSelect.value,
        };
        if (showExecutable) payload.executable = executableInput.checked;

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
        try {
            await onSave(payload);
        } catch (err) {
            if (err && err.code === 'variable-usage' && Array.isArray(err.issues) && err.issues.length > 0) {
                showVariableUsageIssues(err);
            } else {
                showFormError(err?.message || `Failed to save ${noun}.`);
            }
            saveBtn.disabled = false;
            saveBtn.textContent = isEdit ? 'Save' : 'Create';
        }
    });

    return form;
}

// ---------------------------------------------------------------------------
// Variables help
// ---------------------------------------------------------------------------

/** Module-level cache of the built-in variable list (one fetch per page session). */
let builtinsPromise = null;

/** Fetches the built-ins once; a failure is not cached so Retry can try again. */
function loadBuiltinsOnce() {
    if (builtinsPromise === null) {
        builtinsPromise = api.variables.builtins().catch((err) => {
            builtinsPromise = null;
            throw err;
        });
    }
    return builtinsPromise;
}

/** Test hook: forgets the cached variable list. */
export function resetVariablesHelpCache() {
    builtinsPromise = null;
}

/**
 * Builds the **Variables** disclosure: the command and escape syntax are always
 * visible; the built-in list is fetched on first open.
 *
 * @returns {HTMLDetailsElement}
 */
function buildVariablesHelp() {
    const details = document.createElement('details');
    details.className = 'custom-file-variables-help';
    const summary = document.createElement('summary');
    summary.textContent = 'Variables';
    details.appendChild(summary);

    const syntax = document.createElement('p');
    syntax.textContent = 'Insert a variable value with a command such as {showvar: $WORKSPACE.ID}. '
        + 'It is filled in for each workspace when the file is written.';
    const escape = document.createElement('p');
    escape.textContent = 'To write a command literally, escape its braces: \\{showvar: $X\\} is written as {showvar: $X}.';
    const listSlot = document.createElement('div');
    listSlot.className = 'custom-file-variables-list';
    details.append(syntax, escape, listSlot);

    let started = false;

    function renderList(data) {
        const wrap = document.createDocumentFragment();
        const commands = Array.isArray(data && data.commands) ? data.commands : [];
        const variables = Array.isArray(data && data.variables) ? data.variables : [];
        if (commands.length > 0) {
            const h = document.createElement('p');
            h.textContent = 'Commands:';
            const ul = document.createElement('ul');
            for (const c of commands) {
                const li = document.createElement('li');
                const code = document.createElement('code');
                code.textContent = c.usage;
                li.appendChild(code);
                ul.appendChild(li);
            }
            wrap.append(h, ul);
        }
        const h2 = document.createElement('p');
        h2.textContent = 'Built-in variables:';
        const ul2 = document.createElement('ul');
        for (const v of variables) {
            const li = document.createElement('li');
            const code = document.createElement('code');
            code.textContent = `$${v.name}`;
            li.append(code, ` — ${v.description}`);
            ul2.appendChild(li);
        }
        wrap.append(h2, ul2);
        listSlot.replaceChildren(wrap);
    }

    function load() {
        listSlot.textContent = 'Loading…';
        loadBuiltinsOnce().then(renderList, () => {
            const msg = document.createElement('p');
            msg.className = 'form-error';
            msg.textContent = 'Could not load the variable list.';
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'btn btn-secondary btn-sm';
            retry.textContent = 'Retry';
            retry.addEventListener('click', load);
            listSlot.replaceChildren(msg, retry);
        });
    }

    details.addEventListener('toggle', () => {
        if (details.open && !started) {
            started = true;
            load();
        }
    });
    return details;
}

/** True for a valid stored line-ending setting. */
function isLineEnding(value) {
    return value === 'lf' || value === 'crlf';
}

/**
 * Client-side mirror of the server's `defaultLineEndingFor`: Windows scripts
 * (`.bat`, `.cmd`, `.ps1`) use CRLF, everything else LF. The server decides what is written.
 */
function defaultLineEndingFor(fileName) {
    const lower = (fileName || '').trim().toLowerCase();
    return lower.endsWith('.bat') || lower.endsWith('.cmd') || lower.endsWith('.ps1') ? 'crlf' : 'lf';
}

/** `'custom file'` -> `'Custom File'`. */
function titleCase(text) {
    return text.replace(/\b\w/g, (c) => c.toUpperCase());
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
