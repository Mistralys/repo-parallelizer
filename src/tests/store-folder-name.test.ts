import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STORE_FOLDER_NAME } from '../models/store/store.types.js';
import { REPOSITORY_INFO_FOLDER_NAME } from '../orchestration/repository-info.js';

test('STORE_FOLDER_NAME equals REPOSITORY_INFO_FOLDER_NAME (deliberate duplicate must not drift)', () => {
    assert.equal(STORE_FOLDER_NAME, REPOSITORY_INFO_FOLDER_NAME);
});
