/**
 * Shared template helpers — Repo Parallelizer GUI.
 *
 * Used by both the Templates view and the custom files views. Lives in its
 * own module so those views do not import each other.
 *
 * @module template-utils
 */

import { DEFAULT_STORE_ID } from './utils/constants.js';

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
        ...(t.LineEnding ?? t.lineEnding ? { lineEnding: t.LineEnding ?? t.lineEnding } : {}),
    };
}

/**
 * The stores that can take a new template: ready and not read-only.
 *
 * @param {Array<Object>} stores - Raw `api.stores.list()` result.
 * @returns {Array<Object>}
 */
export function selectableStores(stores) {
    return (Array.isArray(stores) ? stores : [])
        .filter((s) => s.status === 'ready' && s.writable !== false);
}
