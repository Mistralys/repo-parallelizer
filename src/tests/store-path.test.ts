import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { guardedStorePath, StorePathError } from '../models/store/store-path.js';
import { createTempDirTracker } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-store-path-test-');

test('guardedStorePath accepts a not-yet-existing path and returns its absolute path', () => {
    const root = makeTempDir();
    assert.equal(guardedStorePath(root, '.workspace/projects/new'), path.join(path.resolve(root), '.workspace', 'projects', 'new'));
});

test('guardedStorePath rejects unsafe segments', () => {
    const root = makeTempDir();
    for (const bad of ['../x', 'a/../b', 'a//b', '', 'a/./b', 'a\\b', 'a/b/']) {
        assert.throws(() => guardedStorePath(root, bad), StorePathError, `expected "${bad}" to be refused`);
    }
});

test('guardedStorePath rejects a symlink component, even one pointing inside the store', () => {
    const root = makeTempDir();
    fs.mkdirSync(path.join(root, 'real'));
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'));
    assert.throws(() => guardedStorePath(root, 'link/file.json'), /symbolic link/);
});

test('guardedStorePath rejects a symlink pointing outside the store', () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    fs.symlinkSync(outside, path.join(root, 'escape'));
    assert.throws(() => guardedStorePath(root, 'escape/file.json'), StorePathError);
});

test('guardedStorePath rejects the root itself', () => {
    const root = makeTempDir();
    assert.throws(() => guardedStorePath(root, '.'), StorePathError);
});

test('guardedStorePath allows a store root reached through a symlink', () => {
    const real = makeTempDir();
    const holder = makeTempDir();
    const linkRoot = path.join(holder, 'root-link');
    fs.symlinkSync(real, linkRoot);
    assert.doesNotThrow(() => guardedStorePath(linkRoot, '.workspace/store.json'));
});
