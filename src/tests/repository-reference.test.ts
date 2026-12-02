import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildReferences,
    isSafeStoreRepositoryUrl,
    planRepositoryResolution,
    type RepositoryReference,
} from '../models/store/repository-reference.js';
import { RepositoryAliasMap } from '../models/store/repository-alias.js';
import type { LocalRepositoryLookup } from '../models/store/store.types.js';
import type { Repository } from '../models/repository/repository.types.js';

test('isSafeStoreRepositoryUrl accepts https, ssh and scp-style URLs', () => {
    for (const url of [
        'https://github.com/o/r.git',
        'ssh://git@github.com/o/r.git',
        'ssh://github.com:2222/o/r.git',
        'git@github.com:o/r.git',
        'git@host.example.com:team/r',
    ]) {
        assert.equal(isSafeStoreRepositoryUrl(url), true, url);
    }
});

test('isSafeStoreRepositoryUrl rejects unsafe URLs', () => {
    for (const url of [
        '', ' https://x/y', 'file:///tmp/r', '/abs/path', 'ext::sh -c id', 'http://h/r', 'git://h/r',
        'https://-evil.com/r', 'ssh://-oProxyCommand=x/r', 'ssh://-oProxyCommand@host/x', 'ssh://-u@host/x', 'ssh://%2Du@host/x', 'git@-host:o/r', 'git@-x:org/repo.git', '%2Dgit@host:org/repo.git', 'git@%2Dhost:org/repo.git', '-oProxyCommand=x',
        'https://token@github.com/o/r', 'https://user:pw@github.com/o/r', 'ssh://git:pw@host/r',
        'https://host/r with space', 'https://host/r\nx', 'relative/path', 'git@host',
    ]) {
        assert.equal(isSafeStoreRepositoryUrl(url), false, JSON.stringify(url));
    }
});

test('buildReferences strips credentials and omits local-only fields', () => {
    const repos: Repository[] = [
        {
            Id: 'a', Name: 'A', Url: 'https://tok@github.com/o/a.git', Description: 'desc',
            CredentialId: 'cred', LastRefreshedAt: '2026-01-01T00:00:00Z',
            InfoSync: { Mode: 'off' },
        } as unknown as Repository,
        { Id: 'b', Name: 'B', Url: 'git@github.com:o/b.git' },
    ];
    const lookup: LocalRepositoryLookup = {
        list: () => repos,
        getById: (id) => repos.find((r) => r.Id === id),
    };
    const refs = buildReferences(['b', 'missing', 'a'], lookup);
    assert.deepStrictEqual(refs, [
        { Id: 'b', Name: 'B', Url: 'git@github.com:o/b.git' },
        { Id: 'a', Name: 'A', Description: 'desc', Url: 'https://github.com/o/a.git' },
    ]);
    for (const ref of refs) {
        for (const key of ['CredentialId', 'InfoSync', 'LastRefreshedAt']) {
            assert.equal(key in ref, false);
        }
    }
});

const local = [
    { Id: 'same', Url: 'https://github.com/o/same.git' },
    { Id: 'fork', Url: 'https://github.com/me/fork.git' },
    { Id: 'mine', Url: 'https://github.com/o/theirs.git' },
    { Id: 'target', Url: 'https://github.com/o/target-local.git' },
];
const ref = (Id: string, Url: string): RepositoryReference => ({ Id, Name: Id, Url });

test('planRepositoryResolution classifies every status', () => {
    const aliases = new RepositoryAliasMap({ 'aliased-id': 'target' });
    const rows = planRepositoryResolution([
        ref('same', 'https://GitHub.com/o/same'),
        ref('aliased-id', 'https://github.com/o/other-url.git'),
        ref('brand-new', 'https://github.com/o/new.git'),
        ref('fork', 'https://github.com/them/fork.git'),
        ref('theirs', 'https://github.com/o/theirs.git'),
        ref('nourl', ''),
        ref('unsafe', 'file:///tmp/x'),
    ], local, aliases);

    assert.deepStrictEqual(rows.map((r) => r.status), [
        'match', 'aliased', 'create', 'blocked-id-conflict', 'blocked-url-conflict', 'unresolvable', 'unresolvable',
    ]);
    assert.equal(rows[0].localId, 'same');
    assert.equal(rows[1].localId, 'target');
    assert.equal(rows[1].urlDiffers, true);
    assert.deepStrictEqual(rows[3].suggestions, [{ action: 'create-as', localId: 'fork-2' }]);
    assert.deepStrictEqual(rows[3].allowedActions, ['create-as', 'alias']);
    assert.deepStrictEqual(rows[4].suggestions, [{ action: 'alias', localId: 'mine' }]);
    assert.deepStrictEqual(rows[4].allowedActions, ['alias']);
    assert.deepStrictEqual(rows[5].allowedActions, ['alias']);
    assert.deepStrictEqual(rows[6].allowedActions, ['alias']);
    assert.deepStrictEqual(rows[2].allowedActions, ['create-as', 'alias']);
});

test('aliased row without URL difference does not flag urlDiffers', () => {
    const aliases = new RepositoryAliasMap({ x: 'same' });
    const [row] = planRepositoryResolution([ref('x', 'https://github.com/o/same')], local, aliases);
    assert.equal(row.status, 'aliased');
    assert.equal(row.urlDiffers, false);
});

test('free ID suggestion skips taken local IDs and alias sources', () => {
    const repos = [...local, { Id: 'fork-2', Url: 'https://github.com/x/f2.git' }];
    const aliases = new RepositoryAliasMap({ 'fork-3': 'target' });
    const [row] = planRepositoryResolution([ref('fork', 'https://github.com/them/fork.git')], repos, aliases);
    assert.deepStrictEqual(row.suggestions, [{ action: 'create-as', localId: 'fork-4' }]);
});

test('blocked-id-conflict also suggests aliasing to a repository that already has the URL', () => {
    const [row] = planRepositoryResolution(
        [ref('fork', 'https://github.com/o/theirs.git')], local, new RepositoryAliasMap());
    assert.equal(row.status, 'blocked-id-conflict');
    assert.deepStrictEqual(row.suggestions, [
        { action: 'create-as', localId: 'fork-2' },
        { action: 'alias', localId: 'mine' },
    ]);
});

test('dangling alias falls through to normal resolution', () => {
    const aliases = new RepositoryAliasMap({ gone: 'deleted' });
    const [row] = planRepositoryResolution([ref('gone', 'https://github.com/o/gone.git')], local, aliases);
    assert.equal(row.status, 'create');
});
