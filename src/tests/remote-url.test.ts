import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRemoteUrl, formatRemoteUrl, extractRemoteHost } from '../git/remote-url.js';
import { extractHost } from '../git/git-credentials.js';

test('parseRemoteUrl parses https, ssh:// and SCP URLs', () => {
    assert.deepEqual(parseRemoteUrl('https://GitHub.com/org/repo.git'), {
        transport: 'https', style: 'url', host: 'github.com', path: '/org/repo.git',
    });
    assert.deepEqual(parseRemoteUrl('ssh://git@host.example:2222/org/repo.git'), {
        transport: 'ssh', style: 'url', user: 'git', host: 'host.example', port: '2222', path: '/org/repo.git',
    });
    assert.deepEqual(parseRemoteUrl('git@host.example:org/repo.git'), {
        transport: 'ssh', style: 'scp', user: 'git', host: 'host.example', path: 'org/repo.git',
    });
});

test('parseRemoteUrl returns null for disallowed forms', () => {
    for (const u of ['', ' ', 'ext::sh -c evil', 'https://h.com/a b', 'http://h.com/a', 'git@[::1]:a/b',
        '-oProxy@h.com:p', 'git@-h.com:p']) {
        assert.equal(parseRemoteUrl(u), null, u);
    }
});

test('parseRemoteUrl returns null (does not throw) for malformed percent-escapes', () => {
    assert.doesNotThrow(() => parseRemoteUrl('https://%zz@h.com/a'));
    assert.equal(parseRemoteUrl('https://%zz@h.com/a'), null);
    assert.equal(extractRemoteHost('https://%zz@h.com/a'), null);
    assert.equal(extractHost('https://%zz@h.com/a'), null);
});

test('formatRemoteUrl round-trips', () => {
    for (const u of ['https://h.com/o/r.git', 'ssh://git@h.com:2222/o/r.git', 'git@h.com:o/r.git', '/tmp/repo']) {
        const p = parseRemoteUrl(u);
        assert.ok(p, u);
        assert.equal(formatRemoteUrl(p), u);
    }
});

test('extractRemoteHost / extractHost', () => {
    assert.equal(extractRemoteHost('https://h.com/a'), 'h.com');
    assert.equal(extractRemoteHost('git@h.com:a/b'), 'h.com');
    assert.equal(extractRemoteHost('/tmp/x'), null);
    assert.equal(extractHost('git@h.com:a/b'), null);
    assert.equal(extractHost('https://h.com/a'), 'h.com');
});
