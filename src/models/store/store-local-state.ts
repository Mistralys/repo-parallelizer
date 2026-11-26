/**
 * Machine-local overlay of one folder store: a single file,
 * `{storageFolder}/stores-state/{storeId}.json`, holding the data that must
 * never travel with the store (Activity, Notes, repository aliases) plus the
 * store snapshot and the reviewed fingerprint.
 *
 * **Write discipline:** every write is a read-modify-write through
 * `writeJsonFileAtomic`; the directory and the file are created lazily on the
 * first effective write; a mutation that changes nothing writes nothing.
 *
 * **Corrupt file:** reads never write. An unparseable file reads as empty
 * state with a `local-state-unreadable` problem. The next write first renames
 * it to `{storeId}.json.corrupt-{timestamp}` (bytes unchanged) and then writes
 * a fresh file, so a routine Activity write can never overwrite the user's
 * only copy of their Notes. While such a copy exists the state reports
 * `local-state-quarantined` with its path.
 *
 * Nothing in this module deletes a store's file: disconnecting a store leaves
 * it in place, and entries are removed only by explicit actions.
 *
 * Maps are read into prototype-free objects and are accessed through
 * `hasOwnKey`/`getOwn`, so keys such as `__proto__` are inert plain data.
 *
 * Model layer: imports Storage and `src/utils` only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ensureDirectory, writeJsonFileAtomic } from '../../storage/json-storage.js';
import { getOwn } from '../../utils/own-property.js';
import {
    STORE_LOCAL_STATE_DIR,
    type ProjectLocalState,
    type ProjectLocalStatePatch,
    type StoreProblem,
} from './store.types.js';

/** Current schema version of a local-state file. */
export const STORE_LOCAL_STATE_SCHEMA_VERSION = 1;

/** Problem code: the state file exists but cannot be parsed. */
export const LOCAL_STATE_UNREADABLE = 'local-state-unreadable';

/** Problem code: a quarantined (`.corrupt-*`) copy of the state file exists. */
export const LOCAL_STATE_QUARANTINED = 'local-state-quarantined';

/** The last-known project of a store (the snapshot used while the store is unavailable). */
export interface KnownProject {
    Id: string;
    Name: string;
}

/** Prototype-free string-keyed map. */
type Dict<T> = Record<string, T>;

/** In-memory (normalised) content of a local-state file. */
interface LocalStateContent {
    KnownProjects?: KnownProject[];
    ReviewedFingerprint?: string;
    Activity: Dict<string>;
    Notes: Dict<Dict<string>>;
    RepositoryAliases: Dict<string>;
}

/** Result of reading the file: content plus whether it was unreadable. */
interface LoadResult {
    content: LocalStateContent;
    unreadable: boolean;
}

function newDict<T>(): Dict<T> {
    return Object.create(null) as Dict<T>;
}

function emptyContent(): LocalStateContent {
    return { Activity: newDict(), Notes: newDict(), RepositoryAliases: newDict() };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Copies the string-valued own entries of `raw` into a prototype-free dict. */
function toStringDict(raw: unknown): Dict<string> {
    const out = newDict<string>();
    if (!isPlainObject(raw)) return out;
    for (const key of Object.keys(raw)) {
        const value = raw[key];
        if (typeof value === 'string') out[key] = value;
    }
    return out;
}

function toNotesDict(raw: unknown): Dict<Dict<string>> {
    const out = newDict<Dict<string>>();
    if (!isPlainObject(raw)) return out;
    for (const key of Object.keys(raw)) {
        const inner = toStringDict(raw[key]);
        if (Object.keys(inner).length > 0) out[key] = inner;
    }
    return out;
}

function toKnownProjects(raw: unknown): KnownProject[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: KnownProject[] = [];
    for (const entry of raw) {
        if (isPlainObject(entry) && typeof entry.Id === 'string' && typeof entry.Name === 'string') {
            out.push({ Id: entry.Id, Name: entry.Name });
        }
    }
    return out;
}

/** Builds the JSON-serialisable file shape; empty optional maps are omitted. */
function serialize(content: LocalStateContent): Record<string, unknown> {
    const out: Record<string, unknown> = { SchemaVersion: STORE_LOCAL_STATE_SCHEMA_VERSION };
    if (content.KnownProjects !== undefined) out.KnownProjects = content.KnownProjects;
    if (content.ReviewedFingerprint !== undefined) out.ReviewedFingerprint = content.ReviewedFingerprint;
    if (Object.keys(content.Activity).length > 0) out.Activity = content.Activity;
    if (Object.keys(content.Notes).length > 0) out.Notes = content.Notes;
    if (Object.keys(content.RepositoryAliases).length > 0) out.RepositoryAliases = content.RepositoryAliases;
    return out;
}

export class StoreLocalState {
    private readonly directory: string;
    private readonly filePath: string;
    private readonly storeId: string;

    /**
     * @param storageFolder - The private storage folder.
     * @param storeId - Validated kebab-case store ID (so the file name is safe).
     */
    constructor(storageFolder: string, storeId: string) {
        this.storeId = storeId;
        this.directory = path.join(storageFolder, STORE_LOCAL_STATE_DIR);
        this.filePath = path.join(this.directory, `${storeId}.json`);
    }

    /** Absolute path of this store's state file (which may not exist). */
    getFilePath(): string {
        return this.filePath;
    }

    // -----------------------------------------------------------------
    // Problems
    // -----------------------------------------------------------------

    /**
     * Path of a quarantined copy of the state file, or `undefined` when none
     * exists. With several copies the most recent (by name) is returned.
     */
    getQuarantinePath(): string | undefined {
        const prefix = `${this.storeId}.json.corrupt-`;
        let names: string[];
        try {
            names = fs.readdirSync(this.directory);
        } catch {
            return undefined;
        }
        const matches = names.filter(name => name.startsWith(prefix)).sort();
        if (matches.length === 0) return undefined;
        return path.join(this.directory, matches[matches.length - 1]);
    }

    /** Problems of the state: unreadable file and/or an existing quarantined copy. Never writes. */
    getProblems(): StoreProblem[] {
        const problems: StoreProblem[] = [];
        if (this.load().unreadable) {
            problems.push({
                code: LOCAL_STATE_UNREADABLE,
                message:
                    `The machine-local state file "${this.filePath}" cannot be read; ` +
                    'it is treated as empty and is preserved as a .corrupt copy before the next write.',
            });
        }
        const quarantined = this.getQuarantinePath();
        if (quarantined !== undefined) {
            problems.push({
                code: LOCAL_STATE_QUARANTINED,
                message: `A corrupt machine-local state file was preserved at "${quarantined}".`,
            });
        }
        return problems;
    }

    // -----------------------------------------------------------------
    // Per-project reads and writes
    // -----------------------------------------------------------------

    /** Machine-local state of one project (empty when nothing is stored). */
    readProject(projectId: string): ProjectLocalState {
        const { content } = this.load();
        const state: ProjectLocalState = { Notes: newDict<string>() };
        const activity = getOwn(content.Activity, projectId);
        if (activity !== undefined) state.LastActivity = activity;
        const notes = getOwn(content.Notes, projectId);
        if (notes !== undefined) {
            for (const key of Object.keys(notes)) state.Notes[key] = notes[key];
        }
        return state;
    }

    /**
     * Applies a {@link ProjectLocalStatePatch} in a single atomic write.
     *
     * @returns `true` when the file was written, `false` when the patch changed nothing.
     */
    applyProjectPatch(projectId: string, patch: ProjectLocalStatePatch): boolean {
        return this.mutate(content => {
            if (patch.LastActivity !== undefined) {
                content.Activity[projectId] = patch.LastActivity;
            }
            if (patch.Notes !== undefined) {
                const patchNotes = patch.Notes;
                const notes = getOwn(content.Notes, projectId) ?? newDict<string>();
                // Deletions first so a re-key onto an identical key cannot lose the new note.
                for (const key of Object.keys(patchNotes)) {
                    if (patchNotes[key] === null) delete notes[key];
                }
                for (const key of Object.keys(patchNotes)) {
                    const value = patchNotes[key];
                    if (typeof value === 'string') notes[key] = value;
                }
                if (Object.keys(notes).length > 0) content.Notes[projectId] = notes;
                else delete content.Notes[projectId];
            }
        });
    }

    /** Removes the project's Activity and Notes entries. @returns whether the file was written. */
    removeProject(projectId: string): boolean {
        return this.mutate(content => {
            delete content.Activity[projectId];
            delete content.Notes[projectId];
        });
    }

    /** Re-keys the project's Activity and Notes entries in one write. @returns whether the file was written. */
    renameProject(oldId: string, newId: string): boolean {
        if (oldId === newId) return false;
        return this.mutate(content => {
            const activity = getOwn(content.Activity, oldId);
            const notes = getOwn(content.Notes, oldId);
            delete content.Activity[oldId];
            delete content.Notes[oldId];
            if (activity !== undefined) content.Activity[newId] = activity;
            if (notes !== undefined) content.Notes[newId] = notes;
        });
    }

    // -----------------------------------------------------------------
    // Snapshot and reviewed fingerprint
    // -----------------------------------------------------------------

    /** The last-known projects of the store, or `undefined` when no snapshot was taken. */
    getKnownProjects(): KnownProject[] | undefined {
        const known = this.load().content.KnownProjects;
        return known === undefined ? undefined : known.map(p => ({ ...p }));
    }

    /** Replaces the snapshot. @returns whether the file was written. */
    setKnownProjects(projects: readonly KnownProject[]): boolean {
        return this.mutate(content => {
            content.KnownProjects = projects.map(p => ({ Id: p.Id, Name: p.Name }));
        });
    }

    /** The fingerprint of the store content the user last reviewed. */
    getReviewedFingerprint(): string | undefined {
        return this.load().content.ReviewedFingerprint;
    }

    /** Sets (or, with `undefined`, clears) the reviewed fingerprint. @returns whether the file was written. */
    setReviewedFingerprint(fingerprint: string | undefined): boolean {
        return this.mutate(content => {
            if (fingerprint === undefined) delete content.ReviewedFingerprint;
            else content.ReviewedFingerprint = fingerprint;
        });
    }

    // -----------------------------------------------------------------
    // Repository aliases
    // -----------------------------------------------------------------

    /** The raw `{ [storeRepositoryId]: localRepositoryId }` alias record (prototype-free copy). */
    getRepositoryAliases(): Record<string, string> {
        const out = newDict<string>();
        const aliases = this.load().content.RepositoryAliases;
        for (const key of Object.keys(aliases)) out[key] = aliases[key];
        return out;
    }

    /** Replaces the whole alias record. @returns whether the file was written. */
    setRepositoryAliases(aliases: Readonly<Record<string, string>>): boolean {
        return this.mutate(content => {
            const next = newDict<string>();
            for (const key of Object.keys(aliases)) {
                const value = aliases[key];
                if (typeof value === 'string') next[key] = value;
            }
            content.RepositoryAliases = next;
        });
    }

    // -----------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------

    /** Reads and normalises the file. Never writes; an unparseable file reads as empty. */
    private load(): LoadResult {
        let text: string;
        try {
            text = fs.readFileSync(this.filePath, 'utf-8');
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
                return { content: emptyContent(), unreadable: false };
            }
            return { content: emptyContent(), unreadable: true };
        }

        let raw: unknown;
        try {
            raw = JSON.parse(text);
        } catch {
            return { content: emptyContent(), unreadable: true };
        }
        if (!isPlainObject(raw) || raw.SchemaVersion !== STORE_LOCAL_STATE_SCHEMA_VERSION) {
            return { content: emptyContent(), unreadable: true };
        }

        const content = emptyContent();
        const known = toKnownProjects(raw.KnownProjects);
        if (known !== undefined) content.KnownProjects = known;
        if (typeof raw.ReviewedFingerprint === 'string') content.ReviewedFingerprint = raw.ReviewedFingerprint;
        content.Activity = toStringDict(raw.Activity);
        content.Notes = toNotesDict(raw.Notes);
        content.RepositoryAliases = toStringDict(raw.RepositoryAliases);
        return { content, unreadable: false };
    }

    /**
     * Atomic read-modify-write. An unreadable file is quarantined first (only
     * when the mutation actually changes something), a no-op mutation writes
     * nothing.
     */
    private mutate(apply: (content: LocalStateContent) => void): boolean {
        const loaded = this.load();
        const before = JSON.stringify(serialize(loaded.content));
        apply(loaded.content);
        const after = JSON.stringify(serialize(loaded.content));

        // A no-op never touches the file (an unreadable file stays as it is).
        if (before === after) return false;

        if (loaded.unreadable) this.quarantine();
        ensureDirectory(this.directory);
        writeJsonFileAtomic(this.filePath, serialize(loaded.content));
        return true;
    }

    /** Renames the unreadable file to `{storeId}.json.corrupt-{timestamp}` (bytes unchanged). */
    private quarantine(): void {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const base = `${this.filePath}.corrupt-${stamp}`;
        let target = base;
        for (let n = 1; fs.existsSync(target); n++) {
            target = `${base}-${n}`;
        }
        fs.renameSync(this.filePath, target);
    }
}
