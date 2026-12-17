/**
 * Templates View — Repo Parallelizer GUI (`#/templates`).
 *
 * Manages file templates: reusable file definitions kept in a store (the
 * built-in default store or a folder store) that can be copied into project
 * or workspace custom files from those views.
 *
 *   - List: the merged list over all available stores, with a Store column
 *     (the default store is labelled "Default (this machine)", folder stores
 *     by name). Stores that could not be read are named in a notice.
 *   - Empty state with a "New template" button when no template exists.
 *   - Create: the shared file-definition fields plus a store select.
 *     Edit: the store is shown as read-only text (a template never moves).
 *   - Delete asks for confirmation through `showConfirm` first.
 *
 * The server is authoritative for validation; the form shows its message
 * inline when a save is rejected. All dynamic text is set via `textContent`.
 *
 * Router contract: the entry point returns a synchronous cleanup function
 * before any async work; the `destroyed` flag it sets silences late results.
 *
 * @module templates
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { createFormField } from '../components/form-helpers.js';
import { buildFileDefinitionTable, buildFileDefinitionEditor } from '../components/file-definition-editor.js';
import { formatCustomFilePath, isExecutableHint } from './project-custom-files.js';
import { APP_NAME_SHORT, DEFAULT_STORE_ID } from '../utils/constants.js';

/** Label shown for the built-in default store. */
export const DEFAULT_STORE_LABEL = 'Default (this machine)';

/**
 * Display label of a store.
 *
 * @param {string} storeId
 * @param {string} [name] - The store's display name.
 * @returns {string}
 */
export function storeLabel(storeId, name) {
    if (storeId === DEFAULT_STORE_ID) return DEFAULT_STORE_LABEL;
    return name || storeId;
}

/**
 * Normalise a template from the API (stored PascalCase, list entries carry store info).
 *
 * @param {Object} t
 * @returns {{ id: string, storeId: string, storeName: string, directory: string, fileName: string, label: string, description: string, content: string, listInAgents: boolean }}
 */
export function normaliseTemplate(t) {
    return {
        id:           t.Id           ?? t.id           ?? '',
        storeId:      t.StoreId      ?? t.storeId      ?? '',
        storeName:    t.StoreName    ?? t.storeName    ?? '',
        directory:    t.Directory    ?? t.directory    ?? '',
        fileName:     t.FileName     ?? t.fileName     ?? '',
        label:        t.Label        ?? t.label        ?? '',
        description:  t.Description  ?? t.description  ?? '',
        content:      t.Content      ?? t.content      ?? '',
        listInAgents: (t.ListInAgents ?? t.listInAgents) === true,
    };
}

/**
 * Render the Templates view.
 *
 * @param {HTMLElement} container - The `#app` DOM element provided by the router.
 * @param {Object} _params - Route params (none for this route).
 * @returns {function(): void} Cleanup callback.
 */
export function renderTemplates(container, _params) {
    document.title = 'Templates - ' + APP_NAME_SHORT;
    let destroyed = false;

    const root = document.createElement('div');
    root.className = 'templates-view';
    container.appendChild(root);

    /** Loads the data and rebuilds the whole view body. */
    async function load() {
        let result;
        try {
            result = await api.templates.list();
        } catch (err) {
            if (destroyed) return;
            root.replaceChildren(buildHeader(null), buildError(err));
            return;
        }
        if (destroyed) return;

        const list = Array.isArray(result?.templates) ? result.templates.map(normaliseTemplate) : [];
        const unavailable = Array.isArray(result?.unavailableStores) ? result.unavailableStores : [];

        const editorSlot = document.createElement('div');
        editorSlot.className = 'custom-file-editor-slot';

        const newBtn = document.createElement('button');
        newBtn.type = 'button';
        newBtn.className = 'btn btn-primary';
        newBtn.textContent = 'New template';

        /** Opens the editor for `template` (or a blank one) and hides the new button. */
        async function openEditor(template) {
            let form;
            try {
                form = template === null
                    ? await buildCreateForm(closeEditor)
                    : await buildEditForm(template, closeEditor);
            } catch (err) {
                showToast(err.message || 'Failed to open the template.', 'error');
                return;
            }
            if (destroyed) return;
            editorSlot.replaceChildren(form);
            newBtn.hidden = true;
            const first = editorSlot.querySelector('input, textarea, select');
            if (first) first.focus();
        }

        function closeEditor() {
            editorSlot.replaceChildren();
            newBtn.hidden = false;
            newBtn.focus();
        }

        newBtn.addEventListener('click', () => openEditor(null));

        const children = [buildHeader(newBtn)];
        if (unavailable.length > 0) children.push(buildUnavailableNotice(unavailable));

        if (list.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty-state';
            const text = document.createElement('p');
            text.textContent = 'No templates yet. A template is a reusable file you can copy into any project or workspace.';
            const emptyBtn = document.createElement('button');
            emptyBtn.type = 'button';
            emptyBtn.className = 'btn btn-primary';
            emptyBtn.textContent = 'New template';
            emptyBtn.addEventListener('click', () => openEditor(null));
            empty.append(text, emptyBtn);
            children.push(empty);
        } else {
            children.push(buildTable(list, openEditor));
        }
        children.push(editorSlot);
        root.replaceChildren(...children);
    }

    /**
     * @param {HTMLElement|null} newBtn
     * @returns {HTMLElement}
     */
    function buildHeader(newBtn) {
        const header = document.createElement('div');
        header.className = 'page-header';
        const h1 = document.createElement('h1');
        h1.textContent = 'Templates';
        header.appendChild(h1);
        if (newBtn) header.appendChild(newBtn);
        return header;
    }

    /**
     * @param {Error} err
     * @returns {HTMLElement}
     */
    function buildError(err) {
        const el = document.createElement('p');
        el.className = 'form-error';
        el.setAttribute('role', 'alert');
        el.textContent = `Could not load templates: ${err.message || 'unknown error'}`;
        return el;
    }

    /**
     * @param {Array<{ id: string, name: string }>} unavailable
     * @returns {HTMLElement}
     */
    function buildUnavailableNotice(unavailable) {
        const el = document.createElement('p');
        el.className = 'docs-notice docs-notice--warning templates-notice';
        el.setAttribute('role', 'status');
        const names = unavailable.map((s) => storeLabel(s.id, s.name)).join(', ');
        el.textContent = `Templates in ${unavailable.length === 1 ? 'this store are' : 'these stores are'} not listed because the store is unavailable: ${names}.`;
        return el;
    }

    /**
     * @param {ReturnType<typeof normaliseTemplate>[]} list
     * @param {function(Object): Promise<void>} openEditor
     * @returns {HTMLElement}
     */
    function buildTable(list, openEditor) {
        return buildFileDefinitionTable({
            files: list,
            caption: 'File templates',
            pathColumnHeader: 'Path in workspace',
            formatPath: (t) => formatCustomFilePath(t.directory, t.fileName),
            statusColumn: {
                header: 'Store',
                render: (t) => storeLabel(t.storeId, t.storeName),
            },
            onEdit: (t) => openEditor(t),
            onDelete: async (t) => {
                // A cancel/Escape rejection propagates; the table re-enables the button.
                await showConfirm(
                    'Delete Template',
                    `Delete the template "${t.label}" from ${storeLabel(t.storeId, t.storeName)}? ` +
                    'Files already copied from it are not affected. This cannot be undone.',
                );
                try {
                    await api.templates.delete(t.storeId, t.id);
                } catch (err) {
                    showToast(err.message || 'Failed to delete template.', 'error');
                    throw err;
                }
                showToast(`Template "${t.label}" deleted.`, 'success');
                await load();
            },
        });
    }

    /**
     * Create form: store select above the shared editor fields.
     *
     * @param {function(): void} onClose
     * @returns {Promise<HTMLElement>}
     */
    async function buildCreateForm(onClose) {
        const stores = await api.stores.list();
        const writable = (Array.isArray(stores) ? stores : [])
            .filter((s) => s.status === 'ready' && s.writable !== false);
        if (writable.length === 0) {
            throw new Error('No writable store is available.');
        }
        const storeField = createFormField('Store', 'select', 'storeId', {
            value: writable.some((s) => s.storeId === DEFAULT_STORE_ID) ? DEFAULT_STORE_ID : writable[0].storeId,
            choices: writable.map((s) => ({ value: s.storeId, label: storeLabel(s.storeId, s.name) })),
            hint: 'Where the template is saved. It cannot be moved afterwards.',
        });
        const select = storeField.querySelector('select');

        const editor = buildEditor(null, {
            onSave: async (payload) => {
                await api.templates.create(select.value, payload);
                showToast(`Template "${payload.label}" created.`, 'success');
                await load();
            },
            onClose,
        });
        const wrap = document.createElement('div');
        wrap.className = 'template-editor';
        // Inside the form, directly below its title, so it reads as one form.
        editor.insertBefore(storeField, editor.children[1] || null);
        wrap.appendChild(editor);
        return wrap;
    }

    /**
     * Edit form: store as read-only text; the content is fetched on demand
     * because the list omits it.
     *
     * @param {ReturnType<typeof normaliseTemplate>} template
     * @param {function(): void} onClose
     * @returns {Promise<HTMLElement>}
     */
    async function buildEditForm(template, onClose) {
        const full = normaliseTemplate(await api.templates.get(template.storeId, template.id));
        const editor = buildEditor({ ...full, storeId: template.storeId, storeName: template.storeName }, {
            onSave: async (payload) => {
                await api.templates.update(template.storeId, template.id, payload);
                showToast(`Template "${payload.label}" saved.`, 'success');
                await load();
            },
            onClose,
        });
        const store = document.createElement('p');
        store.className = 'template-store-readonly text-secondary';
        store.textContent = `Store: ${storeLabel(template.storeId, template.storeName)}`;
        editor.insertBefore(store, editor.children[1] || null);
        const wrap = document.createElement('div');
        wrap.className = 'template-editor';
        wrap.appendChild(editor);
        return wrap;
    }

    /**
     * @param {Object|null} file
     * @param {{ onSave: function(Object): Promise<void>, onClose: function(): void }} cb
     * @returns {HTMLFormElement}
     */
    function buildEditor(file, cb) {
        return buildFileDefinitionEditor({
            file,
            newTitle: 'New Template',
            pathPrefixLabel: '<workspace>/',
            computeExecutableHint: isExecutableHint,
            formatPathPreview: formatCustomFilePath,
            onSave: cb.onSave,
            onClose: cb.onClose,
        });
    }

    load();

    return () => {
        destroyed = true;
    };
}
