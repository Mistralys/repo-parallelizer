import { test } from 'node:test';
import assert from 'node:assert/strict';

import { assertTemplateUsable } from '../models/template/template-policy.js';

test('copy across stores is allowed and reports crossStore', () => {
    assert.deepEqual(assertTemplateUsable({ templateStoreId: 'default', targetStoreId: 'team', mode: 'copy' }), { crossStore: true });
});

test('copy within one store reports crossStore false', () => {
    assert.deepEqual(assertTemplateUsable({ templateStoreId: 'team', targetStoreId: 'team', mode: 'copy' }), { crossStore: false });
});

test('same-store rule rejects a cross-store copy with a clear message', () => {
    assert.throws(
        () => assertTemplateUsable({ templateStoreId: 'a', targetStoreId: 'b', mode: 'copy' }, 'same-store'),
        /only usable inside their own store/,
    );
    assert.deepEqual(
        assertTemplateUsable({ templateStoreId: 'a', targetStoreId: 'a', mode: 'copy' }, 'same-store'),
        { crossStore: false },
    );
});
