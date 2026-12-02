import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createTempDirTracker } from './test-helpers.js';
import { readStoreMarkerAt, MAX_MARKER_BYTES } from '../models/store/store-marker-reader.js';

function marker(over: Record<string, unknown> = {}): string {
    return JSON.stringify({ Kind: 'paralizer-store', Id: 'team-a', Name: 'Team A', SchemaVersion: 1, ...over });
}

const makeTempDir = createTempDirTracker('paralizer-store-marker-read-test-');

function writeMarkerFile(root: string, text: string): string {
    const dir = path.join(root, '.workspace');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'store.json');
    fs.writeFileSync(file, text);
    return file;
}

test('readStoreMarkerAt reads a valid marker', () => {
    const root = makeTempDir();
    writeMarkerFile(root, marker());
    const r = readStoreMarkerAt(root);
    assert.ok(r.ok);
    assert.equal(r.marker.Id, 'team-a');
});

test('readStoreMarkerAt reports a missing marker as a read failure', () => {
    const r = readStoreMarkerAt(makeTempDir());
    assert.ok(!r.ok);
    assert.equal(r.code, 'invalid-marker');
    assert.equal(r.stage, 'read');
});

test('readStoreMarkerAt refuses a symlinked .workspace folder', () => {
    const root = makeTempDir();
    const elsewhere = makeTempDir();
    writeMarkerFile(elsewhere, marker());
    fs.symlinkSync(path.join(elsewhere, '.workspace'), path.join(root, '.workspace'));
    const r = readStoreMarkerAt(root);
    assert.ok(!r.ok);
    assert.equal(r.code, 'path-refused');
});

test('readStoreMarkerAt refuses a symlinked marker file', () => {
    const root = makeTempDir();
    const elsewhere = makeTempDir();
    const target = path.join(elsewhere, 'store.json');
    fs.writeFileSync(target, marker());
    fs.mkdirSync(path.join(root, '.workspace'));
    fs.symlinkSync(target, path.join(root, '.workspace', 'store.json'));
    const r = readStoreMarkerAt(root);
    assert.ok(!r.ok);
    assert.equal(r.code, 'path-refused');
});

test('readStoreMarkerAt refuses an oversized marker', () => {
    const root = makeTempDir();
    writeMarkerFile(root, marker({ Description: 'x'.repeat(MAX_MARKER_BYTES + 1) }));
    const r = readStoreMarkerAt(root);
    assert.ok(!r.ok);
    assert.equal(r.stage, 'read');
});

test('readStoreMarkerAt reports invalid JSON as a parse failure', () => {
    const root = makeTempDir();
    writeMarkerFile(root, '{ nope');
    const r = readStoreMarkerAt(root);
    assert.ok(!r.ok);
    assert.equal(r.code, 'invalid-marker');
    assert.equal(r.stage, 'parse');
});
