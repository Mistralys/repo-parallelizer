import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createTempDirTracker } from './test-helpers.js';
import {
    parseStoreMarker,
    serialiseStoreMarker,
    migrateStoreMarker,
    readStoreMarkerAt,
    MAX_MARKER_BYTES,
    STORE_MIGRATIONS,
} from '../models/store/store-marker.js';
import { STORE_SCHEMA_VERSION, STORE_MARKER_KIND } from '../models/store/store.types.js';
import { STORE_TRUST_WARNING, STORE_DISCONNECT_NOTICE } from '../models/store/store-trust.js';
import { MAX_STORE_DESCRIPTION_LENGTH } from '../config/config.constants.js';

function marker(over: Record<string, unknown> = {}): string {
    return JSON.stringify({ Kind: 'paralizer-store', Id: 'team-a', Name: 'Team A', SchemaVersion: 1, ...over });
}

test('valid marker parses', () => {
    const r = parseStoreMarker(marker({ Description: '  hello  ' }));
    assert.ok(r.ok);
    assert.deepEqual(r.marker, { Kind: STORE_MARKER_KIND, Id: 'team-a', Name: 'Team A', SchemaVersion: 1, Description: 'hello' });
});

test('invalid fields are rejected', () => {
    const bad: Array<Record<string, unknown>> = [
        { Kind: 'other' }, { Kind: undefined }, { Id: 'Not Kebab' }, { Id: 'default' }, { Id: undefined },
        { Name: '' }, { Name: '   ' }, { Name: 'x'.repeat(121) }, { Name: 5 }, { SchemaVersion: 'a' }, { SchemaVersion: 0 },
        { SchemaVersion: 1.5 }, { Description: 5 }, { Description: 'x'.repeat(MAX_STORE_DESCRIPTION_LENGTH + 1) },
    ];
    for (const over of bad) {
        const r = parseStoreMarker(marker(over));
        assert.ok(!r.ok && r.code === 'invalid-marker', JSON.stringify(over));
    }
    assert.ok(!parseStoreMarker('nope').ok);
    assert.ok(!parseStoreMarker('[]').ok);
});

test('Name of 120 characters is accepted; names need not be unique', () => {
    assert.ok(parseStoreMarker(marker({ Name: 'x'.repeat(120) })).ok);
});

test('newer SchemaVersion yields unsupported-version', () => {
    const r = parseStoreMarker(marker({ SchemaVersion: STORE_SCHEMA_VERSION + 1 }));
    assert.ok(!r.ok && r.code === 'unsupported-version');
});

test('migration table dispatch', () => {
    assert.deepEqual(STORE_MIGRATIONS, {});
    const table = { '1': (raw: Record<string, unknown>) => ({ ...raw, Name: 'migrated' }) };
    const out = migrateStoreMarker({ Name: 'old' }, 1, 2, table);
    assert.equal(out['Name'], 'migrated');
    assert.equal(out['SchemaVersion'], 2);
    assert.deepEqual(migrateStoreMarker({ a: 1 }, 2, 2, table), { a: 1 });
    assert.throws(() => migrateStoreMarker({}, 1, 3, table), /No migration/);
    assert.throws(() => migrateStoreMarker({}, 1, 2, {}), /No migration/);
});

test('serialise omits empty Description and round-trips', () => {
    const text = serialiseStoreMarker({ Kind: STORE_MARKER_KIND, Id: 'team-a', Name: 'T', Description: '   ', SchemaVersion: 1 });
    assert.ok(!text.includes('Description'));
    assert.ok(text.endsWith('\n'));
    const r = parseStoreMarker(text);
    assert.ok(r.ok);
    const withDesc = serialiseStoreMarker({ ...r.marker, Description: ' d ' });
    assert.equal(JSON.parse(withDesc).Description, 'd');
    assert.throws(() => serialiseStoreMarker({ ...r.marker, Id: 'default' }));
});

test('trust and disconnect notices carry the required statements', () => {
    const w = STORE_TRUST_WARNING.toLowerCase();
    for (const part of ['instructions to ai agents', 'executable files', 'repositories to be cloned', 'trust']) {
        assert.ok(w.includes(part), part);
    }
    const d = STORE_DISCONNECT_NOTICE.toLowerCase();
    for (const part of ['only the registration', 'store folder', 'project files', 'workspace folders', 'generated files', 'notes', 'activity', 'aliases', 'untouched']) {
        assert.ok(d.includes(part), part);
    }
});

// ─── readStoreMarkerAt ────────────────────────────────────────────────────────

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
