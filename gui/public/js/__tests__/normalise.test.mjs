/**
 * Unit tests for normaliseRepo(), normaliseWorkspace() and
 * normaliseNotesResponse() in normalise.js.
 *
 * Run individually with:
 *   node --test 'gui/public/js/__tests__/normalise.test.mjs'
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

const { normaliseRepo, normaliseProject, normaliseWorkspace, normaliseNotesResponse } = await import('../utils/normalise.js');

// ─── normaliseRepo — infoSync field ──────────────────────────────────────────

test('normaliseRepo: InfoSync is mapped to infoSync with enabled and lastSyncedAt', () => {
    const result = normaliseRepo({
        Id: 'repo-1',
        InfoSync: { Enabled: true, LastSyncedAt: '2026-01-01T00:00:00Z', LastWrittenHash: 'abc123' },
    });
    assert.deepStrictEqual(result.infoSync, { enabled: true, lastSyncedAt: '2026-01-01T00:00:00Z' });
});

test('normaliseRepo: infoSync never exposes LastWrittenHash', () => {
    const result = normaliseRepo({
        Id: 'repo-1',
        InfoSync: { Enabled: true, LastWrittenHash: 'abc123' },
    });
    assert.strictEqual(Object.prototype.hasOwnProperty.call(result.infoSync, 'LastWrittenHash'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(result.infoSync, 'lastWrittenHash'), false);
});

test('normaliseRepo: infoSync.lastSyncedAt is undefined when absent', () => {
    const result = normaliseRepo({ Id: 'repo-1', InfoSync: { Enabled: false } });
    assert.deepStrictEqual(result.infoSync, { enabled: false, lastSyncedAt: undefined });
});

test('normaliseRepo: infoSync is undefined when InfoSync is absent', () => {
    const result = normaliseRepo({ Id: 'repo-1', Name: 'Repo One' });
    assert.strictEqual(result.infoSync, undefined);
});

test('normaliseRepo: lowercase infoSync is accepted', () => {
    const result = normaliseRepo({
        Id: 'repo-1',
        infoSync: { enabled: true, lastSyncedAt: '2026-02-02T00:00:00Z' },
    });
    assert.deepStrictEqual(result.infoSync, { enabled: true, lastSyncedAt: '2026-02-02T00:00:00Z' });
});

test('normaliseRepo: existing fields still work alongside infoSync', () => {
    const result = normaliseRepo({
        Id: 'repo-1',
        Name: 'Repo One',
        Url: 'https://example.com/repo.git',
        InfoSync: { Enabled: true },
    });
    assert.strictEqual(result.id, 'repo-1');
    assert.strictEqual(result.name, 'Repo One');
    assert.strictEqual(result.url, 'https://example.com/repo.git');
    assert.deepStrictEqual(result.infoSync, { enabled: true, lastSyncedAt: undefined });
});

// ─── normaliseWorkspace — notes field ────────────────────────────────────────

test('normaliseWorkspace: Notes field is returned as notes', () => {
    const result = normaliseWorkspace({ WorkspaceID: 'DEV', Notes: 'text' });
    assert.strictEqual(result.notes, 'text');
});

test('normaliseWorkspace: lowercase notes field is accepted', () => {
    const result = normaliseWorkspace({ WorkspaceID: 'DEV', notes: 'from lower' });
    assert.strictEqual(result.notes, 'from lower');
});

test('normaliseWorkspace: Notes takes precedence over notes', () => {
    const result = normaliseWorkspace({ WorkspaceID: 'DEV', Notes: 'upper', notes: 'lower' });
    assert.strictEqual(result.notes, 'upper');
});

test('normaliseWorkspace: missing Notes defaults to empty string', () => {
    const result = normaliseWorkspace({ WorkspaceID: 'STABLE' });
    assert.strictEqual(result.notes, '');
});

test('normaliseWorkspace: null Notes defaults to empty string', () => {
    const result = normaliseWorkspace({ WorkspaceID: 'STABLE', Notes: null });
    assert.strictEqual(result.notes, '');
});

test('normaliseWorkspace: existing fields still work with Notes present', () => {
    const result = normaliseWorkspace({
        WorkspaceID: 'DEV',
        Description: 'desc',
        DateCreated: '2026-01-01T00:00:00Z',
        Notes: 'hello',
    });
    assert.strictEqual(result.id, 'DEV');
    assert.strictEqual(result.description, 'desc');
    assert.strictEqual(result.notes, 'hello');
});

// ─── normaliseNotesResponse ───────────────────────────────────────────────────

test('normaliseNotesResponse: returns { projects: [] } for empty Projects array', () => {
    const result = normaliseNotesResponse({ Projects: [] });
    assert.deepStrictEqual(result, { projects: [] });
});

test('normaliseNotesResponse: returns { projects: [] } for missing Projects key', () => {
    const result = normaliseNotesResponse({});
    assert.deepStrictEqual(result, { projects: [] });
});

test('normaliseNotesResponse: returns { projects: [] } for null input', () => {
    const result = normaliseNotesResponse(null);
    assert.deepStrictEqual(result, { projects: [] });
});

test('normaliseNotesResponse: maps ProjectId to projectId', () => {
    const result = normaliseNotesResponse({
        Projects: [{ ProjectId: 'my-proj', ProjectName: 'My Proj', Workspaces: [] }],
    });
    assert.strictEqual(result.projects[0].projectId, 'my-proj');
});

test('normaliseNotesResponse: maps ProjectName to projectName', () => {
    const result = normaliseNotesResponse({
        Projects: [{ ProjectId: 'p', ProjectName: 'The Name', Workspaces: [] }],
    });
    assert.strictEqual(result.projects[0].projectName, 'The Name');
});

test('normaliseNotesResponse: maps WorkspaceId to workspaceId', () => {
    const result = normaliseNotesResponse({
        Projects: [{
            ProjectId: 'p', ProjectName: 'P',
            Workspaces: [{ WorkspaceId: 'STABLE', Notes: '' }],
        }],
    });
    assert.strictEqual(result.projects[0].workspaces[0].workspaceId, 'STABLE');
});

test('normaliseNotesResponse: maps Notes to notes', () => {
    const result = normaliseNotesResponse({
        Projects: [{
            ProjectId: 'p', ProjectName: 'P',
            Workspaces: [{ WorkspaceId: 'DEV', Notes: 'some notes' }],
        }],
    });
    assert.strictEqual(result.projects[0].workspaces[0].notes, 'some notes');
});

test('normaliseNotesResponse: empty Notes becomes empty string', () => {
    const result = normaliseNotesResponse({
        Projects: [{
            ProjectId: 'p', ProjectName: 'P',
            Workspaces: [{ WorkspaceId: 'STABLE', Notes: '' }],
        }],
    });
    assert.strictEqual(result.projects[0].workspaces[0].notes, '');
});

test('normaliseNotesResponse: includes all projects', () => {
    const result = normaliseNotesResponse({
        Projects: [
            { ProjectId: 'a', ProjectName: 'A', Workspaces: [] },
            { ProjectId: 'b', ProjectName: 'B', Workspaces: [] },
        ],
    });
    assert.strictEqual(result.projects.length, 2);
});

test('normaliseNotesResponse: includes all workspaces for a project', () => {
    const result = normaliseNotesResponse({
        Projects: [{
            ProjectId: 'p', ProjectName: 'P',
            Workspaces: [
                { WorkspaceId: 'STABLE', Notes: '' },
                { WorkspaceId: 'DEV',    Notes: 'dev' },
            ],
        }],
    });
    assert.strictEqual(result.projects[0].workspaces.length, 2);
});

// ─── normaliseRepo — CredentialId field ──────────────────────────────────────

test('normaliseRepo: CredentialId (Go-capitalised) is mapped to credentialId', () => {
    const result = normaliseRepo({ Id: 'repo-1', Name: 'Repo One', Url: 'https://github.com/org/repo.git', CredentialId: 'cred-abc' });
    assert.strictEqual(result.credentialId, 'cred-abc');
});

test('normaliseRepo: lowercase credentialId is accepted', () => {
    const result = normaliseRepo({ Id: 'repo-1', Name: 'Repo One', Url: 'https://github.com/org/repo.git', credentialId: 'cred-xyz' });
    assert.strictEqual(result.credentialId, 'cred-xyz');
});

test('normaliseRepo: CredentialId takes precedence over credentialId', () => {
    const result = normaliseRepo({ Id: 'repo-1', CredentialId: 'upper-cred', credentialId: 'lower-cred' });
    assert.strictEqual(result.credentialId, 'upper-cred');
});

test('normaliseRepo: missing CredentialId defaults to undefined', () => {
    const result = normaliseRepo({ Id: 'repo-1', Name: 'Repo', Url: 'https://github.com/org/repo.git' });
    assert.strictEqual(result.credentialId, undefined);
});

test('normaliseRepo: empty string CredentialId defaults to undefined', () => {
    const result = normaliseRepo({ Id: 'repo-1', CredentialId: '' });
    assert.strictEqual(result.credentialId, undefined);
});

test('normaliseRepo: existing fields still work when CredentialId is present', () => {
    const result = normaliseRepo({
        Id: 'repo-1',
        Name: 'Repo One',
        Url: 'https://github.com/org/repo.git',
        CredentialId: 'cred-abc',
        LastRefreshedAt: '2026-01-01T00:00:00Z',
    });
    assert.strictEqual(result.id, 'repo-1');
    assert.strictEqual(result.name, 'Repo One');
    assert.strictEqual(result.url, 'https://github.com/org/repo.git');
    assert.strictEqual(result.credentialId, 'cred-abc');
    assert.strictEqual(result.LastRefreshedAt, '2026-01-01T00:00:00Z');
});

// ─── normaliseRepo — Description field (WP-006) ──────────────────────────────

test('normaliseRepo: Description field is returned as description', () => {
    const result = normaliseRepo({ Id: 'repo-1', Description: 'A useful repository.' });
    assert.strictEqual(result.description, 'A useful repository.');
});

test('normaliseRepo: lowercase description field is accepted', () => {
    const result = normaliseRepo({ Id: 'repo-1', description: 'from lower' });
    assert.strictEqual(result.description, 'from lower');
});

test('normaliseRepo: Description takes precedence over description', () => {
    const result = normaliseRepo({ Id: 'repo-1', Description: 'upper', description: 'lower' });
    assert.strictEqual(result.description, 'upper');
});

test('normaliseRepo: missing Description defaults to empty string', () => {
    const result = normaliseRepo({ Id: 'repo-1', Name: 'Repo', Url: 'https://github.com/org/repo.git' });
    assert.strictEqual(result.description, '');
});

test('normaliseRepo: empty string Description defaults to empty string', () => {
    const result = normaliseRepo({ Id: 'repo-1', Description: '' });
    assert.strictEqual(result.description, '');
});

test('normaliseRepo: existing fields still work when Description is present', () => {
    const result = normaliseRepo({
        Id: 'repo-1',
        Name: 'Repo One',
        Url: 'https://github.com/org/repo.git',
        Description: 'A useful repository.',
        CredentialId: 'cred-abc',
        LastRefreshedAt: '2026-01-01T00:00:00Z',
    });
    assert.strictEqual(result.id, 'repo-1');
    assert.strictEqual(result.name, 'Repo One');
    assert.strictEqual(result.url, 'https://github.com/org/repo.git');
    assert.strictEqual(result.description, 'A useful repository.');
    assert.strictEqual(result.credentialId, 'cred-abc');
    assert.strictEqual(result.LastRefreshedAt, '2026-01-01T00:00:00Z');
});

// ─── normaliseProject — store, roles and custom files ───────────────────────

test('normaliseProject: maps StoreId, RepositoryRoles and CustomFiles', () => {
    const roles = { a: 'Backend' };
    const files = [{ Id: 'f1' }];
    const r = normaliseProject({ Id: 'p', Name: 'P', StoreId: 's1', RepositoryRoles: roles, CustomFiles: files });
    assert.equal(r.storeId, 's1');
    assert.deepEqual(r.repositoryRoles, { a: 'Backend' });
    assert.notStrictEqual(r.repositoryRoles, roles);
    assert.deepEqual(r.customFiles, files);
});

test('normaliseProject: accepts camelCase keys', () => {
    const r = normaliseProject({ id: 'p', storeId: 's2', repositoryRoles: { b: 'x' }, customFiles: [{ id: '1' }] });
    assert.equal(r.storeId, 's2');
    assert.deepEqual(r.repositoryRoles, { b: 'x' });
    assert.equal(r.customFiles.length, 1);
});

test('normaliseProject: defaults when absent or malformed', () => {
    for (const input of [{ Id: 'p' }, { Id: 'p', RepositoryRoles: [], CustomFiles: 'x' }, { Id: 'p', RepositoryRoles: null }]) {
        const r = normaliseProject(input);
        assert.equal(r.storeId, '');
        assert.deepEqual(r.repositoryRoles, {});
        assert.deepEqual(r.customFiles, []);
    }
});

test('normaliseProject: existing fields unchanged', () => {
    const r = normaliseProject({ Id: 'p', Name: 'N', Description: 'D', Repositories: ['a'] });
    assert.deepEqual([r.id, r.name, r.description, r.repositories], ['p', 'N', 'D', ['a']]);
});
