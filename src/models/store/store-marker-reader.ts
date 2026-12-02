/**
 * The one filesystem reader of a store's `store.json` marker. Kept apart from
 * `store-marker.ts` so that module stays a pure parser/serialiser with no I/O.
 */
import * as fs from 'node:fs';
import {
    STORE_FOLDER_NAME,
    STORE_MARKER_FILE,
    STORE_PATH_REFUSED,
    type StoreMarker,
} from './store.types.js';
import { parseStoreMarker } from './store-marker.js';
import { guardedStorePath, StorePathError } from './store-path.js';

/** Maximum size of `store.json` that is read, in bytes. */
export const MAX_MARKER_BYTES = 64 * 1024;

/**
 * Result of {@link readStoreMarkerAt}. `stage` tells a read failure (missing,
 * unreadable, refused path) from a parse failure of readable text.
 */
export type StoreMarkerReadResult =
    | { ok: true; marker: StoreMarker }
    | {
        ok: false;
        code: 'invalid-marker' | 'unsupported-version' | typeof STORE_PATH_REFUSED;
        message: string;
        stage: 'read' | 'parse';
    };

/**
 * Reads and parses `{root}/.workspace/store.json` through
 * {@link guardedStorePath}: a symlinked `.workspace` or marker is refused
 * (`path-refused`), and the marker must be a regular file of at most
 * {@link MAX_MARKER_BYTES}. Never throws.
 */
export function readStoreMarkerAt(root: string): StoreMarkerReadResult {
    const markerRel = `${STORE_FOLDER_NAME}/${STORE_MARKER_FILE}`;
    let text: string;
    try {
        const markerPath = guardedStorePath(root, markerRel);
        const stat = fs.lstatSync(markerPath);
        if (!stat.isFile() || stat.size > MAX_MARKER_BYTES) {
            throw new Error(`"${markerRel}" is not a regular file of a sensible size.`);
        }
        text = fs.readFileSync(markerPath, 'utf8');
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof StorePathError) {
            return { ok: false, code: STORE_PATH_REFUSED, message, stage: 'read' };
        }
        return {
            ok: false,
            code: 'invalid-marker',
            message: `The store marker "${markerRel}" is missing or unreadable: ${message}`,
            stage: 'read',
        };
    }
    const parsed = parseStoreMarker(text);
    if (!parsed.ok) return { ok: false, code: parsed.code, message: parsed.message, stage: 'parse' };
    return { ok: true, marker: parsed.marker };
}
