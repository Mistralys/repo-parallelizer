/**
 * Static checks for the Settings tab deep link (WP-022).
 *
 * AC: app.js registers `#/settings/:tab` beside `#/settings` and
 * index.html has no Storage nav link.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

test('app.js registers #/settings and #/settings/:tab with renderSettings', () => {
    const app = read('../app.js');
    assert.match(app, /router\.register\('#\/settings', renderSettings\);/);
    assert.match(app, /router\.register\('#\/settings\/:tab', renderSettings\);/);
    assert.ok(app.includes('#/settings/:tab                              →'), 'route comment lists the deep link');
});

test('index.html has no Storage nav link', () => {
    const html = read('../../index.html');
    assert.doesNotMatch(html, /#\/storage/);
    assert.doesNotMatch(html, /#\/settings\/storage/);
    assert.doesNotMatch(html, />\s*Storage\s*</);
});
