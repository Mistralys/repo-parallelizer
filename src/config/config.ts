import { chmodSync } from 'node:fs';
import { getConfigPath } from '../utils/paths.js';
import { readJsonFile, writeJsonFile, FileNotFoundError } from '../storage/json-storage.js';
import * as path from 'node:path';
import type { AppConfig, GitCredentialEntry, StoreRegistrationConfig } from './config.types.js';
import { toKebabCase, isValidKebabCase } from '../utils/slug.js';
import { CREDENTIAL_KINDS, GIT_CREDENTIAL_KINDS, isGitCredentialKind } from './credential-kinds.js';
import { normalizeDescription } from '../utils/description.js';
import {
    DEFAULT_NOTES_CARD_HEIGHT,
    DEFAULT_NOTES_COLUMNS,
    MIN_NOTES_CARD_HEIGHT,
    MAX_NOTES_CARD_HEIGHT,
    MIN_NOTES_COLUMNS,
    MAX_NOTES_COLUMNS,
    MIN_POLLING_INTERVAL_SECONDS,
    MAX_POLLING_INTERVAL_SECONDS,
    MIN_CLONE_DEPTH,
    MAX_CLONE_DEPTH,
    MIN_SERVER_PORT,
    MAX_SERVER_PORT,
    MAX_CREDENTIAL_ID_LENGTH,
    MAX_CREDENTIAL_LABEL_LENGTH,
    MAX_CREDENTIAL_HOST_LENGTH,
    MAX_STORE_DESCRIPTION_LENGTH,
} from './config.constants.js';

const REQUIRED_FIELDS: ReadonlyArray<keyof AppConfig> = ['projectsFolder', 'storageFolder'];

// When adding a new non-optional AppConfig field with a sensible default: add the
// key to the Pick<AppConfig, ...> union and its value here, then update loadConfig()
// to fall back to it. The satisfies guard below will catch if DEFAULTS is incomplete.
export const DEFAULTS: Readonly<Pick<AppConfig, 'cloneDepth' | 'serverPort' | 'gitPollingIntervalSeconds' | 'notesCardHeight' | 'notesColumns'>> = {
    cloneDepth: 50,
    serverPort: 4200,
    gitPollingIntervalSeconds: 30,
    notesCardHeight: DEFAULT_NOTES_CARD_HEIGHT,
    notesColumns: DEFAULT_NOTES_COLUMNS,
};

// Compile-time guard: ensures DEFAULTS + required fields cover the full AppConfig shape.
// If a new required field is added to AppConfig without updating DEFAULTS, this line
// will produce a type error.
const _defaultsCoverageGuard: AppConfig = {
    ...DEFAULTS,
    projectsFolder: '',
    storageFolder: '',
} satisfies AppConfig;
void _defaultsCoverageGuard;

/**
 * Loads, validates, and returns the application configuration from `config.json`.
 *
 * **Setup:** Copy `config.dist.json` to `config.json` and fill in the required
 * fields before running the tool.
 *
 * @param configPath Optional absolute path to the config file. Defaults to the
 *   `config.json` in the tool root. Pass a custom path in tests to avoid touching
 *   the real config file.
 * @throws {Error} If `config.json` does not exist (with instruction to copy from
 *   `config.dist.json`).
 * @throws {Error} If any required field is missing, non-string, or empty.
 */
export function loadConfig(configPath?: string): AppConfig {
    const resolvedConfigPath = configPath ?? getConfigPath();
    let raw: Record<string, unknown>;

    try {
        raw = readJsonFile<Record<string, unknown>>(resolvedConfigPath);
    } catch (err) {
        if (err instanceof FileNotFoundError) {
            throw new Error(
                `config.json not found at "${resolvedConfigPath}". ` +
                `Copy config.dist.json to config.json and fill in the required fields.`
            );
        }
        throw err;
    }

    for (const field of REQUIRED_FIELDS) {
        const value = raw[field];
        if (typeof value !== 'string' || value.trim() === '') {
            throw new Error(
                `Configuration error: required field "${field}" must be a non-empty string in config.json.`
            );
        }
    }

    return {
        projectsFolder: raw['projectsFolder'] as string,
        storageFolder: raw['storageFolder'] as string,
        cloneDepth: parseIntegerField(raw['cloneDepth'], 'cloneDepth', DEFAULTS.cloneDepth, MIN_CLONE_DEPTH, MAX_CLONE_DEPTH),
        serverPort: parseIntegerField(raw['serverPort'], 'serverPort', DEFAULTS.serverPort, MIN_SERVER_PORT, MAX_SERVER_PORT),
        gitPollingIntervalSeconds: parseIntegerField(
            raw['gitPollingIntervalSeconds'],
            'gitPollingIntervalSeconds',
            DEFAULTS.gitPollingIntervalSeconds,
            MIN_POLLING_INTERVAL_SECONDS,
            MAX_POLLING_INTERVAL_SECONDS,
        ),
        gitCredentials: parseGitCredentials(raw['gitCredentials']),
        stores: parseStores(raw['stores']),
        webserverUrl: typeof raw['webserverUrl'] === 'string' && raw['webserverUrl'].trim() !== ''
            ? raw['webserverUrl'].trim().replace(/\/+$/, '')
            : undefined,
        notesCardHeight: parseIntegerField(
            raw['notesCardHeight'],
            'notesCardHeight',
            DEFAULTS.notesCardHeight,
            MIN_NOTES_CARD_HEIGHT,
            MAX_NOTES_CARD_HEIGHT,
        ),
        notesColumns: parseIntegerField(
            raw['notesColumns'],
            'notesColumns',
            DEFAULTS.notesColumns,
            MIN_NOTES_COLUMNS,
            MAX_NOTES_COLUMNS,
        ),
    };
}

/**
 * Parses a numeric config field, enforcing integer-only values and optional
 * `[min, max]` range bounds.
 *
 * - If `value` is not a `number`, returns `defaultValue`.
 * - If `value` is a number but not an integer (e.g. a float like `220.5`),
 *   returns `defaultValue`.
 * - If `min` and `max` are provided and the integer value is outside that range,
 *   emits `console.warn` but returns the value as-is (no clamping).
 *
 * @param value     Raw value read from the config file.
 * @param fieldName Field name used in warning messages.
 * @param defaultValue Fallback value for non-numeric or float inputs.
 * @param min       Optional lower bound (inclusive).
 * @param max       Optional upper bound (inclusive).
 */
function parseIntegerField(
    value: unknown,
    fieldName: string,
    defaultValue: number,
    min?: number,
    max?: number,
): number {
    if (typeof value !== 'number') {
        return defaultValue;
    }
    if (!Number.isInteger(value)) {
        return defaultValue;
    }
    if (min !== undefined && max !== undefined && (value < min || value > max)) {
        console.warn(
            `Configuration warning: "${fieldName}" value ${value} is outside the allowed range ` +
            `[${min}, ${max}]. The value will be used as-is.`
        );
    }
    return value;
}

/**
 * Validates and returns the `gitCredentials` value from the raw config,
 * auto-migrating the legacy `Record<string, string>` format to the new
 * `GitCredentialEntry[]` format when necessary.
 *
 * **Accepted inputs:**
 * - `undefined` / `null` → returns `undefined`
 * - `GitCredentialEntry[]` (new format) → validated and returned as-is
 * - `Record<string, string>` (old format, hostname→token map) → migrated to
 *   `GitCredentialEntry[]` with `id` derived from the hostname in kebab-case
 *   and `label` set to the hostname. Colliding IDs get a numeric suffix (`-2`,
 *   `-3`, …).
 * - An empty array `[]` → returns `[]`
 *
 * **Validation (new-format arrays):**
 * - Every entry must have non-empty `id`, `label`, and `host` fields.
 * - `kind` is `"token"` (default when missing) or `"ssh"`; kind-specific fields
 *   are validated by the matching `CREDENTIAL_KINDS` entry.
 * - Duplicate `id` values within the array are rejected.
 *
 * **Whitespace normalization:**
 * All returned entries have leading and trailing whitespace trimmed from their
 * field values. For new-format array entries, all four fields (`id`, `label`,
 * `host`, `token`) are trimmed. For legacy-format entries, all three of `label`,
 * `host`, and `token` are trimmed — `label` is derived from the hostname key
 * after trimming, consistent with the new-format path. `host` is additionally
 * lowercased in both formats (hostnames are case-insensitive; `label` keeps its
 * original casing for display).
 *
 * @returns `undefined` when the field is absent or null; otherwise a
 *   `GitCredentialEntry[]` (possibly empty).
 * @throws {Error} If the value is present but structurally invalid, or if any
 *   entry fails validation.
 */
function parseGitCredentials(value: unknown): GitCredentialEntry[] | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }

    // --- New format: array of GitCredentialEntry objects ---
    if (Array.isArray(value)) {
        // Empty array is valid — treat as "no credentials".
        if (value.length === 0) {
            return [];
        }

        const seenIds = new Set<string>();
        const result: GitCredentialEntry[] = [];

        for (let i = 0; i < value.length; i++) {
            const entry = value[i] as Record<string, unknown>;
            const prefix = `gitCredentials[${i}]`;

            if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
                throw new Error(
                    `Configuration error: ${prefix} must be a credential object, got ${typeof entry}.`
                );
            }

            // A missing `kind` means a legacy token credential.
            const rawKind = entry['kind'] ?? 'token';
            if (!isGitCredentialKind(rawKind)) {
                throw new Error(
                    `Configuration error: ${prefix}.kind must be one of ${GIT_CREDENTIAL_KINDS.map(k => `"${k}"`).join(', ')}.`
                );
            }

            // Common fields, shared by every kind.
            const fieldLimits: Array<['id' | 'label' | 'host', number]> = [
                ['id', MAX_CREDENTIAL_ID_LENGTH],
                ['label', MAX_CREDENTIAL_LABEL_LENGTH],
                ['host', MAX_CREDENTIAL_HOST_LENGTH],
            ];
            for (const [field, maxLen] of fieldLimits) {
                const fieldValue = entry[field];
                if (typeof fieldValue !== 'string' || fieldValue.trim() === '') {
                    throw new Error(
                        `Configuration error: ${prefix}.${field} must be a non-empty string.`
                    );
                }
                if (fieldValue.length > maxLen) {
                    throw new Error(
                        `Configuration error: ${prefix}.${field} must not exceed ${maxLen} characters (got ${fieldValue.length}).`
                    );
                }
            }

            const id = (entry['id'] as string).trim();
            if (seenIds.has(id)) {
                throw new Error(
                    `Configuration error: gitCredentials contains duplicate id "${id}".`
                );
            }
            seenIds.add(id);

            // Kind-specific fields. `host` is lowercased — hostnames are case-insensitive
            // (RFC 4343), and matching elsewhere (buildCredentialOptionsResponse,
            // resolveCredential) compares against a URL-derived host that is always lowercase.
            const common = {
                id,
                label: (entry['label'] as string).trim(),
                host: (entry['host'] as string).trim().toLowerCase(),
            };
            result.push(
                (rawKind === 'ssh'
                    ? { ...common, ...CREDENTIAL_KINDS.ssh.parseFields(entry, prefix) }
                    : { ...common, ...CREDENTIAL_KINDS.token.parseFields(entry, prefix) }) as GitCredentialEntry
            );
        }

        return result;
    }

    // --- Old format: plain object mapping hostname → token ---
    if (typeof value === 'object') {
        const legacyMap = value as Record<string, unknown>;
        const entries = Object.entries(legacyMap);

        // Empty legacy object → return undefined (no credentials configured).
        if (entries.length === 0) {
            return undefined;
        }

        const result: GitCredentialEntry[] = [];
        const usedIds = new Set<string>();

        for (const [index, [host, token]] of entries.entries()) {
            if (typeof token !== 'string') {
                throw new Error(
                    `Configuration error: gitCredentials entry #${index + 1} (legacy format) must have a string value, got ${typeof token}.`
                );
            }
            if (token === '') {
                throw new Error(
                    `Configuration error: gitCredentials entry #${index + 1} (legacy format) must not have an empty string value.`
                );
            }

            // Derive a kebab-case ID from the hostname.
            const baseId = toKebabCase(host);
            let candidateId = baseId;
            let suffix = 2;
            while (usedIds.has(candidateId)) {
                candidateId = `${baseId}-${suffix}`;
                suffix++;
            }
            usedIds.add(candidateId);

            result.push({
                kind: 'token',
                id: candidateId,
                label: host.trim(),
                host: host.trim().toLowerCase(),
                token: token.trim(),
            });
        }

        return result;
    }

    throw new Error(
        'Configuration error: "gitCredentials" must be an array of credential entries or omitted.'
    );
}

/** Reserved store id of the built-in default store. */
const RESERVED_STORE_ID = 'default';

/**
 * Validates and normalises the `stores` value from the raw config.
 *
 * - `undefined` / `null` → `undefined`.
 * - Otherwise an array of `{ id, path, description?, git? }` objects.
 *
 * Rules: `id` must be kebab-case, not `default`, and unique; `path` must be a
 * non-empty string and unique after `path.resolve()` normalisation;
 * `description` is trimmed, capped at `MAX_STORE_DESCRIPTION_LENGTH`, and
 * dropped when empty (duplicate descriptions/names are allowed); `git`, when
 * present, must be a plain object and is passed through untouched.
 *
 * @throws {Error} `Configuration error: ...` on any structural or validation failure.
 */
export function parseStores(value: unknown): StoreRegistrationConfig[] | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        throw new Error('Configuration error: "stores" must be an array of store registrations or omitted.');
    }

    const seenIds = new Set<string>();
    const seenPaths = new Set<string>();
    const result: StoreRegistrationConfig[] = [];

    for (let i = 0; i < value.length; i++) {
        const entry = value[i] as unknown;
        if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
            throw new Error(`Configuration error: stores[${i}] must be a store object, got ${Array.isArray(entry) ? 'array' : entry === null ? 'null' : typeof entry}.`);
        }
        const rec = entry as Record<string, unknown>;

        if (typeof rec['id'] !== 'string' || rec['id'].trim() === '') {
            throw new Error(`Configuration error: stores[${i}].id must be a non-empty string.`);
        }
        const id = rec['id'].trim();
        if (id === RESERVED_STORE_ID) {
            throw new Error(`Configuration error: stores[${i}].id "${RESERVED_STORE_ID}" is reserved for the built-in store.`);
        }
        if (!isValidKebabCase(id)) {
            throw new Error(`Configuration error: stores[${i}].id "${id}" must be kebab-case.`);
        }
        if (seenIds.has(id)) {
            throw new Error(`Configuration error: stores contains duplicate id "${id}".`);
        }
        seenIds.add(id);

        if (typeof rec['path'] !== 'string' || rec['path'].trim() === '') {
            throw new Error(`Configuration error: stores[${i}].path must be a non-empty string.`);
        }
        const storePath = rec['path'].trim();
        const normalizedPath = path.resolve(storePath);
        if (seenPaths.has(normalizedPath)) {
            throw new Error(`Configuration error: stores[${i}].path duplicates another store's path "${normalizedPath}".`);
        }
        seenPaths.add(normalizedPath);

        const parsed: StoreRegistrationConfig = { id, path: storePath };

        let description: string | undefined;
        try {
            description = normalizeDescription(rec['description'], MAX_STORE_DESCRIPTION_LENGTH, 'Store');
        } catch (err) {
            throw new Error(`Configuration error: stores[${i}].description: ${(err as Error).message}`);
        }
        if (description !== undefined) {
            parsed.description = description;
        }

        result.push(parsed);
    }

    return result;
}

/**
 * Reads `config.json`, sets or removes a single top-level field, and writes the
 * file back via `writeJsonFile()`. All other fields — including `_instructions`
 * — are preserved.
 *
 * @param field - The top-level key to modify (e.g. `"gitCredentials"`).
 * @param value - The value to set, or `undefined` to remove the field.
 * @param configPath - Optional absolute path to the config file. Defaults to
 *   the tool-root `config.json`.
 * @throws {Error} If `config.json` cannot be read or written.
 */
export function saveConfigField(
    field: string,
    value: unknown,
    configPath?: string,
): void {
    const resolvedConfigPath = configPath ?? getConfigPath();
    const raw = readJsonFile<Record<string, unknown>>(resolvedConfigPath);

    if (value === undefined) {
        delete raw[field];
    } else if (field === 'gitCredentials' && Array.isArray(value)) {
        // Always persist `kind` explicitly, even for legacy entries without one.
        raw[field] = value.map((entry: Record<string, unknown>) => ({ ...entry, kind: entry['kind'] ?? 'token' }));
    } else {
        raw[field] = value;
    }

    writeJsonFile(resolvedConfigPath, raw);

    // config.json may contain plaintext PATs in gitCredentials — restrict
    // file permissions to owner-only on POSIX systems.
    if (process.platform !== 'win32') {
        chmodSync(resolvedConfigPath, 0o600);
    }
}
