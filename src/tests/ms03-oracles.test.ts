import { test } from 'node:test';
import assert from 'node:assert/strict';

import { FOLDER_STORE_WITH_FILES_FINGERPRINT, WRITE_GOLDEN } from './fixtures/ms03-oracles.js';
import {
    buildFolderStoreWithFilesFixture,
    renderWriteGolden,
    WRITE_GOLDEN_INPUTS,
} from './fixtures/ms03-oracle-inputs.js';

// Pre-change oracles (captured before MS03): later work packages must keep
// these green. Never recompute the constants from changed code.

test('a folder store with files and templates keeps its pinned content fingerprint', () => {
    const { store } = buildFolderStoreWithFilesFixture();
    assert.equal(store.computeContentFingerprint(), FOLDER_STORE_WITH_FILES_FINGERPRINT);
});

test('the write golden covers all nine file kinds', () => {
    assert.equal(WRITE_GOLDEN.length, WRITE_GOLDEN_INPUTS.length);
    assert.equal(new Set(WRITE_GOLDEN_INPUTS.map((i) => i.key)).size, WRITE_GOLDEN_INPUTS.length);
});

test('writeCustomFiles keeps writing the golden bytes and modes', async () => {
    const actual = await renderWriteGolden();
    assert.deepEqual(actual.map((e) => e.path), WRITE_GOLDEN.map((e) => e.path));
    for (let i = 0; i < WRITE_GOLDEN.length; i++) {
        assert.equal(actual[i].base64, WRITE_GOLDEN[i].base64, `bytes of ${WRITE_GOLDEN[i].path}`);
        if (process.platform !== 'win32') {
            assert.equal(actual[i].mode, WRITE_GOLDEN[i].mode, `mode of ${WRITE_GOLDEN[i].path}`);
        }
    }
});
