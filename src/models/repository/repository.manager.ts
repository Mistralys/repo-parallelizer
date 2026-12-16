import * as path from 'node:path';
import type { AppConfig } from '../../config/config.types.js';
import { readJsonFile, writeJsonFile, FileNotFoundError } from '../../storage/json-storage.js';
import { inferSlugFromUrl, isValidKebabCase } from '../../utils/slug.js';
import { NotFoundError } from '../../errors.js';
import { hasEmbeddedCredentials, stripEmbeddedCredentials } from '../../git/git-credentials.js';
import { MAX_REPOSITORY_DESCRIPTION_LENGTH } from '../../config/config.constants.js';
import { normalizeDescription } from '../../utils/description.js';
import type { Repository, RepositoryInfoSyncSettings, RepositoryStore } from './repository.types.js';

const REPOSITORIES_FILE = 'repositories.json';

const DEFAULT_STORE: RepositoryStore = { Repositories: [], SchemaVersion: 1 };

/**
 * Strips embedded credentials from a URL before interpolation into error
 * messages. Replaces `//user:pass@` or `//token@` with `//***@`.
 *
 * **Used only for error message interpolation** — not for producing clean URLs
 * to store or compare. For sanitising URLs before storage, use
 * `stripEmbeddedCredentials()` from `git-credentials.ts`, which applies the
 * WHATWG URL object path for pure HTTPS URLs and a regex fallback for prose
 * strings (e.g. git error messages).
 */
function redactUrl(url: string): string {
    return url.replace(/\/\/[^@]+@/, '//***@');
}

/**
 * Provides CRUD operations over the persisted repositories store.
 *
 * Every public method is stateless — it re-reads the store from disk on each
 * call so that concurrent writes from other processes are always reflected.
 */
export class RepositoryManager {
    private readonly filePath: string;

    constructor(config: AppConfig) {
        this.filePath = path.join(config.storageFolder, REPOSITORIES_FILE);
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private load(): RepositoryStore {
        try {
            return readJsonFile<RepositoryStore>(this.filePath);
        } catch (err) {
            if (err instanceof FileNotFoundError) {
                // Spread DEFAULT_STORE and override Repositories with a fresh array
                // so that callers pushing to store.Repositories cannot accidentally
                // mutate the module-level constant across calls.
                return { ...DEFAULT_STORE, Repositories: [] };
            }
            throw err;
        }
    }

    private save(store: RepositoryStore): void {
        writeJsonFile(this.filePath, store);
    }

    /**
     * Shared `load → findIndex → NotFoundError → mutate → save` sequence used
     * by every mutator that targets a single existing repository by ID.
     *
     * `fn` receives the existing repository record and the full store (the
     * latter so a mutator can run a duplicate check or other cross-repository
     * validation against `store.Repositories` before returning the replacement
     * record) and returns the replacement record to persist in its place.
     *
     * @param id             The repository ID to mutate.
     * @param operationLabel Short, lowercase phrase describing the operation,
     *                       interpolated into the `NotFoundError` message as
     *                       `Cannot ${operationLabel}: repository with ID "${id}" does not exist.`
     *                       — matches the pre-existing per-method message text
     *                       exactly, so every caller's error message is unchanged.
     * @param fn             Produces the replacement repository record.
     *
     * @throws {NotFoundError} If no repository with the given ID exists.
     */
    private mutate(
        id: string,
        operationLabel: string,
        fn: (existing: Repository, store: RepositoryStore) => Repository,
    ): Repository {
        const store = this.load();
        const index = store.Repositories.findIndex((r) => r.Id === id);

        if (index === -1) {
            throw new NotFoundError(`Cannot ${operationLabel}: repository with ID "${id}" does not exist.`);
        }

        store.Repositories[index] = fn(store.Repositories[index], store);
        this.save(store);
        return store.Repositories[index];
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Returns all repositories in the store.
     */
    list(): Repository[] {
        return this.load().Repositories;
    }

    /**
     * Returns the repository with the given ID, or `undefined` if not found.
     */
    getById(id: string): Repository | undefined {
        return this.load().Repositories.find((r) => r.Id === id);
    }

    /**
     * Returns `true` when a repository with the given ID exists in the store.
     */
    exists(id: string): boolean {
        return this.getById(id) !== undefined;
    }

    /**
     * Adds a new repository to the store.
     *
     * - When `id` is omitted, the ID is inferred from `url` via `inferSlugFromUrl()`.
     * - When `id` is provided explicitly it is validated via `isValidKebabCase()`
     *   after trimming. Path-traversal sequences and invalid formats are rejected.
     * - When `name` is omitted, it defaults to the resolved ID.
     *
     * @param params.url         Remote Git URL (HTTPS or SSH).
     * @param params.name        Optional human-readable display name. Defaults to the resolved ID.
     * @param params.id          Optional explicit repository ID. Must be a valid kebab-case string.
     * @param params.description Optional short description. Trimmed before storage; omitted
     *                           entirely from the persisted record when empty after trimming.
     *
     * @throws {Error} If the explicit `id` is not valid kebab-case.
     * @throws {Error} If the URL produces an empty slug and no explicit `id` was given.
     * @throws {Error} If a repository with the same ID already exists.
     * @throws {Error} If a repository with the same URL already exists.
     * @throws {Error} If the trimmed `description` exceeds `MAX_REPOSITORY_DESCRIPTION_LENGTH`.
     */
    add(params: { url: string; name?: string; id?: string; description?: string }): Repository {
        const store = this.load();

        const description = normalizeDescription(params.description, MAX_REPOSITORY_DESCRIPTION_LENGTH, 'Repository');

        let id = params.id;
        if (id) {
            id = id.trim();
            if (!isValidKebabCase(id)) {
                throw new Error(
                    `Invalid repository ID "${id}": must be a valid kebab-case string ` +
                    `(lowercase alphanumeric segments separated by single hyphens).`
                );
            }
        } else {
            id = inferSlugFromUrl(params.url);
            if (id === '') {
                throw new Error(
                    `Cannot infer a repository ID from URL "${redactUrl(params.url)}": the URL produced an empty slug. ` +
                    `Please provide an explicit ID.`
                );
            }
        }

        const name = params.name ?? id;

        // Strip embedded credentials from the URL before storing.
        let cleanUrl = params.url;
        let credentialsWereStripped = false;
        if (hasEmbeddedCredentials(params.url)) {
            cleanUrl = stripEmbeddedCredentials(params.url);
            credentialsWereStripped = true;
        }

        const duplicate = store.Repositories.find((r) => r.Id === id);
        if (duplicate) {
            throw new Error(
                `A repository with ID "${id}" already exists.`
            );
        }

        const duplicateUrl = store.Repositories.find((r) => r.Url === cleanUrl);
        if (duplicateUrl) {
            throw new Error(
                `A repository with URL "${redactUrl(cleanUrl)}" already exists (ID: "${duplicateUrl.Id}").`
            );
        }

        const repo: Repository = { Id: id, Name: name, Url: cleanUrl };
        if (description) {
            repo.Description = description;
        }
        store.Repositories.push(repo);
        this.save(store);

        if (credentialsWereStripped) {
            return { ...repo, credentialsStripped: true };
        }
        return repo;
    }

    /**
     * Updates the `Name` of an existing repository, and optionally its `Url`.
     *
     * When `url` is provided, it is trimmed and any embedded credentials are
     * stripped before storage (mirroring `add()`'s URL-handling pattern), and
     * the cleaned URL is checked for duplicates against every other repository
     * (self-excluded by `Id`).
     *
     * When `description` is provided, it is trimmed before storage. Supplying an
     * empty (or whitespace-only) string clears the stored `Description` field
     * entirely rather than persisting an empty string. Omitting `description`
     * leaves the existing value untouched.
     *
     * @throws {NotFoundError} If no repository with the given ID exists.
     * @throws {Error} If the cleaned `url` duplicates another repository's URL.
     * @throws {Error} If the trimmed `description` exceeds `MAX_REPOSITORY_DESCRIPTION_LENGTH`.
     */
    update(id: string, params: { name: string; url?: string; description?: string }): Repository {
        let credentialsWereStripped = false;

        const updated = this.mutate(id, 'update', (existing, store) => {
            let next: Repository = { ...existing, Name: params.name };

            if (params.description !== undefined) {
                const description = normalizeDescription(params.description, MAX_REPOSITORY_DESCRIPTION_LENGTH, 'Repository');
                if (description) {
                    next = { ...next, Description: description };
                } else {
                    const { Description: _removed, ...rest } = next;
                    next = rest as Repository;
                }
            }

            if (params.url !== undefined) {
                let cleanUrl = params.url.trim();
                if (hasEmbeddedCredentials(cleanUrl)) {
                    cleanUrl = stripEmbeddedCredentials(cleanUrl);
                    credentialsWereStripped = true;
                }

                const duplicateUrl = store.Repositories.find((r) => r.Id !== id && r.Url === cleanUrl);
                if (duplicateUrl) {
                    throw new Error(
                        `A repository with URL "${redactUrl(cleanUrl)}" already exists (ID: "${duplicateUrl.Id}").`
                    );
                }

                next = { ...next, Url: cleanUrl };
            }

            return next;
        });

        if (credentialsWereStripped) {
            return { ...updated, credentialsStripped: true };
        }
        return updated;
    }

    /**
     * Atomically replaces the remote location of a repository: its `Url` and
     * its pinned `CredentialId` change together in one mutation, so the two can
     * never be observed out of step.
     *
     * The URL is trimmed and embedded credentials are stripped before storage
     * (as in `add()`/`update()`); the duplicate-URL check runs inside the same
     * mutation and excludes the repository itself.
     *
     * @param id     The repository ID.
     * @param remote `url`: the new remote URL. `credentialId`: the credential to
     *               pin, or `null` to clear the association.
     *
     * @returns The updated `Repository` (flagged `credentialsStripped` when the URL carried credentials).
     *
     * @throws {NotFoundError} If no repository with the given ID exists.
     * @throws {Error} If the cleaned URL duplicates another repository's URL.
     */
    updateRemote(id: string, remote: { url: string; credentialId: string | null }): Repository {
        let credentialsWereStripped = false;

        const updated = this.mutate(id, 'update remote', (existing, store) => {
            let cleanUrl = remote.url.trim();
            if (hasEmbeddedCredentials(cleanUrl)) {
                cleanUrl = stripEmbeddedCredentials(cleanUrl);
                credentialsWereStripped = true;
            }

            const duplicateUrl = store.Repositories.find((r) => r.Id !== id && r.Url === cleanUrl);
            if (duplicateUrl) {
                throw new Error(
                    `A repository with URL "${redactUrl(cleanUrl)}" already exists (ID: "${duplicateUrl.Id}").`
                );
            }

            const { CredentialId: _removed, ...rest } = existing;
            const next: Repository = { ...(rest as Repository), Url: cleanUrl };
            if (remote.credentialId !== null) {
                next.CredentialId = remote.credentialId;
            }
            return next;
        });

        return credentialsWereStripped ? { ...updated, credentialsStripped: true } : updated;
    }

    /**
     * Removes the repository with the given ID from the store.
     *
     * @throws {Error} If no repository with the given ID exists.
     */
    remove(id: string): void {
        const store = this.load();
        const index = store.Repositories.findIndex((r) => r.Id === id);

        if (index === -1) {
            throw new NotFoundError(`Cannot remove: repository with ID "${id}" does not exist.`);
        }

        store.Repositories.splice(index, 1);
        this.save(store);
    }

    /**
     * Sets or clears the `CredentialId` on the specified repository and persists
     * the change to `repositories.json`.
     *
     * - Pass a non-null `credentialId` to associate a specific credential entry
     *   with this repository. The tool will use that credential exclusively when
     *   authenticating.
     * - Pass `null` to remove the association, reverting to host-based auto-
     *   selection at runtime.
     *
     * @param id           The repository ID.
     * @param credentialId The credential entry ID to associate, or `null` to clear.
     *
     * @returns The updated `Repository` object.
     *
     * @throws {NotFoundError} If no repository with the given ID exists.
     *
     * @see {@link Repository.CredentialId} for the auto-selection fallback behaviour when no credential is pinned.
     */
    updateCredential(id: string, credentialId: string | null): Repository {
        return this.mutate(id, 'update credential', (existing) => {
            if (credentialId === null) {
                // Remove the CredentialId field entirely so the JSON stays clean.
                const { CredentialId: _removed, ...rest } = existing;
                return rest as Repository;
            }
            return { ...existing, CredentialId: credentialId };
        });
    }

    /**
     * Writes the current UTC timestamp to `LastRefreshedAt` for the given
     * repository. Called when the user triggers a manual refresh from the
     * repository detail view.
     *
     * @throws {NotFoundError} If no repository with the given ID exists.
     */
    touchRefreshTimestamp(id: string): Repository {
        return this.mutate(id, 'update refresh timestamp', (existing) => ({
            ...existing,
            LastRefreshedAt: new Date().toISOString(),
        }));
    }

    /**
     * Sets or clears the `InfoSync` settings group on the specified repository.
     *
     * Pass `null` to remove the group entirely (destructured out), reverting
     * the repository to the "info sync never configured" state.
     *
     * @param id       The repository ID.
     * @param settings The `InfoSync` settings to store, or `null` to clear.
     *
     * @returns The updated `Repository` object.
     *
     * @throws {NotFoundError} If no repository with the given ID exists.
     */
    setInfoSyncSettings(id: string, settings: RepositoryInfoSyncSettings | null): Repository {
        return this.mutate(id, 'update info sync settings', (existing) => {
            if (settings === null) {
                const { InfoSync: _removed, ...rest } = existing;
                return rest as Repository;
            }
            return { ...existing, InfoSync: settings };
        });
    }

    /**
     * Records a successful `.workspace/info.json` sync write: sets
     * `InfoSync.LastWrittenHash` to `hash` and `InfoSync.LastSyncedAt` to the
     * current UTC timestamp.
     *
     * @param id   The repository ID.
     * @param hash Hash of the `.workspace/info.json` content just written.
     *
     * @returns The updated `Repository` object.
     *
     * @throws {NotFoundError} If no repository with the given ID exists.
     * @throws {Error} If the repository has no `InfoSync` settings configured
     *   — info sync must be enabled via `setInfoSyncSettings()` first.
     */
    recordInfoSyncWrite(id: string, hash: string): Repository {
        return this.mutate(id, 'record info sync write', (existing) => {
            if (!existing.InfoSync) {
                throw new Error(
                    `Cannot record info sync write: repository with ID "${id}" has no InfoSync settings configured.`
                );
            }
            return {
                ...existing,
                InfoSync: {
                    ...existing.InfoSync,
                    LastWrittenHash: hash,
                    LastSyncedAt: new Date().toISOString(),
                },
            };
        });
    }
}
