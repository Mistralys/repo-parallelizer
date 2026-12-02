/**
 * The store project file format: the ONLY module that knows how a project is
 * laid out inside a project store.
 *
 * Layout of one project (all paths relative to the project directory):
 *
 * ```
 * project.json                      definition, no file contents
 * custom-files/{custom-file-id}/{FileName}   raw content, byte for byte
 * ```
 *
 * The module is pure: it never touches the filesystem. Reading goes through
 * the abstract {@link StoreFileSource}, so the same parser serves a folder on
 * disk today and a git blob source later. Everything read is untrusted and is
 * re-validated; a project that fails validation yields {@link StoreProblem}s
 * and is excluded by the caller.
 *
 * Repository IDs in a project file (`Repositories`, `RepositoryRoles` keys,
 * custom-file validation) are the store owner's IDs. Translation to local IDs
 * is the backend's job, not this module's.
 *
 * Machine-local data (`LastActivity`, workspace `Notes`, credentials, sync
 * state, local paths) is never serialised, and a `Notes` property found in a
 * hand-written file is ignored.
 */
import { createHash } from 'node:crypto';
import {
    MAX_PROJECT_DESCRIPTION_LENGTH,
    MAX_PROJECT_NAME_LENGTH,
    MAX_REPOSITORY_DESCRIPTION_LENGTH,
    MAX_WORKSPACE_DESCRIPTION_LENGTH,
} from '../../config/config.constants.js';
import { assertMaxLength } from '../../utils/description.js';
import { hasOwnKey } from '../../utils/own-property.js';
import { isValidKebabCase, isValidWorkspaceId } from '../../utils/slug.js';
import { containsGeneratedMarker } from '../../utils/single-paragraph-text.js';
import { validateCustomFileInput, customFileRelativePath, CUSTOM_FILE_MAX_CONTENT_BYTES, type CustomFile } from '../project/custom-file.js';
import { validateDirectiveInput, type AgentDirective } from '../project/directive.js';
import type { ProjectData, ProjectWorkspace } from '../project/project.types.js';
import { validateRepositoryRole } from '../project/repository-role.js';
import { isSafeStoreRepositoryUrl, type RepositoryReference } from './repository-reference.js';
import type { StoreProblem } from './store.types.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Current `project.json` schema version. */
export const STORE_PROJECT_SCHEMA_VERSION = 1;

/** Name of the project definition file inside a project directory. */
export const STORE_PROJECT_FILE = 'project.json';

/** Folder holding one sub-folder per custom file, relative to the project directory. */
export const STORE_CUSTOM_FILES_DIR = 'custom-files';

/**
 * Directory (relative to the project directory) holding the content of
 * workspace-level custom files, as `workspace-files/{WORKSPACE}/{file-id}/{FileName}`.
 * Kept apart from `custom-files/` so a project file Id can never collide with it.
 */
export const STORE_WORKSPACE_FILES_DIR = 'workspace-files';

/** Maximum size of `project.json`, in bytes. */
export const STORE_PROJECT_FILE_MAX_BYTES = 1024 * 1024;

/** Maximum number of custom files in one project. */
export const STORE_MAX_CUSTOM_FILES = 500;

/** Maximum combined size of all custom file contents of one project, in bytes. */
export const STORE_MAX_TOTAL_CONTENT_BYTES = 16 * 1024 * 1024;

/** Maximum number of repository references in one project. */
export const STORE_MAX_REPOSITORIES = 200;

/** Maximum number of workspaces in one project. */
export const STORE_MAX_WORKSPACES = 200;

/** Maximum number of projects read from one store (bounds `list()` and the store fingerprint). */
export const STORE_MAX_PROJECTS = 1000;

/** Maximum number of problems reported for one project (bounds the output of a hostile file). */
const MAX_PROBLEMS = 50;

/** Shape of a custom file ID used as a folder name. Existing IDs are UUIDs. */
const CUSTOM_FILE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Read access to the files of ONE project directory. Paths are relative to
 * the project directory and use `/` separators.
 */
export interface StoreFileSource {
    /**
     * Returns the UTF-8 text of a file. MUST throw when the file does not exist
     * or is larger than `maxBytes` (so a hostile file is never read in full).
     */
    readText(relativePath: string, maxBytes: number): string;

    /** Names (not paths) of the entries of a directory; `[]` when it does not exist. */
    list(relativePath: string): string[];

    /** True only for a regular file; false for missing entries, directories and symlinks. */
    isRegularFile(relativePath: string): boolean;
}

/** One file of a serialised project. */
export interface StoreFileEntry {
    /** Path relative to the project directory. */
    path: string;
    content: string;
}

/**
 * The files of a serialised project, in write order: content files first,
 * `project.json` last (an interrupted write never leaves a definition that
 * references missing content).
 */
export type StoreFileSet = StoreFileEntry[];

/** A successfully parsed and validated project. */
export interface ParsedProject {
    /** Project data in store-side repository IDs; no `LastActivity`, no workspace `Notes`. */
    project: ProjectData;

    /** Repository references in `project.Repositories` order. */
    references: RepositoryReference[];
}

/** Result of {@link parseProject}. */
export type ParseProjectResult =
    | { ok: true; parsed: ParsedProject }
    | { ok: false; problems: StoreProblem[] };

// ---------------------------------------------------------------------------
// Serialise
// ---------------------------------------------------------------------------

/** Path of a custom file's content, relative to the project directory. */
export function customFileContentPath(file: Pick<CustomFile, 'Id' | 'FileName'>): string {
    return `${STORE_CUSTOM_FILES_DIR}/${file.Id}/${file.FileName}`;
}

/** Content directory of one workspace's custom files, relative to the project directory. */
export function workspaceFilesDir(workspaceId: string): string {
    return `${STORE_WORKSPACE_FILES_DIR}/${workspaceId}`;
}

/** Path of a workspace-level custom file's content, relative to the project directory. */
export function workspaceFileContentPath(workspaceId: string, file: Pick<CustomFile, 'Id' | 'FileName'>): string {
    return `${workspaceFilesDir(workspaceId)}/${file.Id}/${file.FileName}`;
}

/** The persisted metadata record of a custom file (its content lives in a separate file). */
function customFileRecord(file: CustomFile): Record<string, unknown> {
    return {
        Id: file.Id,
        Directory: file.Directory,
        FileName: file.FileName,
        Label: file.Label,
        Description: file.Description,
        ListInAgents: file.ListInAgents,
        DateModified: file.DateModified,
    };
}

/**
 * Serialises a project into its store file set.
 *
 * Fields are picked explicitly, so machine-local or secret data that happens
 * to be on `data` can never leak into the output.
 *
 * @param data     The project, in store-side repository IDs.
 * @param repoRefs Reference records covering every ID in `data.Repositories`.
 * @throws {Error} When a repository ID of the project has no reference.
 */
export function serialiseProject(data: ProjectData, repoRefs: ReadonlyArray<RepositoryReference>): StoreFileSet {
    assertMaxLength(data.Name, MAX_PROJECT_NAME_LENGTH, `Project "${data.Id}" name`);
    assertMaxLength(data.Description, MAX_PROJECT_DESCRIPTION_LENGTH, `Project "${data.Id}" description`);
    for (const [id, ws] of Object.entries(data.Workspaces)) {
        assertMaxLength(ws.Description, MAX_WORKSPACE_DESCRIPTION_LENGTH, `Workspace "${id}" description`);
    }

    const refById = new Map(repoRefs.map((ref) => [ref.Id, ref]));
    const references = data.Repositories.map((id) => {
        const ref = refById.get(id);
        if (!ref) {
            throw new Error(`Cannot serialise project "${data.Id}": no repository reference for "${id}".`);
        }
        const out: Record<string, unknown> = { Id: ref.Id, Name: ref.Name };
        if (ref.Description !== undefined) out['Description'] = ref.Description;
        if (ref.Url !== '') out['Url'] = ref.Url;
        return out;
    });

    const files: StoreFileSet = [];
    const workspaces: Record<string, unknown> = {};
    for (const [id, ws] of Object.entries(data.Workspaces)) {
        const record: Record<string, unknown> = {
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
        };
        if (ws.Directives !== undefined) record['Directives'] = ws.Directives.map(directiveRecord);
        if (ws.CustomFiles !== undefined) {
            record['CustomFiles'] = ws.CustomFiles.map((file) => {
                files.push({ path: workspaceFileContentPath(id, file), content: file.Content });
                return customFileRecord(file);
            });
        }
        workspaces[id] = record;
    }

    const customFiles = data.CustomFiles?.map((file) => {
        files.push({ path: customFileContentPath(file), content: file.Content });
        return customFileRecord(file);
    });

    const json: Record<string, unknown> = {
        SchemaVersion: STORE_PROJECT_SCHEMA_VERSION,
        Id: data.Id,
        Name: data.Name,
        Description: data.Description,
        DateCreated: data.DateCreated,
        DateModified: data.DateModified,
        Repositories: references,
        Workspaces: workspaces,
    };
    if (customFiles !== undefined) json['CustomFiles'] = customFiles;
    if (data.Directives !== undefined) json['Directives'] = data.Directives.map(directiveRecord);
    const roles = nonEmptyRoles(data.RepositoryRoles);
    if (roles !== undefined) json['RepositoryRoles'] = roles;

    files.push({ path: STORE_PROJECT_FILE, content: `${JSON.stringify(json, null, 2)}\n` });
    return files;
}

function directiveRecord(d: AgentDirective): Record<string, string> {
    return { Id: d.Id, Text: d.Text, DateModified: d.DateModified };
}

function nonEmptyRoles(roles: Record<string, string> | undefined): Record<string, string> | undefined {
    if (!roles) return undefined;
    const out: Record<string, string> = {};
    for (const key of Object.keys(roles)) {
        if (typeof roles[key] === 'string' && roles[key].trim() !== '') out[key] = roles[key];
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

type RawRecord = Record<string, unknown>;

function isRecord(value: unknown): value is RawRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Collects problems for one project; stops growing at {@link MAX_PROBLEMS}. */
class ProblemCollector {
    readonly problems: StoreProblem[] = [];

    constructor(private readonly projectId: string) {}

    add(message: string, code = 'invalid-project'): void {
        if (this.problems.length >= MAX_PROBLEMS) return;
        this.problems.push({ code, projectId: this.projectId, message });
    }

    get any(): boolean {
        return this.problems.length > 0;
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Reads an own string field; adds a problem and returns undefined when it is not one. */
function readString(
    raw: RawRecord,
    key: string,
    where: string,
    problems: ProblemCollector,
    options: { required: boolean; nonEmpty?: boolean } = { required: true },
): string | undefined {
    if (!hasOwnKey(raw, key) || raw[key] === undefined) {
        if (options.required) problems.add(`${where}: "${key}" is required.`);
        return undefined;
    }
    const value = raw[key];
    if (typeof value !== 'string') {
        problems.add(`${where}: "${key}" must be a string.`);
        return undefined;
    }
    if (options.nonEmpty === true && value.trim() === '') {
        problems.add(`${where}: "${key}" must not be empty.`);
        return undefined;
    }
    return value;
}

/** Adds a problem when free text rendered into generated files contains marker text. */
function checkNoMarker(value: string | undefined, what: string, problems: ProblemCollector): void {
    if (value !== undefined && containsGeneratedMarker(value)) {
        problems.add(`${what} must not contain generated-region marker text.`);
    }
}

function parseReferences(raw: unknown, problems: ProblemCollector): RepositoryReference[] {
    const references: RepositoryReference[] = [];
    if (!Array.isArray(raw)) {
        problems.add('"Repositories" must be an array.');
        return references;
    }
    if (raw.length > STORE_MAX_REPOSITORIES) {
        problems.add(`"Repositories" has more than ${STORE_MAX_REPOSITORIES} entries.`);
        return references;
    }
    const seen = new Set<string>();
    raw.forEach((entry, index) => {
        const where = `Repositories[${index}]`;
        if (!isRecord(entry)) {
            problems.add(`${where} must be an object.`);
            return;
        }
        const id = readString(entry, 'Id', where, problems, { required: true, nonEmpty: true });
        const name = readString(entry, 'Name', where, problems, { required: true, nonEmpty: true });
        const description = readString(entry, 'Description', where, problems, { required: false });
        const url = readString(entry, 'Url', where, problems, { required: false });

        if (id !== undefined) {
            if (!isValidKebabCase(id)) problems.add(`${where}: "Id" must be kebab-case.`);
            else if (seen.has(id)) problems.add(`${where}: duplicate repository "${id}".`);
            seen.add(id);
        }
        checkNoMarker(name, `${where}: "Name"`, problems);
        if (description !== undefined) {
            if (description.length > MAX_REPOSITORY_DESCRIPTION_LENGTH) {
                problems.add(`${where}: "Description" is longer than ${MAX_REPOSITORY_DESCRIPTION_LENGTH} characters.`);
            }
            checkNoMarker(description, `${where}: "Description"`, problems);
        }
        // An absent or empty URL is allowed (the reference can only be aliased); any other must be safe.
        if (url !== undefined && url !== '' && !isSafeStoreRepositoryUrl(url)) {
            problems.add(`${where}: "Url" is not an allowed repository URL (https, ssh or scp-style only, no credentials).`);
        }
        if (id !== undefined && name !== undefined) {
            const reference: RepositoryReference = { Id: id, Name: name, Url: url ?? '' };
            if (description !== undefined) reference.Description = description;
            references.push(reference);
        }
    });
    return references;
}

/**
 * Parses one scope's directive list. Directives are validated in file order
 * through `validateDirectiveInput`, with the directives accepted so far in the
 * same scope as `others`, so duplicate and count checks match a manager write.
 */
function parseDirectives(raw: unknown, scope: string, problems: ProblemCollector): AgentDirective[] {
    const accepted: AgentDirective[] = [];
    if (!Array.isArray(raw)) {
        problems.add(`${scope}: "Directives" must be an array.`);
        return accepted;
    }
    const ids = new Set<string>();
    raw.forEach((entry, index) => {
        const where = `${scope} directive ${index + 1}`;
        if (!isRecord(entry)) {
            problems.add(`${where} must be an object.`);
            return;
        }
        const id = readString(entry, 'Id', where, problems, { required: true, nonEmpty: true });
        const modified = readString(entry, 'DateModified', where, problems, { required: true });
        const text = readString(entry, 'Text', where, problems, { required: true });
        if (id !== undefined) {
            if (ids.has(id)) {
                problems.add(`${where}: duplicate directive Id in this scope.`);
                return;
            }
            ids.add(id);
        }
        if (id === undefined || modified === undefined || text === undefined) return;
        try {
            const validated = validateDirectiveInput({ Text: text }, accepted);
            accepted.push({ Id: id, Text: validated.Text, DateModified: modified });
        } catch (error) {
            problems.add(`${where}: ${errorMessage(error)}`);
        }
    });
    return accepted;
}

function parseWorkspaces(
    raw: unknown,
    repositoryIds: readonly string[],
    source: StoreFileSource,
    budget: ContentBudget,
    problems: ProblemCollector,
): Record<string, ProjectWorkspace> {
    const workspaces: Record<string, ProjectWorkspace> = {};
    if (!isRecord(raw)) {
        problems.add('"Workspaces" must be an object.');
        return workspaces;
    }
    const ids = Object.keys(raw);
    if (ids.length > STORE_MAX_WORKSPACES) {
        problems.add(`"Workspaces" has more than ${STORE_MAX_WORKSPACES} entries.`);
        return workspaces;
    }
    if (!ids.includes('STABLE')) {
        problems.add('The "STABLE" workspace is missing.');
    }
    for (const id of ids) {
        // Also rejects inherited-looking keys such as "__proto__" and "constructor".
        if (!isValidWorkspaceId(id)) {
            problems.add(`Invalid workspace ID ${JSON.stringify(id)}.`);
            continue;
        }
        const entry = raw[id];
        const where = `Workspace "${id}"`;
        if (!isRecord(entry)) {
            problems.add(`${where} must be an object.`);
            continue;
        }
        const description = readString(entry, 'Description', where, problems, { required: false });
        const created = readString(entry, 'DateCreated', where, problems, { required: true });
        const modified = readString(entry, 'DateModified', where, problems, { required: true });
        if (description !== undefined && description.length > MAX_WORKSPACE_DESCRIPTION_LENGTH) {
            problems.add(`${where}: "Description" is longer than ${MAX_WORKSPACE_DESCRIPTION_LENGTH} characters.`);
        }
        checkNoMarker(description, `${where}: "Description"`, problems);
        if (created === undefined || modified === undefined) continue;

        // A `Notes` property is machine-local and deliberately never read.
        const workspace: ProjectWorkspace = {
            Description: description ?? '',
            DateCreated: created,
            DateModified: modified,
        };
        if (hasOwnKey(entry, 'Directives') && entry['Directives'] !== undefined) {
            workspace.Directives = parseDirectives(entry['Directives'], where, problems);
        }
        if (hasOwnKey(entry, 'CustomFiles') && entry['CustomFiles'] !== undefined) {
            workspace.CustomFiles = parseCustomFiles(entry['CustomFiles'], repositoryIds, source, problems, {
                baseDir: workspaceFilesDir(id),
                scope: `${where}: custom files`,
                budget,
            });
        }
        workspaces[id] = workspace;
    }
    return workspaces;
}

/** Counts shared across the custom files of one project while parsing. */
interface ContentBudget {
    totalBytes: number;
}

/** Where one list of custom files lives, and how its problems are labelled. */
interface CustomFilesParseOptions {
    /** Content directory relative to the project directory (default: project `custom-files`). */
    baseDir?: string;

    /** Problem prefix naming the owner, e.g. `Workspace "DEV": custom files`. */
    scope?: string;

    /** Byte budget shared with the other lists of the same project. */
    budget?: ContentBudget;
}

function parseCustomFiles(
    raw: unknown,
    repositoryIds: readonly string[],
    source: StoreFileSource,
    problems: ProblemCollector,
    options: CustomFilesParseOptions = {},
): CustomFile[] {
    const baseDir = options.baseDir ?? STORE_CUSTOM_FILES_DIR;
    const prefix = options.scope === undefined ? '' : `${options.scope}: `;
    const accepted: CustomFile[] = [];
    if (!Array.isArray(raw)) {
        problems.add(`${prefix}"CustomFiles" must be an array.`);
        return accepted;
    }
    if (raw.length > STORE_MAX_CUSTOM_FILES) {
        problems.add(`${prefix}"CustomFiles" has more than ${STORE_MAX_CUSTOM_FILES} entries.`);
        return accepted;
    }
    const budget: ContentBudget = options.budget ?? { totalBytes: 0 };
    const ids = new Set<string>();

    raw.forEach((entry, index) => {
        const where = `${prefix}Custom file ${index + 1}`;
        if (!isRecord(entry)) {
            problems.add(`${where} must be an object.`);
            return;
        }
        const id = readString(entry, 'Id', where, problems, { required: true, nonEmpty: true });
        const directory = readString(entry, 'Directory', where, problems, { required: true });
        const fileName = readString(entry, 'FileName', where, problems, { required: true, nonEmpty: true });
        const label = readString(entry, 'Label', where, problems, { required: true });
        const description = readString(entry, 'Description', where, problems, { required: false });
        const modified = readString(entry, 'DateModified', where, problems, { required: true });
        let listInAgents = false;
        if (hasOwnKey(entry, 'ListInAgents') && entry['ListInAgents'] !== undefined) {
            if (typeof entry['ListInAgents'] !== 'boolean') {
                problems.add(`${where}: "ListInAgents" must be a boolean.`);
                return;
            }
            listInAgents = entry['ListInAgents'];
        }
        if (
            id === undefined || directory === undefined || fileName === undefined ||
            label === undefined || modified === undefined
        ) {
            return;
        }
        if (!CUSTOM_FILE_ID_RE.test(id)) {
            problems.add(`${where}: "Id" must be 1-64 letters, digits, "_" or "-".`);
            return;
        }
        if (ids.has(id)) {
            problems.add(`${where}: duplicate custom file Id "${id}".`);
            return;
        }
        ids.add(id);
        checkNoMarker(label, `${where}: "Label"`, problems);
        checkNoMarker(description, `${where}: "Description"`, problems);

        const contentPath = `${baseDir}/${id}/${fileName}`;
        // Content must be a regular, non-symlinked file whose exact-case name is listed.
        if (!source.isRegularFile(contentPath)) {
            problems.add(`${where}: content file "${contentPath}" is missing or is not a regular file.`);
            return;
        }
        if (!source.list(`${baseDir}/${id}`).includes(fileName)) {
            problems.add(`${where}: content file "${contentPath}" is missing.`);
            return;
        }
        let content: string;
        try {
            content = source.readText(contentPath, CUSTOM_FILE_MAX_CONTENT_BYTES);
        } catch (error) {
            problems.add(`${where}: content file cannot be read: ${errorMessage(error)}`);
            return;
        }
        const bytes = Buffer.byteLength(content, 'utf8');
        budget.totalBytes += bytes;
        if (budget.totalBytes > STORE_MAX_TOTAL_CONTENT_BYTES) {
            problems.add('The combined size of the custom files is too large.');
            return;
        }

        try {
            const validated = validateCustomFileInput(
                {
                    Directory: directory,
                    FileName: fileName,
                    Label: label,
                    Description: description ?? '',
                    Content: content,
                    ListInAgents: listInAgents,
                },
                repositoryIds,
                accepted,
            );
            // The content lives at the path built from the raw name; a name that
            // normalisation would change cannot be located again.
            if (validated.FileName !== fileName) {
                problems.add(`${where}: "FileName" must not have leading or trailing whitespace.`);
                return;
            }
            accepted.push({
                Id: id,
                Directory: validated.Directory,
                FileName: validated.FileName,
                Label: validated.Label,
                Description: validated.Description,
                Content: validated.Content,
                ListInAgents: validated.ListInAgents,
                DateModified: modified,
            });
        } catch (error) {
            problems.add(`${where}: ${errorMessage(error)}`);
        }
    });
    return accepted;
}

function parseRoles(
    raw: unknown,
    repositoryIds: readonly string[],
    problems: ProblemCollector,
): Record<string, string> | undefined {
    if (!isRecord(raw)) {
        problems.add('"RepositoryRoles" must be an object.');
        return undefined;
    }
    const roles: Record<string, string> = {};
    for (const key of Object.keys(raw)) {
        if (!repositoryIds.includes(key)) {
            problems.add(`RepositoryRoles: ${JSON.stringify(key)} is not a repository of this project.`);
            continue;
        }
        const value = raw[key];
        if (typeof value !== 'string') {
            problems.add(`RepositoryRoles: the role of "${key}" must be a string.`);
            continue;
        }
        try {
            const role = validateRepositoryRole(value);
            // An empty role means "clear" in the manager: ignore it, no problem.
            if (role !== '') roles[key] = role;
        } catch (error) {
            problems.add(`RepositoryRoles: "${key}": ${errorMessage(error)}`);
        }
    }
    return Object.keys(roles).length > 0 ? roles : undefined;
}

/**
 * Parses and validates one project from a file source.
 *
 * @param source    Files of the project directory.
 * @param projectId The project directory's name; must equal the file's `Id`.
 * @returns The parsed project, or every problem found (the project is then invalid).
 */
export function parseProject(source: StoreFileSource, projectId: string): ParseProjectResult {
    const problems = new ProblemCollector(projectId);
    const fail = (): ParseProjectResult => ({ ok: false, problems: problems.problems });

    if (typeof projectId !== 'string' || !isValidKebabCase(projectId)) {
        problems.add('The project folder name is not a valid project ID (kebab-case).');
        return fail();
    }
    if (!source.isRegularFile(STORE_PROJECT_FILE)) {
        problems.add(`"${STORE_PROJECT_FILE}" is missing or is not a regular file.`);
        return fail();
    }

    let text: string;
    try {
        text = source.readText(STORE_PROJECT_FILE, STORE_PROJECT_FILE_MAX_BYTES);
    } catch (error) {
        problems.add(`"${STORE_PROJECT_FILE}" cannot be read: ${errorMessage(error)}`);
        return fail();
    }
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        problems.add(`"${STORE_PROJECT_FILE}" is not valid JSON.`);
        return fail();
    }
    if (!isRecord(raw)) {
        problems.add(`"${STORE_PROJECT_FILE}" must contain a JSON object.`);
        return fail();
    }

    const version = raw['SchemaVersion'];
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
        problems.add('"SchemaVersion" must be a positive integer.');
        return fail();
    }
    if (version > STORE_PROJECT_SCHEMA_VERSION) {
        problems.add(
            `Project schema version ${version} is newer than the supported version ${STORE_PROJECT_SCHEMA_VERSION}.`,
            'unsupported-project-version',
        );
        return fail();
    }

    const id = readString(raw, 'Id', 'Project', problems, { required: true, nonEmpty: true });
    if (id !== undefined && id !== projectId) {
        problems.add(`The project Id "${id}" does not match its folder name "${projectId}".`);
    }
    const name = readString(raw, 'Name', 'Project', problems, { required: true, nonEmpty: true });
    const description = readString(raw, 'Description', 'Project', problems, { required: false });
    const created = readString(raw, 'DateCreated', 'Project', problems, { required: true });
    const modified = readString(raw, 'DateModified', 'Project', problems, { required: true });
    if (name !== undefined && name.length > MAX_PROJECT_NAME_LENGTH) {
        problems.add(`Project: "Name" is longer than ${MAX_PROJECT_NAME_LENGTH} characters.`);
    }
    if (description !== undefined && description.length > MAX_PROJECT_DESCRIPTION_LENGTH) {
        problems.add(`Project: "Description" is longer than ${MAX_PROJECT_DESCRIPTION_LENGTH} characters.`);
    }
    checkNoMarker(name, 'Project "Name"', problems);
    checkNoMarker(description, 'Project "Description"', problems);

    const references = parseReferences(raw['Repositories'], problems);
    const repositoryIds = references.map((ref) => ref.Id);
    const budget: ContentBudget = { totalBytes: 0 };
    const workspaces = parseWorkspaces(raw['Workspaces'], repositoryIds, source, budget, problems);

    const project: Partial<ProjectData> = {
        Id: projectId,
        Name: name,
        Description: description ?? '',
        DateCreated: created,
        DateModified: modified,
        Repositories: repositoryIds,
        Workspaces: workspaces,
    };
    if (hasOwnKey(raw, 'CustomFiles') && raw['CustomFiles'] !== undefined) {
        project.CustomFiles = parseCustomFiles(raw['CustomFiles'], repositoryIds, source, problems, { budget });
        // A workspace file may not share a path with a project file (the writer would have to pick one).
        const projectPaths = new Set(project.CustomFiles.map((f) => customFileRelativePath(f).toLowerCase()));
        for (const [wsId, ws] of Object.entries(workspaces)) {
            for (const file of ws.CustomFiles ?? []) {
                const filePath = customFileRelativePath(file);
                if (projectPaths.has(filePath.toLowerCase())) {
                    problems.add(`Workspace "${wsId}": custom file "${filePath}" has the same path as a project custom file.`);
                }
            }
        }
    }
    if (hasOwnKey(raw, 'Directives') && raw['Directives'] !== undefined) {
        project.Directives = parseDirectives(raw['Directives'], 'Project', problems);
    }
    if (hasOwnKey(raw, 'RepositoryRoles') && raw['RepositoryRoles'] !== undefined) {
        const roles = parseRoles(raw['RepositoryRoles'], repositoryIds, problems);
        if (roles !== undefined) project.RepositoryRoles = roles;
    }

    if (problems.any) return fail();
    project.SchemaVersion = STORE_PROJECT_SCHEMA_VERSION;
    return { ok: true, parsed: { project: project as ProjectData, references } };
}

// ---------------------------------------------------------------------------
// Fingerprint
// ---------------------------------------------------------------------------

/** Canonical JSON: object keys sorted recursively, so key order never matters. */
function canonicalJson(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    if (isRecord(value)) {
        const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
        return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

function fingerprintFile(file: CustomFile): Record<string, unknown> {
    return {
        directory: file.Directory,
        fileName: file.FileName,
        label: file.Label,
        description: file.Description,
        listInAgents: file.ListInAgents,
        contentSha256: sha256(file.Content),
    };
}

/**
 * Computes the content fingerprint of a project: a SHA-256 over the
 * instruction-bearing content only (names and descriptions, repository
 * references with URLs, directives of both scopes, repository roles, custom
 * files with a hash of their content). Timestamps, IDs of directives and
 * custom files, `LastActivity` and workspace `Notes` are excluded, so local
 * activity and note edits never change it. The fingerprint is computed in
 * store-side repository IDs, so it is the same on every machine.
 */
export function computeProjectFingerprint(parsed: ParsedProject): string {
    const { project, references } = parsed;

    const workspaces: Record<string, unknown> = {};
    for (const id of Object.keys(project.Workspaces)) {
        const ws = project.Workspaces[id];
        workspaces[id] = {
            description: ws.Description,
            directives: (ws.Directives ?? []).map((d) => d.Text),
            ...(ws.CustomFiles !== undefined && ws.CustomFiles.length > 0
                ? { customFiles: ws.CustomFiles.map(fingerprintFile) }
                : {}),
        };
    }

    const roles: Record<string, string> = {};
    for (const [key, value] of Object.entries(project.RepositoryRoles ?? {})) {
        if (typeof value === 'string' && value.trim() !== '') roles[key] = value;
    }

    const payload = {
        version: 1,
        name: project.Name,
        description: project.Description,
        repositories: references.map((ref) => ({
            id: ref.Id,
            name: ref.Name,
            description: ref.Description ?? null,
            url: ref.Url,
        })),
        workspaces,
        directives: (project.Directives ?? []).map((d) => d.Text),
        roles,
        customFiles: (project.CustomFiles ?? []).map(fingerprintFile),
    };
    return sha256(canonicalJson(payload));
}
