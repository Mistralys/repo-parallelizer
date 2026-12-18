/**
 * Unit tests for template-utils.js.
 *
 * Run individually with:
 *   node --test gui/public/js/template-utils.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STORE_LABEL, storeLabel, normaliseTemplate, selectableStores } from './template-utils.js';
import { DEFAULT_STORE_ID } from './utils/constants.js';

test('storeLabel: default store gets the fixed label, others their name or ID', () => {
    assert.equal(storeLabel(DEFAULT_STORE_ID, 'ignored'), DEFAULT_STORE_LABEL);
    assert.equal(storeLabel('team', 'Team store'), 'Team store');
    assert.equal(storeLabel('team', ''), 'team');
    assert.equal(storeLabel('team'), 'team');
});

test('normaliseTemplate accepts PascalCase and camelCase and applies defaults', () => {
    const a = normaliseTemplate({ Id: '1', StoreId: 's', StoreName: 'S', Directory: 'd', FileName: 'f', Label: 'L', Description: 'D', Content: 'c', ListInAgents: true });
    const b = normaliseTemplate({ id: '1', storeId: 's', storeName: 'S', directory: 'd', fileName: 'f', label: 'L', description: 'D', content: 'c', listInAgents: true });
    assert.deepEqual(a, b);
    assert.deepEqual(normaliseTemplate({}), {
        id: '', storeId: '', storeName: '', directory: '', fileName: '', label: '', description: '', content: '', listInAgents: false,
    });
});

test('selectableStores keeps ready, non-read-only stores and tolerates non-arrays', () => {
    const stores = [
        { storeId: 'a', status: 'ready' },
        { storeId: 'b', status: 'ready', writable: true },
        { storeId: 'c', status: 'ready', writable: false },
        { storeId: 'd', status: 'unavailable' },
    ];
    assert.deepEqual(selectableStores(stores).map((s) => s.storeId), ['a', 'b']);
    assert.deepEqual(selectableStores(undefined), []);
});
