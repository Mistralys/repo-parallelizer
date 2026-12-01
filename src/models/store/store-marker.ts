/**
 * Parse / validate / serialise logic for a store's `store.json` marker, plus
 * {@link readStoreMarkerAt}, the one filesystem reader of that file. Parsing
 * and serialising stay pure.
 */
import * as fs from 'node:fs';
import { MAX_STORE_DESCRIPTION_LENGTH } from '../../config/config.constants.js';
import { isValidKebabCase } from '../../utils/slug.js';
import { normalizeDescription } from '../../utils/description.js';
import { getOwn, hasOwnKey } from '../../utils/own-property.js';
import {
    DEFAULT_STORE_ID,
    STORE_FOLDER_NAME,
    STORE_MARKER_FILE,
    STORE_MARKER_KIND,
    STORE_PATH_REFUSED,
    STORE_SCHEMA_VERSION,
    type StoreMarker,
} from './store.types.js';
import { guardedStorePath, StorePathError } from './store-path.js';

/** Maximum size of `store.json` that is read, in bytes. */
export const MAX_MARKER_BYTES = 64 * 1024;

/** Maximum length of a marker `Name`. */
export const MAX_STORE_NAME_LENGTH = 120;

/** Migrates a raw marker object from version N to N + 1. */
export type StoreMarkerMigration = (raw: Record<string, unknown>) => Record<string, unknown>;

/**
 * Migration table keyed by the version a step migrates FROM. Empty for v1:
 * there is no older schema yet.
 */
export const STORE_MIGRATIONS: Readonly<Record<number, StoreMarkerMigration>> = {};

/** Result of {@link parseStoreMarker}. */
export type StoreMarkerParseResult =
    | { ok: true; marker: StoreMarker }
    | { ok: false; code: 'invalid-marker' | 'unsupported-version'; message: string };

function invalid(message: string): StoreMarkerParseResult {
    return { ok: false, code: 'invalid-marker', message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Applies the migration steps from `fromVersion` up to `targetVersion`.
 *
 * @throws {Error} If a step is missing from `migrations`.
 */
export function migrateStoreMarker(
    raw: Record<string, unknown>,
    fromVersion: number,
    targetVersion: number = STORE_SCHEMA_VERSION,
    migrations: Readonly<Record<number, StoreMarkerMigration>> = STORE_MIGRATIONS,
): Record<string, unknown> {
    let current = raw;
    for (let version = fromVersion; version < targetVersion; version++) {
        const key = String(version);
        const step = hasOwnKey(migrations, key) ? getOwn(migrations, key) : undefined;
        if (!step) {
            throw new Error(`No migration available from store schema version ${version}.`);
        }
        current = { ...step(current), SchemaVersion: version + 1 };
    }
    return current;
}

/** Parses and validates the text of a `store.json` file. */
export function parseStoreMarker(text: string): StoreMarkerParseResult {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return invalid('Store marker is not valid JSON.');
    }
    if (!isRecord(raw)) {
        return invalid('Store marker must be a JSON object.');
    }
    if (raw['Kind'] !== STORE_MARKER_KIND) {
        return invalid(`Store marker Kind must be "${STORE_MARKER_KIND}".`);
    }
    const version = raw['SchemaVersion'];
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
        return invalid('Store marker SchemaVersion must be a positive integer.');
    }
    if (version > STORE_SCHEMA_VERSION) {
        return {
            ok: false,
            code: 'unsupported-version',
            message: `Store schema version ${version} is newer than the supported version ${STORE_SCHEMA_VERSION}.`,
        };
    }

    let migrated: Record<string, unknown>;
    try {
        migrated = migrateStoreMarker(raw, version);
    } catch (err) {
        return invalid(err instanceof Error ? err.message : 'Store marker migration failed.');
    }

    const id = migrated['Id'];
    if (typeof id !== 'string' || !isValidKebabCase(id)) {
        return invalid('Store marker Id must be a kebab-case string.');
    }
    if (id === DEFAULT_STORE_ID) {
        return invalid(`Store marker Id "${DEFAULT_STORE_ID}" is reserved.`);
    }
    const name = migrated['Name'];
    if (typeof name !== 'string' || name.trim().length < 1 || name.length > MAX_STORE_NAME_LENGTH) {
        return invalid(`Store marker Name must be 1-${MAX_STORE_NAME_LENGTH} characters.`);
    }
    let description: string | undefined;
    try {
        description = normalizeDescription(migrated['Description'], MAX_STORE_DESCRIPTION_LENGTH, 'Store');
    } catch (err) {
        return invalid(err instanceof Error ? err.message : 'Invalid store description.');
    }

    const marker: StoreMarker = {
        Kind: STORE_MARKER_KIND,
        Id: id,
        Name: name,
        SchemaVersion: STORE_SCHEMA_VERSION,
    };
    if (description !== undefined) {
        marker.Description = description;
    }
    return { ok: true, marker };
}

/**
 * Serialises a marker to the text of `store.json` (2-space JSON, trailing
 * newline). The marker is validated first, and an empty `Description` is omitted.
 *
 * @throws {Error} If the marker is invalid.
 */
export function serialiseStoreMarker(marker: StoreMarker): string {
    const out: Record<string, unknown> = {
        Kind: marker.Kind,
        Id: marker.Id,
        Name: marker.Name,
        SchemaVersion: marker.SchemaVersion,
    };
    const description = normalizeDescription(marker.Description, MAX_STORE_DESCRIPTION_LENGTH, 'Store');
    if (description !== undefined) {
        out['Description'] = description;
    }
    const text = JSON.stringify(out, null, 2) + '\n';
    const check = parseStoreMarker(text);
    if (!check.ok) {
        throw new Error(check.message);
    }
    return text;
}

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
