import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { StoreConflictError } from '../errors.js';
import {
    handWriteProject, makeFixture, projectDir, repo, sampleProject, storeProjectJson,
} from './fixtures/folder-store-fixture.js';

const ref = (id: string, url: string) => ({ Id: id, Name: `Owner ${id}`, Url: url });
const projectJsonPath = (root: string, id: string) => path.join(projectDir(root, id), 'project.json');

/** A store project that uses the owner's ID `owner-api`. */
function ownerProject(root: string, id = 'alpha', extra: Record<string, unknown> = {}): void {
    handWriteProject(root, id, storeProjectJson(id, {
        Repositories: [ref('owner-api', 'https://example.com/owner/api.git'), ref('web', 'https://example.com/owner/web.git')],
        RepositoryRoles: { 'owner-api': 'Backend' },
        ...extra,
    }));
}

test('read: store IDs are translated to local IDs in Repositories, RepositoryRoles and references', () => {
    const { store, root, localState } = makeFixture({ repos: [repo('api'), repo('web')] });
    localState.setRepositoryAliases({ 'owner-api': 'api' });
    ownerProject(root);

    const data = store.read('alpha');
    assert.deepEqual(data?.Repositories, ['api', 'web']);
    assert.deepEqual(data?.RepositoryRoles, { api: 'Backend' });
    assert.deepEqual(store.list().entries.map((e) => e.Id), ['alpha']);
});

test('read: without an alias the store IDs are used unchanged', () => {
    const { store, root } = makeFixture({ repos: [repo('owner-api'), repo('web')] });
    ownerProject(root);
    assert.deepEqual(store.read('alpha')?.Repositories, ['owner-api', 'web']);
});

test('write: local IDs are translated back; store files keep the owner IDs and no alias leaks', () => {
    const { store, root, localState } = makeFixture({ repos: [repo('api', 'https://example.com/mine/api.git'), repo('web')] });
    localState.setRepositoryAliases({ 'owner-api': 'api' });
    ownerProject(root);

    const data = store.read('alpha');
    assert.ok(data);
    store.write(data);

    const text = fs.readFileSync(projectJsonPath(root, 'alpha'), 'utf8');
    const json = JSON.parse(text);
    assert.deepEqual(json.Repositories.map((r: { Id: string }) => r.Id), ['owner-api', 'web']);
    assert.deepEqual(json.RepositoryRoles, { 'owner-api': 'Backend' });
    assert.ok(!text.includes('"api"'), 'the local ID must not appear in the store file');
    assert.ok(!text.includes('mine/api'), 'the local repository URL must not appear in the store file');
});

test('write: the existing record of an aliased repository is preserved, others are refreshed', () => {
    const { store, root, localState, repos } = makeFixture({ repos: [repo('api', 'https://example.com/mine/api.git'), repo('web')] });
    localState.setRepositoryAliases({ 'owner-api': 'api' });
    ownerProject(root);
    repos[1] = { ...repos[1], Name: 'Renamed web', Url: 'https://example.com/moved/web.git' };

    store.write(store.read('alpha')!);
    const json = JSON.parse(fs.readFileSync(projectJsonPath(root, 'alpha'), 'utf8'));
    assert.deepEqual(json.Repositories[0], { Id: 'owner-api', Name: 'Owner owner-api', Url: 'https://example.com/owner/api.git' });
    assert.deepEqual(json.Repositories[1], { Id: 'web', Name: 'Renamed web', Url: 'https://example.com/moved/web.git' });
});

test('read: a duplicate after translation yields an alias-collision problem and excludes the project', () => {
    // Store lists "owner-api" and "web"; aliasing owner-api onto the local "web" makes both "web".
    const { store, root, localState } = makeFixture({ repos: [repo('web')] });
    localState.setRepositoryAliases({ 'owner-api': 'web' });
    ownerProject(root);
    handWriteProject(root, 'fine', storeProjectJson('fine'));

    assert.equal(store.read('alpha'), undefined);
    const { entries, problems } = store.list();
    assert.deepEqual(entries.map((e) => e.Id), ['fine']);
    assert.ok(problems.some((p) => p.code === 'alias-collision' && p.projectId === 'alpha'));
});

test('read: a custom-file directory clashing with a translated local ID yields alias-collision', () => {
    const { store, root, localState } = makeFixture({ repos: [repo('api'), repo('web')] });
    localState.setRepositoryAliases({ 'owner-api': 'api' });
    handWriteProject(root, 'alpha', storeProjectJson('alpha', {
        Repositories: [ref('owner-api', 'https://example.com/owner/api.git')],
        CustomFiles: [{
            Id: 'c1', Directory: 'api/docs', FileName: 'a.txt', Label: 'L', Description: '', ListInAgents: false, DateModified: 'x',
        }],
    }), { 'custom-files/c1/a.txt': 'hello' });

    assert.equal(store.read('alpha'), undefined);
    const problem = store.list().problems.find((p) => p.code === 'alias-collision');
    assert.equal(problem?.projectId, 'alpha');
    assert.match(problem?.message ?? '', /api/);

    // Without the alias the very same files are fine (the directory is not an owner repository).
    localState.setRepositoryAliases({});
    assert.ok(store.read('alpha'));
});

test('write: adding a local repository whose ID equals an alias source throws StoreConflictError naming the alias', () => {
    const { store, localState } = makeFixture({ repos: [repo('api'), repo('owner-api')] });
    localState.setRepositoryAliases({ 'owner-api': 'api' });
    assert.throws(
        () => store.write(sampleProject('alpha', { Repositories: ['owner-api'] })),
        (error: unknown) => error instanceof StoreConflictError && /"owner-api" -> "api"/.test(error.message),
    );
    // The alias target itself is fine.
    store.write(sampleProject('alpha', { Repositories: ['api'] }));
    assert.ok(store.has('alpha'));
});

test('dangling alias: reported while the project stays readable; resumes when the target is registered again', () => {
    const fixture = makeFixture({ repos: [repo('api'), repo('web')] });
    const { store, root, localState, repos } = fixture;
    localState.setRepositoryAliases({ 'owner-api': 'api' });
    ownerProject(root);
    assert.equal(store.describe().problems.some((p) => p.code === 'dangling-alias'), false);

    // The target repository is deleted.
    const removed = repos.splice(0, 1)[0];
    const dangling = store.describe().problems.filter((p) => p.code === 'dangling-alias');
    assert.equal(dangling.length, 1);
    assert.match(dangling[0].message, /owner-api/);
    assert.deepEqual(store.read('alpha')?.Repositories, ['api', 'web'], 'still readable, ID kept for the health check');
    assert.equal(store.list().problems.length, 0);

    // Writing keeps the preserved reference record of the dangling alias.
    store.write(store.read('alpha')!);
    const json = JSON.parse(fs.readFileSync(projectJsonPath(root, 'alpha'), 'utf8'));
    assert.equal(json.Repositories[0].Id, 'owner-api');

    // Registered again: active, no longer dangling.
    repos.unshift(removed);
    assert.equal(store.describe().problems.some((p) => p.code === 'dangling-alias'), false);
    assert.deepEqual(store.read('alpha')?.Repositories, ['api', 'web']);
});

test('dangling alias: a re-registered target that breaks an invariant yields alias-collision', () => {
    const fixture = makeFixture({ repos: [repo('web')] });
    const { store, root, localState, repos } = fixture;
    // owner-api -> gone (dangling); gone is itself an alias source, so registering "gone" breaks the map.
    localState.setRepositoryAliases({ 'owner-api': 'gone', gone: 'web' });
    ownerProject(root);
    assert.ok(store.read('alpha'), 'dangling target: still readable');

    repos.push(repo('gone'));
    assert.equal(store.read('alpha'), undefined);
    assert.ok(store.list().problems.some((p) => p.code === 'alias-collision' && p.projectId === 'alpha'));
});

test('rename keeps the store-side IDs: translation applies on both the old and the new directory', () => {
    const { store, root, localState } = makeFixture({ repos: [repo('api'), repo('web')] });
    localState.setRepositoryAliases({ 'owner-api': 'api' });
    ownerProject(root);

    const data = store.read('alpha')!;
    store.rename('alpha', { ...data, Id: 'omega' });
    const json = JSON.parse(fs.readFileSync(projectJsonPath(root, 'omega'), 'utf8'));
    assert.equal(json.Repositories[0].Url, 'https://example.com/owner/api.git');
    assert.deepEqual(store.read('omega')?.Repositories, ['api', 'web']);
});
