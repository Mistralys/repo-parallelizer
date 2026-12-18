import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { DefaultProjectStore } from '../models/store/default-project-store.js';
import { initializeStorage } from '../storage/json-storage.js';
import { NotFoundError } from '../errors.js';
import type { FileTemplate } from '../models/template/file-template.js';
import { createTempDirTracker, makeTestConfig } from './test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-default-templates-test-');

function setup() {
    const config = makeTestConfig(makeTempDir());
    initializeStorage(config);
    const store = new DefaultProjectStore(config);
    return { config, store, file: path.join(config.storageFolder, 'file-templates.json') };
}

function tpl(over: Partial<FileTemplate> = {}): FileTemplate {
    return {
        Id: 'tpl-1',
        Directory: 'docs',
        FileName: 'NOTES.md',
        Label: 'Notes',
        Description: 'Some notes',
        Content: '# Notes\r\n  trailing  \n',
        ListInAgents: true,
        DateModified: '2026-12-17T00:00:00.000Z',
        ...over,
    };
}

test('reads never create file-templates.json', () => {
    const { store, file, config } = setup();
    const before = fs.readdirSync(config.storageFolder).sort();
    assert.deepEqual(store.listTemplates(), { templates: [], problems: [] });
    assert.equal(store.readTemplate('tpl-1'), undefined);
    store.list();
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(fs.readdirSync(config.storageFolder).sort(), before);
});

test('create, list, read, update and delete a template', () => {
    const { store, file } = setup();
    store.writeTemplate(tpl());
    store.writeTemplate(tpl({ Id: 'tpl-2', FileName: 'b.txt', Label: 'B' }));
    assert.ok(fs.existsSync(file));
    assert.deepEqual(store.listTemplates().templates.map((t) => t.Id), ['tpl-1', 'tpl-2']);
    assert.deepEqual(store.readTemplate('tpl-1'), tpl());

    store.writeTemplate(tpl({ Label: 'Changed', Content: 'new' }));
    assert.equal(store.readTemplate('tpl-1')?.Label, 'Changed');
    assert.equal(store.readTemplate('tpl-1')?.Content, 'new');
    assert.equal(store.listTemplates().templates.length, 2);

    store.removeTemplate('tpl-1');
    assert.equal(store.readTemplate('tpl-1'), undefined);
    assert.throws(() => store.removeTemplate('tpl-1'), NotFoundError);
});

test('writing a template leaves projects-index.json untouched and projects unaffected', () => {
    const { store, config } = setup();
    const indexPath = path.join(config.storageFolder, 'projects-index.json');
    const before = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : undefined;
    store.writeTemplate(tpl());
    const after = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : undefined;
    assert.equal(after, before);
    assert.deepEqual(store.list().entries, []);
});

test('invalid input is refused and nothing is written', () => {
    const { store, file } = setup();
    assert.throws(() => store.writeTemplate(tpl({ Id: '../evil' })));
    assert.throws(() => store.writeTemplate(tpl({ FileName: '' })));
    assert.equal(fs.existsSync(file), false);
    assert.throws(() => store.removeTemplate('../x'));
    assert.equal(store.readTemplate('../x'), undefined);
});

test('malformed entries are excluded with a problem; a corrupt file yields one problem', () => {
    const { store, file } = setup();
    fs.writeFileSync(file, JSON.stringify({
        SchemaVersion: 1,
        Templates: [tpl(), { Id: 'bad', FileName: '' }, tpl()],
    }));
    const result = store.listTemplates();
    assert.deepEqual(result.templates.map((t) => t.Id), ['tpl-1']);
    assert.equal(result.problems.length, 2);

    fs.writeFileSync(file, '{ not json');
    const corrupt = store.listTemplates();
    assert.deepEqual(corrupt.templates, []);
    assert.equal(corrupt.problems.length, 1);

    fs.writeFileSync(file, JSON.stringify({ SchemaVersion: 99, Templates: [] }));
    assert.equal(store.listTemplates().problems.length, 1);
});

test('LineEnding is persisted only when present and an invalid stored value is reported', () => {
    const { store, file } = setup();
    store.writeTemplate(tpl());
    assert.ok(!fs.readFileSync(file, 'utf8').includes('LineEnding'));
    store.writeTemplate(tpl({ LineEnding: 'crlf' }));
    assert.equal(store.readTemplate('tpl-1')?.LineEnding, 'crlf');

    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    doc.Templates[0].LineEnding = 'bogus';
    fs.writeFileSync(file, JSON.stringify(doc));
    const listed = store.listTemplates();
    assert.equal(listed.templates.length, 0);
    assert.equal(listed.problems.length, 1);
});
