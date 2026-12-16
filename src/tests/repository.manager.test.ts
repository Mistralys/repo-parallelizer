import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { RepositoryManager } from '../models/repository/repository.manager.js';
import { NotFoundError } from '../errors.js';
import { MAX_REPOSITORY_DESCRIPTION_LENGTH } from '../config/config.constants.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-repo-test-');

function makeManager(base: string): RepositoryManager {
    const config = makeTestConfig(base);
    fs.mkdirSync(config.storageFolder, { recursive: true });
    return new RepositoryManager(config);
}

// ─── list ────────────────────────────────────────────────────────────────────

test('list returns empty array when no repositories exist', () => {
    const manager = makeManager(makeTempDir());
    assert.deepStrictEqual(manager.list(), []);
});

test('list returns all added repositories', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/alpha.git' });
    manager.add({ url: 'https://github.com/user/beta.git' });
    const repos = manager.list();
    assert.strictEqual(repos.length, 2);
    assert.ok(repos.some((r) => r.Id === 'alpha'));
    assert.ok(repos.some((r) => r.Id === 'beta'));
});

// ─── getById ─────────────────────────────────────────────────────────────────

test('getById returns the matching repository', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/my-repo.git' });
    const repo = manager.getById('my-repo');
    assert.ok(repo !== undefined);
    assert.strictEqual(repo.Id, 'my-repo');
    assert.strictEqual(repo.Url, 'https://github.com/user/my-repo.git');
});

test('getById returns undefined for a non-existent ID', () => {
    const manager = makeManager(makeTempDir());
    assert.strictEqual(manager.getById('nonexistent'), undefined);
});

// ─── exists ──────────────────────────────────────────────────────────────────

test('exists returns true when repository is present', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    assert.ok(manager.exists('repo'));
});

test('exists returns false when repository is absent', () => {
    const manager = makeManager(makeTempDir());
    assert.strictEqual(manager.exists('nonexistent'), false);
});

// ─── add ─────────────────────────────────────────────────────────────────────

test('add infers ID from HTTPS URL when no explicit ID is given', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/my-repo.git' });
    assert.strictEqual(repo.Id, 'my-repo');
});

test('add infers ID from SSH URL when no explicit ID is given', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'git@github.com:user/my-repo.git' });
    assert.strictEqual(repo.Id, 'my-repo');
});

test('add uses explicit ID when provided', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/repo.git', id: 'custom-id' });
    assert.strictEqual(repo.Id, 'custom-id');
});

test('add defaults Name to the resolved ID when name is omitted', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/my-repo.git' });
    assert.strictEqual(repo.Name, 'my-repo');
});

test('add stores the provided Name when given', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/repo.git', name: 'My Repository' });
    assert.strictEqual(repo.Name, 'My Repository');
});

test('add persists the repository so list() immediately reflects it', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    assert.strictEqual(manager.list().length, 1);
});

test('add throws a descriptive error when URL produces an empty slug and no ID is given', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.add({ url: '!@#$%' }),
        /empty slug/,
    );
});

test('add throws a descriptive error for duplicate ID', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', id: 'my-repo' });
    assert.throws(
        () => manager.add({ url: 'https://github.com/user/other.git', id: 'my-repo' }),
        /already exists/,
    );
});

test('add throws a descriptive error for duplicate URL', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    assert.throws(
        () => manager.add({ url: 'https://github.com/user/repo.git', id: 'repo-alias' }),
        /already exists/,
    );
});

// ─── update ──────────────────────────────────────────────────────────────────

test('update changes the Name of the repository', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Old Name' });
    const updated = manager.update('repo', { name: 'New Name' });
    assert.strictEqual(updated.Name, 'New Name');
});

test('update persists the change so getById() reflects it', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Old Name' });
    manager.update('repo', { name: 'New Name' });
    assert.strictEqual(manager.getById('repo')?.Name, 'New Name');
});

test('update throws a descriptive error for a non-existent ID', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.update('nonexistent', { name: 'Whatever' }),
        /does not exist/,
    );
});

test('update throws NotFoundError for a non-existent ID', () => {
    const manager = makeManager(makeTempDir());
    try {
        manager.update('nonexistent', { name: 'Whatever' });
        assert.fail('expected an error to be thrown');
    } catch (err) {
        assert.ok(err instanceof NotFoundError);
    }
});

// ─── update: url support ────────────────────────────────────────────────────

test('update without a url param behaves identically to name-only update (regression)', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Old Name' });
    const updated = manager.update('repo', { name: 'New Name' });
    assert.strictEqual(updated.Name, 'New Name');
    assert.strictEqual(updated.Url, 'https://github.com/user/repo.git');
    assert.strictEqual(updated.credentialsStripped, undefined);
});

test('update with a url param persists the trimmed, cleaned URL', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Old Name' });
    const updated = manager.update('repo', { name: 'Old Name', url: '  https://github.com/user/new-repo.git  ' });
    assert.strictEqual(updated.Url, 'https://github.com/user/new-repo.git');
    assert.strictEqual(manager.getById('repo')?.Url, 'https://github.com/user/new-repo.git');
});

test('update strips embedded credentials from a provided url and sets credentialsStripped', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Old Name' });
    const updated = manager.update('repo', { name: 'Old Name', url: 'https://ghp_abc@github.com/user/repo.git' });
    assert.strictEqual(updated.Url, 'https://github.com/user/repo.git');
    assert.strictEqual(updated.credentialsStripped, true);
});

test('update does not set credentialsStripped when the provided url has no embedded credentials', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Old Name' });
    const updated = manager.update('repo', { name: 'Old Name', url: 'https://github.com/user/new-repo.git' });
    assert.strictEqual(updated.credentialsStripped, undefined);
});

test('update does not persist credentialsStripped to the store', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Old Name' });
    manager.update('repo', { name: 'Old Name', url: 'https://ghp_abc@github.com/user/repo.git' });
    const stored = manager.getById('repo');
    assert.strictEqual(stored?.credentialsStripped, undefined);
});

test('update rejects with a plain Error when the cleaned url duplicates another repository\'s URL', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/alpha.git' });
    manager.add({ url: 'https://github.com/user/beta.git' });
    assert.throws(
        () => manager.update('beta', { name: 'Beta', url: 'https://github.com/user/alpha.git' }),
        /already exists/,
    );
});

test('update allows setting a url identical to the record\'s own current URL (self-exclusion)', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Old Name' });
    const updated = manager.update('repo', { name: 'New Name', url: 'https://github.com/user/repo.git' });
    assert.strictEqual(updated.Url, 'https://github.com/user/repo.git');
    assert.strictEqual(updated.Name, 'New Name');
});

test('update duplicate url check compares against the cleaned URL, not the raw input', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/alpha.git' });
    manager.add({ url: 'https://github.com/user/beta.git' });
    assert.throws(
        () => manager.update('beta', { name: 'Beta', url: 'https://ghp_abc@github.com/user/alpha.git' }),
        /already exists/,
    );
});

// ─── add: description ────────────────────────────────────────────────────────

test('add stores the provided description trimmed', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/repo.git', description: '  A neat repo.  ' });
    assert.strictEqual(repo.Description, 'A neat repo.');
});

test('add persists the description so getById() reflects it', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', description: 'A neat repo.' });
    assert.strictEqual(manager.getById('repo')?.Description, 'A neat repo.');
});

test('add omits Description entirely when not provided', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/repo.git' });
    assert.strictEqual(repo.Description, undefined);
    assert.ok(!Object.hasOwn(repo, 'Description'), 'Description must not be present when omitted');
});

test('add omits Description entirely when given a whitespace-only string', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/repo.git', description: '   ' });
    assert.strictEqual(repo.Description, undefined);
    assert.ok(!Object.hasOwn(repo, 'Description'), 'Description must not be present after trimming to empty');
});

test('add throws a descriptive error naming the limit when description exceeds the maximum length', () => {
    const manager = makeManager(makeTempDir());
    const tooLong = 'x'.repeat(MAX_REPOSITORY_DESCRIPTION_LENGTH + 1);
    assert.throws(
        () => manager.add({ url: 'https://github.com/user/repo.git', description: tooLong }),
        new RegExp(String(MAX_REPOSITORY_DESCRIPTION_LENGTH)),
    );
});

test('add accepts a description exactly at the maximum length', () => {
    const manager = makeManager(makeTempDir());
    const maxLength = 'x'.repeat(MAX_REPOSITORY_DESCRIPTION_LENGTH);
    const repo = manager.add({ url: 'https://github.com/user/repo.git', description: maxLength });
    assert.strictEqual(repo.Description, maxLength);
});

// ─── update: description ─────────────────────────────────────────────────────

test('update sets the description trimmed', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Repo' });
    const updated = manager.update('repo', { name: 'Repo', description: '  Updated description.  ' });
    assert.strictEqual(updated.Description, 'Updated description.');
});

test('update persists the description so getById() reflects it', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Repo' });
    manager.update('repo', { name: 'Repo', description: 'Updated description.' });
    assert.strictEqual(manager.getById('repo')?.Description, 'Updated description.');
});

test('update omitting description leaves the existing value untouched', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Repo', description: 'Original.' });
    const updated = manager.update('repo', { name: 'Renamed' });
    assert.strictEqual(updated.Description, 'Original.');
    assert.strictEqual(manager.getById('repo')?.Description, 'Original.');
});

test('update with an empty string clears the stored description', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Repo', description: 'Original.' });
    const updated = manager.update('repo', { name: 'Repo', description: '' });
    assert.strictEqual(updated.Description, undefined);
    assert.ok(!Object.hasOwn(updated, 'Description'), 'Description must be removed, not stored as empty string');
});

test('update with a whitespace-only string clears the stored description', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Repo', description: 'Original.' });
    manager.update('repo', { name: 'Repo', description: '   ' });
    const stored = manager.getById('repo');
    assert.strictEqual(stored?.Description, undefined);
    assert.ok(stored !== undefined && !Object.hasOwn(stored, 'Description'), 'Description must be removed from the persisted record');
});

test('update clearing description does not persist an empty string to the store', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Repo', description: 'Original.' });
    manager.update('repo', { name: 'Repo', description: '' });
    const stored = manager.getById('repo');
    assert.ok(stored !== undefined && !Object.hasOwn(stored, 'Description'), 'Description key must be absent, not an empty string');
});

test('update throws a descriptive error naming the limit when description exceeds the maximum length', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'Repo' });
    const tooLong = 'x'.repeat(MAX_REPOSITORY_DESCRIPTION_LENGTH + 1);
    assert.throws(
        () => manager.update('repo', { name: 'Repo', description: tooLong }),
        new RegExp(String(MAX_REPOSITORY_DESCRIPTION_LENGTH)),
    );
});

// ─── remove ──────────────────────────────────────────────────────────────────

test('remove deletes the repository from the store', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.remove('repo');
    assert.strictEqual(manager.list().length, 0);
});

test('remove does not affect other repositories', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/alpha.git' });
    manager.add({ url: 'https://github.com/user/beta.git' });
    manager.remove('alpha');
    assert.strictEqual(manager.list().length, 1);
    assert.ok(manager.exists('beta'));
});

test('remove throws a descriptive error for a non-existent ID', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.remove('nonexistent'),
        /does not exist/,
    );
});

test('remove throws NotFoundError for a non-existent ID', () => {
    const manager = makeManager(makeTempDir());
    try {
        manager.remove('nonexistent');
        assert.fail('expected an error to be thrown');
    } catch (err) {
        assert.ok(err instanceof NotFoundError);
    }
});

// ─── CRUD round-trip ─────────────────────────────────────────────────────────

test('CRUD round-trip: add → list → getById → update → remove', () => {
    const manager = makeManager(makeTempDir());

    // add
    const created = manager.add({ url: 'https://github.com/user/repo.git', name: 'Original' });
    assert.strictEqual(created.Id, 'repo');
    assert.strictEqual(created.Name, 'Original');

    // list
    assert.strictEqual(manager.list().length, 1);

    // getById
    const fetched = manager.getById('repo');
    assert.ok(fetched !== undefined);
    assert.strictEqual(fetched.Url, 'https://github.com/user/repo.git');

    // update
    const updated = manager.update('repo', { name: 'Renamed' });
    assert.strictEqual(updated.Name, 'Renamed');
    assert.strictEqual(manager.getById('repo')?.Name, 'Renamed');

    // remove
    manager.remove('repo');
    assert.strictEqual(manager.list().length, 0);
    assert.strictEqual(manager.getById('repo'), undefined);
});

// ─── stateless behaviour ─────────────────────────────────────────────────────

test('two independent manager instances share the same on-disk state', () => {
    const base = makeTempDir();
    const m1 = makeManager(base);
    const m2 = makeManager(base);
    m1.add({ url: 'https://github.com/user/repo.git' });
    assert.strictEqual(m2.list().length, 1, 'second instance should see writes made by first');
    assert.ok(m2.exists('repo'));
});

// ─── ID validation ───────────────────────────────────────────────────────────

test('add rejects explicit ID with path traversal sequence', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.add({ url: 'https://github.com/user/repo.git', id: '../../etc/passwd' }),
        /Invalid repository ID/,
    );
});

test('add rejects explicit ID with uppercase characters', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.add({ url: 'https://github.com/user/repo.git', id: 'My-Repo' }),
        /Invalid repository ID/,
    );
});

test('add rejects explicit ID with spaces', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.add({ url: 'https://github.com/user/repo.git', id: 'my repo' }),
        /Invalid repository ID/,
    );
});

test('add trims whitespace from explicit ID before validation', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/repo.git', id: '  my-repo  ' });
    assert.strictEqual(repo.Id, 'my-repo');
});

// ─── URL credential redaction ────────────────────────────────────────────────

test('add does not expose credentials in duplicate URL error messages', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://token@github.com/user/repo.git' });
    try {
        manager.add({ url: 'https://token@github.com/user/repo.git', id: 'repo-alias' });
        assert.fail('expected an error to be thrown');
    } catch (err) {
        const message = (err as Error).message;
        // Credentials are stripped before the duplicate check, so the raw token
        // must never appear in the error message.
        assert.ok(!message.includes('token@'), 'error message should not contain credentials');
    }
});

// ─── Embedded credential stripping ───────────────────────────────────────────

test('add strips embedded credentials from URL before storing', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://ghp_abc@github.com/user/repo.git' });
    assert.strictEqual(repo.Url, 'https://github.com/user/repo.git');
});

test('add sets credentialsStripped flag when credentials are stripped', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://ghp_abc@github.com/user/repo.git' });
    assert.strictEqual(repo.credentialsStripped, true);
});

test('add does not set credentialsStripped when URL has no embedded credentials', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/clean-repo.git' });
    assert.strictEqual(repo.credentialsStripped, undefined);
});

test('add does not persist credentialsStripped to the store', () => {
    const base = makeTempDir();
    const manager = makeManager(base);
    manager.add({ url: 'https://ghp_abc@github.com/user/repo.git' });
    // Re-read from disk — credentialsStripped must not be present.
    const stored = manager.getById('repo');
    assert.strictEqual(stored?.credentialsStripped, undefined);
});

test('add compares duplicate URL against the clean URL, not the original', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    // Adding the same URL with embedded credentials should still trigger the duplicate check.
    assert.throws(
        () => manager.add({ url: 'https://ghp_abc@github.com/user/repo.git', id: 'repo-alias' }),
        /already exists/,
    );
});

test('add stores URL unchanged when URL has no embedded credentials', () => {
    const manager = makeManager(makeTempDir());
    const repo = manager.add({ url: 'https://github.com/user/clean-repo.git' });
    assert.strictEqual(repo.Url, 'https://github.com/user/clean-repo.git');
});

// ─── updateCredential ────────────────────────────────────────────────────────

test('updateCredential sets CredentialId on the specified repository', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    const updated = manager.updateCredential('repo', 'cred-1');
    assert.strictEqual(updated.CredentialId, 'cred-1');
});

test('updateCredential persists CredentialId so getById() reflects it', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.updateCredential('repo', 'cred-1');
    assert.strictEqual(manager.getById('repo')?.CredentialId, 'cred-1');
});

test('updateCredential clears CredentialId when null is passed', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.updateCredential('repo', 'cred-1');
    const cleared = manager.updateCredential('repo', null);
    assert.strictEqual(cleared.CredentialId, undefined);
});

test('updateCredential with null removes CredentialId from the persisted record', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.updateCredential('repo', 'cred-1');
    manager.updateCredential('repo', null);
    const stored = manager.getById('repo');
    assert.ok(stored !== undefined);
    assert.ok(!Object.hasOwn(stored, 'CredentialId'), 'CredentialId must not be present in persisted record');
});

test('updateCredential does not affect other fields when setting a credential', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git', name: 'My Repo' });
    const updated = manager.updateCredential('repo', 'cred-1');
    assert.strictEqual(updated.Id, 'repo');
    assert.strictEqual(updated.Name, 'My Repo');
    assert.strictEqual(updated.Url, 'https://github.com/user/repo.git');
});

test('updateCredential throws NotFoundError for a non-existent repository ID', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.updateCredential('nonexistent', 'cred-1'),
        (err) => err instanceof NotFoundError,
    );
});

test('updateCredential error message contains the missing ID', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.updateCredential('ghost', 'cred-1'),
        /ghost/,
    );
});

test('updateCredential is visible across two independent manager instances', () => {
    const base = makeTempDir();
    const m1 = makeManager(base);
    const m2 = makeManager(base);
    m1.add({ url: 'https://github.com/user/repo.git' });
    m1.updateCredential('repo', 'cred-shared');
    assert.strictEqual(m2.getById('repo')?.CredentialId, 'cred-shared');
});

// ─── setInfoSyncSettings / recordInfoSyncWrite ────────────────────────────────

test('setInfoSyncSettings sets the InfoSync group on the specified repository', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    const updated = manager.setInfoSyncSettings('repo', { Enabled: true });
    assert.deepStrictEqual(updated.InfoSync, { Enabled: true });
});

test('setInfoSyncSettings persists the InfoSync group so getById() reflects it', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.setInfoSyncSettings('repo', { Enabled: true });
    assert.deepStrictEqual(manager.getById('repo')?.InfoSync, { Enabled: true });
});

test('setInfoSyncSettings with null removes the InfoSync group entirely', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.setInfoSyncSettings('repo', { Enabled: true });
    const cleared = manager.setInfoSyncSettings('repo', null);
    assert.strictEqual(cleared.InfoSync, undefined);
});

test('setInfoSyncSettings with null removes InfoSync from the persisted record', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.setInfoSyncSettings('repo', { Enabled: true });
    manager.setInfoSyncSettings('repo', null);
    const stored = manager.getById('repo');
    assert.ok(stored !== undefined);
    assert.ok(!Object.hasOwn(stored, 'InfoSync'), 'InfoSync must not be present in persisted record');
});

test('setInfoSyncSettings throws NotFoundError for a non-existent repository ID', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.setInfoSyncSettings('nonexistent', { Enabled: true }),
        (err) => err instanceof NotFoundError,
    );
});

test('recordInfoSyncWrite sets LastWrittenHash and LastSyncedAt when InfoSync is configured', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.setInfoSyncSettings('repo', { Enabled: true });
    const updated = manager.recordInfoSyncWrite('repo', 'abc123hash');

    assert.strictEqual(updated.InfoSync?.Enabled, true);
    assert.strictEqual(updated.InfoSync?.LastWrittenHash, 'abc123hash');
    assert.ok(typeof updated.InfoSync?.LastSyncedAt === 'string' && updated.InfoSync.LastSyncedAt.length > 0);
});

test('recordInfoSyncWrite persists LastWrittenHash/LastSyncedAt so getById() reflects it', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.setInfoSyncSettings('repo', { Enabled: true });
    manager.recordInfoSyncWrite('repo', 'abc123hash');
    assert.strictEqual(manager.getById('repo')?.InfoSync?.LastWrittenHash, 'abc123hash');
});

test('recordInfoSyncWrite throws when InfoSync is absent', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    assert.throws(
        () => manager.recordInfoSyncWrite('repo', 'abc123hash'),
        /InfoSync/,
    );
});

test('recordInfoSyncWrite throws NotFoundError for a non-existent repository ID', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.recordInfoSyncWrite('nonexistent', 'abc123hash'),
        (err) => err instanceof NotFoundError,
    );
});

test('update() preserves InfoSync when only the Name is changed', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.setInfoSyncSettings('repo', { Enabled: true, LastWrittenHash: 'h1', LastSyncedAt: '2026-01-01T00:00:00.000Z' });

    const updated = manager.update('repo', { name: 'New Name' });

    assert.strictEqual(updated.Name, 'New Name');
    assert.deepStrictEqual(updated.InfoSync, {
        Enabled: true,
        LastWrittenHash: 'h1',
        LastSyncedAt: '2026-01-01T00:00:00.000Z',
    });
});

test('update() preserves InfoSync when the url is also changed', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.setInfoSyncSettings('repo', { Enabled: true });

    const updated = manager.update('repo', { name: 'New Name', url: 'https://github.com/user/repo2.git' });

    assert.strictEqual(updated.Url, 'https://github.com/user/repo2.git');
    assert.deepStrictEqual(updated.InfoSync, { Enabled: true });
});

// ─── updateRemote ────────────────────────────────────────────────────────────

test('updateRemote() sets Url and CredentialId together', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });

    const updated = manager.updateRemote('repo', { url: 'git@git.example.test:user/repo.git', credentialId: 'ssh1' });

    assert.strictEqual(updated.Url, 'git@git.example.test:user/repo.git');
    assert.strictEqual(updated.CredentialId, 'ssh1');
    assert.deepStrictEqual(manager.getById('repo'), updated);
});

test('updateRemote() clears CredentialId with null', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    manager.updateCredential('repo', 'tok1');

    const updated = manager.updateRemote('repo', { url: 'https://github.com/user/repo.git', credentialId: null });

    assert.ok(!('CredentialId' in updated));
});

test('updateRemote() strips embedded credentials from the URL', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });

    const updated = manager.updateRemote('repo', { url: 'https://secret@github.com/user/other.git', credentialId: null });

    assert.strictEqual(updated.Url, 'https://github.com/user/other.git');
    assert.strictEqual(updated.credentialsStripped, true);
    assert.ok(!fs.readFileSync(path.join(manager['filePath']), 'utf-8').includes('secret'));
});

test('updateRemote() rejects a URL owned by another repository and leaves the store untouched', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/one.git' });
    manager.add({ url: 'https://github.com/user/two.git' });

    assert.throws(
        () => manager.updateRemote('two', { url: 'https://github.com/user/one.git', credentialId: 'tok1' }),
        /already exists \(ID: "one"\)/,
    );
    assert.strictEqual(manager.getById('two')!.Url, 'https://github.com/user/two.git');
    assert.strictEqual(manager.getById('two')!.CredentialId, undefined);
});

test('updateRemote() accepts the repository\'s own URL', () => {
    const manager = makeManager(makeTempDir());
    manager.add({ url: 'https://github.com/user/repo.git' });
    const updated = manager.updateRemote('repo', { url: 'https://github.com/user/repo.git', credentialId: 'tok1' });
    assert.strictEqual(updated.CredentialId, 'tok1');
});

test('updateRemote() throws NotFoundError for an unknown ID', () => {
    const manager = makeManager(makeTempDir());
    assert.throws(
        () => manager.updateRemote('ghost', { url: 'https://github.com/user/x.git', credentialId: null }),
        (err: unknown) => err instanceof NotFoundError &&
            err.message === 'Cannot update remote: repository with ID "ghost" does not exist.',
    );
});
