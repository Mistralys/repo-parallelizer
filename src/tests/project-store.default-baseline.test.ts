import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runNormalisedDefaultStoreScenario } from './fixtures/default-store-scenario.js';
import { DEFAULT_STORE_BASELINE } from './fixtures/default-store-baseline.js';

// T-01: the default store's persisted bytes equal the post-M1 baseline, step by step.
test('default store scenario replays byte-identical to the baseline', () => {
    const actual = runNormalisedDefaultStoreScenario();
    assert.strictEqual(actual.length, DEFAULT_STORE_BASELINE.length);
    actual.forEach((step, i) => {
        const expected = DEFAULT_STORE_BASELINE[i];
        assert.strictEqual(step.label, expected.label);
        assert.strictEqual(step.index, expected.index, `index bytes differ at step "${step.label}"`);
        assert.deepStrictEqual(step.projects, expected.projects, `project bytes differ at step "${step.label}"`);
    });
});

// Determinism self-check: a second run in the same process yields identical bytes.
test('default store scenario is deterministic across runs', () => {
    assert.deepStrictEqual(runNormalisedDefaultStoreScenario(), runNormalisedDefaultStoreScenario());
});
