/**
 * Unit tests for utils/constants.js and the single-declaration rule for
 * `DEFAULT_STORE_ID` among the GUI files.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_STORE_ID, KEBAB_CASE_PATTERN } from './constants.js';

const jsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sourceFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...sourceFiles(full));
        else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
}

test('DEFAULT_STORE_ID is "default"', () => {
    assert.equal(DEFAULT_STORE_ID, 'default');
});

test('DEFAULT_STORE_ID is declared only in utils/constants.js', () => {
    const declaring = sourceFiles(jsRoot)
        .filter((file) => /(const|let|var)\s+DEFAULT_STORE_ID\b/.test(fs.readFileSync(file, 'utf8')))
        .map((file) => path.relative(jsRoot, file));
    assert.deepEqual(declaring, [path.join('utils', 'constants.js')]);
});

test('KEBAB_CASE_PATTERN matches the server-side isValidKebabCase rule', () => {
    for (const ok of ['a', 'team-a', 'a1-b2-c3', '123']) assert.equal(KEBAB_CASE_PATTERN.test(ok), true, ok);
    for (const bad of ['', 'Team', 'foo--bar', '-lead', 'trail-', 'a_b', 'a b']) {
        assert.equal(KEBAB_CASE_PATTERN.test(bad), false, bad);
    }
});
