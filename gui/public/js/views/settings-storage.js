/**
 * Settings > Storage tab — Repo Parallelizer GUI.
 *
 * Manages project stores: lists the built-in default store (read-only row)
 * and the registered folder stores, surfaces conflicts, problems and
 * "content changed since review" banners, and offers the per-store actions
 * Edit, Refresh, Materialize, Regenerate, Aliases and Disconnect plus the
 * Create and Connect store flows.
 *
 * Exports `buildStorageTab()`, which returns `{ element, cleanup }`. `cleanup`
 * sets a `destroyed` flag checked by every async continuation, so a response
 * arriving after the user navigated away never touches a detached tree.
 *
 * The tab owns no Save footer: every action is applied immediately through
 * `api.stores`.
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { showStoreFormDialog } from '../components/store-form-dialog.js';
import { showStoreConnectDialog } from '../components/store-connect-dialog.js';
import { showStoreMaterializeDialog } from '../components/store-materialize-dialog.js';
import { STORE_DISCONNECT_NOTICE } from '../components/store-trust-warning.js';
import { normaliseRepo } from '../utils/normalise.js';
import { clearElement } from '../utils/dom.js';
import { DEFAULT_STORE_ID } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Small DOM helpers
// ---------------------------------------------------------------------------

/**
 * @param {string} text
 * @param {string} className
 * @param {() => (void|Promise<void>)} onClick
 * @returns {HTMLButtonElement}
 */
function buildButton(text, className, onClick, tooltip) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = text;
    if (tooltip) btn.title = tooltip;
    btn.addEventListener('click', onClick);
    return btn;
}

/**
 * @param {string} text
 * @returns {HTMLTableCellElement}
 */
function buildCell(text) {
    const td = document.createElement('td');
    td.textContent = text;
    return td;
}

/**
 * @param {string} status - A `StoreStatusCode`.
 * @returns {HTMLSpanElement}
 */
function buildStatusBadge(status) {
    const span = document.createElement('span');
    span.className = `store-status-badge store-status-badge--${status}`;
    span.textContent = status;
    return span;
}

// ---------------------------------------------------------------------------
// Alias panel
// ---------------------------------------------------------------------------

/**
 * Build the alias editor of one store: a table of aliases (change/remove,
 * dangling flagged) and an add form.
 *
 * @param {string} storeId
 * @param {{ onChanged: () => void, isDestroyed: () => boolean }} hooks
 * @returns {{ element: HTMLElement, load: () => Promise<void> }}
 */
export function buildAliasPanel(storeId, { onChanged, isDestroyed }) {
    const element = document.createElement('div');
    element.className = 'store-alias-panel';

    const tableHost = document.createElement('div');
    element.appendChild(tableHost);

    const errorEl = document.createElement('p');
    errorEl.className = 'error-message';
    errorEl.setAttribute('role', 'alert');
    errorEl.hidden = true;
    element.appendChild(errorEl);

    let localRepos = [];

    /** Typed values of the add form; they survive `render()` and clear after a successful add. */
    let draftSource = '';
    let draftTarget = '';

    function showError(message) {
        errorEl.textContent = message;
        errorEl.hidden = !message;
    }

    /** Build a `<select>` of local repositories; keeps an unknown (dangling) value selectable. */
    function buildRepoSelect(selected, label) {
        const select = document.createElement('select');
        select.className = 'form-select';
        select.setAttribute('aria-label', label);
        const ids = localRepos.map((r) => r.id);
        const options = selected && !ids.includes(selected) ? [selected, ...ids] : ids;
        options.forEach((id) => {
            const opt = document.createElement('option');
            opt.value = id;
            opt.textContent = id;
            select.appendChild(opt);
        });
        if (selected) select.value = selected;
        return select;
    }

    async function mutate(fn, failureMessage) {
        showError('');
        try {
            await fn();
        } catch (err) {
            if (!isDestroyed()) showError(err.message || failureMessage);
            return;
        }
        if (isDestroyed()) return;
        await load();
        onChanged();
    }

    /** Add-form submit: clears the draft only once the server accepted the alias. */
    async function addAlias(source, target) {
        showError('');
        try {
            await api.stores.aliases.set(storeId, source, target);
        } catch (err) {
            if (!isDestroyed()) showError(err.message || 'Failed to add the alias.');
            return;
        }
        if (isDestroyed()) return;
        draftSource = '';
        draftTarget = '';
        await load();
        onChanged();
    }

    function render(aliases) {
        clearElement(tableHost);

        if (aliases.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'empty-state';
            empty.textContent = 'No repository aliases.';
            tableHost.appendChild(empty);
        } else {
            const table = document.createElement('table');
            table.className = 'store-alias-table';
            const thead = document.createElement('thead');
            const hr = document.createElement('tr');
            ['Store repository ID', 'Local repository', 'Actions'].forEach((t) => {
                const th = document.createElement('th');
                th.textContent = t;
                hr.appendChild(th);
            });
            thead.appendChild(hr);
            table.appendChild(thead);

            const tbody = document.createElement('tbody');
            aliases.forEach((alias) => {
                const tr = document.createElement('tr');
                tr.dataset.storeRepositoryId = alias.storeRepositoryId;
                if (alias.dangling) tr.classList.add('store-alias-row--dangling');

                tr.appendChild(buildCell(alias.storeRepositoryId));

                const targetTd = document.createElement('td');
                const select = buildRepoSelect(alias.localRepositoryId, `Local repository for ${alias.storeRepositoryId}`);
                targetTd.appendChild(select);
                if (alias.dangling) {
                    const flag = document.createElement('span');
                    flag.className = 'store-status-badge store-status-badge--dangling';
                    flag.textContent = 'dangling';
                    flag.title = 'The target repository is no longer registered.';
                    targetTd.appendChild(flag);
                }
                tr.appendChild(targetTd);

                const actionsTd = document.createElement('td');
                actionsTd.appendChild(buildButton('Change', 'btn btn-secondary btn-sm alias-change-btn', () =>
                    mutate(
                        () => api.stores.aliases.set(storeId, alias.storeRepositoryId, select.value),
                        'Failed to change the alias.',
                    )));
                actionsTd.appendChild(buildButton('Remove', 'btn btn-danger btn-sm alias-remove-btn', () =>
                    mutate(
                        () => api.stores.aliases.remove(storeId, alias.storeRepositoryId),
                        'Failed to remove the alias.',
                    )));
                tr.appendChild(actionsTd);
                tbody.appendChild(tr);
            });
            table.appendChild(tbody);
            tableHost.appendChild(table);
        }

        // ---- Add form ----
        const form = document.createElement('form');
        form.className = 'store-alias-add form-inline';
        form.noValidate = true;

        const sourceInput = document.createElement('input');
        sourceInput.type = 'text';
        sourceInput.name = 'storeRepositoryId';
        sourceInput.className = 'form-input';
        sourceInput.placeholder = 'store repository ID';
        sourceInput.setAttribute('aria-label', 'Store repository ID');

        sourceInput.value = draftSource;
        sourceInput.addEventListener('input', () => { draftSource = sourceInput.value; });

        const targetSelect = buildRepoSelect(draftTarget, 'Local repository');
        targetSelect.name = 'localId';
        targetSelect.addEventListener('change', () => { draftTarget = targetSelect.value; });

        const addBtn = document.createElement('button');
        addBtn.type = 'submit';
        addBtn.className = 'btn btn-primary btn-sm';
        addBtn.textContent = 'Add alias';

        form.appendChild(sourceInput);
        form.appendChild(targetSelect);
        form.appendChild(addBtn);
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const source = sourceInput.value.trim();
            if (!source || !targetSelect.value) {
                showError('Enter a store repository ID and choose a local repository.');
                return;
            }
            addAlias(source, targetSelect.value);
        });
        tableHost.appendChild(form);
    }

    async function load() {
        try {
            const [aliases, repos] = await Promise.all([
                api.stores.aliases.list(storeId),
                api.repositories.list(),
            ]);
            if (isDestroyed()) return;
            localRepos = (Array.isArray(repos) ? repos : []).map(normaliseRepo);
            render(Array.isArray(aliases) ? aliases : []);
        } catch (err) {
            if (isDestroyed()) return;
            clearElement(tableHost);
            showError(err.message || 'Failed to load the aliases.');
        }
    }

    return { element, load };
}

// ---------------------------------------------------------------------------
// Storage tab
// ---------------------------------------------------------------------------

/**
 * Build the Storage tab content.
 *
 * @returns {{ element: HTMLElement, cleanup: () => void }}
 */
export function buildStorageTab() {
    let destroyed = false;
    const isDestroyed = () => destroyed;

    /** Store IDs whose alias panel is expanded; survives reloads. */
    const openAliasPanels = new Set();

    const element = document.createElement('section');
    element.className = 'settings-section storage-tab';

    const heading = document.createElement('h2');
    heading.textContent = 'Project Stores';
    element.appendChild(heading);

    const intro = document.createElement('p');
    intro.className = 'text-muted';
    intro.textContent =
        'A store holds shareable project definitions. The built-in default store always exists; ' +
        'connect folder stores to share projects through version control.';
    element.appendChild(intro);

    const toolbar = document.createElement('div');
    toolbar.className = 'storage-toolbar';
    element.appendChild(toolbar);

    const bannersHost = document.createElement('div');
    bannersHost.className = 'store-banners';
    element.appendChild(bannersHost);

    const tableHost = document.createElement('div');
    tableHost.className = 'storage-table-container';
    element.appendChild(tableHost);

    const problemsHost = document.createElement('div');
    problemsHost.className = 'store-problems';
    element.appendChild(problemsHost);

    // ---- Shared action plumbing ----

    /** Run `fn`, toast failures, and reload the list afterwards. */
    async function runAction(btn, fn, successMessage) {
        btn.disabled = true;
        try {
            await fn();
            if (successMessage && !destroyed) showToast(successMessage, 'success');
        } catch (err) {
            if (err && err.message === 'User cancelled') {
                btn.disabled = false;
                return;
            }
            if (!destroyed) showToast(err.message || 'The action failed.', 'error');
        }
        if (destroyed) return;
        await load();
    }

    function asDialogStore(store) {
        return { id: store.storeId, name: store.name, description: store.description };
    }

    // ---- Toolbar ----
    toolbar.appendChild(buildButton('Create store', 'btn btn-primary storage-create-btn', async () => {
        try {
            await showStoreFormDialog({ mode: 'create' });
        } catch {
            return; // cancelled
        }
        if (!destroyed) await load();
    }, 'Create a new, empty store in a folder you choose, to hold shareable project definitions.'));
    toolbar.appendChild(buildButton('Connect store', 'btn btn-secondary storage-connect-btn', async () => {
        try {
            await showStoreConnectDialog();
        } catch {
            return; // cancelled
        }
        if (!destroyed) await load();
    }, 'Connect an existing store folder (for example one shared through version control). You review a preview first; nothing is registered until you confirm.'));

    // ---- Rendering ----

    function renderBanners(stores) {
        clearElement(bannersHost);
        stores.filter((s) => s.contentChangedSinceReview).forEach((store) => {
            const banner = document.createElement('div');
            banner.className = 'store-banner store-banner--changed';
            banner.setAttribute('role', 'status');
            banner.dataset.storeId = store.storeId;

            const text = document.createElement('span');
            text.textContent =
                `The content of store "${store.name}" changed since you last reviewed it. ` +
                'Check what changed (directives and executable files in particular) before relying on it.';
            banner.appendChild(text);

            const ackBtn = buildButton('Mark reviewed', 'btn btn-secondary btn-sm store-acknowledge-btn', () =>
                runAction(ackBtn, () => api.stores.acknowledge(store.storeId), 'Store marked as reviewed.'));
            banner.appendChild(ackBtn);
            bannersHost.appendChild(banner);
        });
    }

    function buildStoreRow(store) {
        const isDefault = store.kind === 'default' || store.storeId === DEFAULT_STORE_ID;
        const tr = document.createElement('tr');
        tr.dataset.storeId = store.storeId;
        if (isDefault) tr.classList.add('store-row--default');

        tr.appendChild(buildCell(store.storeId));
        tr.appendChild(buildCell(store.name || ''));
        tr.appendChild(buildCell(store.description || ''));
        const pathTd = buildCell(store.rootPath || '');
        pathTd.className = 'store-path-cell';
        tr.appendChild(pathTd);

        const statusTd = document.createElement('td');
        statusTd.appendChild(buildStatusBadge(store.status));
        tr.appendChild(statusTd);

        const actionsTd = document.createElement('td');
        actionsTd.className = 'store-actions-cell';
        if (isDefault) {
            const note = document.createElement('span');
            note.className = 'text-muted';
            note.textContent = 'Built-in';
            actionsTd.appendChild(note);
        } else {
            const add = (text, cls, tooltip, handler) => {
                const btn = buildButton(text, `btn btn-sm ${cls}`, () => handler(btn), tooltip);
                actionsTd.appendChild(btn);
            };
            add('Edit', 'btn-secondary store-edit-btn', 'Change the name and description of this store.', async (btn) => {
                btn.disabled = true;
                try {
                    await showStoreFormDialog({ mode: 'edit', store: asDialogStore(store) });
                } catch {
                    btn.disabled = false;
                    return;
                }
                if (!destroyed) await load();
            });
            add('Refresh', 'btn-secondary store-refresh-btn', 'Re-read the store folder to pick up changes made outside this app, such as a git pull.', (btn) =>
                runAction(btn, () => api.stores.refresh(store.storeId), 'Store refreshed.'));
            add('Materialize', 'btn-secondary store-materialize-btn', 'Match the store\'s repository references against this machine\'s repositories, and register the missing ones.', (btn) =>
                runAction(btn, () => showStoreMaterializeDialog({ store: asDialogStore(store) })));
            add('Regenerate', 'btn-secondary store-regenerate-btn', 'Rewrite the generated workspace files (.code-workspace and index files) of every project in this store.', (btn) =>
                runAction(btn, async () => {
                    const result = await api.stores.regenerate(store.storeId);
                    const failed = (result.projects || []).reduce((n, p) => n + p.failed.length, 0);
                    if (failed > 0) {
                        showToast('Regeneration finished with failures; see the error log.', 'error');
                    }
                }, 'Workspace files regenerated.'));
            add('Aliases', 'btn-secondary store-aliases-btn', 'Show or hide the repository aliases that map this store\'s repository IDs to repositories on this machine.', () => toggleAliases(store.storeId));
            add('Disconnect', 'btn-danger store-disconnect-btn', 'Remove this store from this machine. The store folder and its files are left untouched.', (btn) =>
                runAction(btn, async () => {
                    await showConfirm('Disconnect store', STORE_DISCONNECT_NOTICE);
                    await api.stores.disconnect(store.storeId);
                }, `Store "${store.name}" disconnected.`));
        }
        tr.appendChild(actionsTd);
        return tr;
    }

    function buildAliasRow(store) {
        const tr = document.createElement('tr');
        tr.className = 'store-alias-row';
        tr.dataset.storeId = store.storeId;
        const td = document.createElement('td');
        td.colSpan = 6;
        const panel = buildAliasPanel(store.storeId, { onChanged: refreshSilently, isDestroyed });
        td.appendChild(panel.element);
        tr.appendChild(td);
        panel.load();
        return tr;
    }

    function toggleAliases(storeId) {
        if (openAliasPanels.has(storeId)) openAliasPanels.delete(storeId);
        else openAliasPanels.add(storeId);
        if (lastStores) renderTable(lastStores);
    }

    let lastStores = null;

    function renderTable(stores) {
        clearElement(tableHost);

        const table = document.createElement('table');
        table.className = 'storage-table';
        const thead = document.createElement('thead');
        const hr = document.createElement('tr');
        ['Id', 'Name', 'Description', 'Path', 'Status', 'Actions'].forEach((t) => {
            const th = document.createElement('th');
            th.textContent = t;
            hr.appendChild(th);
        });
        thead.appendChild(hr);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        stores.forEach((store) => {
            tbody.appendChild(buildStoreRow(store));
            if (openAliasPanels.has(store.storeId)) tbody.appendChild(buildAliasRow(store));
        });
        table.appendChild(tbody);
        tableHost.appendChild(table);
    }

    function renderProblems(stores) {
        clearElement(problemsHost);
        const items = [];
        stores.forEach((store) => {
            if (store.conflicts > 0) {
                items.push(`${store.name}: ${store.conflicts} project ID(s) in conflict with another store.`);
            }
            if (store.danglingAliases > 0) {
                items.push(`${store.name}: ${store.danglingAliases} repository alias(es) point to repositories that are no longer registered.`);
            }
            (store.problems || []).forEach((p) => {
                items.push(`${store.name}: ${p.projectId ? `[${p.projectId}] ` : ''}${p.message}`);
            });
            if (store.localStateQuarantinePath) {
                items.push(`${store.name}: a corrupt local-state file was set aside at ${store.localStateQuarantinePath}.`);
            }
        });
        if (items.length === 0) return;

        const title = document.createElement('h3');
        title.textContent = 'Conflicts and problems';
        problemsHost.appendChild(title);
        const ul = document.createElement('ul');
        ul.className = 'store-problem-list';
        items.forEach((text) => {
            const li = document.createElement('li');
            li.textContent = text;
            ul.appendChild(li);
        });
        problemsHost.appendChild(ul);
    }

    function render(stores) {
        lastStores = stores;
        renderBanners(stores);
        renderTable(stores);
        renderProblems(stores);
    }

    /** Reload the list without disturbing open alias panels' own rendering. */
    async function refreshSilently() {
        try {
            const stores = await api.stores.list();
            if (destroyed) return;
            lastStores = Array.isArray(stores) ? stores : [];
            renderBanners(lastStores);
            renderProblems(lastStores);
        } catch {
            // Non-fatal: the banners and problems list stay as they were.
        }
    }

    async function load() {
        try {
            const stores = await api.stores.list();
            if (destroyed) return;
            render(Array.isArray(stores) ? stores : []);
        } catch (err) {
            if (destroyed) return;
            clearElement(tableHost);
            const errorEl = document.createElement('p');
            errorEl.className = 'error-message';
            errorEl.setAttribute('role', 'alert');
            errorEl.textContent = err.message || 'Failed to load the stores.';
            tableHost.appendChild(errorEl);
        }
    }

    const loading = document.createElement('p');
    loading.className = 'text-muted';
    loading.textContent = 'Loading…';
    tableHost.appendChild(loading);
    load();

    return {
        element,
        cleanup() {
            destroyed = true;
        },
    };
}
