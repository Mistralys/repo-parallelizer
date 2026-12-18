import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    computeTemplateFingerprint,
    parseTemplate,
    parseTemplates,
    serialiseTemplate,
    STORE_MAX_TEMPLATES,
    STORE_TEMPLATE_FILE,
    STORE_TEMPLATES_DIR,
} from '../models/store/store-template-file.js';
import { STORE_MAX_TOTAL_CONTENT_BYTES, type StoreFileSet, type StoreFileSource } from '../models/store/store-project-file.js';
import type { FileTemplate } from '../models/template/file-template.js';

function memorySource(files: Record<string, string>, symlinks: string[] = []): StoreFileSource {
    const links = new Set(symlinks);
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
            return Object.prototype.hasOwnProperty.call(files, rel) && !links.has(rel);
        },
    };
}

function toFiles(set: StoreFileSet): Record<string, string> {
    return Object.fromEntries(set.map((f) => [f.path, f.content]));
}

function tpl(over: Partial<FileTemplate> = {}): FileTemplate {
    return {
        Id: 'tpl-1',
        Directory: 'docs',
        FileName: 'NOTES.md',
        Label: 'Notes',
        Description: 'Some notes',
        Content: '# Notes\r\n\n  trailing  \n\u00e4\u00f6\n',
        ListInAgents: true,
        DateModified: '2026-12-17T00:00:00.000Z',
        ...over,
    };
}

test('constants and layout', () => {
    assert.equal(STORE_TEMPLATES_DIR, 'templates');
    assert.equal(STORE_TEMPLATE_FILE, 'template.json');
    assert.equal(STORE_MAX_TEMPLATES, 200);
    const set = serialiseTemplate(tpl());
    assert.deepEqual(set.map((f) => f.path), ['templates/tpl-1/content/NOTES.md', 'templates/tpl-1/template.json']);
    assert.equal(set[0].content, tpl().Content);
    assert.ok(!('Content' in JSON.parse(set[1].content)));
});

test('round trip preserves every field and content byte-exactly', () => {
    const t = tpl();
    const result = parseTemplate(memorySource(toFiles(serialiseTemplate(t))), 'tpl-1');
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.template, t);
});

test('a file named template.json does not collide with the definition', () => {
    const t = tpl({ FileName: 'template.json', Content: '{"x":1}' });
    const result = parseTemplate(memorySource(toFiles(serialiseTemplate(t))), 'tpl-1');
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.template.Content, '{"x":1}');
});

test('serialiseTemplate rejects invalid templates', () => {
    assert.throws(() => serialiseTemplate(tpl({ Id: '../x' })));
    assert.throws(() => serialiseTemplate(tpl({ FileName: '../evil' })));
    assert.throws(() => serialiseTemplate(tpl({ FileName: ' NOTES.md' })));
});

test('bad IDs are problems', () => {
    for (const id of ['../x', '.hidden', 'a/b', '', 'x'.repeat(65)]) {
        const r = parseTemplate(memorySource({}), id);
        assert.equal(r.ok, false, id);
    }
});

test('missing definition, missing content, invalid JSON, wrong Id', () => {
    const files = toFiles(serialiseTemplate(tpl()));
    assert.equal(parseTemplate(memorySource({}), 'tpl-1').ok, false);
    const noContent = { ...files };
    delete noContent['templates/tpl-1/content/NOTES.md'];
    assert.equal(parseTemplate(memorySource(noContent), 'tpl-1').ok, false);
    assert.equal(parseTemplate(memorySource({ ...files, 'templates/tpl-1/template.json': '{nope' }), 'tpl-1').ok, false);
    assert.equal(parseTemplate(memorySource(files), 'other').ok, false);
    const def = JSON.parse(files['templates/tpl-1/template.json']);
    const wrongId = JSON.stringify({ ...def, Id: 'other' });
    assert.equal(parseTemplate(memorySource({ ...files, 'templates/tpl-1/template.json': wrongId }), 'tpl-1').ok, false);
    const newer = JSON.stringify({ ...def, SchemaVersion: 99 });
    assert.equal(parseTemplate(memorySource({ ...files, 'templates/tpl-1/template.json': newer }), 'tpl-1').ok, false);
});

test('symlink-shaped sources are refused', () => {
    const files = toFiles(serialiseTemplate(tpl()));
    assert.equal(parseTemplate(memorySource(files, ['templates/tpl-1/content/NOTES.md']), 'tpl-1').ok, false);
    assert.equal(parseTemplate(memorySource(files, ['templates/tpl-1/template.json']), 'tpl-1').ok, false);
});

test('hostile definitions: traversal file name, marker text, wrong types, oversized content', () => {
    const files = toFiles(serialiseTemplate(tpl()));
    const def = JSON.parse(files['templates/tpl-1/template.json']);
    const withDef = (d: unknown) => memorySource({ ...files, 'templates/tpl-1/template.json': JSON.stringify(d) });
    assert.equal(parseTemplate(withDef({ ...def, FileName: '../../x' }), 'tpl-1').ok, false);
    assert.equal(parseTemplate(withDef({ ...def, Directory: '../up' }), 'tpl-1').ok, false);
    assert.equal(parseTemplate(withDef({ ...def, Label: 5 }), 'tpl-1').ok, false);
    assert.equal(parseTemplate(withDef({ ...def, ListInAgents: 'yes' }), 'tpl-1').ok, false);
    assert.equal(parseTemplate(withDef([]), 'tpl-1').ok, false);
    assert.equal(parseTemplate(withDef({ ...def, Label: '<!-- paralizer:generated:start -->' }), 'tpl-1').ok, false);
    const big = { ...files, 'templates/tpl-1/content/NOTES.md': 'x'.repeat(5 * 1024 * 1024) };
    assert.equal(parseTemplate(memorySource(big), 'tpl-1').ok, false);
});

test('parseTemplates excludes invalid templates and reports them', () => {
    const files = {
        ...toFiles(serialiseTemplate(tpl({ Id: 'good' }))),
        'templates/bad/template.json': 'nope',
        'templates/..x/template.json': '{}',
    };
    const result = parseTemplates(memorySource(files));
    assert.deepEqual(result.templates.map((t) => t.Id), ['good']);
    assert.ok(result.problems.length >= 2);
});

test('more than STORE_MAX_TEMPLATES templates are capped with a problem', () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < STORE_MAX_TEMPLATES + 1; i++) {
        Object.assign(files, toFiles(serialiseTemplate(tpl({ Id: `t${String(i).padStart(4, '0')}`, Content: 'a' }))));
    }
    const result = parseTemplates(memorySource(files));
    assert.equal(result.templates.length, STORE_MAX_TEMPLATES);
    assert.ok(result.problems.some((p) => p.code === 'too-many-templates'));
});

test('an exceeded total content budget excludes the template', () => {
    const chunk = 'x'.repeat(200 * 1024);
    const budget = { totalBytes: STORE_MAX_TOTAL_CONTENT_BYTES - chunk.length + 1 };
    const files = toFiles(serialiseTemplate(tpl({ Content: chunk })));
    const result = parseTemplate(memorySource(files), 'tpl-1', budget);
    assert.equal(result.ok, false);
    assert.equal(budget.totalBytes, STORE_MAX_TOTAL_CONTENT_BYTES - chunk.length + 1);
    assert.equal(parseTemplate(memorySource(files), 'tpl-1', { totalBytes: STORE_MAX_TOTAL_CONTENT_BYTES - chunk.length }).ok, true);
});

test('fingerprint is stable and sensitive to content and definition', () => {
    const a = computeTemplateFingerprint(tpl());
    assert.equal(a, computeTemplateFingerprint(tpl()));
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.notEqual(a, computeTemplateFingerprint(tpl({ Content: 'other' })));
    assert.notEqual(a, computeTemplateFingerprint(tpl({ Label: 'Other' })));
    assert.notEqual(a, computeTemplateFingerprint(tpl({ Directory: 'x' })));
    assert.notEqual(a, computeTemplateFingerprint(tpl({ ListInAgents: false })));
    assert.equal(a, computeTemplateFingerprint(tpl({ DateModified: '2030-01-01T00:00:00.000Z' })));
});

test('an invalid FileName is rejected before any content probe', () => {
    const files = toFiles(serialiseTemplate(tpl()));
    const def = JSON.parse(files['templates/tpl-1/template.json']);
    def.FileName = '../evil.md';
    files['templates/tpl-1/template.json'] = JSON.stringify(def);
    const base = memorySource(files);
    const probed: string[] = [];
    const source: StoreFileSource = {
        readText: (rel, max) => { probed.push(rel); return base.readText(rel, max); },
        list: (rel) => { probed.push(rel); return base.list(rel); },
        isRegularFile: (rel) => { probed.push(rel); return base.isRegularFile(rel); },
    };
    const result = parseTemplate(source, 'tpl-1');
    assert.equal(result.ok, false);
    assert.ok(!probed.some((p) => p.includes('/content')), `unexpected probe: ${probed.join(', ')}`);
});

test('LineEnding: written only when present, round-trips, affects the fingerprint, invalid is a problem', () => {
    assert.ok(!serialiseTemplate(tpl()).some((f) => f.content.includes('LineEnding')));
    const set = serialiseTemplate(tpl({ LineEnding: 'crlf' }));
    const files = toFiles(set);
    const result = parseTemplate(memorySource(files), 'tpl-1', { totalBytes: 0 });
    assert.ok(result.ok);
    assert.equal(result.template.LineEnding, 'crlf');
    assert.notEqual(computeTemplateFingerprint(result.template), computeTemplateFingerprint(tpl()));

    const defPath = 'templates/tpl-1/template.json';
    files[defPath] = files[defPath].replace('"crlf"', '"bogus"');
    const bad = parseTemplate(memorySource(files), 'tpl-1', { totalBytes: 0 });
    assert.ok(!bad.ok);
});
