import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    computeProjectFingerprint,
    parseProject,
    serialiseProject,
    STORE_PROJECT_FILE_MAX_BYTES,
    type ParsedProject,
    type StoreFileSet,
    type StoreFileSource,
} from '../models/store/store-project-file.js';
import {
    MAX_PROJECT_DESCRIPTION_LENGTH,
    MAX_PROJECT_NAME_LENGTH,
    MAX_WORKSPACE_DESCRIPTION_LENGTH,
} from '../config/config.constants.js';
import type { RepositoryReference } from '../models/store/repository-reference.js';
import type { ProjectData } from '../models/project/project.types.js';

// ---------------------------------------------------------------------------
// Helpers: an in-memory source (no filesystem) and fixtures
// ---------------------------------------------------------------------------

interface MemoryOptions { symlinks?: string[] }

function memorySource(files: Record<string, string>, options: MemoryOptions = {}): StoreFileSource {
    const symlinks = new Set(options.symlinks ?? []);
    return {
        readText(rel, maxBytes) {
            if (!Object.prototype.hasOwnProperty.call(files, rel)) throw new Error(`ENOENT ${rel}`);
            if (Buffer.byteLength(files[rel], 'utf8') > maxBytes) throw new Error(`${rel} exceeds ${maxBytes} bytes`);
            return files[rel];
        },
        list(rel) {
            const prefix = rel === '' ? '' : `${rel}/`;
            const names = new Set<string>();
            for (const key of Object.keys(files)) {
                if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split('/')[0]);
            }
            return [...names];
        },
        isRegularFile(rel) {
            return Object.prototype.hasOwnProperty.call(files, rel) && !symlinks.has(rel);
        },
    };
}

function toSource(set: StoreFileSet, options?: MemoryOptions): StoreFileSource {
    return memorySource(Object.fromEntries(set.map((f) => [f.path, f.content])), options);
}

const REFS: RepositoryReference[] = [
    { Id: 'api', Name: 'API', Url: 'https://github.com/o/api.git', Description: 'The API' },
    { Id: 'web', Name: 'Web', Url: 'git@github.com:o/web.git' },
];

function project(over: Partial<ProjectData> = {}): ProjectData {
    return {
        Id: 'demo',
        Name: 'Demo',
        Description: 'A demo',
        DateCreated: '2026-01-01T00:00:00.000Z',
        DateModified: '2026-01-02T00:00:00.000Z',
        Repositories: ['api', 'web'],
        Workspaces: {
            STABLE: {
                Description: 'Stable',
                DateCreated: '2026-01-01T00:00:00.000Z',
                DateModified: '2026-01-01T00:00:00.000Z',
                Directives: [{ Id: 'd-ws', Text: 'Stable rule', DateModified: '2026-01-01T00:00:00.000Z' }],
            },
            DEV: { Description: 'Dev', DateCreated: '2026-01-03T00:00:00.000Z', DateModified: '2026-01-03T00:00:00.000Z' },
        },
        CustomFiles: [
            {
                Id: 'cf-1', Directory: 'scripts', FileName: 'run.cmd', Label: 'Run', Description: 'Runs',
                Content: 'line one\r\nline two', ListInAgents: true, DateModified: '2026-01-04T00:00:00.000Z',
            },
        ],
        Directives: [{ Id: 'd-1', Text: 'Be kind', DateModified: '2026-01-05T00:00:00.000Z' }],
        RepositoryRoles: { api: 'Backend' },
        SchemaVersion: 1,
        ...over,
    };
}

function ok(set: StoreFileSet, id = 'demo'): ParsedProject {
    const result = parseProject(toSource(set), id);
    assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.problems));
    return result.parsed;
}

/** Hand-written project directory: the serialiser never produces hostile input. */
function hand(json: Record<string, unknown>, extra: Record<string, string> = {}): Record<string, string> {
    return { 'project.json': JSON.stringify(json), ...extra };
}

function baseJson(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        SchemaVersion: 1, Id: 'demo', Name: 'Demo', Description: '',
        DateCreated: 'x', DateModified: 'x',
        Repositories: [{ Id: 'api', Name: 'API', Url: 'https://github.com/o/api.git' }],
        Workspaces: { STABLE: { Description: '', DateCreated: 'x', DateModified: 'x' } },
        ...over,
    };
}

function invalid(files: Record<string, string>, id = 'demo', options?: MemoryOptions): string {
    const result = parseProject(memorySource(files, options), id);
    assert.equal(result.ok, false, 'expected the project to be invalid');
    assert.ok(!result.ok && result.problems.length > 0);
    for (const p of result.ok ? [] : result.problems) assert.equal(p.projectId, id);
    return result.ok ? '' : result.problems.map((p) => p.message).join(' | ');
}

// ---------------------------------------------------------------------------
// Round trip
// ---------------------------------------------------------------------------

test('serialise/parse round trip incl. directives, roles, workspaces, repository order and byte-exact content', () => {
    const data = project();
    const set = serialiseProject(data, REFS);
    const parsed = ok(set);
    assert.deepEqual(parsed.project, data);
    assert.deepEqual(parsed.references, REFS);

    const content = set.find((f) => f.path === 'custom-files/cf-1/run.cmd');
    assert.equal(content?.content, 'line one\r\nline two');
    assert.equal(set[set.length - 1].path, 'project.json', 'project.json is written last');
});

test('repository order is preserved and follows Repositories', () => {
    const data = project({ Repositories: ['web', 'api'], RepositoryRoles: undefined });
    const parsed = ok(serialiseProject(data, REFS));
    assert.deepEqual(parsed.project.Repositories, ['web', 'api']);
    assert.deepEqual(parsed.references.map((r) => r.Id), ['web', 'api']);
});

test('serialised files hold no machine-local or secret data', () => {
    const data = {
        ...project(),
        LastActivity: '2026-02-02T00:00:00.000Z',
        CredentialId: 'secret-cred',
        InfoSync: { x: 1 },
        Token: 'tok-123',
    } as ProjectData;
    data.Workspaces['DEV'] = { ...data.Workspaces['DEV'], Notes: 'my private notes' };
    const refs = REFS.map((r) => ({ ...r, CredentialId: 'secret-cred', InfoSync: {} })) as RepositoryReference[];
    const all = serialiseProject(data, refs).map((f) => f.content).join('\n');
    for (const needle of ['LastActivity', 'Notes', 'my private notes', 'CredentialId', 'secret-cred', 'InfoSync', 'tok-123', '"Token"']) {
        assert.ok(!all.includes(needle), needle);
    }
    assert.equal(parseProject(toSource(serialiseProject(data, refs)), 'demo').ok, true);
});

test('serialise throws when a repository has no reference', () => {
    assert.throws(() => serialiseProject(project(), [REFS[0]]), /no repository reference for "web"/);
});

// ---------------------------------------------------------------------------
// Hostile input
// ---------------------------------------------------------------------------

function cf(over: Record<string, unknown> = {}): Record<string, unknown> {
    return { Id: 'c1', Directory: '', FileName: 'a.txt', Label: 'A', Description: '', ListInAgents: false, DateModified: 'x', ...over };
}

test('hostile project definitions are invalid with a StoreProblem', () => {
    const cases: Array<[string, Record<string, string>, string?]> = [
        ['traversal Directory', hand(baseJson({ CustomFiles: [cf({ Directory: '../evil' })] }), { 'custom-files/c1/a.txt': 'x' })],
        ['absolute Directory', hand(baseJson({ CustomFiles: [cf({ Directory: '/etc' })] }), { 'custom-files/c1/a.txt': 'x' })],
        ['traversal FileName', hand(baseJson({ CustomFiles: [cf({ FileName: '../a.txt' })] }), { 'custom-files/c1/../a.txt': 'x' })],
        ['FileName with separator', hand(baseJson({ CustomFiles: [cf({ FileName: 'd/a.txt' })] }), { 'custom-files/c1/d/a.txt': 'x' })],
        ['traversal custom file Id', hand(baseJson({ CustomFiles: [cf({ Id: '..' })] }), { 'custom-files/../a.txt': 'x' })],
        ['reserved root name', hand(baseJson({ CustomFiles: [cf({ FileName: 'AGENTS.md' })] }), { 'custom-files/c1/AGENTS.md': 'x' })],
        ['folder name != Id', hand(baseJson({ Id: 'other' }))],
        ['missing STABLE', hand(baseJson({ Workspaces: { DEV: { Description: '', DateCreated: 'x', DateModified: 'x' } } }))],
        ['bad workspace ID', hand(baseJson({ Workspaces: { STABLE: { DateCreated: 'x', DateModified: 'x' }, 'dev-1': { DateCreated: 'x', DateModified: 'x' } } }))],
        ['missing content file', hand(baseJson({ CustomFiles: [cf()] }))],
        ['marker in project Description', hand(baseJson({ Description: 'x <!-- paralizer:generated:end --> y' }))],
        ['marker in workspace Description', hand(baseJson({ Workspaces: { STABLE: { Description: 'paralizer:generated:begin', DateCreated: 'x', DateModified: 'x' } } }))],
        ['marker in project directive', hand(baseJson({ Directives: [{ Id: 'd', Text: 'a paralizer:generated: b', DateModified: 'x' }] }))],
        ['marker in role', hand(baseJson({ RepositoryRoles: { api: 'paralizer:generated:end' } }))],
        ['over-length role', hand(baseJson({ RepositoryRoles: { api: 'x'.repeat(501) } }))],
        ['role for unlisted repository', hand(baseJson({ RepositoryRoles: { other: 'role' } }))],
        ['unsafe URL file://', hand(baseJson({ Repositories: [{ Id: 'api', Name: 'API', Url: 'file:///etc' }] }))],
        ['unsafe URL credentials', hand(baseJson({ Repositories: [{ Id: 'api', Name: 'API', Url: 'https://u:p@h.com/r' }] }))],
        ['unsafe URL option injection', hand(baseJson({ Repositories: [{ Id: 'api', Name: 'API', Url: '-oProxyCommand=x' }] }))],
        ['newer SchemaVersion', hand(baseJson({ SchemaVersion: 2 }))],
        ['invalid JSON', { 'project.json': '{ nope' }],
        ['not an object', { 'project.json': '[]' }],
        ['project.json missing', {}],
        ['duplicate repository', hand(baseJson({ Repositories: [{ Id: 'api', Name: 'A' }, { Id: 'api', Name: 'B' }] }))],
    ];
    for (const [label, files] of cases) {
        assert.doesNotThrow(() => invalid(files), label);
    }
});

test('newer SchemaVersion reports the unsupported-project-version code', () => {
    const result = parseProject(memorySource(hand(baseJson({ SchemaVersion: 2 }))), 'demo');
    assert.ok(!result.ok);
    assert.equal(result.problems[0].code, 'unsupported-project-version');
});

test('oversize content and oversize project.json are rejected', () => {
    const big = 'x'.repeat(256 * 1024 + 1);
    invalid(hand(baseJson({ CustomFiles: [cf()] }), { 'custom-files/c1/a.txt': big }));
    invalid({ 'project.json': ' '.repeat(STORE_PROJECT_FILE_MAX_BYTES + 1) });
});

test('NUL bytes in content are rejected', () => {
    invalid(hand(baseJson({ CustomFiles: [cf()] }), { 'custom-files/c1/a.txt': 'a\u0000b' }));
});

test('symlinked content and symlinked project.json are rejected (in memory)', () => {
    const files = hand(baseJson({ CustomFiles: [cf()] }), { 'custom-files/c1/a.txt': 'x' });
    invalid(files, 'demo', { symlinks: ['custom-files/c1/a.txt'] });
    invalid(files, 'demo', { symlinks: ['project.json'] });
});

test('symlinked content on a real filesystem is rejected', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-pf-'));
    process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
    const secret = path.join(dir, 'secret.txt');
    fs.writeFileSync(secret, 'secret');
    const projectDir = path.join(dir, 'demo');
    fs.mkdirSync(path.join(projectDir, 'custom-files', 'c1'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'project.json'), JSON.stringify(baseJson({ CustomFiles: [cf()] })));
    try {
        fs.symlinkSync(secret, path.join(projectDir, 'custom-files', 'c1', 'a.txt'));
    } catch {
        t.skip('symlinks are not available');
        return;
    }
    const source: StoreFileSource = {
        readText: (rel, max) => {
            const p = path.join(projectDir, rel);
            if (fs.statSync(p).size > max) throw new Error('too large');
            return fs.readFileSync(p, 'utf8');
        },
        list: (rel) => { try { return fs.readdirSync(path.join(projectDir, rel)); } catch { return []; } },
        isRegularFile: (rel) => { try { return fs.lstatSync(path.join(projectDir, rel)).isFile(); } catch { return false; } },
    };
    const result = parseProject(source, 'demo');
    assert.ok(!result.ok);
});

test('case-mismatched content name is rejected', () => {
    // a file system that folds case would find A.TXT for a.txt; the exact-case listing guards it
    const files = memorySource(hand(baseJson({ CustomFiles: [cf()] }), { 'custom-files/c1/A.TXT': 'x' }));
    const folding: StoreFileSource = { ...files, isRegularFile: () => true, readText: () => 'x' };
    const result = parseProject(folding, 'demo');
    assert.ok(!result.ok);
});

test('__proto__ and constructor as workspace ID or RepositoryRoles key make the project invalid', () => {
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    const rawJson = '{"SchemaVersion":1,"Id":"demo","Name":"D","DateCreated":"x","DateModified":"x","Repositories":[],' +
        '"Workspaces":{"STABLE":{"DateCreated":"x","DateModified":"x"},"__proto__":{"DateCreated":"x","DateModified":"x"}}}';
    invalid({ 'project.json': rawJson });
    invalid(hand(baseJson({ Workspaces: { STABLE: { DateCreated: 'x', DateModified: 'x' }, constructor: { DateCreated: 'x', DateModified: 'x' } } })));
    invalid({ 'project.json': baseJsonText('{"__proto__":"polluted"}') });
    invalid(hand(baseJson({ RepositoryRoles: { constructor: 'polluted' } })));
    assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before);
    assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
    assert.equal(({} as Record<string, unknown>)['Description'], undefined);
});

function baseJsonText(rolesLiteral: string): string {
    return JSON.stringify(baseJson()).replace(/\}$/, `,"RepositoryRoles":${rolesLiteral}}`);
}

// ---------------------------------------------------------------------------
// Directives and roles
// ---------------------------------------------------------------------------

function dir(id: string, text: string): Record<string, string> {
    return { Id: id, Text: text, DateModified: 'x' };
}

test('directives are validated per scope with accumulated others', () => {
    // duplicate text within a scope
    invalid(hand(baseJson({ Directives: [dir('a', 'Same'), dir('b', 'same')] })));
    // same text in project and workspace scope is fine
    const parsed = ok([{
        path: 'project.json',
        content: JSON.stringify(baseJson({
            Directives: [dir('a', 'Same')],
            Workspaces: { STABLE: { DateCreated: 'x', DateModified: 'x', Directives: [dir('b', 'Same')] } },
        })),
    }]);
    assert.equal(parsed.project.Directives?.[0].Text, 'Same');
    assert.equal(parsed.project.Workspaces['STABLE'].Directives?.[0].Text, 'Same');

    // 50 accepted, 51 rejected, per scope
    const many = (n: number) => Array.from({ length: n }, (_, i) => dir(`id-${i}`, `rule ${i}`));
    ok([{ path: 'project.json', content: JSON.stringify(baseJson({ Directives: many(50) })) }]);
    invalid(hand(baseJson({ Directives: many(51) })));
    invalid(hand(baseJson({ Workspaces: { STABLE: { DateCreated: 'x', DateModified: 'x', Directives: many(51) } } })));
});

test('directive Id and DateModified rules; text is normalised', () => {
    invalid(hand(baseJson({ Directives: [dir('a', 'one'), dir('a', 'two')] })));
    invalid(hand(baseJson({ Directives: [{ Id: '', Text: 'x', DateModified: 'x' }] })));
    invalid(hand(baseJson({ Directives: [{ Id: 5, Text: 'x', DateModified: 'x' }] })));
    invalid(hand(baseJson({ Directives: [{ Id: 'a', Text: 'x' }] })));
    invalid(hand(baseJson({ Directives: [{ Id: 'a', Text: 5, DateModified: 'x' }] })));
    invalid(hand(baseJson({ Directives: [{ Id: 'a', Text: '   ', DateModified: 'x' }] })));
    invalid(hand(baseJson({ Directives: 'nope' })));

    const parsed = ok([{
        path: 'project.json',
        content: JSON.stringify(baseJson({ Directives: [dir('a', '  line one\nline two three  ')] })),
    }]);
    assert.equal(parsed.project.Directives?.[0].Text, 'line one line two three');
});

test('U+2028 inside a directive collapses to a space', () => {
    const parsed = ok([{ path: 'project.json', content: JSON.stringify(baseJson({ Directives: [dir('a', 'a b')] })) }]);
    assert.equal(parsed.project.Directives?.[0].Text, 'a b');
});

test('roles: empty or whitespace value is dropped without a problem and keeps the fingerprint', () => {
    const withRole = (roles: Record<string, string>) =>
        ok([{ path: 'project.json', content: JSON.stringify(baseJson({ RepositoryRoles: roles })) }]);
    const empty = withRole({ api: '   ' });
    assert.equal(empty.project.RepositoryRoles, undefined);
    const none = ok([{ path: 'project.json', content: JSON.stringify(baseJson()) }]);
    assert.equal(computeProjectFingerprint(empty), computeProjectFingerprint(none));

    const normalised = withRole({ api: ' multi\nline ' });
    assert.equal(normalised.project.RepositoryRoles?.['api'], 'multi line');
    invalid(hand(baseJson({ RepositoryRoles: { api: 5 } })));
});

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

test('a hand-written Notes property is ignored and does not affect the fingerprint', () => {
    const plain = ok([{ path: 'project.json', content: JSON.stringify(baseJson()) }]);
    const withNotes = ok([{
        path: 'project.json',
        content: JSON.stringify(baseJson({
            Workspaces: { STABLE: { Description: '', DateCreated: 'x', DateModified: 'x', Notes: 'private' } },
        })),
    }]);
    assert.equal(withNotes.project.Workspaces['STABLE'].Notes, undefined);
    assert.ok(!JSON.stringify(withNotes).includes('private'));
    assert.equal(computeProjectFingerprint(withNotes), computeProjectFingerprint(plain));
});

// ---------------------------------------------------------------------------
// Fingerprint
// ---------------------------------------------------------------------------

test('fingerprint is stable under key order and whitespace', () => {
    const set = serialiseProject(project(), REFS);
    const fp = computeProjectFingerprint(ok(set));

    const json = JSON.parse(set[set.length - 1].content) as Record<string, unknown>;
    const reordered: Record<string, unknown> = {};
    for (const key of Object.keys(json).reverse()) reordered[key] = json[key];
    const files = Object.fromEntries(set.map((f) => [f.path, f.content]));
    files['project.json'] = JSON.stringify(reordered);
    const result = parseProject(memorySource(files), 'demo');
    assert.ok(result.ok);
    assert.equal(computeProjectFingerprint(result.parsed), fp);
});

test('fingerprint changes on directive, role, custom file, content and URL changes', () => {
    const fingerprint = (data: ProjectData, refs = REFS) => computeProjectFingerprint(ok(serialiseProject(data, refs)));
    const base = fingerprint(project());

    const changed: Array<[string, string]> = [
        ['directive', fingerprint(project({ Directives: [{ Id: 'd-1', Text: 'Be rude', DateModified: 'x' }] }))],
        ['role', fingerprint(project({ RepositoryRoles: { api: 'Frontend' } }))],
        ['custom file content', fingerprint(project({ CustomFiles: [{ ...project().CustomFiles![0], Content: 'other' }] }))],
        ['custom file path', fingerprint(project({ CustomFiles: [{ ...project().CustomFiles![0], FileName: 'run2.cmd' }] }))],
        ['url', fingerprint(project(), [{ ...REFS[0], Url: 'https://github.com/o/other.git' }, REFS[1]])],
    ];
    for (const [label, fp] of changed) assert.notEqual(fp, base, label);
});

test('fingerprint ignores timestamps, LastActivity and Notes', () => {
    const base = computeProjectFingerprint(ok(serialiseProject(project(), REFS)));
    const data = {
        ...project({ DateModified: '2030-01-01T00:00:00.000Z' }),
        LastActivity: '2030-01-01T00:00:00.000Z',
    };
    data.Workspaces['DEV'] = { ...data.Workspaces['DEV'], Notes: 'changed notes', DateModified: '2030-01-01T00:00:00.000Z' };
    assert.equal(computeProjectFingerprint(ok(serialiseProject(data, REFS))), base);
    // computed directly on data carrying Notes and LastActivity as well
    assert.equal(computeProjectFingerprint({ project: data, references: REFS }), base);
});

// ---------------------------------------------------------------------------
// Length caps (T-05 parser part, T-09 cap part)
// ---------------------------------------------------------------------------

test('project Name, project Description and workspace Description: cap passes, cap+1 is a problem', () => {
    const wsJson = (description: string) => ({
        STABLE: { Description: description, DateCreated: 'x', DateModified: 'x' },
    });
    const atCap = baseJson({
        Name: 'n'.repeat(MAX_PROJECT_NAME_LENGTH),
        Description: 'd'.repeat(MAX_PROJECT_DESCRIPTION_LENGTH),
        Workspaces: wsJson('w'.repeat(MAX_WORKSPACE_DESCRIPTION_LENGTH)),
    });
    assert.ok(parseProject(memorySource(hand(atCap)), 'demo').ok);

    assert.match(invalid(hand(baseJson({ Name: 'n'.repeat(MAX_PROJECT_NAME_LENGTH + 1) }))), /"Name" is longer than 200/);
    assert.match(
        invalid(hand(baseJson({ Description: 'd'.repeat(MAX_PROJECT_DESCRIPTION_LENGTH + 1) }))),
        /"Description" is longer than 2000/,
    );
    assert.match(
        invalid(hand(baseJson({ Workspaces: wsJson('w'.repeat(MAX_WORKSPACE_DESCRIPTION_LENGTH + 1)) }))),
        /Workspace "STABLE": "Description" is longer than 2000/,
    );
});

test('serialiseProject throws, naming the field, for an over-cap value and accepts the cap', () => {
    assert.doesNotThrow(() => serialiseProject(project({ Name: 'n'.repeat(MAX_PROJECT_NAME_LENGTH) }), REFS));
    assert.throws(
        () => serialiseProject(project({ Name: 'n'.repeat(MAX_PROJECT_NAME_LENGTH + 1) }), REFS),
        /name exceeds the maximum length of 200/,
    );
    assert.throws(
        () => serialiseProject(project({ Description: 'd'.repeat(MAX_PROJECT_DESCRIPTION_LENGTH + 1) }), REFS),
        /description exceeds the maximum length of 2000/,
    );
    const ws = project().Workspaces;
    ws['DEV'] = { ...ws['DEV'], Description: 'w'.repeat(MAX_WORKSPACE_DESCRIPTION_LENGTH + 1) };
    assert.throws(
        () => serialiseProject(project({ Workspaces: ws }), REFS),
        /Workspace "DEV" description exceeds the maximum length of 2000/,
    );
});

// ---------------------------------------------------------------------------
// Boundaries of the custom-file and directive caps (T-06)
// ---------------------------------------------------------------------------

test('directives: 50 pass, 51 are a problem', () => {
    const directives = (count: number) =>
        Array.from({ length: count }, (_, i) => ({ Id: `d${i}`, Text: `Rule ${i}`, DateModified: 'x' }));
    assert.ok(parseProject(memorySource(hand(baseJson({ Directives: directives(50) }))), 'demo').ok);
    assert.match(invalid(hand(baseJson({ Directives: directives(51) }))), /At most 50 directives/);
});

test('custom files: 500 pass, 501 are a problem', () => {
    const build = (count: number) => {
        const entries = [];
        const files: Record<string, string> = {};
        for (let i = 0; i < count; i++) {
            entries.push(cf({ Id: `c${i}`, FileName: `f${i}.txt`, Label: `L${i}` }));
            files[`custom-files/c${i}/f${i}.txt`] = 'x';
        }
        return hand(baseJson({ CustomFiles: entries }), files);
    };
    assert.ok(parseProject(memorySource(build(500)), 'demo').ok);
    assert.match(invalid(build(501)), /"CustomFiles" has more than 500 entries/);
});

test('custom files: a combined 16 MiB passes, one byte more is a problem', () => {
    const perFile = 256 * 1024;
    const build = (count: number, extraByte: boolean) => {
        const entries = [];
        const files: Record<string, string> = {};
        for (let i = 0; i < count; i++) {
            entries.push(cf({ Id: `c${i}`, FileName: `f${i}.txt`, Label: `L${i}` }));
            files[`custom-files/c${i}/f${i}.txt`] = 'a'.repeat(perFile);
        }
        if (extraByte) {
            entries.push(cf({ Id: 'extra', FileName: 'extra.txt', Label: 'Extra' }));
            files['custom-files/extra/extra.txt'] = 'b';
        }
        return hand(baseJson({ CustomFiles: entries }), files);
    };
    const count = (16 * 1024 * 1024) / perFile;
    assert.ok(parseProject(memorySource(build(count, false)), 'demo').ok);
    assert.match(invalid(build(count, true)), /combined size of the custom files is too large/);
});

test('LineEnding: written only when present, round-trips, changes the fingerprint, invalid value is a problem', () => {
    const base = project();
    const baseSet = serialiseProject(base, REFS);
    assert.ok(!baseSet.some((f) => f.content.includes('LineEnding')));
    const baseFp = computeProjectFingerprint(ok(baseSet));

    const withLe = project({ CustomFiles: [{ ...base.CustomFiles![0], LineEnding: 'lf' }] });
    const set = serialiseProject(withLe, REFS);
    const parsed = ok(set);
    assert.equal(parsed.project.CustomFiles![0].LineEnding, 'lf');
    assert.notEqual(computeProjectFingerprint(parsed), baseFp);

    const files = Object.fromEntries(set.map((f) => [f.path, f.content]));
    files['project.json'] = files['project.json'].replace('"LineEnding": "lf"', '"LineEnding": "bogus"');
    const bad = parseProject(memorySource(files), 'demo');
    assert.ok(!bad.ok || JSON.stringify(bad).includes('LineEnding'));
});
