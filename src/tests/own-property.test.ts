import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasOwnKey, getOwn } from '../utils/own-property.js';

const INHERITED = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'];

test('hasOwnKey/getOwn: own keys resolve', () => {
    const rec = { a: 1, b: 2 };
    assert.strictEqual(hasOwnKey(rec, 'a'), true);
    assert.strictEqual(getOwn(rec, 'b'), 2);
});

test('hasOwnKey/getOwn: inherited keys and missing keys do not resolve', () => {
    const rec: Record<string, number> = { a: 1 };
    for (const key of [...INHERITED, 'missing']) {
        assert.strictEqual(hasOwnKey(rec, key), false, key);
        assert.strictEqual(getOwn(rec, key), undefined, key);
    }
});

test('hasOwnKey/getOwn: work on prototype-free records', () => {
    const rec: Record<string, number> = Object.create(null);
    rec.a = 1;
    assert.strictEqual(hasOwnKey(rec, 'a'), true);
    assert.strictEqual(getOwn(rec, 'a'), 1);
    for (const key of INHERITED) {
        assert.strictEqual(hasOwnKey(rec, key), false, key);
        assert.strictEqual(getOwn(rec, key), undefined, key);
    }
});

test('hasOwnKey/getOwn: work on a record with an own hasOwnProperty key', () => {
    const rec: Record<string, unknown> = { hasOwnProperty: 5, a: 1 };
    assert.strictEqual(hasOwnKey(rec, 'a'), true);
    assert.strictEqual(hasOwnKey(rec, 'hasOwnProperty'), true);
    assert.strictEqual(getOwn(rec, 'hasOwnProperty'), 5);
    assert.strictEqual(hasOwnKey(rec, 'toString'), false);
});
