/**
 * Project Custom Files tab — Repo Parallelizer GUI.
 *
 * CRUD for the files a project copies into every workspace. Rendered inside
 * the "Custom Files" tab panel of `project-detail.js`.
 *
 *   - List: label, workspace-relative path, "listed in AGENTS.md" state,
 *     Edit / Delete per row.
 *   - Editor form (add + edit share one form): label, directory, file name,
 *     description, plain-text content (monospace textarea, no highlighting),
 *     and a "List in AGENTS.md" switch (default off).
 *
 * The server is authoritative for validation (path containment, collisions,
 * size); the form only does cheap required-field/format checks and shows the
 * server's message inline when a save is rejected.
 *
 * ## Keyboard
 *
 * Inside the content textarea, Tab inserts a tab character (scripts and
 * Makefiles need them). To avoid a keyboard trap, pressing Escape first makes
 * the next Tab/Shift+Tab move focus as normal; the hint under the field says so.
 *
 * @module project-custom-files
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { buildFileDefinitionTable, buildFileDefinitionEditor } from '../components/file-definition-editor.js';
import { showCustomFileTransferDialog } from '../components/custom-file-transfer-dialog.js';
import { showCustomFileFromTemplateDialog } from '../components/custom-file-from-template-dialog.js';
import { showCustomFileSaveAsTemplateDialog } from '../components/custom-file-save-as-template-dialog.js';
import { normaliseTemplate, storeLabel, selectableStores } from '../template-utils.js';
import { DEFAULT_STORE_ID } from '../utils/constants.js';

/** Extensions that the server marks executable (mirror of `isExecutableFile`). */
const EXECUTABLE_EXTENSIONS = ['.sh', '.bash', '.zsh', '.ksh', '.command'];

/**
 * Normalise a custom file object from the backend (PascalCase or camelCase).
 *
 * @param {Object} f
 * @returns {{ id: string, directory: string, fileName: string, label: string, description: string, content: string, listInAgents: boolean }}
 */
export function normaliseCustomFile(f) {
    return {
        id:           f.Id           || f.id           || '',
        directory:    f.Directory    ?? f.directory    ?? '',
        fileName:     f.FileName     ?? f.fileName     ?? '',
        label:        f.Label        ?? f.label        ?? '',
        description:  f.Description  ?? f.description  ?? '',
        content:      f.Content      ?? f.content      ?? '',
        listInAgents: (f.ListInAgents ?? f.listInAgents) === true,
        ...(f.LineEnding ?? f.lineEnding ? { lineEnding: f.LineEnding ?? f.lineEnding } : {}),
    };
}

/**
 * Join a directory and file name into the workspace-relative display path.
 *
 * @param {string} directory
 * @param {string} fileName
 * @returns {string}
 */
export function formatCustomFilePath(directory, fileName) {
    const dir = (directory || '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    const name = (fileName || '').trim();
    return dir === '' || dir === '.' ? name : `${dir}/${name}`;
}

/**
 * Client-side mirror of the server's executable heuristic, used only for the
 * live hint in the form. The server decides what is actually written.
 *
 * @param {string} fileName
 * @param {string} content
 * @returns {boolean}
 */
export function isExecutableHint(fileName, content) {
    const lower = (fileName || '').trim().toLowerCase();
    return EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext)) || (content || '').startsWith('#!');
}

/**
 * What differs between the project-level and the workspace-level section:
 * the explanatory texts and the API calls (already bound to their owner).
 *
 * @typedef {Object} CustomFilesScope
 * @property {string} intro - Explanatory paragraph above the list.
 * @property {string} caption - Table caption (screen readers).
 * @property {string} deleteEffect - Sentence in the delete confirmation naming what is removed from disk.
 * @property {string} pathPrefixLabel - Prefix shown before the path in the editor.
 * @property {function(Object): Promise<Object>} create
 * @property {function(string, Object): Promise<Object>} update
 * @property {function(string): Promise<void>} remove
 * @property {string} targetLabel - Label of the target select in the transfer dialog (e.g. `"Target project"`).
 * @property {function(): Promise<Array<{ value: string, label: string, self?: boolean }>>} loadTargets -
 *   The owners a file can be copied/moved to (same hierarchy level; the file's own owner flagged `self`).
 * @property {function(string, { mode: string, targetId: string, directory: string, fileName: string }): Promise<Object>} transfer -
 *   Copies/moves a file (by ID) to the target, already bound to the source owner.
 * @property {function(Object): Promise<Object>} [previewContent] - Renders unsaved content on the server
 *   (payload from the editor, with `workspaceId` at project level). When absent, the editor has no **Preview**.
 * @property {string} [previewWorkspaceId] - Fixed workspace the preview renders for (workspace scope).
 * @property {function(): Promise<string[]>} [loadPreviewWorkspaces] - Workspace IDs for the **Preview for workspace** select (project scope).
 * @property {Array<Object>} [workspaces] - The project's workspaces (project scope only; empty when not supplied).
 * @property {string} [templateContextLabel] - Context line of the from-template dialog (names the project or workspace).
 * @property {function(): Promise<{ templates: Object[], unavailableStores: Array<{ id: string, name: string }> }>} [loadTemplates] -
 *   Merged template list (raw API shape). When absent, the **New from template** button is not rendered.
 * @property {function(string, string, { directory?: string, fileName?: string }): Promise<Object>} [resolveTemplate] -
 *   Advisory resolve of `(storeId, templateId, overrides)` for this owner.
 * @property {function({ templateStoreId: string, templateId: string, directory?: string, fileName?: string, acknowledgeRisk?: boolean }): Promise<Object>} [createFromTemplate] -
 *   Copies a template into this owner as a custom file.
 * @property {function(string, string): Promise<Object>} [saveAsTemplate] -
 *   `(fileId, storeId)`: saves a file of this owner as a new template in the store, already bound to the owner.
 *   When absent, the row menu has no **Save as template** item.
 */

/**
 * Builds the project-level scope: files copied into every workspace.
 *
 * @param {string} projectId
 * @param {{ projectName?: string, workspaces?: Array<Object> }} [context] - What the host view already loaded.
 *   `projectName` labels the from-template dialog (falls back to the ID); `workspaces` is the project's workspace list.
 * @returns {CustomFilesScope}
 */
export function projectScope(projectId, { projectName, workspaces } = {}) {
    return {
        intro:
            'Files listed here are copied into every workspace of this project and kept in sync. ' +
            'Edits made to a copy inside a workspace are overwritten on the next sync, and deleting ' +
            'an entry (or changing its path or name) removes the old copies from all workspaces.',
        caption: 'Custom files of this project',
        deleteEffect: 'The copies in all workspaces of this project are removed from disk.',
        pathPrefixLabel: '<workspace>/',
        create: (payload) => api.projects.customFiles.create(projectId, payload),
        update: (fileId, payload) => api.projects.customFiles.update(projectId, fileId, payload),
        remove: (fileId) => api.projects.customFiles.remove(projectId, fileId),
        targetLabel: 'Target project',
        loadTargets: async () => {
            const projects = await api.projects.list();
            return projects.map((p) => ({ value: p.Id || p.id, label: `${p.Name || p.name} (${p.Id || p.id})`, self: (p.Id || p.id) === projectId }));
        },
        transfer: (fileId, t) => api.projects.customFiles.transfer(projectId, fileId, {
            mode: t.mode, targetProjectId: t.targetId, directory: t.directory, fileName: t.fileName,
        }),
        templateContextLabel: `Project "${projectName || projectId}"`,
        workspaces: Array.isArray(workspaces) ? workspaces : [],
        previewContent: (payload) => api.projects.customFiles.previewCustomFile(projectId, payload),
        loadPreviewWorkspaces: async () => {
            const list = Array.isArray(workspaces) ? workspaces : await api.workspaces.list(projectId);
            return list.map((w) => w.id || w.Id).filter(Boolean);
        },
        loadTemplates: () => api.templates.list(),
        resolveTemplate: (storeId, templateId, overrides) => api.templates.resolve(storeId, templateId, { projectId, ...overrides }),
        createFromTemplate: (payload) => api.projects.customFiles.fromTemplate(projectId, payload),
        saveAsTemplate: (fileId, storeId) => api.templates.fromCustomFile(storeId, { projectId, fileId }),
    };
}

/**
 * Build the Custom Files section.
 *
 * @param {string} projectId
 * @param {Array<Object>} rawFiles - `project.CustomFiles` from the API (may be undefined).
 * @param {function(): Promise<void>} onRefresh - Re-renders the host view (or this section).
 * @param {CustomFilesScope} [scope] - Defaults to the bare project scope (ID only); `workspace-custom-files.js` passes its own.
 * @returns {HTMLElement}
 */
export function buildCustomFilesSection(projectId, rawFiles, onRefresh, scope = projectScope(projectId)) {
    const files = Array.isArray(rawFiles) ? rawFiles.map(normaliseCustomFile) : [];

    const section = document.createElement('section');
    section.className = 'project-custom-files-section';

    const intro = document.createElement('p');
    intro.className = 'text-secondary custom-files-intro';
    intro.textContent = scope.intro;
    section.appendChild(intro);

    const editorSlot = document.createElement('div');
    editorSlot.className = 'custom-file-editor-slot';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-secondary btn-sm';
    addBtn.textContent = '+ Add Custom File';

    /** Opens the editor for `file` (or a blank one) and hides the add button. */
    function openEditor(file) {
        editorSlot.replaceChildren(
            buildEditorForm(scope, file, {
                onSaved: onRefresh,
                onClose: () => {
                    editorSlot.replaceChildren();
                    addBtn.hidden = false;
                    addBtn.focus();
                },
            }),
        );
        addBtn.hidden = true;
        const first = editorSlot.querySelector('input, textarea');
        if (first) first.focus();
    }

    addBtn.addEventListener('click', () => openEditor(null));

    const templateBtn = document.createElement('button');
    templateBtn.type = 'button';
    templateBtn.className = 'btn btn-secondary btn-sm';
    templateBtn.textContent = 'New from template';
    templateBtn.hidden = typeof scope.loadTemplates !== 'function';
    templateBtn.addEventListener('click', () => openFromTemplateDialog(scope, templateBtn, onRefresh));

    if (files.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'empty-state-inline text-secondary';
        empty.textContent = 'No custom files yet.';
        section.appendChild(empty);
    } else {
        section.appendChild(buildFileTable(scope, files, openEditor, onRefresh));
    }

    const toolbar = document.createElement('div');
    toolbar.className = 'custom-files-toolbar';
    toolbar.append(addBtn);
    if (!templateBtn.hidden) toolbar.append(templateBtn);
    section.appendChild(toolbar);
    section.appendChild(editorSlot);

    return section;
}

/**
 * @param {CustomFilesScope} scope
 * @param {ReturnType<typeof normaliseCustomFile>[]} files
 * @param {function(Object): void} openEditor
 * @param {function(): Promise<void>} onRefresh
 * @returns {HTMLElement} A scroll wrapper containing the table.
 */
function buildFileTable(scope, files, openEditor, onRefresh) {
    return buildFileDefinitionTable({
        files,
        caption: scope.caption,
        pathColumnHeader: 'Path in workspace',
        formatPath: (file) => formatCustomFilePath(file.directory, file.fileName),
        statusColumn: {
            header: 'In AGENTS.md',
            render: (file) => (file.listInAgents ? 'Listed' : '—'),
            ariaLabel: (file) => (file.listInAgents ? '' : 'Not listed'),
        },
        onEdit: openEditor,
        onTransfer: (file) => openTransferDialog(scope, file, onRefresh),
        onSaveAsTemplate: typeof scope.saveAsTemplate === 'function' ? (file) => openSaveAsTemplateDialog(scope, file) : undefined,
        onDelete: async (file) => {
            // Lets a cancel/Escape rejection from showConfirm propagate unchanged — the
            // table's own catch just re-enables the Delete button, with no toast, matching
            // the pre-extraction behaviour of never disabling it for a cancelled confirm.
            await showConfirm(
                'Delete Custom File',
                `Delete "${file.label}" (${formatCustomFilePath(file.directory, file.fileName)})? ` +
                `${scope.deleteEffect} This cannot be undone.`,
            );
            try {
                await scope.remove(file.id);
            } catch (err) {
                showToast(err.message || 'Failed to delete custom file.', 'error');
                throw err;
            }
            showToast(`Custom file "${file.label}" deleted.`, 'success');
            await onRefresh();
        },
    });
}

/**
 * Build the add/edit form.
 *
 * @param {CustomFilesScope} scope
 * @param {ReturnType<typeof normaliseCustomFile>|null} file - `null` for a new file.
 * @param {{ onSaved: function(): Promise<void>, onClose: function(): void }} cb
 * @returns {HTMLElement}
 */
function buildEditorForm(scope, file, cb) {
    const isEdit = file !== null;

    return buildFileDefinitionEditor({
        file,
        pathPrefixLabel: scope.pathPrefixLabel,
        computeExecutableHint: isExecutableHint,
        formatPathPreview: formatCustomFilePath,
        previewContent: scope.previewContent,
        previewWorkspaceId: scope.previewWorkspaceId,
        loadPreviewWorkspaces: scope.loadPreviewWorkspaces,
        onSave: async (payload) => {
            if (isEdit) {
                await scope.update(file.id, payload);
            } else {
                await scope.create(payload);
            }
            showToast(`Custom file "${payload.label}" ${isEdit ? 'saved' : 'created'}.`, 'success');
            await cb.onSaved();
        },
        onClose: cb.onClose,
    });
}

/**
 * Opens the shared copy/move dialog for `file`; refreshes the list after a
 * successful transfer and reports it with a toast. A failure to load the
 * targets is reported with an error toast (no dialog).
 *
 * @param {CustomFilesScope} scope
 * @param {ReturnType<typeof normaliseCustomFile>} file
 * @param {function(): Promise<void>} onRefresh
 * @returns {Promise<void>}
 */
async function openTransferDialog(scope, file, onRefresh) {
    let targets;
    try {
        targets = await scope.loadTargets();
    } catch (err) {
        showToast(err.message || 'Failed to load the available targets.', 'error');
        return;
    }
    const mode = await showCustomFileTransferDialog({
        file,
        targetLabel: scope.targetLabel,
        targets,
        transfer: (t) => scope.transfer(file.id, t),
    });
    if (mode === null) return;
    showToast(`Custom file "${file.label}" ${mode === 'move' ? 'moved' : 'copied'}.`, 'success');
    await onRefresh();
}

/**
 * Opens the from-template dialog; refreshes the list after a successful copy.
 * A failure to load the templates is reported with an error toast (no dialog).
 *
 * @param {CustomFilesScope} scope
 * @param {HTMLElement} opener - The button that opened the dialog (receives focus back).
 * @param {function(): Promise<void>} onRefresh
 * @returns {Promise<void>}
 */
async function openFromTemplateDialog(scope, opener, onRefresh) {
    let loaded;
    try {
        loaded = await scope.loadTemplates();
    } catch (err) {
        showToast(err.message || 'Failed to load the templates.', 'error');
        return;
    }
    const templates = (loaded.templates || []).map((raw) => {
        const t = normaliseTemplate(raw);
        return { id: t.id, storeId: t.storeId, storeLabel: storeLabel(t.storeId, t.storeName), label: t.label, directory: t.directory, fileName: t.fileName };
    });
    // Keep the opener as the focus-restore target even if the click moved focus.
    opener.focus();
    const created = await showCustomFileFromTemplateDialog({
        contextLabel: scope.templateContextLabel,
        templates,
        unavailableStores: loaded.unavailableStores || [],
        resolve: (t, overrides) => scope.resolveTemplate(t.storeId, t.id, overrides),
        loadContent: async (t) => normaliseTemplate(await api.templates.get(t.storeId, t.id)).content,
        submit: (payload) => scope.createFromTemplate(payload),
    });
    if (created === null) return;
    showToast('Custom file created from the template.', 'success');
    await onRefresh();
}

/**
 * Opens the save-as-template dialog for `file` and reports the result with a
 * toast. The list does not change, so nothing is refreshed. A failure to load
 * the stores is reported with an error toast (no dialog).
 *
 * @param {CustomFilesScope} scope
 * @param {ReturnType<typeof normaliseCustomFile>} file
 * @returns {Promise<void>}
 */
async function openSaveAsTemplateDialog(scope, file) {
    let all;
    try {
        all = await api.stores.list();
    } catch (err) {
        showToast(err.message || 'Failed to load the stores.', 'error');
        return;
    }
    // Only stores that are ready (and not read-only) can take a template.
    const stores = selectableStores(all)
        .map((s) => ({ value: s.storeId, label: storeLabel(s.storeId, s.name) }));
    const saved = await showCustomFileSaveAsTemplateDialog({
        file,
        path: formatCustomFilePath(file.directory, file.fileName),
        stores,
        defaultStoreId: DEFAULT_STORE_ID,
        save: (storeId) => scope.saveAsTemplate(file.id, storeId),
    });
    if (saved === null) return;
    const name = normaliseTemplate(saved.template || {}).label || file.label;
    showToast(`Template "${name}" saved to ${saved.storeLabel}.`, 'success');
}
