import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';

import { handWriteProject, makeFixture, STORE_ID, storeProjectJson } from './fixtures/folder-store-fixture.js';

/**
 * Content fingerprint of {@link buildNoTemplatesFixture}, captured with the
 * UNCHANGED `FolderProjectStore.computeContentFingerprint()` (the code as it
 * stood before any file-template change touched it), by running this fixture
 * and printing the value. It is a committed constant on purpose: a store
 * without templates must keep its fingerprint byte for byte, so upgrading never
 * flags a store as changed (`contentChangedSinceReview`). Never recompute it
 * from the current code to make a failing test pass.
 */
const NO_TEMPLATES_FINGERPRINT = 'd77ec0cba96e865092b549ddc90934efb5d1de3310be0de584d5dd12f2031f19';

const FILE_RECORD = {
    Directory: 'scripts',
    Label: 'Build script',
    Description: 'Builds things',
    ListInAgents: true,
    DateModified: '2026-01-01T00:00:00.000Z',
};

/** A hand-made folder store: one project with a project-level and a workspace-level custom file. */
function buildNoTemplatesFixture() {
    const fixture = makeFixture();
    // Belt and braces next to the helper's own tracker: the fixture's temp tree is removed on exit.
    process.on('exit', () => {
        fs.rmSync(fixture.base, { recursive: true, force: true });
    });

    handWriteProject(
        fixture.root,
        'alpha',
        storeProjectJson('alpha', {
            CustomFiles: [{ Id: 'pf1', FileName: 'build.sh', ...FILE_RECORD }],
            Workspaces: {
                STABLE: {
                    Description: 'Stable',
                    DateCreated: '2026-01-01T00:00:00.000Z',
                    DateModified: '2026-01-01T00:00:00.000Z',
                    CustomFiles: [{ Id: 'wf1', FileName: 'notes.md', ...FILE_RECORD, Directory: 'docs', ListInAgents: false }],
                },
            },
        }),
        {
            'custom-files/pf1/build.sh': '#!/bin/sh\necho build\n',
            'workspace-files/STABLE/wf1/notes.md': '# Notes\n',
        },
    );
    return fixture;
}

test('fixture store is valid and holds both custom files', () => {
    const { store } = buildNoTemplatesFixture();
    const project = store.read('alpha');
    assert.equal(project?.CustomFiles?.[0].Content, '#!/bin/sh\necho build\n');
    assert.equal(project?.Workspaces['STABLE'].CustomFiles?.[0].Content, '# Notes\n');
});

test('a store without templates keeps its pinned content fingerprint', () => {
    const { store } = buildNoTemplatesFixture();
    assert.equal(store.computeContentFingerprint(), NO_TEMPLATES_FINGERPRINT);
});

// ---------------------------------------------------------------------------
// Template CRUD, read-only, symlink and orphan handling
// ---------------------------------------------------------------------------

import * as path from 'node:path';
import { StoreReadOnlyError, NotFoundError } from '../errors.js';
import type { FileTemplate } from '../models/template/file-template.js';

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

const templatesDir = (root: string) => path.join(root, '.workspace', 'templates');

test('template create, list, read, update and delete', () => {
    const { store, root } = makeFixture();
    store.writeTemplate(tpl());
    store.writeTemplate(tpl({ Id: 'tpl-2', FileName: 'b.txt', Label: 'B' }));
    assert.deepEqual(store.listTemplates().templates.map((t) => t.Id), ['tpl-1', 'tpl-2']);
    assert.deepEqual(store.readTemplate('tpl-1'), tpl());

    // Layout: definition plus raw content, byte for byte.
    assert.ok(fs.existsSync(path.join(templatesDir(root), 'tpl-1', 'template.json')));
    assert.equal(fs.readFileSync(path.join(templatesDir(root), 'tpl-1', 'content', 'NOTES.md'), 'utf8'), tpl().Content);

    store.writeTemplate(tpl({ Label: 'Changed', Content: 'new' }));
    assert.equal(store.readTemplate('tpl-1')?.Content, 'new');

    store.removeTemplate('tpl-1');
    assert.equal(store.readTemplate('tpl-1'), undefined);
    assert.equal(fs.existsSync(path.join(templatesDir(root), 'tpl-1')), false);
    assert.throws(() => store.removeTemplate('tpl-1'), NotFoundError);
    assert.deepEqual(store.list().entries, []);
});

test('renaming the template file removes the orphaned content file', () => {
    const { store, root } = makeFixture();
    store.writeTemplate(tpl());
    store.writeTemplate(tpl({ FileName: 'RENAMED.md' }));
    const content = path.join(templatesDir(root), 'tpl-1', 'content');
    assert.deepEqual(fs.readdirSync(content), ['RENAMED.md']);
    assert.equal(store.readTemplate('tpl-1')?.FileName, 'RENAMED.md');
});

test('a read-only or non-ready store refuses template writes', () => {
    const fixture = makeFixture({ marker: { Kind: 'paralizer-store', Id: STORE_ID, Name: 'X', SchemaVersion: 99 } });
    assert.throws(() => fixture.store.writeTemplate(tpl()), StoreReadOnlyError);
    assert.throws(() => fixture.store.removeTemplate('tpl-1'), StoreReadOnlyError);
    assert.equal(fs.existsSync(templatesDir(fixture.root)), false);

    const missing = makeFixture({ missingRoot: true });
    assert.throws(() => missing.store.writeTemplate(tpl()), StoreReadOnlyError);
    assert.deepEqual(missing.store.listTemplates(), { templates: [], problems: [] });
});

test('an invalid template is refused before anything is written', () => {
    const { store, root } = makeFixture();
    assert.throws(() => store.writeTemplate(tpl({ Id: '../evil' })));
    assert.throws(() => store.writeTemplate(tpl({ FileName: '' })));
    assert.equal(fs.existsSync(templatesDir(root)), false);
});

test('a symlinked templates folder is refused for writes and reported on reads', () => {
    const { store, root, base } = makeFixture();
    const elsewhere = path.join(base, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, templatesDir(root));
    assert.throws(() => store.writeTemplate(tpl()), StoreReadOnlyError);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
    const listed = store.listTemplates();
    assert.deepEqual(listed.templates, []);
    assert.equal(listed.problems[0]?.code, 'path-refused');
});

test('symlinked, oversized and malformed templates are excluded with a problem', () => {
    const { store, root, base } = makeFixture();
    store.writeTemplate(tpl());

    // Symlinked template folder.
    const outside = path.join(base, 'outside');
    fs.mkdirSync(path.join(outside, 'content'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'template.json'), '{}');
    fs.symlinkSync(outside, path.join(templatesDir(root), 'linked'));

    // Symlinked content file.
    store.writeTemplate(tpl({ Id: 'tpl-link', FileName: 'x.txt' }));
    const secret = path.join(base, 'secret.txt');
    fs.writeFileSync(secret, 'secret');
    const linkedContent = path.join(templatesDir(root), 'tpl-link', 'content', 'x.txt');
    fs.rmSync(linkedContent);
    fs.symlinkSync(secret, linkedContent);

    // Oversized definition.
    store.writeTemplate(tpl({ Id: 'tpl-big', FileName: 'y.txt' }));
    fs.writeFileSync(path.join(templatesDir(root), 'tpl-big', 'template.json'), ' '.repeat(70 * 1024));

    // Malformed definition.
    store.writeTemplate(tpl({ Id: 'tpl-bad', FileName: 'z.txt' }));
    fs.writeFileSync(path.join(templatesDir(root), 'tpl-bad', 'template.json'), '{ nope');

    const { templates, problems } = store.listTemplates();
    assert.deepEqual(templates.map((t) => t.Id), ['tpl-1']);
    assert.equal(problems.length, 4);
    assert.ok(problems.every((p) => p.code === 'invalid-template'));
    for (const id of ['linked', 'tpl-link', 'tpl-big', 'tpl-bad']) {
        assert.equal(store.readTemplate(id), undefined);
    }
});

// ---------------------------------------------------------------------------
// Template contribution to the content fingerprint
// ---------------------------------------------------------------------------

test('adding, editing and removing a template changes the content fingerprint', () => {
    const { store } = buildNoTemplatesFixture();
    const base = store.computeContentFingerprint();
    assert.equal(base, NO_TEMPLATES_FINGERPRINT);

    store.writeTemplate(tpl());
    const added = store.computeContentFingerprint();
    assert.notEqual(added, base);

    store.writeTemplate(tpl({ Content: 'edited' }));
    const edited = store.computeContentFingerprint();
    assert.notEqual(edited, added);

    // DateModified alone is not a content change.
    store.writeTemplate(tpl({ Content: 'edited', DateModified: '2027-01-01T00:00:00.000Z' }));
    assert.equal(store.computeContentFingerprint(), edited);

    store.removeTemplate('tpl-1');
    assert.equal(store.computeContentFingerprint(), NO_TEMPLATES_FINGERPRINT);
});
