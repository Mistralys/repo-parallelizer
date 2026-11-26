/**
 * Project "Storage" section — shows which project store holds the project and
 * lets the user move it to another writable store.
 *
 * Thin mount: it performs no fetch of its own. The caller (the project view)
 * passes the store list, so a failing `api.stores.list()` never affects this
 * section — an empty list simply hides it.
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';

/** The built-in store's ID (mirrors `DEFAULT_STORE_ID` in `src/models/store/store.types.ts`). */
const DEFAULT_STORE_ID = 'default';

/**
 * @param {Object} store
 * @returns {boolean} Whether the store is the built-in default.
 */
function isDefaultStore(store) {
    return store.kind === 'default' || store.storeId === DEFAULT_STORE_ID;
}

/**
 * Build the Storage section, or `null` when only the default store exists.
 *
 * @param {{
 *   project: { id: string, storeId?: string },
 *   stores: Object[],
 *   onMoved?: () => (void|Promise<void>),
 * }} options
 * @returns {HTMLElement|null}
 */
export function buildProjectStorageSection({ project, stores, onMoved }) {
    const storeList = Array.isArray(stores) ? stores : [];
    if (!storeList.some((s) => !isDefaultStore(s))) return null;

    const currentId = project.storeId || DEFAULT_STORE_ID;
    const current   = storeList.find((s) => s.storeId === currentId);

    const section = document.createElement('section');
    section.className = 'project-storage-section card';

    const heading = document.createElement('h3');
    heading.className = 'section-title';
    heading.textContent = 'Storage';
    section.appendChild(heading);

    const currentLine = document.createElement('p');
    currentLine.className = 'project-storage-current';
    currentLine.textContent = current
        ? `Stored in "${current.name || current.storeId}" (${current.storeId}).`
        : `Stored in store "${currentId}".`;
    section.appendChild(currentLine);

    const targets = storeList.filter((s) => s.storeId !== currentId && s.status === 'ready');

    if (targets.length > 0) {
        const row = document.createElement('div');
        row.className = 'project-storage-move';

        const select = document.createElement('select');
        select.className = 'form-select project-storage-select';
        select.setAttribute('aria-label', 'Move project to store');
        targets.forEach((s) => {
            const opt = document.createElement('option');
            opt.value = s.storeId;
            opt.textContent = `${s.name || s.storeId} (${s.storeId})`;
            select.appendChild(opt);
        });
        row.appendChild(select);

        const moveBtn = document.createElement('button');
        moveBtn.type = 'button';
        moveBtn.className = 'btn btn-secondary project-storage-move-btn';
        moveBtn.textContent = 'Move';
        moveBtn.addEventListener('click', async () => {
            moveBtn.disabled = true;
            try {
                await api.projects.moveToStore(project.id, select.value);
                showToast('Project moved.', 'success');
                if (onMoved) await onMoved();
            } catch (err) {
                showToast(err.message || 'Failed to move project.', 'error');
                moveBtn.disabled = false;
            }
        });
        row.appendChild(moveBtn);
        section.appendChild(row);
    }

    const link = document.createElement('a');
    link.className = 'project-storage-link';
    link.href = '#/settings/storage';
    link.textContent = 'Manage stores in Settings > Storage';
    section.appendChild(link);

    return section;
}
