/**
 * Pure repository alias map: a machine-local, per-store translation between a
 * store's repository IDs ("store IDs") and this machine's repository IDs
 * ("local IDs"). No filesystem access.
 *
 * Repository IDs are immutable keys and clone folders are named by them, so a
 * team that registered the same remote under different IDs (or reused an ID
 * for a different remote) is bridged at the store boundary instead of by
 * renaming anything. The alias map is stored as `{ [storeRepositoryId]: localRepositoryId }`.
 */
import { isValidKebabCase } from '../../utils/slug.js';

/** Minimal view of a registered local repository. */
export interface AliasLocalRepository {
    Id: string;
}

/** One alias: a store-side ID resolving to a local repository ID. */
export interface RepositoryAlias {
    storeRepositoryId: string;
    localRepositoryId: string;
}

/** Outcome of {@link RepositoryAliasMap.validateSet}. */
export type AliasValidationResult =
    | { ok: true }
    | { ok: false; code: AliasValidationErrorCode; message: string };

export type AliasValidationErrorCode =
    | 'invalid-source'
    | 'source-equals-target'
    | 'unknown-target'
    | 'target-already-aliased'
    | 'target-is-alias-source'
    | 'source-is-alias-target';

/** A local repository ID that cannot be represented in the store because an alias claims it as a store ID. */
export interface AliasWriteCollision {
    localRepositoryId: string;
    alias: RepositoryAlias;
}

export class RepositoryAliasMap {
    // A Map keeps hostile keys such as `__proto__` inert.
    private readonly bySource = new Map<string, string>();

    /**
     * @param aliases - Raw `RepositoryAliases` record (e.g. parsed from the
     *   machine-local state file). Non-string targets are ignored.
     */
    constructor(aliases?: Readonly<Record<string, unknown>>) {
        if (aliases === undefined || aliases === null || typeof aliases !== 'object') return;
        for (const [source, target] of Object.entries(aliases)) {
            if (typeof target === 'string') {
                this.bySource.set(source, target);
            }
        }
    }

    /** Number of aliases. */
    get size(): number {
        return this.bySource.size;
    }

    /** All aliases, in insertion order. */
    entries(): RepositoryAlias[] {
        return [...this.bySource].map(([storeRepositoryId, localRepositoryId]) => ({
            storeRepositoryId,
            localRepositoryId,
        }));
    }

    /** Plain-object form for persistence. Own, enumerable keys only. */
    toRecord(): Record<string, string> {
        const record: Record<string, string> = {};
        for (const [source, target] of this.bySource) {
            Object.defineProperty(record, source, {
                value: target, enumerable: true, writable: true, configurable: true,
            });
        }
        return record;
    }

    /** True when a store ID has an alias. */
    hasSource(storeRepositoryId: string): boolean {
        return this.bySource.has(storeRepositoryId);
    }

    /** Local ID for a store ID, or `undefined` when no alias exists. */
    toLocal(storeRepositoryId: string): string | undefined {
        return this.bySource.get(storeRepositoryId);
    }

    /** Store ID aliased to a local ID, or `undefined` when no alias targets it. */
    toStore(localRepositoryId: string): string | undefined {
        for (const [source, target] of this.bySource) {
            if (target === localRepositoryId) return source;
        }
        return undefined;
    }

    /**
     * Validates setting `storeRepositoryId -> localRepositoryId` on top of the
     * current map (replacing an existing alias for the same source).
     *
     * Invariants: source is kebab-case and differs from the target; the target
     * is a registered local repository; the map stays injective (no other
     * source already targets it); the target is not another alias's source and
     * the source is not another alias's target.
     */
    validateSet(
        storeRepositoryId: string,
        localRepositoryId: string,
        localRepositories: ReadonlyArray<AliasLocalRepository>,
    ): AliasValidationResult {
        const fail = (code: AliasValidationErrorCode, message: string): AliasValidationResult =>
            ({ ok: false, code, message });

        if (!isValidKebabCase(storeRepositoryId)) {
            return fail('invalid-source', `Store repository ID "${storeRepositoryId}" must be a valid kebab-case string.`);
        }
        if (storeRepositoryId === localRepositoryId) {
            return fail('source-equals-target', `Alias source and target are both "${storeRepositoryId}"; an alias must map to a different ID.`);
        }
        if (!localRepositories.some((repo) => repo.Id === localRepositoryId)) {
            return fail('unknown-target', `Local repository "${localRepositoryId}" is not registered.`);
        }
        for (const [source, target] of this.bySource) {
            if (source === storeRepositoryId) continue;
            if (target === localRepositoryId) {
                return fail('target-already-aliased', `Local repository "${localRepositoryId}" is already the target of the alias for "${source}".`);
            }
            if (source === localRepositoryId) {
                return fail('target-is-alias-source', `"${localRepositoryId}" is itself an aliased store repository ID and cannot be an alias target.`);
            }
            if (target === storeRepositoryId) {
                return fail('source-is-alias-target', `"${storeRepositoryId}" is already the target of the alias for "${source}" and cannot be an alias source.`);
            }
        }
        return { ok: true };
    }

    /**
     * Local repository IDs that cannot be written to the store: the ID equals
     * an alias source (so the store would read it back as another repository)
     * and is not itself the target of an alias.
     */
    findWriteCollisions(localIds: ReadonlyArray<string>): AliasWriteCollision[] {
        const collisions: AliasWriteCollision[] = [];
        for (const localId of localIds) {
            const target = this.bySource.get(localId);
            if (target !== undefined && this.toStore(localId) === undefined) {
                collisions.push({
                    localRepositoryId: localId,
                    alias: { storeRepositoryId: localId, localRepositoryId: target },
                });
            }
        }
        return collisions;
    }

    /** Aliases whose target is no longer a registered local repository. */
    findDangling(localRepositories: ReadonlyArray<AliasLocalRepository>): RepositoryAlias[] {
        const registered = new Set(localRepositories.map((repo) => repo.Id));
        return this.entries().filter((alias) => !registered.has(alias.localRepositoryId));
    }
}
