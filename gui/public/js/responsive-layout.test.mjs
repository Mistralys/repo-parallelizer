/**
 * Stylesheet-text tests for the narrow-viewport layout: the 768 px nav wrap,
 * the existing modal narrow rules and the Templates nav link order.
 *
 * Run individually with:
 *   node --test gui/public/js/responsive-layout.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(publicDir, 'css', 'styles.css'), 'utf8');
const html = readFileSync(join(publicDir, 'index.html'), 'utf8');

/**
 * Returns every top-level `@media (max-width: Npx)` block as { width, body }.
 */
function mediaBlocks(source) {
    const blocks = [];
    const re = /@media\s*\(max-width:\s*(\d+)px\)\s*\{/g;
    let m;
    while ((m = re.exec(source)) !== null) {
        let depth = 1;
        let i = re.lastIndex;
        while (i < source.length && depth > 0) {
            if (source[i] === '{') depth++;
            else if (source[i] === '}') depth--;
            i++;
        }
        blocks.push({ width: Number(m[1]), body: source.slice(re.lastIndex, i - 1) });
    }
    return blocks;
}

const blocks = mediaBlocks(css);

test('768px block wraps .nav-links and relaxes the .top-nav height', () => {
    const hit = blocks.filter((b) => b.width === 768 && /\.nav-links\s*\{[^}]*flex-wrap:\s*wrap/.test(b.body));
    assert.equal(hit.length, 1);
    assert.match(hit[0].body, /\.top-nav\s*\{[^}]*height:\s*auto/);
});

test('existing modal narrow rules are present', () => {
    assert.ok(blocks.some((b) => b.width === 768 && /\.modal--wide\s*\{[^}]*min-width:\s*0/.test(b.body)));
    assert.ok(blocks.some((b) => b.width === 640 && /\.modal--form\s*\{[^}]*min-width:\s*0/.test(b.body)));
});

test('no other max-width value targets the modal modifiers', () => {
    for (const b of blocks) {
        if (/\.modal--wide/.test(b.body)) assert.equal(b.width, 768);
        if (/\.modal--form/.test(b.body)) assert.equal(b.width, 640);
    }
});

test('Templates nav link precedes Settings', () => {
    const t = html.indexOf('href="#/templates"');
    const s = html.indexOf('href="#/settings"');
    assert.ok(t > -1 && s > -1 && t < s);
});
