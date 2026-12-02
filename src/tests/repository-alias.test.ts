import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RepositoryAliasMap } from '../models/store/repository-alias.js';

const repos = [{ Id: 'alpha' }, { Id: 'beta' }, { Id: 'gamma' }];

test('toLocal and toStore translate in both directions', () => {
    const map = new RepositoryAliasMap({ 'their-a': 'alpha' });
    assert.equal(map.toLocal('their-a'), 'alpha');
    assert.equal(map.toLocal('other'), undefined);
    assert.equal(map.toStore('alpha'), 'their-a');
    assert.equal(map.toStore('beta'), undefined);
});

test('constructor ignores non-string targets and keeps hostile keys inert', () => {
    const hostile = JSON.parse('{"__proto__": "alpha", "x": 5, "constructor": "beta"}');
    const map = new RepositoryAliasMap(hostile);
    assert.equal(map.toLocal('__proto__'), 'alpha');
    assert.equal(map.toLocal('constructor'), 'beta');
    assert.equal(map.toLocal('x'), undefined);
    assert.equal(map.toLocal('toString'), undefined);
    assert.equal(({} as Record<string, unknown>)['alpha'], undefined);
    const record = map.toRecord();
    assert.deepStrictEqual(Object.keys(record).sort(), ['__proto__', 'constructor']);
    assert.equal(Object.getPrototypeOf(record), Object.prototype);
});

test('validateSet accepts a valid alias and a replacement of the same source', () => {
    const map = new RepositoryAliasMap({ 'their-a': 'alpha' });
    assert.deepStrictEqual(map.validateSet('their-b', 'beta', repos), { ok: true });
    assert.deepStrictEqual(map.validateSet('their-a', 'beta', repos), { ok: true });
    assert.deepStrictEqual(map.validateSet('their-a', 'alpha', repos), { ok: true });
});

test('validateSet enforces each invariant', () => {
    const map = new RepositoryAliasMap({ 'their-a': 'alpha', gamma: 'beta' });
    const code = (s: string, t: string) => {
        const r = map.validateSet(s, t, repos);
        return r.ok ? 'ok' : r.code;
    };
    assert.equal(code('Not Kebab', 'alpha'), 'invalid-source');
    assert.equal(code('alpha', 'alpha'), 'source-equals-target');
    assert.equal(code('x', 'missing'), 'unknown-target');
    assert.equal(code('their-c', 'alpha'), 'target-already-aliased');
    assert.equal(code('their-d', 'gamma'), 'target-is-alias-source');
    assert.equal(code('beta', 'alpha'), 'target-already-aliased');
    assert.equal(code('x', 'beta'), 'target-already-aliased');
});

test('validateSet rejects a source that is another alias target', () => {
    const map = new RepositoryAliasMap({ 'their-a': 'alpha' });
    const r = map.validateSet('alpha', 'beta', repos);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.code, 'source-is-alias-target');
});

test('findWriteCollisions reports local IDs equal to an alias source', () => {
    const map = new RepositoryAliasMap({ gamma: 'alpha', 'their-b': 'beta' });
    const collisions = map.findWriteCollisions(['alpha', 'gamma', 'beta']);
    assert.deepStrictEqual(collisions, [
        { localRepositoryId: 'gamma', alias: { storeRepositoryId: 'gamma', localRepositoryId: 'alpha' } },
    ]);
    assert.deepStrictEqual(new RepositoryAliasMap().findWriteCollisions(['alpha']), []);
});

test('findDangling reports aliases whose target is not registered', () => {
    const map = new RepositoryAliasMap({ a: 'alpha', b: 'gone' });
    assert.deepStrictEqual(map.findDangling(repos), [{ storeRepositoryId: 'b', localRepositoryId: 'gone' }]);
});

test('the map does not mutate its input record', () => {
    const input = { a: 'alpha' };
    const map = new RepositoryAliasMap(input);
    map.validateSet('b', 'beta', repos);
    assert.deepStrictEqual(input, { a: 'alpha' });
    assert.equal(map.size, 1);
});
