/**
 * Folder project store: projects kept in a registered folder, laid out as
 *
 * ```
 * {root}/.workspace/store.json
 * {root}/.workspace/projects/{id}/project.json
 * {root}/.workspace/projects/{id}/custom-files/{custom-file-id}/{FileName}
 * {root}/.workspace/projects/{id}/workspace-files/{WORKSPACE}/{custom-file-id}/{FileName}
 * ```
 *
 * This backend is the single merge point of shared and machine-local data:
 *
 * - `read()` composes the validated store project (via `parseProject`) with
 *   the store's machine-local state (`LastActivity`, workspace `Notes`) and
 *   translates repository IDs from the store owner's IDs to this machine's
 *   IDs through the store's alias map.
 * - `write()` never writes `LastActivity` or `Notes` into the store tree; it
 *   builds the repository reference records itself and translates local IDs
 *   back to store IDs, so no alias ever leaks into a store file.
 *
 * **Write funnel:** every mutation of the store tree goes through `write`,
 * `remove`, `rename`, `writeMarker`, `writeTemplate` or `removeTemplate`, so
 * these methods are the single place where store-tree writes happen.
 * File templates live beside the projects:
 * `{root}/.workspace/templates/{id}/template.json` plus
 * `{root}/.workspace/templates/{id}/content/{FileName}`.
 *
 * **Write order:** content files, then `project.json`, then orphan removal;
 * every file is written atomically (temp file + rename), so an interrupted
 * write leaves either the old or the new `project.json`.
 *
 * **Path safety:** everything read from or written into the store tree
 * passes {@link guardedStorePath}: lexical containment, realpath containment
 * and a refusal of symlinked components below the store root.
 *
 * **Status is stateless:** it is recomputed from the folder on every call, so
 * a folder that is mounted, edited or removed behind our back is seen at once.
 *
 * Model layer: imports Storage, other models, and `src/utils` only.
 */
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import type { AppConfig, StoreRegistrationConfig } from '../../config/config.types.js';
import { NotFoundError, StoreConflictError, StoreReadOnlyError } from '../../errors.js';
import { ensureDirectory, writeFileAtomic } from '../../storage/json-storage.js';
import { hasOwnKey } from '../../utils/own-property.js';
import { pathsOverlap, pruneEmptyParents } from '../../utils/path-guard.js';
import { isValidKebabCase } from '../../utils/slug.js';
import type { ProjectData, ProjectIndexEntry } from '../project/project.types.js';
import type { FileTemplate } from '../template/file-template.js';
import type { ProjectStoreBackend, ProjectStoreListResult } from './project-store-backend.js';
import type { TemplateStoreListResult } from './template-store-backend.js';
import {
    computeTemplateFingerprint,
    isValidTemplateId,
    parseTemplate,
    parseTemplates,
    serialiseTemplate,
    STORE_TEMPLATES_DIR,
} from './store-template-file.js';
import { RepositoryAliasMap } from './repository-alias.js';
import { buildReferences, type RepositoryReference } from './repository-reference.js';
import { parseStoreMarker, serialiseStoreMarker } from './store-marker.js';
import { readStoreMarkerAt } from './store-marker-reader.js';
import { guardedStorePath } from './store-path.js';
import { StoreLocalState } from './store-local-state.js';
import {
    computeProjectFingerprint,
    parseProject,
    serialiseProject,
    STORE_CUSTOM_FILES_DIR,
    STORE_WORKSPACE_FILES_DIR,
    STORE_MAX_PROJECTS,
    STORE_PROJECT_FILE,
    type ParsedProject,
    type StoreFileSource,
} from './store-project-file.js';
import {
    STORE_FOLDER_NAME,
    STORE_MARKER_FILE,
    STORE_PATH_REFUSED,
    STORE_PROJECTS_DIR,
    type BackendStatus,
    type LocalRepositoryLookup,
    type ProjectLocalState,
    type ProjectLocalStatePatch,
    type StoreMarker,
    type StoreProblem,
    type StoreStatusCode,
} from './store.types.js';

/** Problem code: a path inside the store tree is a symlink or escapes the root. Re-exported from `store.types.ts`. */
export { STORE_PATH_REFUSED };

/** Problem code: a repository alias makes a project unrepresentable on this machine. */
export const ALIAS_COLLISION = 'alias-collision';

/** Problem code: an alias whose target repository is no longer registered. */
export const DANGLING_ALIAS = 'dangling-alias';

/**
 * The two folders the store root must not overlap (a subset of {@link AppConfig}),
 * plus an optional note from the registry that another, higher-priority
 * registration already resolves to the same real folder.
 */
export type FolderStoreLocations = Pick<AppConfig, 'storageFolder' | 'projectsFolder'> & {
    /** ID of the earlier registration that resolves to the same real folder. */
    duplicateOf?: string;
};

/** Reads files of one project directory through the path guard. */
class FolderFileSource implements StoreFileSource {
    constructor(
        private readonly root: string,
        private readonly projectRelativeDir: string,
    ) {}

    private resolve(relativePath: string): string {
        return guardedStorePath(this.root, `${this.projectRelativeDir}/${relativePath}`);
    }

    readText(relativePath: string, maxBytes: number): string {
        const target = this.resolve(relativePath);
        const stat = fs.lstatSync(target);
        if (!stat.isFile()) throw new Error('Not a regular file.');
        if (stat.size > maxBytes) throw new Error(`File is larger than ${maxBytes} bytes.`);
        return fs.readFileSync(target, 'utf8');
    }

    list(relativePath: string): string[] {
        try {
            return fs.readdirSync(this.resolve(relativePath));
        } catch {
            return [];
        }
    }

    isRegularFile(relativePath: string): boolean {
        try {
            return fs.lstatSync(this.resolve(relativePath)).isFile();
        } catch {
            return false;
        }
    }
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

interface FolderStatus {
    status: StoreStatusCode;
    problems: StoreProblem[];
    marker?: StoreMarker;
}

/** Statuses in which projects can be read. */
const READABLE_STATUSES: ReadonlySet<StoreStatusCode> = new Set<StoreStatusCode>([
    'ready',
    'unsupported-version',
    'path-conflict',
    'read-only',
]);

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// Backend
// ---------------------------------------------------------------------------

/** A project read from disk, already translated to local repository IDs. */
interface LoadedProject {
    data: ProjectData;
    references: RepositoryReference[];
}

type LoadResult =
    | { ok: true; loaded: LoadedProject }
    | { ok: false; problems: StoreProblem[] };

export class FolderProjectStore implements ProjectStoreBackend {
    readonly storeId: string;
    readonly kind = 'folder' as const;

    private readonly root: string;

    /**
     * @param registration  The store registration from `config.json`.
     * @param localState    Machine-local state of this store.
     * @param repositories  This machine's registered repositories.
     * @param locations     Storage and projects folders for the overlap check
     *                      (required, so the safety check can never be skipped
     *                      by a forgotten argument).
     */
    constructor(
        private readonly registration: StoreRegistrationConfig,
        private readonly localState: StoreLocalState,
        private readonly repositories: LocalRepositoryLookup,
        private readonly locations: FolderStoreLocations,
    ) {
        this.storeId = registration.id;
        this.root = path.resolve(registration.path);
    }

    // -------------------------------------------------------------------------
    // Status
    // -------------------------------------------------------------------------

    private computeStatus(): FolderStatus {
        let rootStat: fs.Stats | undefined;
        try {
            rootStat = fs.statSync(this.root);
        } catch {
            rootStat = undefined;
        }
        if (rootStat === undefined || !rootStat.isDirectory()) {
            return {
                status: 'unavailable',
                problems: [{ code: 'unavailable', message: `The store folder "${this.root}" is not available.` }],
            };
        }

        if (this.locations.duplicateOf !== undefined) {
            return {
                status: 'path-conflict',
                problems: [{
                    code: 'path-conflict',
                    message:
                        `The store folder "${this.root}" is already registered as store ` +
                        `"${this.locations.duplicateOf}".`,
                }],
            };
        }

        for (const [label, other] of [
            ['storage folder', this.locations.storageFolder],
            ['projects folder', this.locations.projectsFolder],
        ] as const) {
            if (pathsOverlap(this.root, other)) {
                return {
                    status: 'path-conflict',
                    problems: [{
                        code: 'path-conflict',
                        message: `The store folder "${this.root}" overlaps the ${label} "${other}".`,
                    }],
                };
            }
        }

        const parsed = readStoreMarkerAt(this.root);
        if (!parsed.ok) {
            return { status: parsed.code === STORE_PATH_REFUSED ? 'invalid-marker' : parsed.code, problems: [{ code: parsed.code, message: parsed.message }] };
        }
        if (parsed.marker.Id !== this.storeId) {
            return {
                status: 'invalid-marker',
                problems: [{
                    code: 'invalid-marker',
                    message: `The store marker Id "${parsed.marker.Id}" does not match the registered store ID "${this.storeId}".`,
                }],
            };
        }

        try {
            fs.accessSync(guardedStorePath(this.root, STORE_FOLDER_NAME), fs.constants.W_OK);
        } catch (error) {
            return {
                status: 'read-only',
                problems: [{ code: 'read-only', message: `The store is not writable: ${errorMessage(error)}` }],
                marker: parsed.marker,
            };
        }
        return { status: 'ready', problems: [], marker: parsed.marker };
    }

    /** The parsed `store.json`, or `undefined` when the store has no readable, supported marker. */
    getMarker(): StoreMarker | undefined {
        return this.computeStatus().marker;
    }

    /**
     * Content fingerprint of the whole store: a SHA-256 over the per-project
     * fingerprints (`computeProjectFingerprint`) of every valid project, in
     * ID order, followed by the template fingerprints when any template exists.
     * Machine-local state never contributes. `undefined` when the
     * store cannot be read.
     */
    computeContentFingerprint(): string | undefined {
        if (!this.isReadable()) return undefined;
        const lines: string[] = [];
        for (const name of this.projectDirNames().names) {
            if (!isValidKebabCase(name)) continue;
            const parsed = parseProject(new FolderFileSource(this.root, this.projectRelativeDir(name)), name);
            if (!parsed.ok) continue;
            lines.push(`${name}:${computeProjectFingerprint(parsed.parsed)}`);
            if (lines.length >= STORE_MAX_PROJECTS) break;
        }
        // Templates only contribute when present, so a store without templates keeps its
        // pre-templates fingerprint. The `@template:` prefix can never collide with a
        // project line, since a project ID is kebab-case.
        for (const template of this.listTemplates().templates) {
            lines.push(`@template:${template.Id}:${computeTemplateFingerprint(template)}`);
        }
        return createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex');
    }

    describe(): BackendStatus {
        const folder = this.computeStatus();
        const problems = [...folder.problems, ...this.localState.getProblems()];
        for (const alias of this.aliases().findDangling(this.repositories.list())) {
            problems.push({
                code: DANGLING_ALIAS,
                message:
                    `The alias "${alias.storeRepositoryId}" points to repository ` +
                    `"${alias.localRepositoryId}", which is not registered.`,
            });
        }
        return {
            storeId: this.storeId,
            kind: this.kind,
            rootPath: this.root,
            status: folder.status,
            writable: folder.status === 'ready',
            problems,
        };
    }

    private aliases(): RepositoryAliasMap {
        return new RepositoryAliasMap(this.localState.getRepositoryAliases());
    }

    /** @throws {StoreReadOnlyError} Unless the store status is `ready`. */
    private assertWritable(action: string): void {
        const { status, problems } = this.computeStatus();
        if (status !== 'ready') {
            const detail = problems.length > 0 ? ` ${problems[0].message}` : '';
            throw new StoreReadOnlyError(
                `Cannot ${action}: store "${this.storeId}" is not writable (status: ${status}).${detail}`,
            );
        }
    }

    private assertValidId(id: string, action: string): void {
        if (!isValidKebabCase(id)) {
            throw new Error(`Cannot ${action}: invalid project ID "${id}".`);
        }
    }

    /** Resolves a path in the store tree; a refusal becomes a `StoreReadOnlyError` for writes. */
    private writePath(relativePath: string): string {
        try {
            return guardedStorePath(this.root, relativePath);
        } catch (error) {
            throw new StoreReadOnlyError(`Refused to write in store "${this.storeId}": ${errorMessage(error)}`);
        }
    }

    private projectRelativeDir(id: string): string {
        return `${STORE_FOLDER_NAME}/${STORE_PROJECTS_DIR}/${id}`;
    }

    // -------------------------------------------------------------------------
    // Reading
    // -------------------------------------------------------------------------

    private isReadable(): boolean {
        return READABLE_STATUSES.has(this.computeStatus().status);
    }

    /** True when the project directory exists as a real (non-symlink) directory. */
    private projectDirExists(id: string): boolean {
        try {
            return fs.lstatSync(guardedStorePath(this.root, this.projectRelativeDir(id))).isDirectory();
        } catch {
            return false;
        }
    }

    private problem(projectId: string, code: string, message: string): StoreProblem {
        return { code, projectId, message };
    }

    /** Parses one project directory and translates it to local repository IDs. */
    private load(id: string): LoadResult {
        const parsed = parseProject(new FolderFileSource(this.root, this.projectRelativeDir(id)), id);
        if (!parsed.ok) return { ok: false, problems: parsed.problems };
        return this.translateToLocal(id, parsed.parsed);
    }

    private translateToLocal(id: string, parsed: ParsedProject): LoadResult {
        const aliases = this.aliases();
        const localRepos = this.repositories.list();
        const toLocal = (storeId: string): string => aliases.toLocal(storeId) ?? storeId;

        const problems: StoreProblem[] = [];
        const fail = (message: string): void => {
            problems.push(this.problem(id, ALIAS_COLLISION, message));
        };

        const localIds = parsed.project.Repositories.map(toLocal);
        const seen = new Set<string>();
        for (const localId of localIds) {
            if (seen.has(localId)) fail(`After alias translation the repository "${localId}" appears twice.`);
            seen.add(localId);
        }

        // Re-validate every alias in use whose target is registered (a dangling alias is only reported).
        const registered = new Set(localRepos.map((repo) => repo.Id));
        for (const storeId of parsed.project.Repositories) {
            if (!aliases.hasSource(storeId)) continue;
            const target = toLocal(storeId);
            if (!registered.has(target)) continue;
            const check = aliases.validateSet(storeId, target, localRepos);
            if (!check.ok) fail(`The alias "${storeId}" is invalid: ${check.message}`);
        }

        if (problems.length > 0) return { ok: false, problems };

        const data: ProjectData = { ...parsed.project, Repositories: localIds };
        if (parsed.project.RepositoryRoles !== undefined) {
            const roles: Record<string, string> = {};
            for (const key of Object.keys(parsed.project.RepositoryRoles)) {
                roles[toLocal(key)] = parsed.project.RepositoryRoles[key];
            }
            data.RepositoryRoles = roles;
        }
        const references = parsed.references.map((ref) => ({ ...ref, Id: toLocal(ref.Id) }));
        return { ok: true, loaded: { data, references } };
    }

    /** Project directory names, sorted; non-directories are ignored. */
    private projectDirNames(): { names: string[]; problems: StoreProblem[] } {
        const problems: StoreProblem[] = [];
        let entries: fs.Dirent[];
        try {
            const dir = guardedStorePath(this.root, `${STORE_FOLDER_NAME}/${STORE_PROJECTS_DIR}`);
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return { names: [], problems };
        }
        const names: string[] = [];
        for (const entry of entries) {
            if (entry.isSymbolicLink()) {
                problems.push({
                    code: STORE_PATH_REFUSED,
                    projectId: entry.name,
                    message: `"${entry.name}" is a symbolic link and is ignored.`,
                });
            } else if (entry.isDirectory()) {
                names.push(entry.name);
            }
        }
        return { names: names.sort(), problems };
    }

    list(): ProjectStoreListResult {
        if (!this.isReadable()) return { entries: [], problems: [] };
        const { names, problems } = this.projectDirNames();
        const entries: ProjectIndexEntry[] = [];
        for (const name of names) {
            if (!isValidKebabCase(name)) {
                problems.push(this.problem(name, 'invalid-project', `"${name}" is not a valid project ID (kebab-case).`));
                continue;
            }
            const result = this.load(name);
            if (!result.ok) {
                problems.push(...result.problems);
                continue;
            }
            // The cap counts valid projects only: it trips on the first valid
            // project beyond it, never on a trailing invalid directory.
            if (entries.length >= STORE_MAX_PROJECTS) {
                problems.push({
                    code: 'too-many-projects',
                    projectId: name,
                    message: `The store holds more than ${STORE_MAX_PROJECTS} projects (the cap); "${name}" and the rest are ignored.`,
                });
                break;
            }
            entries.push({ Id: name, Name: result.loaded.data.Name });
        }
        return { entries, problems };
    }

    /**
     * True when a project directory with this ID exists, even if its content is
     * invalid (such a project is excluded from `list`/`read`, but its ID stays taken).
     */
    has(id: string): boolean {
        if (!isValidKebabCase(id) || !this.isReadable()) return false;
        return this.projectDirExists(id);
    }

    /**
     * The validated project exactly as the store holds it: store-side
     * repository IDs (no alias translation), no machine-local state, plus the
     * repository references (URLs). Used to preview a store before connecting
     * it. `undefined` when the project is absent, invalid or the store is
     * not readable.
     */
    readStoreSide(id: string): ParsedProject | undefined {
        if (!isValidKebabCase(id) || !this.isReadable() || !this.projectDirExists(id)) return undefined;
        const parsed = parseProject(new FolderFileSource(this.root, this.projectRelativeDir(id)), id);
        return parsed.ok ? parsed.parsed : undefined;
    }

    read(id: string): ProjectData | undefined {
        if (!isValidKebabCase(id) || !this.isReadable() || !this.projectDirExists(id)) return undefined;
        const result = this.load(id);
        if (!result.ok) return undefined;

        const data = result.loaded.data;
        const state = this.localState.readProject(id);
        if (state.LastActivity !== undefined) data.LastActivity = state.LastActivity;
        for (const workspaceId of Object.keys(state.Notes)) {
            if (hasOwnKey(data.Workspaces, workspaceId)) {
                data.Workspaces[workspaceId].Notes = state.Notes[workspaceId];
            }
        }
        return data;
    }

    // -------------------------------------------------------------------------
    // Writing
    // -------------------------------------------------------------------------

    /** Existing reference records of a project, keyed by store-side ID. */
    private existingReferences(id: string): Map<string, RepositoryReference> {
        const result = parseProject(new FolderFileSource(this.root, this.projectRelativeDir(id)), id);
        const map = new Map<string, RepositoryReference>();
        if (result.ok) for (const ref of result.parsed.references) map.set(ref.Id, ref);
        return map;
    }

    /**
     * Builds the reference records in store-side IDs. A repository this machine
     * cannot describe (aliased, or not registered) keeps its existing record.
     */
    private referencesFor(
        data: ProjectData,
        aliases: RepositoryAliasMap,
        existing: ReadonlyMap<string, RepositoryReference>,
    ): RepositoryReference[] {
        const built = new Map(buildReferences(data.Repositories, this.repositories).map((ref) => [ref.Id, ref]));
        const references: RepositoryReference[] = [];
        for (const localId of data.Repositories) {
            const storeId = aliases.toStore(localId) ?? localId;
            const aliased = storeId !== localId;
            const kept = existing.get(storeId);
            const fresh = built.get(localId);
            if (aliased && kept !== undefined) references.push(kept);
            else if (fresh !== undefined) references.push({ ...fresh, Id: storeId });
            else if (kept !== undefined) references.push(kept);
        }
        return references;
    }

    /** Writes the project files of `data` (already checked for writability) into its directory. */
    private writeProjectFiles(data: ProjectData, existing: ReadonlyMap<string, RepositoryReference>): void {
        const aliases = this.aliases();
        const collisions = aliases.findWriteCollisions(data.Repositories);
        if (collisions.length > 0) {
            const { localRepositoryId, alias } = collisions[0];
            throw new StoreConflictError(
                `Repository "${localRepositoryId}" cannot be added to project "${data.Id}" in store ` +
                `"${this.storeId}": the alias "${alias.storeRepositoryId}" -> "${alias.localRepositoryId}" ` +
                `claims that ID in this store.`,
            );
        }

        const toStore = (localId: string): string => aliases.toStore(localId) ?? localId;
        const storeData: ProjectData = { ...data, Repositories: data.Repositories.map(toStore) };
        if (data.RepositoryRoles !== undefined) {
            const roles: Record<string, string> = {};
            for (const key of Object.keys(data.RepositoryRoles)) roles[toStore(key)] = data.RepositoryRoles[key];
            storeData.RepositoryRoles = roles;
        }

        const files = serialiseProject(storeData, this.referencesFor(data, aliases, existing));
        const base = this.projectRelativeDir(data.Id);

        for (const file of files) {
            const relative = `${base}/${file.path}`;
            const target = this.writePath(relative);
            ensureDirectory(path.dirname(target));
            // A directory may have been swapped for a symlink in between: guard again.
            this.writePath(relative);
            writeFileAtomic(target, file.content);
        }
        const keep = new Set(files.map((file) => file.path));
        this.removeOrphans(base, STORE_CUSTOM_FILES_DIR, keep);
        this.removeOrphans(base, STORE_WORKSPACE_FILES_DIR, keep);
    }

    /** Removes content files under `contentDir` (e.g. `custom-files/`) that are not part of the written set. */
    private removeOrphans(projectRelativeDir: string, contentDir: string, keep: ReadonlySet<string>): void {
        const contentRoot = `${projectRelativeDir}/${contentDir}`;
        let rootPath: string;
        try {
            rootPath = guardedStorePath(this.root, contentRoot);
        } catch {
            return;
        }
        // `rootPath` passed the guard; below it, directories are walked by absolute path.
        // A symlink entry is not a directory for `Dirent`, so it is unlinked, never followed.
        const dirs: string[] = [];
        const walk = (dir: string, relative: string): void => {
            let entries: fs.Dirent[];
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                const child = `${relative}/${entry.name}`;
                const childPath = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    dirs.push(childPath);
                    walk(childPath, child);
                } else if (!keep.has(child)) {
                    fs.rmSync(childPath, { force: true });
                }
            }
        };
        walk(rootPath, contentDir);
        // Deepest first; the project directory itself is never removed.
        for (const dir of dirs.reverse()) pruneEmptyParents(dir, path.dirname(rootPath));
        pruneEmptyParents(rootPath, path.dirname(rootPath));
    }

    write(data: ProjectData): void {
        this.assertValidId(data.Id, 'write project');
        this.assertWritable('write project');
        this.writeProjectFiles(data, this.existingReferences(data.Id));
    }

    readLocalState(id: string): ProjectLocalState {
        return this.localState.readProject(id);
    }

    writeLocalState(id: string, patch: ProjectLocalStatePatch): void {
        this.assertValidId(id, 'write local state');
        // Local state stays writable whatever the store status; an unknown project is a silent no-op.
        if (!this.has(id)) return;
        this.localState.applyProjectPatch(id, patch);
    }

    remove(id: string): void {
        this.assertValidId(id, 'remove project');
        this.assertWritable('remove project');
        if (!this.projectDirExists(id)) {
            throw new NotFoundError(`Cannot remove: project with ID "${id}" does not exist.`);
        }
        fs.rmSync(this.writePath(this.projectRelativeDir(id)), { recursive: true, force: true });
        this.localState.removeProject(id);
    }

    rename(oldId: string, data: ProjectData): void {
        this.assertValidId(oldId, 'rename project');
        this.assertValidId(data.Id, 'rename project');
        this.assertWritable('rename project');
        if (!this.projectDirExists(oldId)) {
            throw new NotFoundError(`Cannot rename: project with ID "${oldId}" does not exist.`);
        }
        if (oldId !== data.Id && this.projectDirExists(data.Id)) {
            throw new Error(`Cannot rename: a project with ID "${data.Id}" already exists.`);
        }
        if (oldId === data.Id) {
            this.writeProjectFiles(data, this.existingReferences(oldId));
            return;
        }

        // New directory first, then the old one goes: no data is lost if a step fails.
        this.writeProjectFiles(data, this.existingReferences(oldId));
        fs.rmSync(this.writePath(this.projectRelativeDir(oldId)), { recursive: true, force: true });
        this.localState.renameProject(oldId, data.Id);
    }

    // -------------------------------------------------------------------------
    // Templates
    // -------------------------------------------------------------------------

    /** Source rooted at `.workspace/`, where `templates/` lives. */
    private templateSource(): StoreFileSource {
        return new FolderFileSource(this.root, STORE_FOLDER_NAME);
    }

    private templateRelativeDir(id: string): string {
        return `${STORE_FOLDER_NAME}/${STORE_TEMPLATES_DIR}/${id}`;
    }

    listTemplates(): TemplateStoreListResult {
        if (!this.isReadable()) return { templates: [], problems: [] };
        try {
            const dir = guardedStorePath(this.root, `${STORE_FOLDER_NAME}/${STORE_TEMPLATES_DIR}`);
            if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('symbolic link');
        } catch (error) {
            // A missing `templates/` is simply "no templates"; a refused path is reported.
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { templates: [], problems: [] };
            return {
                templates: [],
                problems: [{ code: STORE_PATH_REFUSED, message: `The templates folder is refused: ${errorMessage(error)}` }],
            };
        }
        return parseTemplates(this.templateSource());
    }

    readTemplate(id: string): FileTemplate | undefined {
        if (!isValidTemplateId(id) || !this.isReadable()) return undefined;
        const result = parseTemplate(this.templateSource(), id);
        return result.ok ? result.template : undefined;
    }

    writeTemplate(template: FileTemplate): void {
        // Serialising validates everything first, so nothing is written for an invalid template.
        const files = serialiseTemplate(template);
        this.assertWritable('write template');
        const base = this.templateRelativeDir(template.Id);
        for (const file of files) {
            const relative = `${STORE_FOLDER_NAME}/${file.path}`;
            const target = this.writePath(relative);
            ensureDirectory(path.dirname(target));
            // A directory may have been swapped for a symlink in between: guard again.
            this.writePath(relative);
            writeFileAtomic(target, file.content);
        }
        this.removeOrphans(base, 'content', new Set([`content/${template.FileName}`]));
    }

    removeTemplate(id: string): void {
        if (!isValidTemplateId(id)) {
            throw new Error(`Cannot remove template: invalid template ID "${String(id)}".`);
        }
        this.assertWritable('remove template');
        const relative = this.templateRelativeDir(id);
        let exists = false;
        try {
            exists = fs.lstatSync(guardedStorePath(this.root, relative)).isDirectory();
        } catch {
            exists = false;
        }
        if (!exists) {
            throw new NotFoundError(`Cannot remove: template with ID "${id}" does not exist.`);
        }
        fs.rmSync(this.writePath(relative), { recursive: true, force: true });
    }

    /**
     * Writes `.workspace/store.json`. The only marker writer: used on a new,
     * empty root by store creation (before any status exists) and by store
     * editing. Refuses unsafe paths and a store written by a newer schema.
     */
    writeMarker(marker: StoreMarker): void {
        const text = serialiseStoreMarker(marker);
        for (const other of [this.locations.storageFolder, this.locations.projectsFolder]) {
            if (pathsOverlap(this.root, other)) {
                throw new StoreReadOnlyError(
                    `Cannot write the marker: the store folder "${this.root}" overlaps "${other}".`,
                );
            }
        }
        const relative = `${STORE_FOLDER_NAME}/${STORE_MARKER_FILE}`;
        const target = this.writePath(relative);
        try {
            const existing = parseStoreMarker(fs.readFileSync(target, 'utf8'));
            if (!existing.ok && existing.code === 'unsupported-version') {
                throw new StoreReadOnlyError(
                    `Cannot write the marker of store "${this.storeId}": ${existing.message}`,
                );
            }
        } catch (error) {
            if (error instanceof StoreReadOnlyError) throw error;
            // No readable marker yet (new store): fall through and write it.
        }
        ensureDirectory(path.dirname(target));
        this.writePath(relative);
        writeFileAtomic(target, text);
    }
}
