import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDescription } from '../utils/description.js';

test('normalizeDescription() trims the value', () => {
    assert.strictEqual(normalizeDescription('  hi  ', 500, 'Repository'), 'hi');
});

test('normalizeDescription() maps absent and empty values to undefined', () => {
    assert.strictEqual(normalizeDescription(undefined, 500, 'Store'), undefined);
    assert.strictEqual(normalizeDescription(null, 500, 'Store'), undefined);
    assert.strictEqual(normalizeDescription('   ', 500, 'Store'), undefined);
});

test('normalizeDescription() accepts exactly the cap and rejects one over', () => {
    assert.strictEqual(normalizeDescription('x'.repeat(500), 500, 'Store')?.length, 500);
    assert.throws(
        () => normalizeDescription('x'.repeat(501), 500, 'Store'),
        /^Error: Store description exceeds the maximum length of 500 characters\.$/,
    );
});

test('normalizeDescription() measures the trimmed value against the cap', () => {
    assert.strictEqual(normalizeDescription(' ' + 'x'.repeat(500) + ' ', 500, 'Store')?.length, 500);
});

test('normalizeDescription() rejects non-string values and names the label', () => {
    assert.throws(() => normalizeDescription(42, 500, 'Repository'), /Repository description must be a string/);
});
