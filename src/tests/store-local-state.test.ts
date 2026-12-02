import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    StoreLocalState,
    LOCAL_STATE_QUARANTINED,
    LOCAL_STATE_UNREADABLE,
} from '../models/store/store-local-state.js';
import { getOwn } from '../utils/own-property.js';
import { createTempDirTracker } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-store-local-state-test-');

function setup(storeId = 'team-store') {
    const storage = makeTempDir();
    const state = new StoreLocalState(storage, storeId);
    const dir = path.join(storage, 'stores-state');
    return { storage, state, dir, file: state.getFilePath() };
}

function sleepTick(): void {
    // mtime granularity guard for the "unchanged mtime" assertions
    const end = Date.now() + 15;
    while (Date.now() < end) { /* spin */ }
}

test('lazy creation: no directory or file until the first effective write', () => {
    const { state, dir, file } = setup();
    assert.deepEqual(Object.keys(state.readProject('p').Notes), []);
    assert.equal(state.getKnownProjects(), undefined);
    assert.equal(state.applyProjectPatch('p', {}), false);
    assert.equal(fs.existsSync(dir), false);
    assert.equal(state.applyProjectPatch('p', { LastActivity: '2026-01-01T00:00:00.000Z' }), true);
    assert.equal(file, path.join(dir, 'team-store.json'));
    assert.equal(fs.existsSync(file), true);
    assert.deepEqual(fs.readdirSync(dir), ['team-store.json'], 'no temp file left behind');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf-8')).SchemaVersion, 1);
});

test('activity, notes, aliases, snapshot and fingerprint round-trip', () => {
    const { state } = setup();
    state.applyProjectPatch('p', { LastActivity: '2026-02-02T00:00:00.000Z', Notes: { W1: 'hello' } });
    state.setKnownProjects([{ Id: 'p', Name: 'Project P' }]);
    state.setReviewedFingerprint('abc123');
    state.setRepositoryAliases({ 'store-repo': 'local-repo' });

    const fresh = new StoreLocalState(path.dirname(path.dirname(state.getFilePath())), 'team-store');
    const project = fresh.readProject('p');
    assert.equal(project.LastActivity, '2026-02-02T00:00:00.000Z');
    assert.equal(getOwn(project.Notes, 'W1'), 'hello');
    assert.deepEqual(fresh.getKnownProjects(), [{ Id: 'p', Name: 'Project P' }]);
    assert.equal(fresh.getReviewedFingerprint(), 'abc123');
    assert.equal(getOwn(fresh.getRepositoryAliases(), 'store-repo'), 'local-repo');
    assert.equal(fresh.setReviewedFingerprint(undefined), true);
    assert.equal(fresh.getReviewedFingerprint(), undefined);
});

test('prototype keys are stored as plain data and read back through getOwn', () => {
    const { state, file } = setup();
    state.applyProjectPatch('__proto__', { Notes: JSON.parse('{"constructor":"c","__proto__":"x"}') });
    state.applyProjectPatch('constructor', { LastActivity: 'when' });
    state.setRepositoryAliases(JSON.parse('{"__proto__":"target"}'));

    const raw = fs.readFileSync(file, 'utf-8');
    assert.ok(raw.includes('"__proto__"'));
    assert.equal(Object.prototype.hasOwnProperty.call(({} as object), 'polluted'), false);

    const protoProject = state.readProject('__proto__');
    assert.equal(getOwn(protoProject.Notes, 'constructor'), 'c');
    assert.equal(getOwn(protoProject.Notes, '__proto__'), 'x');
    assert.equal(state.readProject('constructor').LastActivity, 'when');
    assert.equal(getOwn(state.getRepositoryAliases(), '__proto__'), 'target');
    // an unknown project never resolves an inherited key
    assert.equal(state.readProject('toString').LastActivity, undefined);
    assert.deepEqual(Object.keys(state.readProject('toString').Notes), []);
});

test('patch semantics: absent unchanged, string sets (empty included), null deletes one key', () => {
    const { state } = setup();
    state.applyProjectPatch('p', { LastActivity: 'a', Notes: { A: 'one', B: 'two' } });

    state.applyProjectPatch('p', { Notes: { A: '' } });
    let s = state.readProject('p');
    assert.equal(s.LastActivity, 'a', 'absent LastActivity unchanged');
    assert.equal(s.Notes['A'], '', 'empty string is a set');
    assert.equal(s.Notes['B'], 'two', 'absent key unchanged');

    state.applyProjectPatch('p', { Notes: { A: null } });
    s = state.readProject('p');
    assert.equal(getOwn(s.Notes, 'A'), undefined);
    assert.equal(s.Notes['B'], 'two');
    assert.equal(s.LastActivity, 'a');
});

test('re-key patch is a single write', () => {
    const { state, file } = setup();
    state.applyProjectPatch('p', { Notes: { OLD: 'note' } });
    const before = fs.readFileSync(file, 'utf-8');
    assert.equal(state.applyProjectPatch('p', { Notes: { OLD: null, NEW: 'note' } }), true);
    const s = state.readProject('p');
    assert.equal(getOwn(s.Notes, 'OLD'), undefined);
    assert.equal(s.Notes['NEW'], 'note');
    assert.notEqual(fs.readFileSync(file, 'utf-8'), before);
});

test('unchanged LastActivity writes nothing (bytes and mtime unchanged)', () => {
    const { state, file } = setup();
    state.applyProjectPatch('p', { LastActivity: 'same', Notes: { A: 'x' } });
    const bytes = fs.readFileSync(file);
    const mtime = fs.statSync(file).mtimeMs;
    sleepTick();
    assert.equal(state.applyProjectPatch('p', { LastActivity: 'same' }), false);
    assert.equal(state.applyProjectPatch('p', { Notes: { A: 'x' } }), false);
    assert.equal(state.applyProjectPatch('p', { Notes: { MISSING: null } }), false);
    assert.deepEqual(fs.readFileSync(file), bytes);
    assert.equal(fs.statSync(file).mtimeMs, mtime);
});

test('removeProject and renameProject maintain a project\'s entries only', () => {
    const { state } = setup();
    state.applyProjectPatch('a', { LastActivity: 'ta', Notes: { W: 'na' } });
    state.applyProjectPatch('b', { LastActivity: 'tb', Notes: { W: 'nb' } });

    state.renameProject('a', 'c');
    assert.equal(state.readProject('a').LastActivity, undefined);
    assert.equal(state.readProject('c').LastActivity, 'ta');
    assert.equal(state.readProject('c').Notes['W'], 'na');

    state.removeProject('b');
    assert.equal(state.readProject('b').LastActivity, undefined);
    assert.deepEqual(Object.keys(state.readProject('b').Notes), []);
    assert.equal(state.readProject('c').Notes['W'], 'na');
});

test('unreadable file: read is empty plus problem and leaves bytes identical; next write quarantines', () => {
    const { storage, state, dir, file } = setup();
    const other = new StoreLocalState(storage, 'other-store');
    other.applyProjectPatch('p', { Notes: { W: 'other note' } });

    fs.mkdirSync(dir, { recursive: true });
    const garbage = '{ "Notes": not json';
    fs.writeFileSync(file, garbage);

    assert.deepEqual(Object.keys(state.readProject('p').Notes), []);
    assert.deepEqual(state.getProblems().map(p => p.code), [LOCAL_STATE_UNREADABLE]);
    assert.equal(state.getQuarantinePath(), undefined);
    assert.equal(fs.readFileSync(file, 'utf-8'), garbage, 'reads never write');

    // a no-op patch must not quarantine or replace the file
    assert.equal(state.applyProjectPatch('p', {}), false);
    assert.equal(fs.readFileSync(file, 'utf-8'), garbage);

    assert.equal(state.applyProjectPatch('p', { LastActivity: 'now' }), true);
    const quarantined = state.getQuarantinePath();
    assert.ok(quarantined);
    assert.match(path.basename(quarantined), /^team-store\.json\.corrupt-/);
    assert.equal(fs.readFileSync(quarantined, 'utf-8'), garbage, 'quarantined bytes unchanged');
    assert.equal(state.readProject('p').LastActivity, 'now', 'fresh file written');
    assert.deepEqual(state.getProblems().map(p => p.code), [LOCAL_STATE_QUARANTINED]);
    assert.ok(state.getProblems()[0].message.includes(quarantined));

    // other stores' files unaffected
    assert.equal(other.readProject('p').Notes['W'], 'other note');
    assert.deepEqual(other.getProblems(), []);
});

test('a file with an unsupported schema version is treated as unreadable, not overwritten silently', () => {
    const { state, dir, file } = setup();
    fs.mkdirSync(dir, { recursive: true });
    const future = JSON.stringify({ SchemaVersion: 99, Notes: { p: { W: 'keep' } } });
    fs.writeFileSync(file, future);
    assert.deepEqual(state.getProblems().map(p => p.code), [LOCAL_STATE_UNREADABLE]);
    state.applyProjectPatch('p', { LastActivity: 'x' });
    assert.equal(fs.readFileSync(state.getQuarantinePath()!, 'utf-8'), future);
});

test('the same project ID in two stores shares no entries; files survive other stores\' activity', () => {
    const storage = makeTempDir();
    const a = new StoreLocalState(storage, 'store-a');
    const b = new StoreLocalState(storage, 'store-b');
    a.applyProjectPatch('shared', { LastActivity: 'A', Notes: { W: 'note A' } });
    assert.equal(b.readProject('shared').LastActivity, undefined);
    assert.deepEqual(Object.keys(b.readProject('shared').Notes), []);

    b.applyProjectPatch('shared', { Notes: { W: 'note B' } });
    assert.equal(a.readProject('shared').Notes['W'], 'note A');
    assert.equal(b.readProject('shared').Notes['W'], 'note B');
    assert.ok(fs.existsSync(a.getFilePath()));
    assert.ok(fs.existsSync(b.getFilePath()));
});

test('the module never deletes a state file (no unlink/rm of the store file on any operation)', () => {
    const { state, file } = setup();
    state.applyProjectPatch('p', { Notes: { W: 'n' } });
    state.removeProject('p');
    state.setKnownProjects([]);
    state.setRepositoryAliases({});
    state.setReviewedFingerprint(undefined);
    assert.ok(fs.existsSync(file), 'file stays even when it holds no entries');
});
