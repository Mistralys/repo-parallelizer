#!/usr/bin/env node
'use strict';

/**
 * Launcher pre-flight: makes sure `dist/` is built and not older than `src/`.
 *
 * Used by `menu.cmd`, `menu.sh` and `start-paralizer.cmd` before they start
 * `dist/index.js`. It is deliberately plain, dependency-free JavaScript that
 * does not load anything from `dist/`: a stale or broken build must never be
 * able to block its own repair (the in-menu "Check install" runs from `dist/`
 * and therefore cannot fix a `dist/` whose own code is the problem).
 *
 * Exit code 0: `dist/` is current (or was rebuilt). Non-zero: the build failed.
 */

const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

/**
 * Returns the newest `mtimeMs` of any file under `dir`, or 0 when the
 * directory is missing or empty.
 */
function getNewestMtime(dir) {
    if (!fs.existsSync(dir)) {
        return 0;
    }
    let newest = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        newest = Math.max(
            newest,
            entry.isDirectory() ? getNewestMtime(full) : fs.statSync(full).mtimeMs
        );
    }
    return newest;
}

/**
 * Runs an npm command line in the tool root with output visible.
 * A single command string is used with `shell: true` so `npm.cmd` resolves on
 * Windows without passing an args array to a shell (Node DEP0190). The strings
 * passed in are fixed literals, never user input.
 */
function runNpm(commandLine) {
    const result = cp.spawnSync(commandLine, { cwd: root, stdio: 'inherit', shell: true });
    if (result.error) {
        console.error(`Could not run "${commandLine}": ${result.error.message}`);
        return 1;
    }
    return result.status === null ? 1 : result.status;
}

function main() {
    const distEntry = path.join(root, 'dist', 'index.js');
    const missing = !fs.existsSync(distEntry);
    const stale = !missing && getNewestMtime(path.join(root, 'src')) > getNewestMtime(path.join(root, 'dist'));

    if (!missing && !stale) {
        return 0;
    }

    console.log(missing ? 'dist/ is missing — building...' : 'dist/ is older than src/ — rebuilding...');
    if (runNpm('npm run build') !== 0) {
        console.error('Build failed. Please resolve the TypeScript errors above and retry.');
        return 1;
    }
    return 0;
}

process.exit(main());
