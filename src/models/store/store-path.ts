/**
 * Path guard for the tree inside a project store.
 *
 * Store-specific on purpose: it works on store-relative `/`-separated paths
 * and refuses symlinked components, which encodes the store contract. The
 * generic containment primitives live in `src/utils/path-guard.ts`.
 *
 * Model layer: imports `src/utils` only.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    escapesRootViaRealpath,
    isLexicallyContained,
    resolveRootRealPath,
} from '../../utils/path-guard.js';

/** Thrown by {@link guardedStorePath} when a path must not be touched. */
export class StorePathError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'StorePathError';
    }
}

/**
 * Resolves a `/`-separated path below `root` and refuses anything unsafe:
 * empty, `.` or `..` segments, backslashes, lexical escape, realpath escape,
 * and any existing component below `root` that is a symlink (the store root
 * itself may be reached through symlinks). Components that do not exist yet
 * are fine; call again after creating directories.
 *
 * @throws {StorePathError} When the path is unsafe.
 */
export function guardedStorePath(root: string, relativePath: string): string {
    const segments = relativePath.split('/');
    for (const segment of segments) {
        if (segment === '' || segment === '.' || segment === '..' || /[\\\0]/.test(segment)) {
            throw new StorePathError(`Unsafe path segment in "${relativePath}".`);
        }
    }
    const resolvedRoot = path.resolve(root);
    const target = path.resolve(resolvedRoot, ...segments);
    if (target === resolvedRoot || !isLexicallyContained(target, resolvedRoot)) {
        throw new StorePathError(`"${relativePath}" is outside the store.`);
    }
    if (escapesRootViaRealpath(target, resolveRootRealPath(resolvedRoot))) {
        throw new StorePathError(`"${relativePath}" resolves outside the store.`);
    }
    let current = resolvedRoot;
    for (const segment of segments) {
        current = path.join(current, segment);
        let stat: fs.Stats;
        try {
            stat = fs.lstatSync(current);
        } catch {
            break; // Does not exist (yet): nothing below it can be a symlink.
        }
        if (stat.isSymbolicLink()) {
            throw new StorePathError(`"${relativePath}" passes through a symbolic link.`);
        }
    }
    return target;
}
