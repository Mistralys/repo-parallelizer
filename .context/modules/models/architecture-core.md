# Models - Architecture
_SOURCE: Data types and manager classes for all three model domains, plus shared scope-neutral file-definition rules_
# Data types and manager classes for all three model domains, plus shared scope-neutral file-definition rules
```
// Structure of documents
└── src/
    └── models/
        └── file-definition.ts
        └── project/
            ├── custom-file.ts
            ├── directive.ts
            ├── project.manager.ts
            ├── project.types.ts
            ├── repository-role.ts
        └── repository/
            ├── repository-file.manager.ts
            ├── repository-file.ts
            ├── repository.manager.ts
            ├── repository.types.ts
        └── store/
            ├── default-project-store.ts
            ├── folder-project-store.ts
            ├── project-store-backend.ts
            ├── repository-alias.ts
            ├── repository-reference.ts
            ├── store-local-state.ts
            ├── store-marker-reader.ts
            ├── store-marker.ts
            ├── store-path.ts
            ├── store-project-file.ts
            ├── store-registry.ts
            ├── store-trust.ts
            ├── store.types.ts
        └── workspace/
            └── workspace.manager.ts
            └── workspace.types.ts

```
###  Path: `/src/models/file-definition.ts`

```ts
/**
 * Shared, scope-neutral file-definition rules: path-segment safety, directory
 * normalisation, relative-path joining, label/description/content validation,
 * the executable-type heuristic, and the on-disk line-ending policy.
 *
 * These rules have no notion of "project" or "repository" — they describe
 * what makes a user-supplied file name, directory, label, description, and
 * content safe and well-formed, independent of where the file is stored.
 * Two consumers build their own scope-specific validation on top:
 * - `src/models/project/custom-file.ts` — project-level custom files.
 * - `src/models/repository/custom-file.ts` — repository-level custom files
 *   (Milestone 2).
 */

/** Maximum UTF-8 size of a file's content, in bytes. */
export const FILE_DEFINITION_MAX_CONTENT_BYTES = 256 * 1024;

/** Maximum length of a label. */
export const FILE_DEFINITION_MAX_LABEL_LENGTH = 120;

/** Maximum length of a description. */
export const FILE_DEFINITION_MAX_DESCRIPTION_LENGTH = 1000;

/** Characters that are invalid in a path segment on at least one supported OS. */
// eslint-disable-next-line no-control-regex
const INVALID_SEGMENT_CHARS = /[<>:"|?*\u0000-\u001f]/;

/** Windows reserved device names (case-insensitive, with or without extension). */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Returns an error message when `segment` is not a safe single path
 * component on every supported OS, or `undefined` when it is fine.
 *
 * @param segment The path segment to check (a directory component or a file name).
 * @param what    Human-readable label used at the start of the error message
 *                (e.g. `"File name"` or `"Directory"`).
 */
export function checkPathSegment(segment: string, what: string): string | undefined {
    if (segment === '') return `${what} must not contain empty path segments.`;
    if (segment === '.' || segment === '..') return `${what} must not contain "." or ".." segments.`;
    if (INVALID_SEGMENT_CHARS.test(segment)) {
        return `${what} contains characters that are not allowed (< > : " | ? * or control characters).`;
    }
    if (/[. ]$/.test(segment)) return `${what} segments must not end with a dot or a space.`;
    if (WINDOWS_RESERVED.test(segment)) return `${what} uses a reserved system name ("${segment}").`;
    return undefined;
}

/**
 * Normalises a user-typed directory: trims, converts `\` to `/`, strips
 * leading `./` and surrounding slashes. Does not validate.
 */
export function normaliseDirectory(raw: string): string {
    let dir = raw.trim().replace(/\\/g, '/');
    while (dir.startsWith('./')) dir = dir.slice(2);
    if (dir === '.') dir = '';
    return dir.replace(/\/+$/, '');
}

/** Joins a normalised `directory` (may be `''` for the root) and `fileName` into a relative path. */
export function joinRelativePath(directory: string, fileName: string): string {
    return directory === '' ? fileName : `${directory}/${fileName}`;
}

/**
 * Validates a label: required, trimmed, and bounded by `maxLength`.
 *
 * @throws {Error} When the trimmed label is empty or exceeds `maxLength`.
 * @returns The trimmed label.
 */
export function validateLabel(rawLabel: string, maxLength: number): string {
    const label = rawLabel.trim();
    if (label === '') throw new Error('Label is required.');
    if (label.length > maxLength) {
        throw new Error(`Label must be at most ${maxLength} characters.`);
    }
    return label;
}

/**
 * Validates a description: trimmed and bounded by `maxLength`. An empty
 * description is allowed.
 *
 * @throws {Error} When the trimmed description exceeds `maxLength`.
 * @returns The trimmed description.
 */
export function validateDescription(rawDescription: string, maxLength: number): string {
    const description = rawDescription.trim();
    if (description.length > maxLength) {
        throw new Error(`Description must be at most ${maxLength} characters.`);
    }
    return description;
}

/**
 * Validates file content: bounded UTF-8 byte size, and no embedded NUL byte
 * (binary data is not supported).
 *
 * @throws {Error} When `content` exceeds `maxBytes` or contains a NUL byte.
 */
export function validateFileContent(content: string, maxBytes: number): void {
    if (Buffer.byteLength(content, 'utf8') > maxBytes) {
        throw new Error(`Content exceeds the maximum size of ${maxBytes / 1024} KB.`);
    }
    if (content.includes('\u0000')) {
        throw new Error('Content must be plain text (binary data is not supported).');
    }
}

/** Extensions of POSIX shell scripts that need the executable bit. */
const EXECUTABLE_EXTENSIONS = ['.sh', '.bash', '.zsh', '.ksh', '.command'];

/**
 * Decides whether a file should be marked executable (POSIX `chmod 755`).
 *
 * True for shell-script extensions, or for any file whose content starts with
 * a `#!` shebang. Windows scripts (`.bat`, `.cmd`, `.ps1`) are run by
 * extension and need no permission bit, so they are not "executable" here.
 */
export function isExecutableFile(fileName: string, content: string): boolean {
    const lower = fileName.toLowerCase();
    if (EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
    return content.startsWith('#!');
}

/**
 * Applies the on-disk line-ending policy for a file: Windows batch files
 * (`.bat`, `.cmd`) are written with CRLF; POSIX scripts are written with LF
 * (a CRLF shebang breaks execution); all other files are kept as typed.
 */
export function applyLineEndingPolicy(fileName: string, content: string): string {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.bat') || lower.endsWith('.cmd')) {
        return content.replace(/\r\n|\r|\n/g, '\r\n');
    }
    if (isExecutableFile(fileName, content)) {
        return content.replace(/\r\n|\r/g, '\n');
    }
    return content;
}

```
###  Path: `/src/models/project/custom-file.ts`

```ts
/**
 * Custom Files — project-level files that are copied into every workspace
 * of the project and kept in sync with their definition.
 *
 * This module is pure (no filesystem access): it holds the type, the input
 * validation/normalisation rules, and the executable-type heuristic shared by
 * `ProjectManager` (validation on save) and the artefact writer
 * (`src/orchestration/custom-files.ts`).
 *
 * The generic, scope-neutral file rules (path-segment safety, directory
 * normalisation, label/description/content validation, the executable-type
 * heuristic, and the line-ending policy) live in `../file-definition.ts` and
 * are re-exported here under their established public names.
 */

import {
    checkPathSegment,
    joinRelativePath,
    normaliseDirectory,
    validateDescription,
    validateFileContent,
    validateLabel,
    isExecutableFile,
    applyLineEndingPolicy,
    FILE_DEFINITION_MAX_CONTENT_BYTES,
    FILE_DEFINITION_MAX_LABEL_LENGTH,
    FILE_DEFINITION_MAX_DESCRIPTION_LENGTH,
} from '../file-definition.js';

export {
    normaliseDirectory,
    isExecutableFile,
    applyLineEndingPolicy,
};

/** Maximum UTF-8 size of a custom file's content, in bytes. */
export const CUSTOM_FILE_MAX_CONTENT_BYTES = FILE_DEFINITION_MAX_CONTENT_BYTES;

/** Maximum length of a label. */
export const CUSTOM_FILE_MAX_LABEL_LENGTH = FILE_DEFINITION_MAX_LABEL_LENGTH;

/** Maximum length of a description. */
export const CUSTOM_FILE_MAX_DESCRIPTION_LENGTH = FILE_DEFINITION_MAX_DESCRIPTION_LENGTH;

/**
 * File names (compared case-insensitively) that the workspace index
 * generator owns at the workspace root. A custom file may not target them.
 */
export const RESERVED_ROOT_FILE_NAMES: readonly string[] = ['README.md', 'AGENTS.md', 'CLAUDE.md'];

/** A single custom file definition, stored in `ProjectData.CustomFiles`. */
export interface CustomFile {
    /** Stable unique identifier (UUID). Survives edits of path/name. */
    Id: string;

    /**
     * Directory relative to the workspace root, using `/` separators and no
     * leading/trailing slash. Empty string means the workspace root itself.
     */
    Directory: string;

    /** File name including extension. Never contains a path separator. */
    FileName: string;

    /** Short human-readable label. */
    Label: string;

    /** Description of what the file is for. May be empty. */
    Description: string;

    /** UTF-8 text content written verbatim (apart from line-ending policy). */
    Content: string;

    /** Whether the file is listed in the generated workspace `AGENTS.md`. Default `false`. */
    ListInAgents: boolean;

    /** ISO 8601 timestamp of the last change. */
    DateModified: string;
}

/** Mutable user-supplied fields of a custom file. */
export interface CustomFileInput {
    Directory: string;
    FileName: string;
    Label: string;
    Description: string;
    Content: string;
    ListInAgents: boolean;
}

/** Builds the workspace-relative path (`dir/name`) of a custom file. */
export function customFileRelativePath(file: Pick<CustomFile, 'Directory' | 'FileName'>): string {
    return joinRelativePath(file.Directory, file.FileName);
}

/**
 * Validates and normalises user input for a custom file.
 *
 * Containment rules (the target must stay inside the workspace root):
 * absolute paths, drive letters, empty/`.`/`..` segments and separators in
 * the file name are all rejected. Collision rules: the path must not be a
 * generated index file, sit inside a repository folder, or equal another
 * custom file's path (case-insensitive, for cross-OS safety).
 *
 * @param input        Raw input.
 * @param repositoryIds Repository folder names of the project.
 * @param others       The project's other custom files (exclude the one being edited).
 * @returns The normalised input.
 * @throws {Error} With a user-presentable message on the first violation.
 */
export function validateCustomFileInput(
    input: CustomFileInput,
    repositoryIds: readonly string[],
    others: readonly CustomFile[],
): CustomFileInput {
    const label = validateLabel(input.Label, CUSTOM_FILE_MAX_LABEL_LENGTH);
    const description = validateDescription(input.Description, CUSTOM_FILE_MAX_DESCRIPTION_LENGTH);
    const fileName = input.FileName.trim();
    const rawDirectory = input.Directory.trim().replace(/\\/g, '/');

    if (fileName === '') throw new Error('File name is required.');
    if (/[\\/]/.test(fileName)) {
        throw new Error('File name must not contain path separators — use the directory field for the location.');
    }
    const nameProblem = checkPathSegment(fileName, 'File name');
    if (nameProblem) throw new Error(nameProblem);

    if (rawDirectory.startsWith('/') || /^[a-zA-Z]:/.test(rawDirectory)) {
        throw new Error('Directory must be relative to the workspace root (no leading "/" or drive letter).');
    }
    const directory = normaliseDirectory(rawDirectory);
    if (directory !== '') {
        for (const segment of directory.split('/')) {
            const problem = checkPathSegment(segment, 'Directory');
            if (problem) throw new Error(problem);
        }
    }

    const relPath = customFileRelativePath({ Directory: directory, FileName: fileName });
    const lowerPath = relPath.toLowerCase();

    if (directory === '' && RESERVED_ROOT_FILE_NAMES.some((n) => n.toLowerCase() === fileName.toLowerCase())) {
        throw new Error(`"${fileName}" is generated for every workspace and cannot be used as a custom file.`);
    }

    const firstSegment = relPath.split('/')[0].toLowerCase();
    const clash = repositoryIds.find((id) => id.toLowerCase() === firstSegment);
    if (clash !== undefined) {
        throw new Error(`The path points into the folder of repository "${clash}" — choose a location outside repository folders.`);
    }

    if (others.some((o) => customFileRelativePath(o).toLowerCase() === lowerPath)) {
        throw new Error(`Another custom file already uses the path "${relPath}".`);
    }

    validateFileContent(input.Content, CUSTOM_FILE_MAX_CONTENT_BYTES);

    return {
        Directory: directory,
        FileName: fileName,
        Label: label,
        Description: description,
        Content: input.Content,
        ListInAgents: input.ListInAgents === true,
    };
}

```
###  Path: `/src/models/project/custom-file.ts`

```ts
/**
 * Custom Files — project-level files that are copied into every workspace
 * of the project and kept in sync with their definition.
 *
 * This module is pure (no filesystem access): it holds the type, the input
 * validation/normalisation rules, and the executable-type heuristic shared by
 * `ProjectManager` (validation on save) and the artefact writer
 * (`src/orchestration/custom-files.ts`).
 *
 * The generic, scope-neutral file rules (path-segment safety, directory
 * normalisation, label/description/content validation, the executable-type
 * heuristic, and the line-ending policy) live in `../file-definition.ts` and
 * are re-exported here under their established public names.
 */

import {
    checkPathSegment,
    joinRelativePath,
    normaliseDirectory,
    validateDescription,
    validateFileContent,
    validateLabel,
    isExecutableFile,
    applyLineEndingPolicy,
    FILE_DEFINITION_MAX_CONTENT_BYTES,
    FILE_DEFINITION_MAX_LABEL_LENGTH,
    FILE_DEFINITION_MAX_DESCRIPTION_LENGTH,
} from '../file-definition.js';

export {
    normaliseDirectory,
    isExecutableFile,
    applyLineEndingPolicy,
};

/** Maximum UTF-8 size of a custom file's content, in bytes. */
export const CUSTOM_FILE_MAX_CONTENT_BYTES = FILE_DEFINITION_MAX_CONTENT_BYTES;

/** Maximum length of a label. */
export const CUSTOM_FILE_MAX_LABEL_LENGTH = FILE_DEFINITION_MAX_LABEL_LENGTH;

/** Maximum length of a description. */
export const CUSTOM_FILE_MAX_DESCRIPTION_LENGTH = FILE_DEFINITION_MAX_DESCRIPTION_LENGTH;

/**
 * File names (compared case-insensitively) that the workspace index
 * generator owns at the workspace root. A custom file may not target them.
 */
export const RESERVED_ROOT_FILE_NAMES: readonly string[] = ['README.md', 'AGENTS.md', 'CLAUDE.md'];

/** A single custom file definition, stored in `ProjectData.CustomFiles`. */
export interface CustomFile {
    /** Stable unique identifier (UUID). Survives edits of path/name. */
    Id: string;

    /**
     * Directory relative to the workspace root, using `/` separators and no
     * leading/trailing slash. Empty string means the workspace root itself.
     */
    Directory: string;

    /** File name including extension. Never contains a path separator. */
    FileName: string;

    /** Short human-readable label. */
    Label: string;

    /** Description of what the file is for. May be empty. */
    Description: string;

    /** UTF-8 text content written verbatim (apart from line-ending policy). */
    Content: string;

    /** Whether the file is listed in the generated workspace `AGENTS.md`. Default `false`. */
    ListInAgents: boolean;

    /** ISO 8601 timestamp of the last change. */
    DateModified: string;
}

/** Mutable user-supplied fields of a custom file. */
export interface CustomFileInput {
    Directory: string;
    FileName: string;
    Label: string;
    Description: string;
    Content: string;
    ListInAgents: boolean;
}

/** Builds the workspace-relative path (`dir/name`) of a custom file. */
export function customFileRelativePath(file: Pick<CustomFile, 'Directory' | 'FileName'>): string {
    return joinRelativePath(file.Directory, file.FileName);
}

/**
 * Validates and normalises user input for a custom file.
 *
 * Containment rules (the target must stay inside the workspace root):
 * absolute paths, drive letters, empty/`.`/`..` segments and separators in
 * the file name are all rejected. Collision rules: the path must not be a
 * generated index file, sit inside a repository folder, or equal another
 * custom file's path (case-insensitive, for cross-OS safety).
 *
 * @param input        Raw input.
 * @param repositoryIds Repository folder names of the project.
 * @param others       The project's other custom files (exclude the one being edited).
 * @returns The normalised input.
 * @throws {Error} With a user-presentable message on the first violation.
 */
export function validateCustomFileInput(
    input: CustomFileInput,
    repositoryIds: readonly string[],
    others: readonly CustomFile[],
): CustomFileInput {
    const label = validateLabel(input.Label, CUSTOM_FILE_MAX_LABEL_LENGTH);
    const description = validateDescription(input.Description, CUSTOM_FILE_MAX_DESCRIPTION_LENGTH);
    const fileName = input.FileName.trim();
    const rawDirectory = input.Directory.trim().replace(/\\/g, '/');

    if (fileName === '') throw new Error('File name is required.');
    if (/[\\/]/.test(fileName)) {
        throw new Error('File name must not contain path separators — use the directory field for the location.');
    }
    const nameProblem = checkPathSegment(fileName, 'File name');
    if (nameProblem) throw new Error(nameProblem);

    if (rawDirectory.startsWith('/') || /^[a-zA-Z]:/.test(rawDirectory)) {
        throw new Error('Directory must be relative to the workspace root (no leading "/" or drive letter).');
    }
    const directory = normaliseDirectory(rawDirectory);
    if (directory !== '') {
        for (const segment of directory.split('/')) {
            const problem = checkPathSegment(segment, 'Directory');
            if (problem) throw new Error(problem);
        }
    }

    const relPath = customFileRelativePath({ Directory: directory, FileName: fileName });
    const lowerPath = relPath.toLowerCase();

    if (directory === '' && RESERVED_ROOT_FILE_NAMES.some((n) => n.toLowerCase() === fileName.toLowerCase())) {
        throw new Error(`"${fileName}" is generated for every workspace and cannot be used as a custom file.`);
    }

    const firstSegment = relPath.split('/')[0].toLowerCase();
    const clash = repositoryIds.find((id) => id.toLowerCase() === firstSegment);
    if (clash !== undefined) {
        throw new Error(`The path points into the folder of repository "${clash}" — choose a location outside repository folders.`);
    }

    if (others.some((o) => customFileRelativePath(o).toLowerCase() === lowerPath)) {
        throw new Error(`Another custom file already uses the path "${relPath}".`);
    }

    validateFileContent(input.Content, CUSTOM_FILE_MAX_CONTENT_BYTES);

    return {
        Directory: directory,
        FileName: fileName,
        Label: label,
        Description: description,
        Content: input.Content,
        ListInAgents: input.ListInAgents === true,
    };
}

```
###  Path: `/src/models/project/directive.ts`

```ts
/**
 * Agent Directives — owner-defined, single-paragraph rules rendered into the
 * generated workspace `AGENTS.md`. They exist at two scopes: project-wide
 * (`ProjectData.Directives`, applies to every workspace) and per workspace
 * (`ProjectWorkspace.Directives`).
 *
 * This module is pure (no filesystem access): it holds the types, limits and
 * the validation/normalisation rules used by `ProjectManager`.
 */

import { normaliseSingleParagraph } from '../../utils/single-paragraph-text.js';

/** Maximum length of a single directive, in characters. */
export const DIRECTIVE_MAX_LENGTH = 1000;

/** Maximum number of directives per scope. */
export const DIRECTIVES_MAX_COUNT = 50;

/** A single agent directive. */
export interface AgentDirective {
    /** Stable unique identifier (UUID). */
    Id: string;

    /** The directive text: one paragraph, no line breaks. */
    Text: string;

    /** ISO 8601 timestamp of the last change. */
    DateModified: string;
}

/** Mutable user-supplied fields of a directive. */
export interface AgentDirectiveInput {
    Text: string;
}

/**
 * Where a directive lives. There is deliberately no default: every manager
 * method requires an explicit scope.
 */
export type DirectiveScope =
    | { kind: 'project' }
    | { kind: 'workspace'; workspaceId: string };

/**
 * Validates and normalises directive input.
 *
 * @param input  Raw input.
 * @param others The other directives of the same scope (exclude the one being
 *   edited); used for the duplicate check and the count limit.
 * @returns The normalised input.
 * @throws {Error} With a user-presentable message on the first violation.
 */
export function validateDirectiveInput(
    input: AgentDirectiveInput,
    others: readonly AgentDirective[],
): AgentDirectiveInput {
    const text = normaliseSingleParagraph(input.Text, DIRECTIVE_MAX_LENGTH, 'Directive');
    const lower = text.toLowerCase();

    if (others.some((o) => o.Text.toLowerCase() === lower)) {
        throw new Error('This directive already exists in this scope.');
    }
    if (others.length >= DIRECTIVES_MAX_COUNT) {
        throw new Error(`At most ${DIRECTIVES_MAX_COUNT} directives are allowed per scope.`);
    }
    return { Text: text };
}

```
###  Path: `/src/models/project/directive.ts`

```ts
/**
 * Agent Directives — owner-defined, single-paragraph rules rendered into the
 * generated workspace `AGENTS.md`. They exist at two scopes: project-wide
 * (`ProjectData.Directives`, applies to every workspace) and per workspace
 * (`ProjectWorkspace.Directives`).
 *
 * This module is pure (no filesystem access): it holds the types, limits and
 * the validation/normalisation rules used by `ProjectManager`.
 */

import { normaliseSingleParagraph } from '../../utils/single-paragraph-text.js';

/** Maximum length of a single directive, in characters. */
export const DIRECTIVE_MAX_LENGTH = 1000;

/** Maximum number of directives per scope. */
export const DIRECTIVES_MAX_COUNT = 50;

/** A single agent directive. */
export interface AgentDirective {
    /** Stable unique identifier (UUID). */
    Id: string;

    /** The directive text: one paragraph, no line breaks. */
    Text: string;

    /** ISO 8601 timestamp of the last change. */
    DateModified: string;
}

/** Mutable user-supplied fields of a directive. */
export interface AgentDirectiveInput {
    Text: string;
}

/**
 * Where a directive lives. There is deliberately no default: every manager
 * method requires an explicit scope.
 */
export type DirectiveScope =
    | { kind: 'project' }
    | { kind: 'workspace'; workspaceId: string };

/**
 * Validates and normalises directive input.
 *
 * @param input  Raw input.
 * @param others The other directives of the same scope (exclude the one being
 *   edited); used for the duplicate check and the count limit.
 * @returns The normalised input.
 * @throws {Error} With a user-presentable message on the first violation.
 */
export function validateDirectiveInput(
    input: AgentDirectiveInput,
    others: readonly AgentDirective[],
): AgentDirectiveInput {
    const text = normaliseSingleParagraph(input.Text, DIRECTIVE_MAX_LENGTH, 'Directive');
    const lower = text.toLowerCase();

    if (others.some((o) => o.Text.toLowerCase() === lower)) {
        throw new Error('This directive already exists in this scope.');
    }
    if (others.length >= DIRECTIVES_MAX_COUNT) {
        throw new Error(`At most ${DIRECTIVES_MAX_COUNT} directives are allowed per scope.`);
    }
    return { Text: text };
}

```
###  Path: `/src/models/project/project.manager.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../../config/config.types.js';
import { toKebabCase, isValidKebabCase, isValidWorkspaceId } from '../../utils/slug.js';
import { NotFoundError, StoreReadOnlyError, StoreUnavailableError } from '../../errors.js';
import { hasOwnKey, getOwn } from '../../utils/own-property.js';
// `import type` used here intentionally: RepositoryManager is injected via the constructor
// and never constructed inside this module, so no runtime import is needed. TypeScript
// erases the type import entirely, avoiding any potential circular-reference warning.
import type { RepositoryManager } from '../repository/repository.manager.js';
import type { ProjectData, ProjectIndexEntry, ProjectWorkspace } from './project.types.js';
import { StoreRegistry } from '../store/store-registry.js';
import type { ProjectStoreBackend } from '../store/project-store-backend.js';
import type { ProjectLocalStatePatch } from '../store/store.types.js';
import { DEFAULT_STORE_ID, isUnavailableStoreStatus } from '../store/store.types.js';
import { STABLE_WORKSPACE_ID } from '../workspace/workspace.types.js';
import { MAX_PROJECT_DESCRIPTION_LENGTH, MAX_PROJECT_NAME_LENGTH } from '../../config/config.constants.js';
import { assertMaxLength } from '../../utils/description.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateDirectiveInput, type AgentDirective, type AgentDirectiveInput, type DirectiveScope } from './directive.js';
import { validateRepositoryRole } from './repository-role.js';
import { validateCustomFileInput, type CustomFile, type CustomFileInput } from './custom-file.js';

const SCHEMA_VERSION = 1;


/**
 * Rejects a project name that is blank after trimming or over the length cap.
 * The value itself is stored untrimmed.
 */
function assertProjectName(name: unknown): void {
    if (typeof name !== 'string' || name.trim() === '') {
        throw new Error('Project name must not be empty.');
    }
    assertMaxLength(name, MAX_PROJECT_NAME_LENGTH, 'Project name');
}

/** Rejects a project description over the length cap; the value is stored untrimmed. */
function assertProjectDescription(description: unknown): void {
    if (typeof description !== 'string') {
        throw new Error('Project description must be a string.');
    }
    assertMaxLength(description, MAX_PROJECT_DESCRIPTION_LENGTH, 'Project description');
}

/**
 * Provides CRUD operations over the persisted projects of all project stores.
 *
 * Persistence is delegated to the backend owning each project, resolved
 * through the {@link StoreRegistry}: the built-in default store (the legacy
 * `projects-index.json` + `projects/{id}.json` layout, byte-identical) or a
 * registered folder store. The public API is unchanged; callers never deal
 * with backends.
 *
 * Every public method is stateless — it re-reads from disk on each call so
 * that concurrent writes from other processes are always reflected.
 */
export class ProjectManager {
    private readonly registry: StoreRegistry;

    /**
     * @param registry Optional store registry. Defaults to a registry over the
     *   in-memory `config.stores` that shares the `repositoryManager` held here.
     */
    constructor(
        private readonly config: AppConfig,
        private readonly repositoryManager: RepositoryManager,
        registry?: StoreRegistry,
    ) {
        this.registry = registry ?? new StoreRegistry(config, { repositories: repositoryManager });
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    /**
     * Reads a project from its owning backend.
     *
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    private loadProject(id: string): ProjectData | undefined {
        const located = this.requireLocatedBackend(id);
        return located?.read(id);
    }

    /**
     * Resolves the backend owning a visible project.
     *
     * @param notFoundMessage  Message of the `NotFoundError` thrown for an
     *                         unknown project; when omitted `undefined` is
     *                         returned instead of throwing.
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    private requireLocatedBackend(id: string, notFoundMessage: string): ProjectStoreBackend;
    private requireLocatedBackend(id: string): ProjectStoreBackend | undefined;
    private requireLocatedBackend(id: string, notFoundMessage?: string): ProjectStoreBackend | undefined {
        const location = this.registry.locate(id);
        if (location === undefined) {
            if (notFoundMessage !== undefined) {
                throw new NotFoundError(notFoundMessage);
            }
            return undefined;
        }
        if (location.kind === 'unavailable') {
            throw this.unavailableError(id, location.storeId, location.rootPath, location.status);
        }
        return location.backend;
    }

    private unavailableError(projectId: string, storeId: string, rootPath: string, status: string): StoreUnavailableError {
        return new StoreUnavailableError(
            `Project "${projectId}" lives in store "${storeId}", which is unavailable at "${rootPath}" (status: ${status}).`,
        );
    }

    /** Persists a project through its owning backend (and refreshes a folder store's snapshot). */
    private saveProject(data: ProjectData): void {
        const backend = this.registry.backendOf(data.Id);
        if (backend === undefined) {
            throw new NotFoundError(`Cannot save: project with ID "${data.Id}" does not exist.`);
        }
        this.withSnapshot(backend, () => backend.write(data));
    }

    /** Runs a write on a backend; for a folder store the last-known snapshot is refreshed afterwards. */
    private withSnapshot(backend: ProjectStoreBackend, action: () => void): void {
        if (backend.kind !== 'folder') {
            action();
            return;
        }
        const fingerprintBefore = this.registry.fingerprintOf(backend.storeId);
        action();
        this.registry.refreshSnapshot(backend.storeId, fingerprintBefore !== undefined ? { fingerprintBefore } : {});
    }

    /**
     * Resolves a store for a write.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     * @throws {StoreReadOnlyError} If the store is readable but not writable.
     */
    private requireWritableStore(storeId: string): ProjectStoreBackend {
        const backend = this.registry.getBackend(storeId);
        if (backend === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        const status = backend.describe();
        if (status.writable) {
            return backend;
        }
        if (isUnavailableStoreStatus(status.status)) {
            throw new StoreUnavailableError(
                `Store "${storeId}" is not available at "${status.rootPath}" (status: ${status.status}).`,
            );
        }
        throw new StoreReadOnlyError(
            `Store "${storeId}" is read-only (status: ${status.status}); it cannot take a write.`,
        );
    }

    /**
     * Fails when `id` cannot be used for a project, see {@link assertIdFree}.
     * `lead` lets the callers keep their established message wording
     * (e.g. `A project`, `Cannot rename: a project`).
     */
    private checkIdFree(id: string, lead: string): void {
        const owner = this.registry.findIdOwner(id);
        if (owner !== undefined) {
            throw new Error(`${lead} with ID "${id}" already exists in store "${owner}".`);
        }
        const folder = path.join(this.config.projectsFolder, id);
        if (fs.existsSync(folder)) {
            throw new Error(
                `Project ID "${id}" cannot be used: an orphaned workspace folder exists at ${folder}, ` +
                `possibly from a disconnected store. Remove the folder or reconnect that store.`,
            );
        }
    }

    private now(): string {
        return new Date().toISOString();
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Returns all visible projects of all stores, each tagged with the ID of
     * its owning store (`StoreId`). Projects of unavailable stores are absent.
     */
    list(): ProjectIndexEntry[] {
        return this.registry.listAllProjects().entries;
    }

    /**
     * Reads and returns the full project data, or `undefined` if not found.
     *
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    getById(id: string): ProjectData | undefined {
        return this.loadProject(id);
    }

    /**
     * Returns the ID of the store owning a project: `default` for a
     * default-store project, the registered ID for a folder-store project.
     * Also answers for a project whose store is currently unavailable.
     *
     * @throws {NotFoundError} If no store knows the project.
     */
    getStoreIdOf(projectId: string): string {
        const location = this.registry.locate(projectId);
        if (location === undefined) {
            throw new NotFoundError(`Project with ID "${projectId}" does not exist.`);
        }
        return location.storeId;
    }

    /**
     * Pre-check for callers that do irreversible filesystem work before the
     * project write: verifies the owning store can take a write, without
     * writing anything.
     *
     * @throws {NotFoundError} If the project does not exist.
     * @throws {StoreUnavailableError} If the owning store is unavailable.
     * @throws {StoreReadOnlyError} If the owning store is readable but not writable.
     */
    assertWritable(projectId: string): void {
        const backend = this.requireLocatedBackend(projectId, `Project with ID "${projectId}" does not exist.`);
        const status = backend.describe();
        if (!status.writable) {
            throw new StoreReadOnlyError(
                `Project "${projectId}" lives in store "${backend.storeId}", which is read-only ` +
                `(status: ${status.status}).`,
            );
        }
    }

    /**
     * Lists the registered stores whose projects are currently invisible
     * (status `unavailable` or `invalid-marker`). Lets cascading callers
     * (e.g. global repository deletion) report which stores they could not
     * check instead of silently ignoring them.
     */
    listUnavailableStores(): Array<{ storeId: string; rootPath: string; status: string }> {
        return this.registry
            .listStores()
            .filter((store) => isUnavailableStoreStatus(store.status))
            .map((store) => ({ storeId: store.storeId, rootPath: store.rootPath, status: store.status }));
    }

    /**
     * Verifies that a project ID can be taken. Writes nothing and never
     * touches the workspace folder.
     *
     * Fails when any store owns the ID (a visible project, or an unavailable
     * registered store's last-known project), or when `{projectsFolder}/{id}`
     * exists without a visible owner (an orphaned workspace folder, e.g. left
     * by a disconnected store). Called by `create` and by `rename` for the
     * target ID.
     *
     * @throws {Error} If the ID is not valid kebab-case, is owned, or its
     *   workspace folder is orphaned.
     */
    assertIdFree(id: string): void {
        if (!isValidKebabCase(id)) {
            throw new Error(
                `Invalid project ID "${id}": must be a valid kebab-case string ` +
                `(lowercase alphanumeric segments separated by single hyphens).`
            );
        }
        this.checkIdFree(id, 'A project');
    }

    /**
     * Creates a new project.
     *
     * - When `id` is omitted, it is generated from `name` via `toKebabCase()`.
     * - When `id` is provided explicitly it is validated via `isValidKebabCase()`
     *   after trimming. Path-traversal sequences and invalid formats are rejected.
     * - Validates that all `repositoryIds` exist via the RepositoryManager.
     * - Auto-creates a STABLE workspace with correct timestamps.
     * - Saves the project file and updates the project index.
     *
     * @throws {Error} If the explicit `id` is not valid kebab-case.
     * @throws {Error} If `name` produces an empty slug and no `id` was given.
     * @throws {Error} If any repository ID does not exist.
     * @throws {Error} If a project with the resolved ID already exists in any
     *   store, or an orphaned workspace folder reserves it (see {@link assertIdFree}).
     * @throws {NotFoundError} If `storeId` names an unknown store.
     * @throws {StoreUnavailableError|StoreReadOnlyError} If the target store cannot take a write.
     *
     * @param storeId Target store; the default store when omitted.
     */
    create(
        name: string,
        repositoryIds: string[],
        description?: string,
        id?: string,
        storeId?: string,
    ): ProjectData {
        assertProjectName(name);
        if (description !== undefined) assertProjectDescription(description);

        let resolvedId = id;
        if (resolvedId) {
            resolvedId = resolvedId.trim();
            if (!isValidKebabCase(resolvedId)) {
                throw new Error(
                    `Invalid project ID "${resolvedId}": must be a valid kebab-case string ` +
                    `(lowercase alphanumeric segments separated by single hyphens).`
                );
            }
        } else {
            resolvedId = toKebabCase(name);
            if (resolvedId === '') {
                throw new Error(
                    `Cannot generate a project ID from name "${name}": the name produced an empty slug. ` +
                    `Please provide an explicit ID.`
                );
            }
        }

        for (const repoId of repositoryIds) {
            if (!this.repositoryManager.exists(repoId)) {
                throw new Error(`Repository with ID "${repoId}" does not exist.`);
            }
        }

        const backend = this.requireWritableStore(storeId ?? DEFAULT_STORE_ID);
        this.checkIdFree(resolvedId, 'A project');

        const timestamp = this.now();
        const project: ProjectData = {
            Id: resolvedId,
            Name: name,
            Description: description ?? '',
            DateCreated: timestamp,
            DateModified: timestamp,
            Repositories: [...repositoryIds],
            Workspaces: {
                [STABLE_WORKSPACE_ID]: {
                    Description: 'Stable workspace',
                    DateCreated: timestamp,
                    DateModified: timestamp,
                },
            },
            SchemaVersion: SCHEMA_VERSION,
        };

        this.withSnapshot(backend, () => backend.write(project));
        return project;
    }

    /**
     * Updates mutable project fields (`Name` and/or `Description`).
     * Always updates `DateModified`. The backend keeps its index in sync when `Name` changes.
     *
     * @throws {Error} If no project with the given ID exists.
     */
    update(id: string, changes: { Name?: string; Description?: string }): ProjectData {
        const project = this.loadProject(id);
        if (!project) {
            throw new NotFoundError(`Cannot update: project with ID "${id}" does not exist.`);
        }

        if (changes.Description !== undefined) assertProjectDescription(changes.Description);
        if (changes.Name !== undefined) {
            assertProjectName(changes.Name);
            project.Name = changes.Name;
        }
        if (changes.Description !== undefined) {
            project.Description = changes.Description;
        }
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    /**
     * Renames a project by changing its ID.
     *
     * - Validates `newId` via `isValidKebabCase()` after trimming.
     * - Updates the `Id` field inside the project data and updates `DateModified`.
     * - Re-keys the project in its owning store (the store never changes).
     * - Rejects an ID owned by another store or reserved by an orphaned
     *   workspace folder (see {@link assertIdFree}).
     *
     * @throws {Error} If `newId` is not valid kebab-case.
     * @throws {Error} If no project with `oldId` exists.
     * @throws {Error} If a project with `newId` already exists.
     */
    rename(oldId: string, newId: string): ProjectData {
        newId = newId.trim();
        if (!isValidKebabCase(newId)) {
            throw new Error(
                `Invalid project ID "${newId}": must be a valid kebab-case string ` +
                `(lowercase alphanumeric segments separated by single hyphens).`
            );
        }

        const notFound = `Cannot rename: project with ID "${oldId}" does not exist.`;
        const backend = this.requireLocatedBackend(oldId, notFound);
        const project = backend.read(oldId);
        if (!project) {
            throw new NotFoundError(notFound);
        }
        this.checkIdFree(newId, 'Cannot rename: a project');

        project.Id = newId;
        project.DateModified = this.now();

        // The backend writes the new copy first so no data is lost if a later
        // step fails, and carries the machine-local state to the new ID.
        this.withSnapshot(backend, () => backend.rename(oldId, project));

        return project;
    }

    /**
     * Removes a project (and its machine-local state) from its owning store.
     *
     * @throws {NotFoundError} If no project with the given ID exists.
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     * @throws {StoreReadOnlyError} If the owning store is not writable.
     */
    remove(id: string): void {
        const backend = this.requireLocatedBackend(id, `Cannot remove: project with ID "${id}" does not exist.`);
        this.withSnapshot(backend, () => backend.remove(id));
    }

    /**
     * Adds a repository to the project's repository list.
     * Updates `DateModified`.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the repository ID does not exist.
     * @throws {Error} If the repository is already listed in the project.
     */
    addRepository(projectId: string, repositoryId: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot addRepository: project with ID "${projectId}" does not exist.`);
        }

        if (!this.repositoryManager.exists(repositoryId)) {
            throw new NotFoundError(`Repository with ID "${repositoryId}" does not exist.`);
        }

        if (project.Repositories.includes(repositoryId)) {
            throw new Error(
                `Repository "${repositoryId}" is already listed in project "${projectId}".`
            );
        }

        project.Repositories.push(repositoryId);
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    /**
     * Removes a repository from the project's repository list.
     * Updates `DateModified`.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the repository is not listed in the project.
     */
    removeRepository(projectId: string, repositoryId: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot removeRepository: project with ID "${projectId}" does not exist.`);
        }

        const idx = project.Repositories.indexOf(repositoryId);
        if (idx === -1) {
            throw new Error(
                `Repository "${repositoryId}" is not listed in project "${projectId}".`
            );
        }

        project.Repositories.splice(idx, 1);
        if (project.RepositoryRoles && hasOwnKey(project.RepositoryRoles, repositoryId)) {
            delete project.RepositoryRoles[repositoryId];
            this.pruneRoles(project);
        }
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    // -------------------------------------------------------------------------
    // Repository roles
    // -------------------------------------------------------------------------

    /**
     * Returns the project's repository roles as a map of repository ID to
     * role text (empty object when none).
     *
     * @throws {NotFoundError} If the project does not exist.
     */
    getRepositoryRoles(projectId: string): Record<string, string> {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot get repository roles: project with ID "${projectId}" does not exist.`);
        }
        return { ...(project.RepositoryRoles ?? {}) };
    }

    /**
     * Sets, replaces or (with empty text) clears the role of a repository.
     * Text is validated via `validateRepositoryRole()`. Updates `DateModified`.
     *
     * @returns The stored role text, or `''` when the role was cleared.
     * @throws {NotFoundError} If the project does not exist.
     * @throws {Error} If the repository is not listed in the project, or the
     *   text is invalid.
     */
    setRepositoryRole(projectId: string, repositoryId: string, text: string): string {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot set repository role: project with ID "${projectId}" does not exist.`);
        }
        if (!project.Repositories.includes(repositoryId)) {
            throw new NotFoundError(`Repository "${repositoryId}" is not listed in project "${projectId}".`);
        }

        const role = validateRepositoryRole(text);
        const roles: Record<string, string> = { ...(project.RepositoryRoles ?? {}) };
        if (role === '') {
            delete roles[repositoryId];
        } else {
            roles[repositoryId] = role;
        }

        project.RepositoryRoles = roles;
        this.pruneRoles(project);
        project.DateModified = this.now();
        this.saveProject(project);
        return role;
    }

    /** Drops an empty `RepositoryRoles` map so it is never persisted as `{}`. */
    private pruneRoles(project: ProjectData): void {
        if (project.RepositoryRoles && Object.keys(project.RepositoryRoles).length === 0) {
            delete project.RepositoryRoles;
        }
    }

    // -------------------------------------------------------------------------
    // Custom files
    // -------------------------------------------------------------------------

    /**
     * Returns the project's custom files (empty array when none).
     *
     * @throws {NotFoundError} If the project does not exist.
     */
    listCustomFiles(projectId: string): CustomFile[] {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot list custom files: project with ID "${projectId}" does not exist.`);
        }
        return project.CustomFiles ?? [];
    }

    /**
     * Adds a custom file. Input is validated and normalised via
     * `validateCustomFileInput()`.
     *
     * @throws {NotFoundError} If the project does not exist.
     * @throws {Error} If validation fails (message is user-presentable).
     */
    addCustomFile(projectId: string, input: CustomFileInput): CustomFile {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot add custom file: project with ID "${projectId}" does not exist.`);
        }

        const files = project.CustomFiles ?? [];
        const valid = validateCustomFileInput(input, project.Repositories, files);
        const now = this.now();
        const file: CustomFile = { Id: randomUUID(), ...valid, DateModified: now };

        project.CustomFiles = [...files, file];
        project.DateModified = now;
        this.saveProject(project);
        return file;
    }

    /**
     * Replaces the editable fields of a custom file.
     *
     * @returns The previous and updated definitions, so the caller can clean
     *   up the old on-disk path when the location changed.
     * @throws {NotFoundError} If the project or the custom file does not exist.
     * @throws {Error} If validation fails.
     */
    updateCustomFile(
        projectId: string,
        fileId: string,
        input: CustomFileInput,
    ): { previous: CustomFile; updated: CustomFile } {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot update custom file: project with ID "${projectId}" does not exist.`);
        }

        const files = project.CustomFiles ?? [];
        const idx = files.findIndex((f) => f.Id === fileId);
        if (idx === -1) {
            throw new NotFoundError(`Custom file "${fileId}" does not exist in project "${projectId}".`);
        }

        const valid = validateCustomFileInput(input, project.Repositories, files.filter((f) => f.Id !== fileId));
        const now = this.now();
        const previous = files[idx];
        const updated: CustomFile = { Id: fileId, ...valid, DateModified: now };

        project.CustomFiles = files.map((f, i) => (i === idx ? updated : f));
        project.DateModified = now;
        this.saveProject(project);
        return { previous, updated };
    }

    /**
     * Removes a custom file definition and returns it, so the caller can
     * delete its copies from the workspaces.
     *
     * @throws {NotFoundError} If the project or the custom file does not exist.
     */
    removeCustomFile(projectId: string, fileId: string): CustomFile {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot remove custom file: project with ID "${projectId}" does not exist.`);
        }

        const files = project.CustomFiles ?? [];
        const removed = files.find((f) => f.Id === fileId);
        if (!removed) {
            throw new NotFoundError(`Custom file "${fileId}" does not exist in project "${projectId}".`);
        }

        project.CustomFiles = files.filter((f) => f.Id !== fileId);
        project.DateModified = this.now();
        this.saveProject(project);
        return removed;
    }

    // -------------------------------------------------------------------------
    // Agent directives
    // -------------------------------------------------------------------------

    /**
     * Resolves the directive list and its owner for a scope. Returns the
     * project plus accessors so callers share one scope-resolution path.
     *
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If a workspace scope has a blank `workspaceId`, or the
     *   scope kind is unknown.
     */
    private resolveDirectiveScope(projectId: string, scope: DirectiveScope, action: string): {
        project: ProjectData;
        get: () => AgentDirective[];
        set: (list: AgentDirective[], now: string) => void;
    } {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot ${action}: project with ID "${projectId}" does not exist.`);
        }
        const kind = (scope as { kind?: unknown } | undefined)?.kind;
        if (kind === 'project') {
            return {
                project,
                get: () => project.Directives ?? [],
                set: (list) => { project.Directives = list; },
            };
        }
        if (kind === 'workspace') {
            const workspaceId = (scope as { workspaceId?: unknown }).workspaceId;
            if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
                throw new Error('A workspace ID is required for a workspace-scoped directive.');
            }
            const ws = getOwn(project.Workspaces, workspaceId);
            if (!ws) {
                throw new NotFoundError(`Cannot ${action}: workspace "${workspaceId}" does not exist in project "${projectId}".`);
            }
            return {
                project,
                get: () => ws.Directives ?? [],
                set: (list, now) => { ws.Directives = list; ws.DateModified = now; },
            };
        }
        throw new Error('A directive scope is required: "project" or "workspace".');
    }

    /**
     * Returns the directives of a scope (empty array when none).
     *
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If the scope is invalid (e.g. blank workspace ID).
     */
    listDirectives(projectId: string, scope: DirectiveScope): AgentDirective[] {
        return this.resolveDirectiveScope(projectId, scope, 'list directives').get();
    }

    /**
     * Adds a directive to a scope. Input is validated via `validateDirectiveInput()`.
     *
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If the scope or the input is invalid.
     */
    addDirective(projectId: string, scope: DirectiveScope, input: AgentDirectiveInput): AgentDirective {
        const ctx = this.resolveDirectiveScope(projectId, scope, 'add directive');
        const list = ctx.get();
        const valid = validateDirectiveInput(input, list);
        const now = this.now();
        const directive: AgentDirective = { Id: randomUUID(), ...valid, DateModified: now };

        ctx.set([...list, directive], now);
        ctx.project.DateModified = now;
        this.saveProject(ctx.project);
        return directive;
    }

    /**
     * Replaces the text of a directive.
     *
     * @throws {NotFoundError} If the project, workspace or directive does not exist.
     * @throws {Error} If the scope or the input is invalid.
     */
    updateDirective(
        projectId: string,
        scope: DirectiveScope,
        directiveId: string,
        input: AgentDirectiveInput,
    ): AgentDirective {
        const ctx = this.resolveDirectiveScope(projectId, scope, 'update directive');
        const list = ctx.get();
        const idx = list.findIndex((d) => d.Id === directiveId);
        if (idx === -1) {
            throw new NotFoundError(`Directive "${directiveId}" does not exist in project "${projectId}".`);
        }

        const valid = validateDirectiveInput(input, list.filter((d) => d.Id !== directiveId));
        const now = this.now();
        const updated: AgentDirective = { Id: directiveId, ...valid, DateModified: now };

        ctx.set(list.map((d, i) => (i === idx ? updated : d)), now);
        ctx.project.DateModified = now;
        this.saveProject(ctx.project);
        return updated;
    }

    /**
     * Removes a directive and returns it.
     *
     * @throws {NotFoundError} If the project, workspace or directive does not exist.
     * @throws {Error} If the scope is invalid.
     */
    removeDirective(projectId: string, scope: DirectiveScope, directiveId: string): AgentDirective {
        const ctx = this.resolveDirectiveScope(projectId, scope, 'remove directive');
        const list = ctx.get();
        const removed = list.find((d) => d.Id === directiveId);
        if (!removed) {
            throw new NotFoundError(`Directive "${directiveId}" does not exist in project "${projectId}".`);
        }

        const now = this.now();
        ctx.set(list.filter((d) => d.Id !== directiveId), now);
        ctx.project.DateModified = now;
        this.saveProject(ctx.project);
        return removed;
    }

    /**
     * Updates the `LastActivity` timestamp on a project without touching
     * `DateModified`.
     *
     * - Delegates to the owning backend's `writeLocalState`, which writes
     *   nothing when `value` already equals the stored `LastActivity`.
     * - Silently returns when the project ID does not exist or its store is
     *   unavailable (polling must not fail).
     *
     * @param id    The project ID to update.
     * @param value An ISO 8601 timestamp string (e.g. `"2024-03-15T12:34:56.000Z"`).
     *   In practice this value is always sourced from `GitStatusInfo.lastActivity`,
     *   which is derived from a git commit timestamp and normalised to a consistent
     *   UTC offset by the git layer.  No format validation is performed here — the
     *   caller is responsible for passing a well-formed ISO 8601 string.
     * @returns void — intentionally does not return the updated project.
     *   Use `getById()` if you need the full project data after the update.
     */
    updateLastActivity(id: string, value: string): void {
        try {
            const backend = this.registry.backendOf(id);
            if (backend === undefined) {
                return;
            }
            backend.writeLocalState(id, { LastActivity: value });
        } catch (err) {
            if (err instanceof StoreUnavailableError) {
                return;
            }
            throw err;
        }
    }

    // -------------------------------------------------------------------------
    // Workspace storage helpers (used exclusively by WorkspaceManager)
    // -------------------------------------------------------------------------

    /**
     * Adds a new workspace entry to the project's Workspaces map and persists it.
     * No format or uniqueness validation is performed — WorkspaceManager is
     * responsible for all business-rule checks before calling this method.
     *
     * @throws {Error} If the project does not exist.
     */
    addWorkspace(projectId: string, workspaceId: string, workspace: ProjectWorkspace): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot addWorkspace: project with ID "${projectId}" does not exist.`);
        }
        if (!isValidWorkspaceId(workspaceId)) {
            throw new Error(`Cannot addWorkspace: invalid workspace ID "${workspaceId}".`);
        }
        project.Workspaces[workspaceId] = workspace;
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    /**
     * Applies partial field updates to an existing workspace entry and persists the project.
     *
     * **Intentional design:** No workspace-existence check is performed here.
     * `WorkspaceManager.update()` always validates that the workspace exists
     * before calling this helper, so the check is not duplicated at the storage
     * layer. This helper is package-internal (used exclusively by
     * WorkspaceManager) — callers that bypass WorkspaceManager must perform
     * their own existence check before invoking this method.
     *
     * Note: `renameWorkspace()` does include a defensive null guard because it
     * also needs to access the workspace entry to move it — the guard there
     * serves a structural role, not just a validation one.
     *
     * @throws {Error} If the project does not exist.
     */
    updateWorkspace(
        projectId: string,
        workspaceId: string,
        changes: Partial<Pick<ProjectWorkspace, 'Description' | 'DateModified' | 'Notes'>>,
    ): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot updateWorkspace: project with ID "${projectId}" does not exist.`);
        }
        const ws = getOwn(project.Workspaces, workspaceId);
        if (!ws) {
            throw new NotFoundError(`Cannot updateWorkspace: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        if (changes.Description !== undefined) {
            ws.Description = changes.Description;
        }
        if (changes.Notes !== undefined) {
            ws.Notes = changes.Notes;
        }
        if (changes.DateModified !== undefined) {
            ws.DateModified = changes.DateModified;
        }
        project.DateModified = this.now();
        this.saveProject(project);
        if (changes.Notes !== undefined) {
            // A folder store keeps Notes machine-local: the shared write above
            // ignored them, so they go to the overlay.
            this.applyLocalNotes(projectId, { [workspaceId]: changes.Notes });
        }
        return project;
    }

    /**
     * Sets a workspace's Notes, the explicit Notes-only operation.
     *
     * - Folder-store project: writes only the machine-local overlay
     *   (`writeLocalState`); no `DateModified` is bumped and `project.json`
     *   stays byte-identical.
     * - Default-store project: today's load-modify-save, bumping the workspace
     *   and project `DateModified`.
     *
     * @returns The project including the new note.
     * @throws {NotFoundError} If the project or the workspace does not exist.
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    setWorkspaceNotes(projectId: string, workspaceId: string, notes: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot setWorkspaceNotes: project with ID "${projectId}" does not exist.`);
        }
        const ws = getOwn(project.Workspaces, workspaceId);
        if (!ws) {
            throw new NotFoundError(`Cannot setWorkspaceNotes: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        const backend = this.registry.backendOf(projectId);
        if (backend === undefined) {
            throw new NotFoundError(`Cannot setWorkspaceNotes: project with ID "${projectId}" does not exist.`);
        }
        ws.Notes = notes;
        if (backend.kind === 'folder') {
            backend.writeLocalState(projectId, { Notes: { [workspaceId]: notes } });
            return project;
        }
        const now = this.now();
        ws.DateModified = now;
        project.DateModified = now;
        this.saveProject(project);
        return project;
    }

    /**
     * Applies a Notes patch to the machine-local overlay when the project
     * lives in a folder store; a default-store project keeps Notes inline in
     * the record, so nothing extra is needed there.
     */
    private applyLocalNotes(projectId: string, notes: Record<string, string | null>): void {
        const backend = this.registry.backendOf(projectId);
        if (backend === undefined || backend.kind !== 'folder') {
            return;
        }
        backend.writeLocalState(projectId, { Notes: notes });
    }

    /**
     * Removes a workspace entry from the project's Workspaces map and persists the project.
     * No STABLE-protection check is performed — WorkspaceManager handles that.
     *
     * @throws {Error} If the project does not exist.
     */
    removeWorkspace(projectId: string, workspaceId: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot removeWorkspace: project with ID "${projectId}" does not exist.`);
        }
        if (!hasOwnKey(project.Workspaces, workspaceId)) {
            throw new NotFoundError(`Cannot removeWorkspace: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete project.Workspaces[workspaceId];
        project.DateModified = this.now();
        this.saveProject(project);
        this.applyLocalNotes(projectId, { [workspaceId]: null });
        return project;
    }

    /**
     * Renames a workspace key in the Workspaces map, updates the entry's
     * `DateModified` to the supplied timestamp, and persists the project.
     * Uniqueness checks stay with WorkspaceManager; the new ID's format is
     * re-validated here so a direct caller cannot write an invalid key.
     *
     * @throws {Error} If `newId` is not a valid workspace ID.
     * @throws {Error} If the project does not exist.
     */
    renameWorkspace(
        projectId: string,
        oldId: string,
        newId: string,
        dateModified: string,
    ): ProjectData {
        if (!isValidWorkspaceId(newId)) {
            throw new Error(`Cannot renameWorkspace: invalid workspace ID "${newId}".`);
        }
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot renameWorkspace: project with ID "${projectId}" does not exist.`);
        }
        const ws = getOwn(project.Workspaces, oldId);
        if (!ws) {
            throw new NotFoundError(`Cannot renameWorkspace: workspace "${oldId}" does not exist in project "${projectId}".`);
        }
        ws.DateModified = dateModified;
        project.Workspaces[newId] = ws;
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete project.Workspaces[oldId];
        project.DateModified = this.now();
        this.saveProject(project);
        // Shared record first, then the overlay re-key in one patch. A failing
        // overlay write propagates and leaves the note under the old key.
        const rekey: Record<string, string | null> = { [oldId]: null };
        if (typeof ws.Notes === 'string') {
            rekey[newId] = ws.Notes;
        }
        this.applyLocalNotes(projectId, rekey);
        return project;
    }

    // -------------------------------------------------------------------------
    // Moving between stores
    // -------------------------------------------------------------------------

    /**
     * Moves a project to another store: copy, verify, then delete the source.
     * Workspace folders and generated files are untouched; Notes and
     * `LastActivity` follow the project.
     *
     * A failure after the copy leaves the project in both stores; calling
     * `moveToStore` again with the same target resumes idempotently. A
     * verification failure removes the partial target copy.
     *
     * @throws {NotFoundError} If the project or the target store does not exist.
     * @throws {Error} If the project already lives in the target store.
     * @throws {StoreUnavailableError|StoreReadOnlyError} If the target is not `ready`, or the source cannot be deleted from.
     * @throws {StoreConflictError} If the target's alias map collides with a repository of the project.
     */
    moveToStore(projectId: string, targetStoreId: string): ProjectData {
        const target = this.registry.getBackend(targetStoreId);
        if (target === undefined) {
            throw new NotFoundError(`Store "${targetStoreId}" does not exist.`);
        }
        const located = this.requireLocatedBackend(
            projectId,
            `Cannot move: project with ID "${projectId}" does not exist.`,
        );

        // An interrupted earlier move leaves the project in the source and the target.
        let source = located;
        if (source.storeId === targetStoreId) {
            const other = this.registry.holdersOf(projectId).find((b) => b.storeId !== targetStoreId);
            if (other === undefined) {
                throw new Error(`Project "${projectId}" already lives in store "${targetStoreId}".`);
            }
            source = other;
        }

        const targetStatus = target.describe();
        if (targetStatus.status !== 'ready') {
            if (isUnavailableStoreStatus(targetStatus.status)) {
                throw new StoreUnavailableError(
                    `Store "${targetStoreId}" is not available at "${targetStatus.rootPath}" (status: ${targetStatus.status}).`,
                );
            }
            throw new StoreReadOnlyError(
                `Store "${targetStoreId}" is not ready (status: ${targetStatus.status}); it cannot receive a project.`,
            );
        }
        if (!source.describe().writable) {
            throw new StoreReadOnlyError(
                `Project "${projectId}" lives in store "${source.storeId}", which is read-only; it cannot be moved out.`,
            );
        }

        const data = source.read(projectId);
        if (data === undefined) {
            throw new NotFoundError(`Cannot move: project with ID "${projectId}" does not exist.`);
        }
        const localState = source.readLocalState(projectId);

        // Copy. A folder target ignores machine-local fields in `write`, so the
        // local state is applied explicitly; the default store keeps it inline.
        // A collision throws from `write` before anything is written or deleted.
        this.withSnapshot(target, () => {
            target.write(data);
            const patch: ProjectLocalStatePatch = { Notes: { ...localState.Notes } };
            if (localState.LastActivity !== undefined) {
                patch.LastActivity = localState.LastActivity;
            }
            target.writeLocalState(projectId, patch);
        });

        // Verify.
        const copy = target.read(projectId);
        const copyState = target.readLocalState(projectId);
        const verified =
            copy !== undefined &&
            isDeepStrictEqual(ProjectManager.sharedView(copy), ProjectManager.sharedView(data)) &&
            isDeepStrictEqual({ ...copyState.Notes }, { ...localState.Notes }) &&
            copyState.LastActivity === localState.LastActivity;
        if (!verified) {
            this.withSnapshot(target, () => target.remove(projectId));
            throw new Error(
                `Cannot move project "${projectId}" to store "${targetStoreId}": the copy did not match the original. ` +
                `The partial copy was removed and the project is unchanged.`,
            );
        }

        // Delete the source.
        this.withSnapshot(source, () => source.remove(projectId));
        return copy;
    }

    /** A project without its machine-local fields, for comparing shared content. */
    private static sharedView(project: ProjectData): unknown {
        const view = JSON.parse(JSON.stringify(project)) as ProjectData;
        delete view.LastActivity;
        for (const ws of Object.values(view.Workspaces)) {
            delete ws.Notes;
        }
        return view;
    }
}

```
###  Path: `/src/models/project/project.manager.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../../config/config.types.js';
import { toKebabCase, isValidKebabCase, isValidWorkspaceId } from '../../utils/slug.js';
import { NotFoundError, StoreReadOnlyError, StoreUnavailableError } from '../../errors.js';
import { hasOwnKey, getOwn } from '../../utils/own-property.js';
// `import type` used here intentionally: RepositoryManager is injected via the constructor
// and never constructed inside this module, so no runtime import is needed. TypeScript
// erases the type import entirely, avoiding any potential circular-reference warning.
import type { RepositoryManager } from '../repository/repository.manager.js';
import type { ProjectData, ProjectIndexEntry, ProjectWorkspace } from './project.types.js';
import { StoreRegistry } from '../store/store-registry.js';
import type { ProjectStoreBackend } from '../store/project-store-backend.js';
import type { ProjectLocalStatePatch } from '../store/store.types.js';
import { DEFAULT_STORE_ID, isUnavailableStoreStatus } from '../store/store.types.js';
import { STABLE_WORKSPACE_ID } from '../workspace/workspace.types.js';
import { MAX_PROJECT_DESCRIPTION_LENGTH, MAX_PROJECT_NAME_LENGTH } from '../../config/config.constants.js';
import { assertMaxLength } from '../../utils/description.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateDirectiveInput, type AgentDirective, type AgentDirectiveInput, type DirectiveScope } from './directive.js';
import { validateRepositoryRole } from './repository-role.js';
import { validateCustomFileInput, type CustomFile, type CustomFileInput } from './custom-file.js';

const SCHEMA_VERSION = 1;


/**
 * Rejects a project name that is blank after trimming or over the length cap.
 * The value itself is stored untrimmed.
 */
function assertProjectName(name: unknown): void {
    if (typeof name !== 'string' || name.trim() === '') {
        throw new Error('Project name must not be empty.');
    }
    assertMaxLength(name, MAX_PROJECT_NAME_LENGTH, 'Project name');
}

/** Rejects a project description over the length cap; the value is stored untrimmed. */
function assertProjectDescription(description: unknown): void {
    if (typeof description !== 'string') {
        throw new Error('Project description must be a string.');
    }
    assertMaxLength(description, MAX_PROJECT_DESCRIPTION_LENGTH, 'Project description');
}

/**
 * Provides CRUD operations over the persisted projects of all project stores.
 *
 * Persistence is delegated to the backend owning each project, resolved
 * through the {@link StoreRegistry}: the built-in default store (the legacy
 * `projects-index.json` + `projects/{id}.json` layout, byte-identical) or a
 * registered folder store. The public API is unchanged; callers never deal
 * with backends.
 *
 * Every public method is stateless — it re-reads from disk on each call so
 * that concurrent writes from other processes are always reflected.
 */
export class ProjectManager {
    private readonly registry: StoreRegistry;

    /**
     * @param registry Optional store registry. Defaults to a registry over the
     *   in-memory `config.stores` that shares the `repositoryManager` held here.
     */
    constructor(
        private readonly config: AppConfig,
        private readonly repositoryManager: RepositoryManager,
        registry?: StoreRegistry,
    ) {
        this.registry = registry ?? new StoreRegistry(config, { repositories: repositoryManager });
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    /**
     * Reads a project from its owning backend.
     *
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    private loadProject(id: string): ProjectData | undefined {
        const located = this.requireLocatedBackend(id);
        return located?.read(id);
    }

    /**
     * Resolves the backend owning a visible project.
     *
     * @param notFoundMessage  Message of the `NotFoundError` thrown for an
     *                         unknown project; when omitted `undefined` is
     *                         returned instead of throwing.
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    private requireLocatedBackend(id: string, notFoundMessage: string): ProjectStoreBackend;
    private requireLocatedBackend(id: string): ProjectStoreBackend | undefined;
    private requireLocatedBackend(id: string, notFoundMessage?: string): ProjectStoreBackend | undefined {
        const location = this.registry.locate(id);
        if (location === undefined) {
            if (notFoundMessage !== undefined) {
                throw new NotFoundError(notFoundMessage);
            }
            return undefined;
        }
        if (location.kind === 'unavailable') {
            throw this.unavailableError(id, location.storeId, location.rootPath, location.status);
        }
        return location.backend;
    }

    private unavailableError(projectId: string, storeId: string, rootPath: string, status: string): StoreUnavailableError {
        return new StoreUnavailableError(
            `Project "${projectId}" lives in store "${storeId}", which is unavailable at "${rootPath}" (status: ${status}).`,
        );
    }

    /** Persists a project through its owning backend (and refreshes a folder store's snapshot). */
    private saveProject(data: ProjectData): void {
        const backend = this.registry.backendOf(data.Id);
        if (backend === undefined) {
            throw new NotFoundError(`Cannot save: project with ID "${data.Id}" does not exist.`);
        }
        this.withSnapshot(backend, () => backend.write(data));
    }

    /** Runs a write on a backend; for a folder store the last-known snapshot is refreshed afterwards. */
    private withSnapshot(backend: ProjectStoreBackend, action: () => void): void {
        if (backend.kind !== 'folder') {
            action();
            return;
        }
        const fingerprintBefore = this.registry.fingerprintOf(backend.storeId);
        action();
        this.registry.refreshSnapshot(backend.storeId, fingerprintBefore !== undefined ? { fingerprintBefore } : {});
    }

    /**
     * Resolves a store for a write.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     * @throws {StoreReadOnlyError} If the store is readable but not writable.
     */
    private requireWritableStore(storeId: string): ProjectStoreBackend {
        const backend = this.registry.getBackend(storeId);
        if (backend === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        const status = backend.describe();
        if (status.writable) {
            return backend;
        }
        if (isUnavailableStoreStatus(status.status)) {
            throw new StoreUnavailableError(
                `Store "${storeId}" is not available at "${status.rootPath}" (status: ${status.status}).`,
            );
        }
        throw new StoreReadOnlyError(
            `Store "${storeId}" is read-only (status: ${status.status}); it cannot take a write.`,
        );
    }

    /**
     * Fails when `id` cannot be used for a project, see {@link assertIdFree}.
     * `lead` lets the callers keep their established message wording
     * (e.g. `A project`, `Cannot rename: a project`).
     */
    private checkIdFree(id: string, lead: string): void {
        const owner = this.registry.findIdOwner(id);
        if (owner !== undefined) {
            throw new Error(`${lead} with ID "${id}" already exists in store "${owner}".`);
        }
        const folder = path.join(this.config.projectsFolder, id);
        if (fs.existsSync(folder)) {
            throw new Error(
                `Project ID "${id}" cannot be used: an orphaned workspace folder exists at ${folder}, ` +
                `possibly from a disconnected store. Remove the folder or reconnect that store.`,
            );
        }
    }

    private now(): string {
        return new Date().toISOString();
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Returns all visible projects of all stores, each tagged with the ID of
     * its owning store (`StoreId`). Projects of unavailable stores are absent.
     */
    list(): ProjectIndexEntry[] {
        return this.registry.listAllProjects().entries;
    }

    /**
     * Reads and returns the full project data, or `undefined` if not found.
     *
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    getById(id: string): ProjectData | undefined {
        return this.loadProject(id);
    }

    /**
     * Returns the ID of the store owning a project: `default` for a
     * default-store project, the registered ID for a folder-store project.
     * Also answers for a project whose store is currently unavailable.
     *
     * @throws {NotFoundError} If no store knows the project.
     */
    getStoreIdOf(projectId: string): string {
        const location = this.registry.locate(projectId);
        if (location === undefined) {
            throw new NotFoundError(`Project with ID "${projectId}" does not exist.`);
        }
        return location.storeId;
    }

    /**
     * Pre-check for callers that do irreversible filesystem work before the
     * project write: verifies the owning store can take a write, without
     * writing anything.
     *
     * @throws {NotFoundError} If the project does not exist.
     * @throws {StoreUnavailableError} If the owning store is unavailable.
     * @throws {StoreReadOnlyError} If the owning store is readable but not writable.
     */
    assertWritable(projectId: string): void {
        const backend = this.requireLocatedBackend(projectId, `Project with ID "${projectId}" does not exist.`);
        const status = backend.describe();
        if (!status.writable) {
            throw new StoreReadOnlyError(
                `Project "${projectId}" lives in store "${backend.storeId}", which is read-only ` +
                `(status: ${status.status}).`,
            );
        }
    }

    /**
     * Lists the registered stores whose projects are currently invisible
     * (status `unavailable` or `invalid-marker`). Lets cascading callers
     * (e.g. global repository deletion) report which stores they could not
     * check instead of silently ignoring them.
     */
    listUnavailableStores(): Array<{ storeId: string; rootPath: string; status: string }> {
        return this.registry
            .listStores()
            .filter((store) => isUnavailableStoreStatus(store.status))
            .map((store) => ({ storeId: store.storeId, rootPath: store.rootPath, status: store.status }));
    }

    /**
     * Verifies that a project ID can be taken. Writes nothing and never
     * touches the workspace folder.
     *
     * Fails when any store owns the ID (a visible project, or an unavailable
     * registered store's last-known project), or when `{projectsFolder}/{id}`
     * exists without a visible owner (an orphaned workspace folder, e.g. left
     * by a disconnected store). Called by `create` and by `rename` for the
     * target ID.
     *
     * @throws {Error} If the ID is not valid kebab-case, is owned, or its
     *   workspace folder is orphaned.
     */
    assertIdFree(id: string): void {
        if (!isValidKebabCase(id)) {
            throw new Error(
                `Invalid project ID "${id}": must be a valid kebab-case string ` +
                `(lowercase alphanumeric segments separated by single hyphens).`
            );
        }
        this.checkIdFree(id, 'A project');
    }

    /**
     * Creates a new project.
     *
     * - When `id` is omitted, it is generated from `name` via `toKebabCase()`.
     * - When `id` is provided explicitly it is validated via `isValidKebabCase()`
     *   after trimming. Path-traversal sequences and invalid formats are rejected.
     * - Validates that all `repositoryIds` exist via the RepositoryManager.
     * - Auto-creates a STABLE workspace with correct timestamps.
     * - Saves the project file and updates the project index.
     *
     * @throws {Error} If the explicit `id` is not valid kebab-case.
     * @throws {Error} If `name` produces an empty slug and no `id` was given.
     * @throws {Error} If any repository ID does not exist.
     * @throws {Error} If a project with the resolved ID already exists in any
     *   store, or an orphaned workspace folder reserves it (see {@link assertIdFree}).
     * @throws {NotFoundError} If `storeId` names an unknown store.
     * @throws {StoreUnavailableError|StoreReadOnlyError} If the target store cannot take a write.
     *
     * @param storeId Target store; the default store when omitted.
     */
    create(
        name: string,
        repositoryIds: string[],
        description?: string,
        id?: string,
        storeId?: string,
    ): ProjectData {
        assertProjectName(name);
        if (description !== undefined) assertProjectDescription(description);

        let resolvedId = id;
        if (resolvedId) {
            resolvedId = resolvedId.trim();
            if (!isValidKebabCase(resolvedId)) {
                throw new Error(
                    `Invalid project ID "${resolvedId}": must be a valid kebab-case string ` +
                    `(lowercase alphanumeric segments separated by single hyphens).`
                );
            }
        } else {
            resolvedId = toKebabCase(name);
            if (resolvedId === '') {
                throw new Error(
                    `Cannot generate a project ID from name "${name}": the name produced an empty slug. ` +
                    `Please provide an explicit ID.`
                );
            }
        }

        for (const repoId of repositoryIds) {
            if (!this.repositoryManager.exists(repoId)) {
                throw new Error(`Repository with ID "${repoId}" does not exist.`);
            }
        }

        const backend = this.requireWritableStore(storeId ?? DEFAULT_STORE_ID);
        this.checkIdFree(resolvedId, 'A project');

        const timestamp = this.now();
        const project: ProjectData = {
            Id: resolvedId,
            Name: name,
            Description: description ?? '',
            DateCreated: timestamp,
            DateModified: timestamp,
            Repositories: [...repositoryIds],
            Workspaces: {
                [STABLE_WORKSPACE_ID]: {
                    Description: 'Stable workspace',
                    DateCreated: timestamp,
                    DateModified: timestamp,
                },
            },
            SchemaVersion: SCHEMA_VERSION,
        };

        this.withSnapshot(backend, () => backend.write(project));
        return project;
    }

    /**
     * Updates mutable project fields (`Name` and/or `Description`).
     * Always updates `DateModified`. The backend keeps its index in sync when `Name` changes.
     *
     * @throws {Error} If no project with the given ID exists.
     */
    update(id: string, changes: { Name?: string; Description?: string }): ProjectData {
        const project = this.loadProject(id);
        if (!project) {
            throw new NotFoundError(`Cannot update: project with ID "${id}" does not exist.`);
        }

        if (changes.Description !== undefined) assertProjectDescription(changes.Description);
        if (changes.Name !== undefined) {
            assertProjectName(changes.Name);
            project.Name = changes.Name;
        }
        if (changes.Description !== undefined) {
            project.Description = changes.Description;
        }
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    /**
     * Renames a project by changing its ID.
     *
     * - Validates `newId` via `isValidKebabCase()` after trimming.
     * - Updates the `Id` field inside the project data and updates `DateModified`.
     * - Re-keys the project in its owning store (the store never changes).
     * - Rejects an ID owned by another store or reserved by an orphaned
     *   workspace folder (see {@link assertIdFree}).
     *
     * @throws {Error} If `newId` is not valid kebab-case.
     * @throws {Error} If no project with `oldId` exists.
     * @throws {Error} If a project with `newId` already exists.
     */
    rename(oldId: string, newId: string): ProjectData {
        newId = newId.trim();
        if (!isValidKebabCase(newId)) {
            throw new Error(
                `Invalid project ID "${newId}": must be a valid kebab-case string ` +
                `(lowercase alphanumeric segments separated by single hyphens).`
            );
        }

        const notFound = `Cannot rename: project with ID "${oldId}" does not exist.`;
        const backend = this.requireLocatedBackend(oldId, notFound);
        const project = backend.read(oldId);
        if (!project) {
            throw new NotFoundError(notFound);
        }
        this.checkIdFree(newId, 'Cannot rename: a project');

        project.Id = newId;
        project.DateModified = this.now();

        // The backend writes the new copy first so no data is lost if a later
        // step fails, and carries the machine-local state to the new ID.
        this.withSnapshot(backend, () => backend.rename(oldId, project));

        return project;
    }

    /**
     * Removes a project (and its machine-local state) from its owning store.
     *
     * @throws {NotFoundError} If no project with the given ID exists.
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     * @throws {StoreReadOnlyError} If the owning store is not writable.
     */
    remove(id: string): void {
        const backend = this.requireLocatedBackend(id, `Cannot remove: project with ID "${id}" does not exist.`);
        this.withSnapshot(backend, () => backend.remove(id));
    }

    /**
     * Adds a repository to the project's repository list.
     * Updates `DateModified`.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the repository ID does not exist.
     * @throws {Error} If the repository is already listed in the project.
     */
    addRepository(projectId: string, repositoryId: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot addRepository: project with ID "${projectId}" does not exist.`);
        }

        if (!this.repositoryManager.exists(repositoryId)) {
            throw new NotFoundError(`Repository with ID "${repositoryId}" does not exist.`);
        }

        if (project.Repositories.includes(repositoryId)) {
            throw new Error(
                `Repository "${repositoryId}" is already listed in project "${projectId}".`
            );
        }

        project.Repositories.push(repositoryId);
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    /**
     * Removes a repository from the project's repository list.
     * Updates `DateModified`.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the repository is not listed in the project.
     */
    removeRepository(projectId: string, repositoryId: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot removeRepository: project with ID "${projectId}" does not exist.`);
        }

        const idx = project.Repositories.indexOf(repositoryId);
        if (idx === -1) {
            throw new Error(
                `Repository "${repositoryId}" is not listed in project "${projectId}".`
            );
        }

        project.Repositories.splice(idx, 1);
        if (project.RepositoryRoles && hasOwnKey(project.RepositoryRoles, repositoryId)) {
            delete project.RepositoryRoles[repositoryId];
            this.pruneRoles(project);
        }
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    // -------------------------------------------------------------------------
    // Repository roles
    // -------------------------------------------------------------------------

    /**
     * Returns the project's repository roles as a map of repository ID to
     * role text (empty object when none).
     *
     * @throws {NotFoundError} If the project does not exist.
     */
    getRepositoryRoles(projectId: string): Record<string, string> {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot get repository roles: project with ID "${projectId}" does not exist.`);
        }
        return { ...(project.RepositoryRoles ?? {}) };
    }

    /**
     * Sets, replaces or (with empty text) clears the role of a repository.
     * Text is validated via `validateRepositoryRole()`. Updates `DateModified`.
     *
     * @returns The stored role text, or `''` when the role was cleared.
     * @throws {NotFoundError} If the project does not exist.
     * @throws {Error} If the repository is not listed in the project, or the
     *   text is invalid.
     */
    setRepositoryRole(projectId: string, repositoryId: string, text: string): string {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot set repository role: project with ID "${projectId}" does not exist.`);
        }
        if (!project.Repositories.includes(repositoryId)) {
            throw new NotFoundError(`Repository "${repositoryId}" is not listed in project "${projectId}".`);
        }

        const role = validateRepositoryRole(text);
        const roles: Record<string, string> = { ...(project.RepositoryRoles ?? {}) };
        if (role === '') {
            delete roles[repositoryId];
        } else {
            roles[repositoryId] = role;
        }

        project.RepositoryRoles = roles;
        this.pruneRoles(project);
        project.DateModified = this.now();
        this.saveProject(project);
        return role;
    }

    /** Drops an empty `RepositoryRoles` map so it is never persisted as `{}`. */
    private pruneRoles(project: ProjectData): void {
        if (project.RepositoryRoles && Object.keys(project.RepositoryRoles).length === 0) {
            delete project.RepositoryRoles;
        }
    }

    // -------------------------------------------------------------------------
    // Custom files
    // -------------------------------------------------------------------------

    /**
     * Returns the project's custom files (empty array when none).
     *
     * @throws {NotFoundError} If the project does not exist.
     */
    listCustomFiles(projectId: string): CustomFile[] {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot list custom files: project with ID "${projectId}" does not exist.`);
        }
        return project.CustomFiles ?? [];
    }

    /**
     * Adds a custom file. Input is validated and normalised via
     * `validateCustomFileInput()`.
     *
     * @throws {NotFoundError} If the project does not exist.
     * @throws {Error} If validation fails (message is user-presentable).
     */
    addCustomFile(projectId: string, input: CustomFileInput): CustomFile {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot add custom file: project with ID "${projectId}" does not exist.`);
        }

        const files = project.CustomFiles ?? [];
        const valid = validateCustomFileInput(input, project.Repositories, files);
        const now = this.now();
        const file: CustomFile = { Id: randomUUID(), ...valid, DateModified: now };

        project.CustomFiles = [...files, file];
        project.DateModified = now;
        this.saveProject(project);
        return file;
    }

    /**
     * Replaces the editable fields of a custom file.
     *
     * @returns The previous and updated definitions, so the caller can clean
     *   up the old on-disk path when the location changed.
     * @throws {NotFoundError} If the project or the custom file does not exist.
     * @throws {Error} If validation fails.
     */
    updateCustomFile(
        projectId: string,
        fileId: string,
        input: CustomFileInput,
    ): { previous: CustomFile; updated: CustomFile } {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot update custom file: project with ID "${projectId}" does not exist.`);
        }

        const files = project.CustomFiles ?? [];
        const idx = files.findIndex((f) => f.Id === fileId);
        if (idx === -1) {
            throw new NotFoundError(`Custom file "${fileId}" does not exist in project "${projectId}".`);
        }

        const valid = validateCustomFileInput(input, project.Repositories, files.filter((f) => f.Id !== fileId));
        const now = this.now();
        const previous = files[idx];
        const updated: CustomFile = { Id: fileId, ...valid, DateModified: now };

        project.CustomFiles = files.map((f, i) => (i === idx ? updated : f));
        project.DateModified = now;
        this.saveProject(project);
        return { previous, updated };
    }

    /**
     * Removes a custom file definition and returns it, so the caller can
     * delete its copies from the workspaces.
     *
     * @throws {NotFoundError} If the project or the custom file does not exist.
     */
    removeCustomFile(projectId: string, fileId: string): CustomFile {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot remove custom file: project with ID "${projectId}" does not exist.`);
        }

        const files = project.CustomFiles ?? [];
        const removed = files.find((f) => f.Id === fileId);
        if (!removed) {
            throw new NotFoundError(`Custom file "${fileId}" does not exist in project "${projectId}".`);
        }

        project.CustomFiles = files.filter((f) => f.Id !== fileId);
        project.DateModified = this.now();
        this.saveProject(project);
        return removed;
    }

    // -------------------------------------------------------------------------
    // Agent directives
    // -------------------------------------------------------------------------

    /**
     * Resolves the directive list and its owner for a scope. Returns the
     * project plus accessors so callers share one scope-resolution path.
     *
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If a workspace scope has a blank `workspaceId`, or the
     *   scope kind is unknown.
     */
    private resolveDirectiveScope(projectId: string, scope: DirectiveScope, action: string): {
        project: ProjectData;
        get: () => AgentDirective[];
        set: (list: AgentDirective[], now: string) => void;
    } {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot ${action}: project with ID "${projectId}" does not exist.`);
        }
        const kind = (scope as { kind?: unknown } | undefined)?.kind;
        if (kind === 'project') {
            return {
                project,
                get: () => project.Directives ?? [],
                set: (list) => { project.Directives = list; },
            };
        }
        if (kind === 'workspace') {
            const workspaceId = (scope as { workspaceId?: unknown }).workspaceId;
            if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
                throw new Error('A workspace ID is required for a workspace-scoped directive.');
            }
            const ws = getOwn(project.Workspaces, workspaceId);
            if (!ws) {
                throw new NotFoundError(`Cannot ${action}: workspace "${workspaceId}" does not exist in project "${projectId}".`);
            }
            return {
                project,
                get: () => ws.Directives ?? [],
                set: (list, now) => { ws.Directives = list; ws.DateModified = now; },
            };
        }
        throw new Error('A directive scope is required: "project" or "workspace".');
    }

    /**
     * Returns the directives of a scope (empty array when none).
     *
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If the scope is invalid (e.g. blank workspace ID).
     */
    listDirectives(projectId: string, scope: DirectiveScope): AgentDirective[] {
        return this.resolveDirectiveScope(projectId, scope, 'list directives').get();
    }

    /**
     * Adds a directive to a scope. Input is validated via `validateDirectiveInput()`.
     *
     * @throws {NotFoundError} If the project or workspace does not exist.
     * @throws {Error} If the scope or the input is invalid.
     */
    addDirective(projectId: string, scope: DirectiveScope, input: AgentDirectiveInput): AgentDirective {
        const ctx = this.resolveDirectiveScope(projectId, scope, 'add directive');
        const list = ctx.get();
        const valid = validateDirectiveInput(input, list);
        const now = this.now();
        const directive: AgentDirective = { Id: randomUUID(), ...valid, DateModified: now };

        ctx.set([...list, directive], now);
        ctx.project.DateModified = now;
        this.saveProject(ctx.project);
        return directive;
    }

    /**
     * Replaces the text of a directive.
     *
     * @throws {NotFoundError} If the project, workspace or directive does not exist.
     * @throws {Error} If the scope or the input is invalid.
     */
    updateDirective(
        projectId: string,
        scope: DirectiveScope,
        directiveId: string,
        input: AgentDirectiveInput,
    ): AgentDirective {
        const ctx = this.resolveDirectiveScope(projectId, scope, 'update directive');
        const list = ctx.get();
        const idx = list.findIndex((d) => d.Id === directiveId);
        if (idx === -1) {
            throw new NotFoundError(`Directive "${directiveId}" does not exist in project "${projectId}".`);
        }

        const valid = validateDirectiveInput(input, list.filter((d) => d.Id !== directiveId));
        const now = this.now();
        const updated: AgentDirective = { Id: directiveId, ...valid, DateModified: now };

        ctx.set(list.map((d, i) => (i === idx ? updated : d)), now);
        ctx.project.DateModified = now;
        this.saveProject(ctx.project);
        return updated;
    }

    /**
     * Removes a directive and returns it.
     *
     * @throws {NotFoundError} If the project, workspace or directive does not exist.
     * @throws {Error} If the scope is invalid.
     */
    removeDirective(projectId: string, scope: DirectiveScope, directiveId: string): AgentDirective {
        const ctx = this.resolveDirectiveScope(projectId, scope, 'remove directive');
        const list = ctx.get();
        const removed = list.find((d) => d.Id === directiveId);
        if (!removed) {
            throw new NotFoundError(`Directive "${directiveId}" does not exist in project "${projectId}".`);
        }

        const now = this.now();
        ctx.set(list.filter((d) => d.Id !== directiveId), now);
        ctx.project.DateModified = now;
        this.saveProject(ctx.project);
        return removed;
    }

    /**
     * Updates the `LastActivity` timestamp on a project without touching
     * `DateModified`.
     *
     * - Delegates to the owning backend's `writeLocalState`, which writes
     *   nothing when `value` already equals the stored `LastActivity`.
     * - Silently returns when the project ID does not exist or its store is
     *   unavailable (polling must not fail).
     *
     * @param id    The project ID to update.
     * @param value An ISO 8601 timestamp string (e.g. `"2024-03-15T12:34:56.000Z"`).
     *   In practice this value is always sourced from `GitStatusInfo.lastActivity`,
     *   which is derived from a git commit timestamp and normalised to a consistent
     *   UTC offset by the git layer.  No format validation is performed here — the
     *   caller is responsible for passing a well-formed ISO 8601 string.
     * @returns void — intentionally does not return the updated project.
     *   Use `getById()` if you need the full project data after the update.
     */
    updateLastActivity(id: string, value: string): void {
        try {
            const backend = this.registry.backendOf(id);
            if (backend === undefined) {
                return;
            }
            backend.writeLocalState(id, { LastActivity: value });
        } catch (err) {
            if (err instanceof StoreUnavailableError) {
                return;
            }
            throw err;
        }
    }

    // -------------------------------------------------------------------------
    // Workspace storage helpers (used exclusively by WorkspaceManager)
    // -------------------------------------------------------------------------

    /**
     * Adds a new workspace entry to the project's Workspaces map and persists it.
     * No format or uniqueness validation is performed — WorkspaceManager is
     * responsible for all business-rule checks before calling this method.
     *
     * @throws {Error} If the project does not exist.
     */
    addWorkspace(projectId: string, workspaceId: string, workspace: ProjectWorkspace): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot addWorkspace: project with ID "${projectId}" does not exist.`);
        }
        if (!isValidWorkspaceId(workspaceId)) {
            throw new Error(`Cannot addWorkspace: invalid workspace ID "${workspaceId}".`);
        }
        project.Workspaces[workspaceId] = workspace;
        project.DateModified = this.now();
        this.saveProject(project);
        return project;
    }

    /**
     * Applies partial field updates to an existing workspace entry and persists the project.
     *
     * **Intentional design:** No workspace-existence check is performed here.
     * `WorkspaceManager.update()` always validates that the workspace exists
     * before calling this helper, so the check is not duplicated at the storage
     * layer. This helper is package-internal (used exclusively by
     * WorkspaceManager) — callers that bypass WorkspaceManager must perform
     * their own existence check before invoking this method.
     *
     * Note: `renameWorkspace()` does include a defensive null guard because it
     * also needs to access the workspace entry to move it — the guard there
     * serves a structural role, not just a validation one.
     *
     * @throws {Error} If the project does not exist.
     */
    updateWorkspace(
        projectId: string,
        workspaceId: string,
        changes: Partial<Pick<ProjectWorkspace, 'Description' | 'DateModified' | 'Notes'>>,
    ): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot updateWorkspace: project with ID "${projectId}" does not exist.`);
        }
        const ws = getOwn(project.Workspaces, workspaceId);
        if (!ws) {
            throw new NotFoundError(`Cannot updateWorkspace: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        if (changes.Description !== undefined) {
            ws.Description = changes.Description;
        }
        if (changes.Notes !== undefined) {
            ws.Notes = changes.Notes;
        }
        if (changes.DateModified !== undefined) {
            ws.DateModified = changes.DateModified;
        }
        project.DateModified = this.now();
        this.saveProject(project);
        if (changes.Notes !== undefined) {
            // A folder store keeps Notes machine-local: the shared write above
            // ignored them, so they go to the overlay.
            this.applyLocalNotes(projectId, { [workspaceId]: changes.Notes });
        }
        return project;
    }

    /**
     * Sets a workspace's Notes, the explicit Notes-only operation.
     *
     * - Folder-store project: writes only the machine-local overlay
     *   (`writeLocalState`); no `DateModified` is bumped and `project.json`
     *   stays byte-identical.
     * - Default-store project: today's load-modify-save, bumping the workspace
     *   and project `DateModified`.
     *
     * @returns The project including the new note.
     * @throws {NotFoundError} If the project or the workspace does not exist.
     * @throws {StoreUnavailableError} If the project lives in an unavailable store.
     */
    setWorkspaceNotes(projectId: string, workspaceId: string, notes: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot setWorkspaceNotes: project with ID "${projectId}" does not exist.`);
        }
        const ws = getOwn(project.Workspaces, workspaceId);
        if (!ws) {
            throw new NotFoundError(`Cannot setWorkspaceNotes: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        const backend = this.registry.backendOf(projectId);
        if (backend === undefined) {
            throw new NotFoundError(`Cannot setWorkspaceNotes: project with ID "${projectId}" does not exist.`);
        }
        ws.Notes = notes;
        if (backend.kind === 'folder') {
            backend.writeLocalState(projectId, { Notes: { [workspaceId]: notes } });
            return project;
        }
        const now = this.now();
        ws.DateModified = now;
        project.DateModified = now;
        this.saveProject(project);
        return project;
    }

    /**
     * Applies a Notes patch to the machine-local overlay when the project
     * lives in a folder store; a default-store project keeps Notes inline in
     * the record, so nothing extra is needed there.
     */
    private applyLocalNotes(projectId: string, notes: Record<string, string | null>): void {
        const backend = this.registry.backendOf(projectId);
        if (backend === undefined || backend.kind !== 'folder') {
            return;
        }
        backend.writeLocalState(projectId, { Notes: notes });
    }

    /**
     * Removes a workspace entry from the project's Workspaces map and persists the project.
     * No STABLE-protection check is performed — WorkspaceManager handles that.
     *
     * @throws {Error} If the project does not exist.
     */
    removeWorkspace(projectId: string, workspaceId: string): ProjectData {
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot removeWorkspace: project with ID "${projectId}" does not exist.`);
        }
        if (!hasOwnKey(project.Workspaces, workspaceId)) {
            throw new NotFoundError(`Cannot removeWorkspace: workspace "${workspaceId}" does not exist in project "${projectId}".`);
        }
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete project.Workspaces[workspaceId];
        project.DateModified = this.now();
        this.saveProject(project);
        this.applyLocalNotes(projectId, { [workspaceId]: null });
        return project;
    }

    /**
     * Renames a workspace key in the Workspaces map, updates the entry's
     * `DateModified` to the supplied timestamp, and persists the project.
     * Uniqueness checks stay with WorkspaceManager; the new ID's format is
     * re-validated here so a direct caller cannot write an invalid key.
     *
     * @throws {Error} If `newId` is not a valid workspace ID.
     * @throws {Error} If the project does not exist.
     */
    renameWorkspace(
        projectId: string,
        oldId: string,
        newId: string,
        dateModified: string,
    ): ProjectData {
        if (!isValidWorkspaceId(newId)) {
            throw new Error(`Cannot renameWorkspace: invalid workspace ID "${newId}".`);
        }
        const project = this.loadProject(projectId);
        if (!project) {
            throw new NotFoundError(`Cannot renameWorkspace: project with ID "${projectId}" does not exist.`);
        }
        const ws = getOwn(project.Workspaces, oldId);
        if (!ws) {
            throw new NotFoundError(`Cannot renameWorkspace: workspace "${oldId}" does not exist in project "${projectId}".`);
        }
        ws.DateModified = dateModified;
        project.Workspaces[newId] = ws;
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete project.Workspaces[oldId];
        project.DateModified = this.now();
        this.saveProject(project);
        // Shared record first, then the overlay re-key in one patch. A failing
        // overlay write propagates and leaves the note under the old key.
        const rekey: Record<string, string | null> = { [oldId]: null };
        if (typeof ws.Notes === 'string') {
            rekey[newId] = ws.Notes;
        }
        this.applyLocalNotes(projectId, rekey);
        return project;
    }

    // -------------------------------------------------------------------------
    // Moving between stores
    // -------------------------------------------------------------------------

    /**
     * Moves a project to another store: copy, verify, then delete the source.
     * Workspace folders and generated files are untouched; Notes and
     * `LastActivity` follow the project.
     *
     * A failure after the copy leaves the project in both stores; calling
     * `moveToStore` again with the same target resumes idempotently. A
     * verification failure removes the partial target copy.
     *
     * @throws {NotFoundError} If the project or the target store does not exist.
     * @throws {Error} If the project already lives in the target store.
     * @throws {StoreUnavailableError|StoreReadOnlyError} If the target is not `ready`, or the source cannot be deleted from.
     * @throws {StoreConflictError} If the target's alias map collides with a repository of the project.
     */
    moveToStore(projectId: string, targetStoreId: string): ProjectData {
        const target = this.registry.getBackend(targetStoreId);
        if (target === undefined) {
            throw new NotFoundError(`Store "${targetStoreId}" does not exist.`);
        }
        const located = this.requireLocatedBackend(
            projectId,
            `Cannot move: project with ID "${projectId}" does not exist.`,
        );

        // An interrupted earlier move leaves the project in the source and the target.
        let source = located;
        if (source.storeId === targetStoreId) {
            const other = this.registry.holdersOf(projectId).find((b) => b.storeId !== targetStoreId);
            if (other === undefined) {
                throw new Error(`Project "${projectId}" already lives in store "${targetStoreId}".`);
            }
            source = other;
        }

        const targetStatus = target.describe();
        if (targetStatus.status !== 'ready') {
            if (isUnavailableStoreStatus(targetStatus.status)) {
                throw new StoreUnavailableError(
                    `Store "${targetStoreId}" is not available at "${targetStatus.rootPath}" (status: ${targetStatus.status}).`,
                );
            }
            throw new StoreReadOnlyError(
                `Store "${targetStoreId}" is not ready (status: ${targetStatus.status}); it cannot receive a project.`,
            );
        }
        if (!source.describe().writable) {
            throw new StoreReadOnlyError(
                `Project "${projectId}" lives in store "${source.storeId}", which is read-only; it cannot be moved out.`,
            );
        }

        const data = source.read(projectId);
        if (data === undefined) {
            throw new NotFoundError(`Cannot move: project with ID "${projectId}" does not exist.`);
        }
        const localState = source.readLocalState(projectId);

        // Copy. A folder target ignores machine-local fields in `write`, so the
        // local state is applied explicitly; the default store keeps it inline.
        // A collision throws from `write` before anything is written or deleted.
        this.withSnapshot(target, () => {
            target.write(data);
            const patch: ProjectLocalStatePatch = { Notes: { ...localState.Notes } };
            if (localState.LastActivity !== undefined) {
                patch.LastActivity = localState.LastActivity;
            }
            target.writeLocalState(projectId, patch);
        });

        // Verify.
        const copy = target.read(projectId);
        const copyState = target.readLocalState(projectId);
        const verified =
            copy !== undefined &&
            isDeepStrictEqual(ProjectManager.sharedView(copy), ProjectManager.sharedView(data)) &&
            isDeepStrictEqual({ ...copyState.Notes }, { ...localState.Notes }) &&
            copyState.LastActivity === localState.LastActivity;
        if (!verified) {
            this.withSnapshot(target, () => target.remove(projectId));
            throw new Error(
                `Cannot move project "${projectId}" to store "${targetStoreId}": the copy did not match the original. ` +
                `The partial copy was removed and the project is unchanged.`,
            );
        }

        // Delete the source.
        this.withSnapshot(source, () => source.remove(projectId));
        return copy;
    }

    /** A project without its machine-local fields, for comparing shared content. */
    private static sharedView(project: ProjectData): unknown {
        const view = JSON.parse(JSON.stringify(project)) as ProjectData;
        delete view.LastActivity;
        for (const ws of Object.values(view.Workspaces)) {
            delete ws.Notes;
        }
        return view;
    }
}

```
###  Path: `/src/models/project/project.types.ts`

```ts
import type { BaseStore } from '../../storage/storage.types.js';
import type { CustomFile } from './custom-file.js';
import type { AgentDirective } from './directive.js';

/**
 * Represents a single workspace within a project.
 * Workspace IDs are uppercase alphabetic strings (e.g. "STABLE", "DEV").
 */
export interface ProjectWorkspace {
    /** Human-readable description of this workspace. */
    Description: string;

    /** ISO 8601 timestamp when this workspace was created. */
    DateCreated: string;

    /** ISO 8601 timestamp when this workspace was last modified. */
    DateModified: string;

    /** Optional free-text notes about this workspace. */
    Notes?: string;

    /**
     * Agent directives that apply to this workspace only. Optional; absent
     * means none. Travels with the workspace on rename. No `SCHEMA_VERSION`
     * bump was needed.
     */
    Directives?: AgentDirective[];
}

/**
 * Full project data. In the built-in default store it is the per-project JSON
 * file at `{STORAGE_FOLDER}/projects/{id}.json`; folder stores persist it in
 * their own layout. Persistence is delegated to the owning store backend
 * through `ProjectManager` and the store registry.
 */
export interface ProjectData {
    /** Unique kebab-case project identifier. */
    Id: string;

    /** Human-readable display name. */
    Name: string;

    /** Short description of the project. */
    Description: string;

    /** ISO 8601 timestamp when this project was created. */
    DateCreated: string;

    /** ISO 8601 timestamp when this project was last modified. */
    DateModified: string;

    /** Ordered list of repository IDs tracked by this project. */
    Repositories: string[];

    /**
     * Map of workspace ID to workspace data.
     * Always contains at least the "STABLE" workspace.
     */
    Workspaces: Record<string, ProjectWorkspace>;

    /**
     * Custom files copied into every workspace of this project. Optional and
     * absent on projects created before the feature existed (treat as `[]`);
     * adding it needed no `SCHEMA_VERSION` bump.
     */
    CustomFiles?: CustomFile[];

    /**
     * Agent directives that apply to every workspace of this project.
     * Optional and absent on older projects (treat as `[]`); adding it needed
     * no `SCHEMA_VERSION` bump.
     */
    Directives?: AgentDirective[];

    /**
     * Optional "Role / relations" text per repository, keyed by repository
     * ID. Absent on older projects (treat as `{}`); adding it needed no
     * `SCHEMA_VERSION` bump.
     */
    RepositoryRoles?: Record<string, string>;

    /**
     * ISO 8601 timestamp of the most recent activity recorded against this
     * project (e.g. a branch push or workspace operation). Updated by
     * `ProjectManager.updateLastActivity()`. Does NOT affect `DateModified`.
     */
    LastActivity?: string;

    /** @see BaseStore.SchemaVersion for versioning policy. */
    SchemaVersion: number;
}

/**
 * Lightweight summary entry stored in the project index.
 */
export interface ProjectIndexEntry {
    /** Unique kebab-case project identifier. */
    Id: string;

    /** Human-readable display name. */
    Name: string;

    /**
     * ID of the store owning the project (`default` for the built-in store).
     * Set on entries returned by `ProjectManager.list()`; absent in the
     * default store's persisted index.
     */
    StoreId?: string;
}

/**
 * Top-level shape of the projects-index.json storage file.
 */
export interface ProjectIndex extends BaseStore {
    Projects: ProjectIndexEntry[];
}

```
###  Path: `/src/models/project/project.types.ts`

```ts
import type { BaseStore } from '../../storage/storage.types.js';
import type { CustomFile } from './custom-file.js';
import type { AgentDirective } from './directive.js';

/**
 * Represents a single workspace within a project.
 * Workspace IDs are uppercase alphabetic strings (e.g. "STABLE", "DEV").
 */
export interface ProjectWorkspace {
    /** Human-readable description of this workspace. */
    Description: string;

    /** ISO 8601 timestamp when this workspace was created. */
    DateCreated: string;

    /** ISO 8601 timestamp when this workspace was last modified. */
    DateModified: string;

    /** Optional free-text notes about this workspace. */
    Notes?: string;

    /**
     * Agent directives that apply to this workspace only. Optional; absent
     * means none. Travels with the workspace on rename. No `SCHEMA_VERSION`
     * bump was needed.
     */
    Directives?: AgentDirective[];
}

/**
 * Full project data. In the built-in default store it is the per-project JSON
 * file at `{STORAGE_FOLDER}/projects/{id}.json`; folder stores persist it in
 * their own layout. Persistence is delegated to the owning store backend
 * through `ProjectManager` and the store registry.
 */
export interface ProjectData {
    /** Unique kebab-case project identifier. */
    Id: string;

    /** Human-readable display name. */
    Name: string;

    /** Short description of the project. */
    Description: string;

    /** ISO 8601 timestamp when this project was created. */
    DateCreated: string;

    /** ISO 8601 timestamp when this project was last modified. */
    DateModified: string;

    /** Ordered list of repository IDs tracked by this project. */
    Repositories: string[];

    /**
     * Map of workspace ID to workspace data.
     * Always contains at least the "STABLE" workspace.
     */
    Workspaces: Record<string, ProjectWorkspace>;

    /**
     * Custom files copied into every workspace of this project. Optional and
     * absent on projects created before the feature existed (treat as `[]`);
     * adding it needed no `SCHEMA_VERSION` bump.
     */
    CustomFiles?: CustomFile[];

    /**
     * Agent directives that apply to every workspace of this project.
     * Optional and absent on older projects (treat as `[]`); adding it needed
     * no `SCHEMA_VERSION` bump.
     */
    Directives?: AgentDirective[];

    /**
     * Optional "Role / relations" text per repository, keyed by repository
     * ID. Absent on older projects (treat as `{}`); adding it needed no
     * `SCHEMA_VERSION` bump.
     */
    RepositoryRoles?: Record<string, string>;

    /**
     * ISO 8601 timestamp of the most recent activity recorded against this
     * project (e.g. a branch push or workspace operation). Updated by
     * `ProjectManager.updateLastActivity()`. Does NOT affect `DateModified`.
     */
    LastActivity?: string;

    /** @see BaseStore.SchemaVersion for versioning policy. */
    SchemaVersion: number;
}

/**
 * Lightweight summary entry stored in the project index.
 */
export interface ProjectIndexEntry {
    /** Unique kebab-case project identifier. */
    Id: string;

    /** Human-readable display name. */
    Name: string;

    /**
     * ID of the store owning the project (`default` for the built-in store).
     * Set on entries returned by `ProjectManager.list()`; absent in the
     * default store's persisted index.
     */
    StoreId?: string;
}

/**
 * Top-level shape of the projects-index.json storage file.
 */
export interface ProjectIndex extends BaseStore {
    Projects: ProjectIndexEntry[];
}

```
###  Path: `/src/models/project/repository-role.ts`

```ts
/**
 * Repository roles — an optional, owner-defined "Role / relations" text per
 * repository, stored on the project (`ProjectData.RepositoryRoles`, keyed by
 * repository ID) so one project's description of a repository never leaks
 * into another project.
 *
 * This module is pure (no filesystem access).
 */

import { normaliseSingleParagraph } from '../../utils/single-paragraph-text.js';

/** Maximum length of a repository role text, in characters. */
export const REPOSITORY_ROLE_MAX_LENGTH = 500;

/**
 * Validates and normalises a repository role.
 *
 * @param raw Raw user input.
 * @returns The normalised single-paragraph text, or `''` when the input is
 *   empty after trimming (meaning "clear the role").
 * @throws {Error} With a user-presentable message when the text is too long
 *   or contains generated-marker text.
 */
export function validateRepositoryRole(raw: string): string {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return '';
    }
    return normaliseSingleParagraph(raw, REPOSITORY_ROLE_MAX_LENGTH, 'Repository role');
}

```
###  Path: `/src/models/project/repository-role.ts`

```ts
/**
 * Repository roles — an optional, owner-defined "Role / relations" text per
 * repository, stored on the project (`ProjectData.RepositoryRoles`, keyed by
 * repository ID) so one project's description of a repository never leaks
 * into another project.
 *
 * This module is pure (no filesystem access).
 */

import { normaliseSingleParagraph } from '../../utils/single-paragraph-text.js';

/** Maximum length of a repository role text, in characters. */
export const REPOSITORY_ROLE_MAX_LENGTH = 500;

/**
 * Validates and normalises a repository role.
 *
 * @param raw Raw user input.
 * @returns The normalised single-paragraph text, or `''` when the input is
 *   empty after trimming (meaning "clear the role").
 * @throws {Error} With a user-presentable message when the text is too long
 *   or contains generated-marker text.
 */
export function validateRepositoryRole(raw: string): string {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return '';
    }
    return normaliseSingleParagraph(raw, REPOSITORY_ROLE_MAX_LENGTH, 'Repository role');
}

```
###  Path: `/src/models/repository/repository-file.manager.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../../config/config.types.js';
import { readJsonFile, writeJsonFile, FileNotFoundError } from '../../storage/json-storage.js';
import { NotFoundError } from '../../errors.js';
import type { BaseStore } from '../../storage/storage.types.js';
import type { RepositoryManager } from './repository.manager.js';
import { isValidKebabCase } from '../../utils/slug.js';
import { isLexicallyContained } from '../../utils/path-guard.js';
import {
    validateRepositoryFileInput,
    validateRepositoryFileSet,
    type RepositoryFile,
    type RepositoryFileInput,
} from './repository-file.js';

const REPOSITORY_FILES_SUBDIR = 'repository-files';
const SCHEMA_VERSION = 1;

/** Top-level shape of a per-repository `repository-files/{repoId}.json` store file. */
export interface RepositoryFileStore extends BaseStore {
    Files: RepositoryFile[];
}

const DEFAULT_STORE: RepositoryFileStore = { Files: [], SchemaVersion: SCHEMA_VERSION };

/**
 * Provides CRUD operations over the per-repository file store
 * (`{storageFolder}/repository-files/{repoId}.json`).
 *
 * Every public method is stateless — it re-reads the relevant store from disk
 * on each call so that concurrent writes from other processes are always
 * reflected. `repositories.json` is never read or written by this manager;
 * `repositoryManager` is used solely to validate that a given repository ID
 * exists before touching its file store.
 */
export class RepositoryFileManager {
    private readonly storeDir: string;

    constructor(
        private readonly config: AppConfig,
        private readonly repositoryManager: RepositoryManager,
    ) {
        this.storeDir = path.join(config.storageFolder, REPOSITORY_FILES_SUBDIR);
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private storeFilePath(repoId: string): string {
        return path.join(this.storeDir, `${repoId}.json`);
    }

    private load(repoId: string): RepositoryFileStore {
        try {
            return readJsonFile<RepositoryFileStore>(this.storeFilePath(repoId));
        } catch (err) {
            if (err instanceof FileNotFoundError) {
                // Spread DEFAULT_STORE and override Files with a fresh array so
                // that callers pushing to store.Files cannot accidentally mutate
                // the module-level constant across calls.
                return { ...DEFAULT_STORE, Files: [] };
            }
            throw err;
        }
    }

    private save(repoId: string, store: RepositoryFileStore): void {
        // `writeJsonFile` creates the `repository-files/` directory lazily.
        writeJsonFile(this.storeFilePath(repoId), store);
    }

    private now(): string {
        return new Date().toISOString();
    }

    private assertRepositoryExists(repoId: string, operationLabel: string): void {
        if (!this.repositoryManager.exists(repoId)) {
            throw new NotFoundError(`Cannot ${operationLabel}: repository with ID "${repoId}" does not exist.`);
        }
    }

    /**
     * Shared `load → findIndex → NotFoundError → mutate → save` sequence used
     * by `update()` and `remove()`.
     *
     * `fn` receives the existing file record and the full store (the latter so
     * a mutator can run the case-insensitive path-uniqueness check against
     * `store.Files` before returning the replacement record, inside the same
     * load/save cycle) and returns either the replacement record to persist in
     * its place, or `null` to delete it.
     *
     * @param repoId         The repository ID whose file store to mutate.
     * @param fileId         The file ID to mutate.
     * @param operationLabel Short, lowercase phrase describing the operation,
     *                       interpolated into the `NotFoundError` message as
     *                       `Cannot ${operationLabel}: ...`.
     * @param fn             Produces the replacement record, or `null` to remove it.
     *
     * @throws {NotFoundError} If the repository does not exist, or no file with
     *   the given ID exists in its store.
     */
    private mutate(
        repoId: string,
        fileId: string,
        operationLabel: string,
        fn: (existing: RepositoryFile, store: RepositoryFileStore) => RepositoryFile | null,
    ): RepositoryFile | null {
        this.assertRepositoryExists(repoId, operationLabel);

        const store = this.load(repoId);
        const index = store.Files.findIndex((f) => f.Id === fileId);

        if (index === -1) {
            throw new NotFoundError(`Cannot ${operationLabel}: file "${fileId}" does not exist in repository "${repoId}".`);
        }

        const result = fn(store.Files[index], store);
        if (result === null) {
            store.Files.splice(index, 1);
        } else {
            store.Files[index] = result;
        }
        this.save(repoId, store);
        return result;
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Returns the repository's files (empty array when none).
     *
     * @throws {NotFoundError} If the repository does not exist.
     */
    list(repoId: string): RepositoryFile[] {
        this.assertRepositoryExists(repoId, 'list files');
        return this.load(repoId).Files;
    }

    /**
     * Returns a single file by ID.
     *
     * @throws {NotFoundError} If the repository does not exist, or no file with
     *   the given ID exists in its store.
     */
    get(repoId: string, fileId: string): RepositoryFile {
        this.assertRepositoryExists(repoId, 'get file');
        const file = this.load(repoId).Files.find((f) => f.Id === fileId);
        if (!file) {
            throw new NotFoundError(`Cannot get file: file "${fileId}" does not exist in repository "${repoId}".`);
        }
        return file;
    }

    /**
     * Adds a file. Input is validated and normalised via
     * `validateRepositoryFileInput()`.
     *
     * @throws {NotFoundError} If the repository does not exist.
     * @throws {Error} If validation fails (message is user-presentable),
     *   including the 64-file count limit and the case-insensitive path
     *   uniqueness check.
     */
    add(repoId: string, input: RepositoryFileInput): RepositoryFile {
        this.assertRepositoryExists(repoId, 'add file');

        const store = this.load(repoId);
        const valid = validateRepositoryFileInput(input, store.Files);
        const now = this.now();
        const file: RepositoryFile = { Id: randomUUID(), ...valid, DateModified: now };

        store.Files = [...store.Files, file];
        this.save(repoId, store);
        return file;
    }

    /**
     * Replaces the editable fields of a file.
     *
     * @returns The previous and updated definitions, so the caller can clean
     *   up the old on-disk path when the location changed.
     * @throws {NotFoundError} If the repository does not exist, or no file with
     *   the given ID exists in its store.
     * @throws {Error} If validation fails. The case-insensitive path-uniqueness
     *   check runs against the store's other files inside the same load/save
     *   cycle as the rest of the mutation (via the shared `mutate()` helper).
     */
    update(repoId: string, fileId: string, input: RepositoryFileInput): { previous: RepositoryFile; updated: RepositoryFile } {
        let previous!: RepositoryFile;

        const updated = this.mutate(repoId, fileId, 'update file', (existing, store) => {
            previous = existing;
            const others = store.Files.filter((f) => f.Id !== fileId);
            const valid = validateRepositoryFileInput(input, others);
            return { Id: fileId, ...valid, DateModified: this.now() };
        });

        // `mutate()` only returns `null` when `fn` itself returns `null`, which
        // this callback never does — `updated` is always a `RepositoryFile` here.
        return { previous, updated: updated as RepositoryFile };
    }

    /**
     * Removes a file definition and returns it, so the caller can delete its
     * copy from the managed clone.
     *
     * @throws {NotFoundError} If the repository does not exist, or no file with
     *   the given ID exists in its store.
     */
    remove(repoId: string, fileId: string): RepositoryFile {
        let removed!: RepositoryFile;
        this.mutate(repoId, fileId, 'remove file', (existing) => {
            removed = existing;
            return null;
        });
        return removed;
    }

    /**
     * Replaces the entire file list for a repository in one write, used by
     * the import flow after a diff has been resolved. The full set is
     * validated and normalised via `validateRepositoryFileSet()` before
     * anything is written, so this is the one choke point every caller — the
     * import flow today, and any future caller — goes through; a rejected set
     * leaves the on-disk store untouched.
     *
     * @throws {NotFoundError} If the repository does not exist.
     * @throws {Error} If `files` fails `validateRepositoryFileSet()` (the
     *   64-file count cap, case-insensitive path uniqueness, or any per-file
     *   rule), with a user-presentable message naming the offending file.
     */
    replaceAll(repoId: string, files: RepositoryFile[]): void {
        this.assertRepositoryExists(repoId, 'replace files');
        const validated = validateRepositoryFileSet(files);
        const store = this.load(repoId);
        store.Files = validated;
        this.save(repoId, store);
    }

    /**
     * Deletes the repository's file store (`repository-files/{repoId}.json`),
     * used by the repository deletion cascade. A no-op when the store file
     * does not exist. Does not check whether the repository itself still
     * exists in `repositories.json` — the deletion cascade calls this during
     * or after removing the repository record.
     *
     * Unlike every other method, this one intentionally skips
     * `assertRepositoryExists()` (see the class docs), which is exactly what
     * every other method relies on to guarantee `repoId` is a
     * `isValidKebabCase()` value already persisted in `repositories.json` —
     * without that guarantee, an attacker-influenced `repoId` such as
     * `"../../../../some/other/store"` would resolve outside
     * `repository-files/` and delete an arbitrary `.json` file. `removeStore()`
     * therefore validates the format itself and, as a second, independent
     * layer, confirms the resolved path stays lexically contained under
     * `repository-files/` before ever touching the filesystem. Either check
     * failing is treated as a no-op (matching the "no-op when absent"
     * contract) rather than thrown, since a cascade caller has no further
     * action to take on a malformed ID.
     */
    removeStore(repoId: string): void {
        if (!isValidKebabCase(repoId)) {
            return;
        }

        const filePath = this.storeFilePath(repoId);
        if (!isLexicallyContained(path.resolve(filePath), path.resolve(this.storeDir))) {
            return;
        }

        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
    }
}

```
###  Path: `/src/models/repository/repository-file.manager.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../../config/config.types.js';
import { readJsonFile, writeJsonFile, FileNotFoundError } from '../../storage/json-storage.js';
import { NotFoundError } from '../../errors.js';
import type { BaseStore } from '../../storage/storage.types.js';
import type { RepositoryManager } from './repository.manager.js';
import { isValidKebabCase } from '../../utils/slug.js';
import { isLexicallyContained } from '../../utils/path-guard.js';
import {
    validateRepositoryFileInput,
    validateRepositoryFileSet,
    type RepositoryFile,
    type RepositoryFileInput,
} from './repository-file.js';

const REPOSITORY_FILES_SUBDIR = 'repository-files';
const SCHEMA_VERSION = 1;

/** Top-level shape of a per-repository `repository-files/{repoId}.json` store file. */
export interface RepositoryFileStore extends BaseStore {
    Files: RepositoryFile[];
}

const DEFAULT_STORE: RepositoryFileStore = { Files: [], SchemaVersion: SCHEMA_VERSION };

/**
 * Provides CRUD operations over the per-repository file store
 * (`{storageFolder}/repository-files/{repoId}.json`).
 *
 * Every public method is stateless — it re-reads the relevant store from disk
 * on each call so that concurrent writes from other processes are always
 * reflected. `repositories.json` is never read or written by this manager;
 * `repositoryManager` is used solely to validate that a given repository ID
 * exists before touching its file store.
 */
export class RepositoryFileManager {
    private readonly storeDir: string;

    constructor(
        private readonly config: AppConfig,
        private readonly repositoryManager: RepositoryManager,
    ) {
        this.storeDir = path.join(config.storageFolder, REPOSITORY_FILES_SUBDIR);
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private storeFilePath(repoId: string): string {
        return path.join(this.storeDir, `${repoId}.json`);
    }

    private load(repoId: string): RepositoryFileStore {
        try {
            return readJsonFile<RepositoryFileStore>(this.storeFilePath(repoId));
        } catch (err) {
            if (err instanceof FileNotFoundError) {
                // Spread DEFAULT_STORE and override Files with a fresh array so
                // that callers pushing to store.Files cannot accidentally mutate
                // the module-level constant across calls.
                return { ...DEFAULT_STORE, Files: [] };
            }
            throw err;
        }
    }

    private save(repoId: string, store: RepositoryFileStore): void {
        // `writeJsonFile` creates the `repository-files/` directory lazily.
        writeJsonFile(this.storeFilePath(repoId), store);
    }

    private now(): string {
        return new Date().toISOString();
    }

    private assertRepositoryExists(repoId: string, operationLabel: string): void {
        if (!this.repositoryManager.exists(repoId)) {
            throw new NotFoundError(`Cannot ${operationLabel}: repository with ID "${repoId}" does not exist.`);
        }
    }

    /**
     * Shared `load → findIndex → NotFoundError → mutate → save` sequence used
     * by `update()` and `remove()`.
     *
     * `fn` receives the existing file record and the full store (the latter so
     * a mutator can run the case-insensitive path-uniqueness check against
     * `store.Files` before returning the replacement record, inside the same
     * load/save cycle) and returns either the replacement record to persist in
     * its place, or `null` to delete it.
     *
     * @param repoId         The repository ID whose file store to mutate.
     * @param fileId         The file ID to mutate.
     * @param operationLabel Short, lowercase phrase describing the operation,
     *                       interpolated into the `NotFoundError` message as
     *                       `Cannot ${operationLabel}: ...`.
     * @param fn             Produces the replacement record, or `null` to remove it.
     *
     * @throws {NotFoundError} If the repository does not exist, or no file with
     *   the given ID exists in its store.
     */
    private mutate(
        repoId: string,
        fileId: string,
        operationLabel: string,
        fn: (existing: RepositoryFile, store: RepositoryFileStore) => RepositoryFile | null,
    ): RepositoryFile | null {
        this.assertRepositoryExists(repoId, operationLabel);

        const store = this.load(repoId);
        const index = store.Files.findIndex((f) => f.Id === fileId);

        if (index === -1) {
            throw new NotFoundError(`Cannot ${operationLabel}: file "${fileId}" does not exist in repository "${repoId}".`);
        }

        const result = fn(store.Files[index], store);
        if (result === null) {
            store.Files.splice(index, 1);
        } else {
            store.Files[index] = result;
        }
        this.save(repoId, store);
        return result;
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Returns the repository's files (empty array when none).
     *
     * @throws {NotFoundError} If the repository does not exist.
     */
    list(repoId: string): RepositoryFile[] {
        this.assertRepositoryExists(repoId, 'list files');
        return this.load(repoId).Files;
    }

    /**
     * Returns a single file by ID.
     *
     * @throws {NotFoundError} If the repository does not exist, or no file with
     *   the given ID exists in its store.
     */
    get(repoId: string, fileId: string): RepositoryFile {
        this.assertRepositoryExists(repoId, 'get file');
        const file = this.load(repoId).Files.find((f) => f.Id === fileId);
        if (!file) {
            throw new NotFoundError(`Cannot get file: file "${fileId}" does not exist in repository "${repoId}".`);
        }
        return file;
    }

    /**
     * Adds a file. Input is validated and normalised via
     * `validateRepositoryFileInput()`.
     *
     * @throws {NotFoundError} If the repository does not exist.
     * @throws {Error} If validation fails (message is user-presentable),
     *   including the 64-file count limit and the case-insensitive path
     *   uniqueness check.
     */
    add(repoId: string, input: RepositoryFileInput): RepositoryFile {
        this.assertRepositoryExists(repoId, 'add file');

        const store = this.load(repoId);
        const valid = validateRepositoryFileInput(input, store.Files);
        const now = this.now();
        const file: RepositoryFile = { Id: randomUUID(), ...valid, DateModified: now };

        store.Files = [...store.Files, file];
        this.save(repoId, store);
        return file;
    }

    /**
     * Replaces the editable fields of a file.
     *
     * @returns The previous and updated definitions, so the caller can clean
     *   up the old on-disk path when the location changed.
     * @throws {NotFoundError} If the repository does not exist, or no file with
     *   the given ID exists in its store.
     * @throws {Error} If validation fails. The case-insensitive path-uniqueness
     *   check runs against the store's other files inside the same load/save
     *   cycle as the rest of the mutation (via the shared `mutate()` helper).
     */
    update(repoId: string, fileId: string, input: RepositoryFileInput): { previous: RepositoryFile; updated: RepositoryFile } {
        let previous!: RepositoryFile;

        const updated = this.mutate(repoId, fileId, 'update file', (existing, store) => {
            previous = existing;
            const others = store.Files.filter((f) => f.Id !== fileId);
            const valid = validateRepositoryFileInput(input, others);
            return { Id: fileId, ...valid, DateModified: this.now() };
        });

        // `mutate()` only returns `null` when `fn` itself returns `null`, which
        // this callback never does — `updated` is always a `RepositoryFile` here.
        return { previous, updated: updated as RepositoryFile };
    }

    /**
     * Removes a file definition and returns it, so the caller can delete its
     * copy from the managed clone.
     *
     * @throws {NotFoundError} If the repository does not exist, or no file with
     *   the given ID exists in its store.
     */
    remove(repoId: string, fileId: string): RepositoryFile {
        let removed!: RepositoryFile;
        this.mutate(repoId, fileId, 'remove file', (existing) => {
            removed = existing;
            return null;
        });
        return removed;
    }

    /**
     * Replaces the entire file list for a repository in one write, used by
     * the import flow after a diff has been resolved. The full set is
     * validated and normalised via `validateRepositoryFileSet()` before
     * anything is written, so this is the one choke point every caller — the
     * import flow today, and any future caller — goes through; a rejected set
     * leaves the on-disk store untouched.
     *
     * @throws {NotFoundError} If the repository does not exist.
     * @throws {Error} If `files` fails `validateRepositoryFileSet()` (the
     *   64-file count cap, case-insensitive path uniqueness, or any per-file
     *   rule), with a user-presentable message naming the offending file.
     */
    replaceAll(repoId: string, files: RepositoryFile[]): void {
        this.assertRepositoryExists(repoId, 'replace files');
        const validated = validateRepositoryFileSet(files);
        const store = this.load(repoId);
        store.Files = validated;
        this.save(repoId, store);
    }

    /**
     * Deletes the repository's file store (`repository-files/{repoId}.json`),
     * used by the repository deletion cascade. A no-op when the store file
     * does not exist. Does not check whether the repository itself still
     * exists in `repositories.json` — the deletion cascade calls this during
     * or after removing the repository record.
     *
     * Unlike every other method, this one intentionally skips
     * `assertRepositoryExists()` (see the class docs), which is exactly what
     * every other method relies on to guarantee `repoId` is a
     * `isValidKebabCase()` value already persisted in `repositories.json` —
     * without that guarantee, an attacker-influenced `repoId` such as
     * `"../../../../some/other/store"` would resolve outside
     * `repository-files/` and delete an arbitrary `.json` file. `removeStore()`
     * therefore validates the format itself and, as a second, independent
     * layer, confirms the resolved path stays lexically contained under
     * `repository-files/` before ever touching the filesystem. Either check
     * failing is treated as a no-op (matching the "no-op when absent"
     * contract) rather than thrown, since a cascade caller has no further
     * action to take on a malformed ID.
     */
    removeStore(repoId: string): void {
        if (!isValidKebabCase(repoId)) {
            return;
        }

        const filePath = this.storeFilePath(repoId);
        if (!isLexicallyContained(path.resolve(filePath), path.resolve(this.storeDir))) {
            return;
        }

        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
    }
}

```
###  Path: `/src/models/repository/repository-file.ts`

```ts
/**
 * Repository Files — small per-repository files (e.g. wrapper scripts) that
 * Paralizer syncs through git into each repository's `.workspace/files/`
 * folder (Milestone 2).
 *
 * This module is pure (no filesystem access): it holds the type and the
 * input validation/normalisation rules shared by `RepositoryFileManager`
 * (validation on save) and later orchestration modules (folder-side read/write,
 * hashing). It builds on the generic, scope-neutral rules in
 * `../file-definition.ts` the same way `../project/custom-file.ts` does for
 * project-level custom files.
 */

import {
    checkPathSegment,
    joinRelativePath,
    normaliseDirectory,
    validateDescription,
    validateFileContent,
    validateLabel,
    isExecutableFile,
    FILE_DEFINITION_MAX_CONTENT_BYTES,
    FILE_DEFINITION_MAX_LABEL_LENGTH,
    FILE_DEFINITION_MAX_DESCRIPTION_LENGTH,
} from '../file-definition.js';

/** Maximum UTF-8 size of a repository file's content, in bytes. */
export const REPOSITORY_FILE_MAX_CONTENT_BYTES = FILE_DEFINITION_MAX_CONTENT_BYTES;

/** Maximum length of a label. */
export const REPOSITORY_FILE_MAX_LABEL_LENGTH = FILE_DEFINITION_MAX_LABEL_LENGTH;

/** Maximum length of a description. */
export const REPOSITORY_FILE_MAX_DESCRIPTION_LENGTH = FILE_DEFINITION_MAX_DESCRIPTION_LENGTH;

/**
 * Maximum number of repository files a single repository may hold. Bounds the
 * cost of parsing a repository's file store on every `RepositoryFileManager`
 * call and the folder-side hash/diff work in later work packages.
 */
export const REPOSITORY_FILE_MAX_COUNT = 64;

/**
 * Path segments (compared case-insensitively, at any depth) that are reserved
 * inside the `.workspace/files/` folder and may not appear in a repository
 * file's `Directory` or `FileName`.
 */
export const RESERVED_REPOSITORY_FILE_SEGMENTS: readonly string[] = ['.git'];

/** A single repository file definition, stored per-repository in `repository-files/{repoId}.json`. */
export interface RepositoryFile {
    /** Stable unique identifier (UUID), machine-local. Never written to `info.json`. */
    Id: string;

    /**
     * Directory relative to the repository's `.workspace/files/` folder, using
     * `/` separators and no leading/trailing slash. Empty string means the
     * `files/` root itself.
     */
    Directory: string;

    /** File name including extension. Never contains a path separator. */
    FileName: string;

    /** Short human-readable label. */
    Label: string;

    /** Description of what the file is for. May be empty. */
    Description: string;

    /** UTF-8 text content written verbatim (apart from the line-ending policy). */
    Content: string;

    /**
     * Whether the file must carry the POSIX executable bit when committed.
     * Explicit (not heuristic-only like `CustomFile`), because the heuristic
     * is unreliable to round-trip through git on Windows.
     */
    Executable: boolean;

    /** Whether the file is listed in the generated workspace `AGENTS.md`. Default `false`. */
    ListInAgents: boolean;

    /** ISO 8601 timestamp of the last change. Machine-local; not hashed. */
    DateModified: string;
}

/** Mutable user-supplied fields of a repository file. */
export interface RepositoryFileInput {
    Directory: string;
    FileName: string;
    Label: string;
    Description: string;
    Content: string;

    /**
     * Explicit executable flag. When omitted, defaults from
     * `isExecutableFile(FileName, Content)`.
     */
    Executable?: boolean;

    ListInAgents: boolean;
}

/** Builds the `.workspace/files/`-relative path (`dir/name`) of a repository file. */
export function repositoryFileRelativePath(file: Pick<RepositoryFile, 'Directory' | 'FileName'>): string {
    return joinRelativePath(file.Directory, file.FileName);
}

/**
 * Validates and normalises user input for a repository file.
 *
 * Containment and safety rules: the path is relative to the repository's
 * `.workspace/files/` folder; absolute paths, drive letters, empty/`.`/`..`
 * segments and separators in the file name are all rejected via the shared
 * `file-definition.ts` rules. The `.git` segment (see
 * `RESERVED_REPOSITORY_FILE_SEGMENTS`) is rejected at any depth, compared
 * case-insensitively. Collision rule: the path must not equal another
 * repository file's path (case-insensitive, for cross-OS safety).
 *
 * @param input  Raw input.
 * @param others The repository's other files (exclude the one being edited).
 * @returns The normalised input, with `Executable` resolved to a definite boolean.
 * @throws {Error} With a user-presentable message on the first violation,
 *   including when `others.length` is already at `REPOSITORY_FILE_MAX_COUNT`.
 */
export function validateRepositoryFileInput(
    input: RepositoryFileInput,
    others: readonly RepositoryFile[],
): Omit<RepositoryFileInput, 'Executable'> & { Executable: boolean } {
    if (others.length >= REPOSITORY_FILE_MAX_COUNT) {
        throw new Error(`A repository can hold at most ${REPOSITORY_FILE_MAX_COUNT} files.`);
    }

    const label = validateLabel(input.Label, REPOSITORY_FILE_MAX_LABEL_LENGTH);
    const description = validateDescription(input.Description, REPOSITORY_FILE_MAX_DESCRIPTION_LENGTH);
    const fileName = input.FileName.trim();
    const rawDirectory = input.Directory.trim().replace(/\\/g, '/');

    if (fileName === '') throw new Error('File name is required.');
    if (/[\\/]/.test(fileName)) {
        throw new Error('File name must not contain path separators — use the directory field for the location.');
    }
    const nameProblem = checkPathSegment(fileName, 'File name');
    if (nameProblem) throw new Error(nameProblem);

    if (rawDirectory.startsWith('/') || /^[a-zA-Z]:/.test(rawDirectory)) {
        throw new Error('Directory must be relative to the `.workspace/files/` folder (no leading "/" or drive letter).');
    }
    const directory = normaliseDirectory(rawDirectory);
    if (directory !== '') {
        for (const segment of directory.split('/')) {
            const problem = checkPathSegment(segment, 'Directory');
            if (problem) throw new Error(problem);
        }
    }

    const allSegments = directory === '' ? [fileName] : [...directory.split('/'), fileName];
    const reservedHit = allSegments.find((segment) =>
        RESERVED_REPOSITORY_FILE_SEGMENTS.some((reserved) => reserved.toLowerCase() === segment.toLowerCase()),
    );
    if (reservedHit !== undefined) {
        throw new Error(`"${reservedHit}" is a reserved path segment and cannot be used inside the \`.workspace/files/\` folder.`);
    }

    const relPath = repositoryFileRelativePath({ Directory: directory, FileName: fileName });
    const lowerPath = relPath.toLowerCase();

    if (others.some((o) => repositoryFileRelativePath(o).toLowerCase() === lowerPath)) {
        throw new Error(`Another file already uses the path "${relPath}" in the \`.workspace/files/\` folder.`);
    }

    validateFileContent(input.Content, REPOSITORY_FILE_MAX_CONTENT_BYTES);

    const executable = input.Executable === undefined
        ? isExecutableFile(fileName, input.Content)
        : input.Executable === true;

    return {
        Directory: directory,
        FileName: fileName,
        Label: label,
        Description: description,
        Content: input.Content,
        Executable: executable,
        ListInAgents: input.ListInAgents === true,
    };
}

/**
 * Validates and normalises a complete repository file set in one pass, by
 * folding `validateRepositoryFileInput()` over `files` in order — each file is
 * validated against the already-normalised files that precede it, so the
 * count cap, case-insensitive path uniqueness, and every per-file rule
 * (segment/reserved-name, label/description length, content) all run exactly
 * as they do for a single `add()`/`update()` call. This is the one function
 * every set-level mutator (currently only `RepositoryFileManager.replaceAll()`)
 * must validate through, so the per-file rules can never drift between a
 * single add/update and a bulk replace.
 *
 * @param files The full candidate file set (e.g. the result of resolving an
 *   import diff), in any order. Order matters only for which file "wins" the
 *   offending-path slot in a duplicate-path error message.
 * @returns The normalised files, in the same order as `files`, with each
 *   file's `Id` and `DateModified` preserved unchanged from the input.
 * @throws {Error} On the first violation, with the message from
 *   `validateRepositoryFileInput()` prefixed with `File "<path>": `, where
 *   `<path>` is the offending file's own (pre-normalisation) relative path.
 */
export function validateRepositoryFileSet(files: readonly RepositoryFile[]): RepositoryFile[] {
    const normalised: RepositoryFile[] = [];

    for (const file of files) {
        const rawPath = repositoryFileRelativePath(file);
        try {
            const input: RepositoryFileInput = {
                Directory: file.Directory,
                FileName: file.FileName,
                Label: file.Label,
                Description: file.Description,
                Content: file.Content,
                Executable: file.Executable,
                ListInAgents: file.ListInAgents,
            };
            const valid = validateRepositoryFileInput(input, normalised);
            normalised.push({
                Id: file.Id,
                ...valid,
                DateModified: file.DateModified,
            });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            throw new Error(`File "${rawPath}": ${message}`);
        }
    }

    return normalised;
}

/**
 * Checks a file's `Label`/`Description` against the same rules
 * `validateRepositoryFileInput()` enforces, without the path/content/count
 * checks that require the full input and the sibling file list.
 *
 * Reuses `validateLabel()`/`validateDescription()` directly (rather than
 * re-deriving their rules) so this helper can never drift from the rules
 * `validateRepositoryFileInput()` and `validateRepositoryFileSet()` enforce.
 *
 * @param meta The metadata fields to check.
 * @returns `undefined` when both fields are valid, otherwise the first
 *   violation's error message (label is checked before description).
 */
export function repositoryFileMetadataProblem(meta: { Label: string; Description: string }): string | undefined {
    try {
        validateLabel(meta.Label, REPOSITORY_FILE_MAX_LABEL_LENGTH);
        validateDescription(meta.Description, REPOSITORY_FILE_MAX_DESCRIPTION_LENGTH);
        return undefined;
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}

```
###  Path: `/src/models/repository/repository-file.ts`

```ts
/**
 * Repository Files — small per-repository files (e.g. wrapper scripts) that
 * Paralizer syncs through git into each repository's `.workspace/files/`
 * folder (Milestone 2).
 *
 * This module is pure (no filesystem access): it holds the type and the
 * input validation/normalisation rules shared by `RepositoryFileManager`
 * (validation on save) and later orchestration modules (folder-side read/write,
 * hashing). It builds on the generic, scope-neutral rules in
 * `../file-definition.ts` the same way `../project/custom-file.ts` does for
 * project-level custom files.
 */

import {
    checkPathSegment,
    joinRelativePath,
    normaliseDirectory,
    validateDescription,
    validateFileContent,
    validateLabel,
    isExecutableFile,
    FILE_DEFINITION_MAX_CONTENT_BYTES,
    FILE_DEFINITION_MAX_LABEL_LENGTH,
    FILE_DEFINITION_MAX_DESCRIPTION_LENGTH,
} from '../file-definition.js';

/** Maximum UTF-8 size of a repository file's content, in bytes. */
export const REPOSITORY_FILE_MAX_CONTENT_BYTES = FILE_DEFINITION_MAX_CONTENT_BYTES;

/** Maximum length of a label. */
export const REPOSITORY_FILE_MAX_LABEL_LENGTH = FILE_DEFINITION_MAX_LABEL_LENGTH;

/** Maximum length of a description. */
export const REPOSITORY_FILE_MAX_DESCRIPTION_LENGTH = FILE_DEFINITION_MAX_DESCRIPTION_LENGTH;

/**
 * Maximum number of repository files a single repository may hold. Bounds the
 * cost of parsing a repository's file store on every `RepositoryFileManager`
 * call and the folder-side hash/diff work in later work packages.
 */
export const REPOSITORY_FILE_MAX_COUNT = 64;

/**
 * Path segments (compared case-insensitively, at any depth) that are reserved
 * inside the `.workspace/files/` folder and may not appear in a repository
 * file's `Directory` or `FileName`.
 */
export const RESERVED_REPOSITORY_FILE_SEGMENTS: readonly string[] = ['.git'];

/** A single repository file definition, stored per-repository in `repository-files/{repoId}.json`. */
export interface RepositoryFile {
    /** Stable unique identifier (UUID), machine-local. Never written to `info.json`. */
    Id: string;

    /**
     * Directory relative to the repository's `.workspace/files/` folder, using
     * `/` separators and no leading/trailing slash. Empty string means the
     * `files/` root itself.
     */
    Directory: string;

    /** File name including extension. Never contains a path separator. */
    FileName: string;

    /** Short human-readable label. */
    Label: string;

    /** Description of what the file is for. May be empty. */
    Description: string;

    /** UTF-8 text content written verbatim (apart from the line-ending policy). */
    Content: string;

    /**
     * Whether the file must carry the POSIX executable bit when committed.
     * Explicit (not heuristic-only like `CustomFile`), because the heuristic
     * is unreliable to round-trip through git on Windows.
     */
    Executable: boolean;

    /** Whether the file is listed in the generated workspace `AGENTS.md`. Default `false`. */
    ListInAgents: boolean;

    /** ISO 8601 timestamp of the last change. Machine-local; not hashed. */
    DateModified: string;
}

/** Mutable user-supplied fields of a repository file. */
export interface RepositoryFileInput {
    Directory: string;
    FileName: string;
    Label: string;
    Description: string;
    Content: string;

    /**
     * Explicit executable flag. When omitted, defaults from
     * `isExecutableFile(FileName, Content)`.
     */
    Executable?: boolean;

    ListInAgents: boolean;
}

/** Builds the `.workspace/files/`-relative path (`dir/name`) of a repository file. */
export function repositoryFileRelativePath(file: Pick<RepositoryFile, 'Directory' | 'FileName'>): string {
    return joinRelativePath(file.Directory, file.FileName);
}

/**
 * Validates and normalises user input for a repository file.
 *
 * Containment and safety rules: the path is relative to the repository's
 * `.workspace/files/` folder; absolute paths, drive letters, empty/`.`/`..`
 * segments and separators in the file name are all rejected via the shared
 * `file-definition.ts` rules. The `.git` segment (see
 * `RESERVED_REPOSITORY_FILE_SEGMENTS`) is rejected at any depth, compared
 * case-insensitively. Collision rule: the path must not equal another
 * repository file's path (case-insensitive, for cross-OS safety).
 *
 * @param input  Raw input.
 * @param others The repository's other files (exclude the one being edited).
 * @returns The normalised input, with `Executable` resolved to a definite boolean.
 * @throws {Error} With a user-presentable message on the first violation,
 *   including when `others.length` is already at `REPOSITORY_FILE_MAX_COUNT`.
 */
export function validateRepositoryFileInput(
    input: RepositoryFileInput,
    others: readonly RepositoryFile[],
): Omit<RepositoryFileInput, 'Executable'> & { Executable: boolean } {
    if (others.length >= REPOSITORY_FILE_MAX_COUNT) {
        throw new Error(`A repository can hold at most ${REPOSITORY_FILE_MAX_COUNT} files.`);
    }

    const label = validateLabel(input.Label, REPOSITORY_FILE_MAX_LABEL_LENGTH);
    const description = validateDescription(input.Description, REPOSITORY_FILE_MAX_DESCRIPTION_LENGTH);
    const fileName = input.FileName.trim();
    const rawDirectory = input.Directory.trim().replace(/\\/g, '/');

    if (fileName === '') throw new Error('File name is required.');
    if (/[\\/]/.test(fileName)) {
        throw new Error('File name must not contain path separators — use the directory field for the location.');
    }
    const nameProblem = checkPathSegment(fileName, 'File name');
    if (nameProblem) throw new Error(nameProblem);

    if (rawDirectory.startsWith('/') || /^[a-zA-Z]:/.test(rawDirectory)) {
        throw new Error('Directory must be relative to the `.workspace/files/` folder (no leading "/" or drive letter).');
    }
    const directory = normaliseDirectory(rawDirectory);
    if (directory !== '') {
        for (const segment of directory.split('/')) {
            const problem = checkPathSegment(segment, 'Directory');
            if (problem) throw new Error(problem);
        }
    }

    const allSegments = directory === '' ? [fileName] : [...directory.split('/'), fileName];
    const reservedHit = allSegments.find((segment) =>
        RESERVED_REPOSITORY_FILE_SEGMENTS.some((reserved) => reserved.toLowerCase() === segment.toLowerCase()),
    );
    if (reservedHit !== undefined) {
        throw new Error(`"${reservedHit}" is a reserved path segment and cannot be used inside the \`.workspace/files/\` folder.`);
    }

    const relPath = repositoryFileRelativePath({ Directory: directory, FileName: fileName });
    const lowerPath = relPath.toLowerCase();

    if (others.some((o) => repositoryFileRelativePath(o).toLowerCase() === lowerPath)) {
        throw new Error(`Another file already uses the path "${relPath}" in the \`.workspace/files/\` folder.`);
    }

    validateFileContent(input.Content, REPOSITORY_FILE_MAX_CONTENT_BYTES);

    const executable = input.Executable === undefined
        ? isExecutableFile(fileName, input.Content)
        : input.Executable === true;

    return {
        Directory: directory,
        FileName: fileName,
        Label: label,
        Description: description,
        Content: input.Content,
        Executable: executable,
        ListInAgents: input.ListInAgents === true,
    };
}

/**
 * Validates and normalises a complete repository file set in one pass, by
 * folding `validateRepositoryFileInput()` over `files` in order — each file is
 * validated against the already-normalised files that precede it, so the
 * count cap, case-insensitive path uniqueness, and every per-file rule
 * (segment/reserved-name, label/description length, content) all run exactly
 * as they do for a single `add()`/`update()` call. This is the one function
 * every set-level mutator (currently only `RepositoryFileManager.replaceAll()`)
 * must validate through, so the per-file rules can never drift between a
 * single add/update and a bulk replace.
 *
 * @param files The full candidate file set (e.g. the result of resolving an
 *   import diff), in any order. Order matters only for which file "wins" the
 *   offending-path slot in a duplicate-path error message.
 * @returns The normalised files, in the same order as `files`, with each
 *   file's `Id` and `DateModified` preserved unchanged from the input.
 * @throws {Error} On the first violation, with the message from
 *   `validateRepositoryFileInput()` prefixed with `File "<path>": `, where
 *   `<path>` is the offending file's own (pre-normalisation) relative path.
 */
export function validateRepositoryFileSet(files: readonly RepositoryFile[]): RepositoryFile[] {
    const normalised: RepositoryFile[] = [];

    for (const file of files) {
        const rawPath = repositoryFileRelativePath(file);
        try {
            const input: RepositoryFileInput = {
                Directory: file.Directory,
                FileName: file.FileName,
                Label: file.Label,
                Description: file.Description,
                Content: file.Content,
                Executable: file.Executable,
                ListInAgents: file.ListInAgents,
            };
            const valid = validateRepositoryFileInput(input, normalised);
            normalised.push({
                Id: file.Id,
                ...valid,
                DateModified: file.DateModified,
            });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            throw new Error(`File "${rawPath}": ${message}`);
        }
    }

    return normalised;
}

/**
 * Checks a file's `Label`/`Description` against the same rules
 * `validateRepositoryFileInput()` enforces, without the path/content/count
 * checks that require the full input and the sibling file list.
 *
 * Reuses `validateLabel()`/`validateDescription()` directly (rather than
 * re-deriving their rules) so this helper can never drift from the rules
 * `validateRepositoryFileInput()` and `validateRepositoryFileSet()` enforce.
 *
 * @param meta The metadata fields to check.
 * @returns `undefined` when both fields are valid, otherwise the first
 *   violation's error message (label is checked before description).
 */
export function repositoryFileMetadataProblem(meta: { Label: string; Description: string }): string | undefined {
    try {
        validateLabel(meta.Label, REPOSITORY_FILE_MAX_LABEL_LENGTH);
        validateDescription(meta.Description, REPOSITORY_FILE_MAX_DESCRIPTION_LENGTH);
        return undefined;
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}

```
###  Path: `/src/models/repository/repository.manager.ts`

```ts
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

```
###  Path: `/src/models/repository/repository.manager.ts`

```ts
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

```
###  Path: `/src/models/repository/repository.types.ts`

```ts
import type { BaseStore } from '../../storage/storage.types.js';

/**
 * Represents a single tracked Git repository.
 */
export interface Repository {
    /** Unique kebab-case identifier, inferred from URL when not provided explicitly. */
    Id: string;

    /** Human-readable display name. */
    Name: string;

    /** Remote Git URL (HTTPS or SSH). */
    Url: string;

    /**
     * Transient flag set by `RepositoryManager.add()` when embedded credentials
     * were stripped from the URL before storage. Not persisted to
     * `repositories.json`.
     *
     * Uses camelCase (not PascalCase like the persisted fields above) to signal
     * that this property is runtime-only and excluded from the data schema.
     */
    credentialsStripped?: boolean;

    /**
     * ISO 8601 timestamp of the last manual status refresh triggered from the
     * repository detail view. Written by `RepositoryManager.touchRefreshTimestamp()`.
     * Undefined when the repository has never been manually refreshed.
     */
    LastRefreshedAt?: string;

    /**
     * References the `id` of a {@link GitCredentialEntry} in `AppConfig.gitCredentials`.
     * When set, the tool uses that credential exclusively for this repository.
     * When absent, the tool falls back to auto-selecting a credential by host match.
     */
    CredentialId?: string;

    /**
     * Optional, user-entered, short human-readable description of the
     * repository. Trimmed and capped at `MAX_REPOSITORY_DESCRIPTION_LENGTH`
     * (see `config.constants.ts`) by `RepositoryManager.add()`/`.update()`.
     * Absent when never set, or after being cleared via an empty string.
     */
    Description?: string;

    /**
     * Opt-in per-repository `.workspace/info.json` sync settings. Absent when
     * info sync has never been configured for this repository. Set/cleared
     * via `RepositoryManager.setInfoSyncSettings()`, and updated after a
     * successful sync write via `RepositoryManager.recordInfoSyncWrite()`.
     */
    InfoSync?: RepositoryInfoSyncSettings;
}

/**
 * Machine-local settings governing the opt-in `.workspace/info.json` sync for
 * a single repository. Grouped under `Repository.InfoSync` (rather than flat
 * fields on `Repository`) so that future machine-local sync settings have a
 * single home and a single field to destructure away when clearing.
 */
export interface RepositoryInfoSyncSettings {
    /** Whether the `.workspace/info.json` sync is enabled for this repository. */
    Enabled: boolean;

    /**
     * Hash of the `.workspace/info.json` content as of the most recent sync
     * write performed by the tool, used for hash-based direction detection.
     * Absent until the first successful sync write.
     */
    LastWrittenHash?: string;

    /**
     * ISO 8601 timestamp of the most recent sync write performed by the tool.
     * Absent until the first successful sync write.
     */
    LastSyncedAt?: string;
}

/**
 * Top-level shape of the repositories.json storage file.
 */
export interface RepositoryStore extends BaseStore {
    Repositories: Repository[];
}

```
###  Path: `/src/models/repository/repository.types.ts`

```ts
import type { BaseStore } from '../../storage/storage.types.js';

/**
 * Represents a single tracked Git repository.
 */
export interface Repository {
    /** Unique kebab-case identifier, inferred from URL when not provided explicitly. */
    Id: string;

    /** Human-readable display name. */
    Name: string;

    /** Remote Git URL (HTTPS or SSH). */
    Url: string;

    /**
     * Transient flag set by `RepositoryManager.add()` when embedded credentials
     * were stripped from the URL before storage. Not persisted to
     * `repositories.json`.
     *
     * Uses camelCase (not PascalCase like the persisted fields above) to signal
     * that this property is runtime-only and excluded from the data schema.
     */
    credentialsStripped?: boolean;

    /**
     * ISO 8601 timestamp of the last manual status refresh triggered from the
     * repository detail view. Written by `RepositoryManager.touchRefreshTimestamp()`.
     * Undefined when the repository has never been manually refreshed.
     */
    LastRefreshedAt?: string;

    /**
     * References the `id` of a {@link GitCredentialEntry} in `AppConfig.gitCredentials`.
     * When set, the tool uses that credential exclusively for this repository.
     * When absent, the tool falls back to auto-selecting a credential by host match.
     */
    CredentialId?: string;

    /**
     * Optional, user-entered, short human-readable description of the
     * repository. Trimmed and capped at `MAX_REPOSITORY_DESCRIPTION_LENGTH`
     * (see `config.constants.ts`) by `RepositoryManager.add()`/`.update()`.
     * Absent when never set, or after being cleared via an empty string.
     */
    Description?: string;

    /**
     * Opt-in per-repository `.workspace/info.json` sync settings. Absent when
     * info sync has never been configured for this repository. Set/cleared
     * via `RepositoryManager.setInfoSyncSettings()`, and updated after a
     * successful sync write via `RepositoryManager.recordInfoSyncWrite()`.
     */
    InfoSync?: RepositoryInfoSyncSettings;
}

/**
 * Machine-local settings governing the opt-in `.workspace/info.json` sync for
 * a single repository. Grouped under `Repository.InfoSync` (rather than flat
 * fields on `Repository`) so that future machine-local sync settings have a
 * single home and a single field to destructure away when clearing.
 */
export interface RepositoryInfoSyncSettings {
    /** Whether the `.workspace/info.json` sync is enabled for this repository. */
    Enabled: boolean;

    /**
     * Hash of the `.workspace/info.json` content as of the most recent sync
     * write performed by the tool, used for hash-based direction detection.
     * Absent until the first successful sync write.
     */
    LastWrittenHash?: string;

    /**
     * ISO 8601 timestamp of the most recent sync write performed by the tool.
     * Absent until the first successful sync write.
     */
    LastSyncedAt?: string;
}

/**
 * Top-level shape of the repositories.json storage file.
 */
export interface RepositoryStore extends BaseStore {
    Repositories: Repository[];
}

```
###  Path: `/src/models/store/default-project-store.ts`

```ts
/**
 * The built-in project store: `{storageFolder}/projects-index.json` plus
 * `{storageFolder}/projects/{id}.json`.
 *
 * This is the persistence code formerly private to `ProjectManager`, with the
 * same files, bytes and index semantics. Machine-local state (`LastActivity`,
 * workspace `Notes`) lives inline in the project file.
 *
 * `ProjectManager` reaches this class through the store registry; it no longer
 * keeps its own copies of the index constants and helpers.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../../config/config.types.js';
import { readJsonFile, writeJsonFile, FileNotFoundError } from '../../storage/json-storage.js';
import { isValidKebabCase } from '../../utils/slug.js';
import { hasOwnKey } from '../../utils/own-property.js';
import { NotFoundError } from '../../errors.js';
import type { ProjectData, ProjectIndex } from '../project/project.types.js';
import type { ProjectStoreBackend, ProjectStoreListResult } from './project-store-backend.js';
import {
    DEFAULT_STORE_ID,
    type BackendStatus,
    type ProjectLocalState,
    type ProjectLocalStatePatch,
    type StoreKind,
} from './store.types.js';

const INDEX_FILE = 'projects-index.json';
const PROJECTS_SUBDIR = 'projects';
const SCHEMA_VERSION = 1;

export class DefaultProjectStore implements ProjectStoreBackend {
    readonly storeId = DEFAULT_STORE_ID;
    readonly kind: StoreKind = 'default';

    private readonly storageFolder: string;
    private readonly indexPath: string;
    private readonly projectsDir: string;

    constructor(config: Pick<AppConfig, 'storageFolder'>) {
        this.storageFolder = config.storageFolder;
        this.indexPath = path.join(config.storageFolder, INDEX_FILE);
        this.projectsDir = path.join(config.storageFolder, PROJECTS_SUBDIR);
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private loadIndex(): ProjectIndex {
        try {
            return readJsonFile<ProjectIndex>(this.indexPath);
        } catch (err) {
            if (err instanceof FileNotFoundError) {
                return { Projects: [], SchemaVersion: SCHEMA_VERSION };
            }
            throw err;
        }
    }

    private saveIndex(index: ProjectIndex): void {
        writeJsonFile(this.indexPath, index);
    }

    /** Builds the project file path. The ID must already be validated. */
    private projectFilePath(id: string): string {
        return path.join(this.projectsDir, `${id}.json`);
    }

    private assertValidId(id: string, action: string): void {
        if (!isValidKebabCase(id)) {
            throw new Error(`Cannot ${action}: invalid project ID "${id}".`);
        }
    }

    private load(id: string): ProjectData | undefined {
        if (!isValidKebabCase(id)) {
            return undefined;
        }
        try {
            return readJsonFile<ProjectData>(this.projectFilePath(id));
        } catch (err) {
            if (err instanceof FileNotFoundError) {
                return undefined;
            }
            throw err;
        }
    }

    // -------------------------------------------------------------------------
    // ProjectStoreBackend
    // -------------------------------------------------------------------------

    list(): ProjectStoreListResult {
        return { entries: this.loadIndex().Projects, problems: [] };
    }

    has(id: string): boolean {
        if (!isValidKebabCase(id)) {
            return false;
        }
        return this.loadIndex().Projects.some((p) => p.Id === id) || fs.existsSync(this.projectFilePath(id));
    }

    read(id: string): ProjectData | undefined {
        return this.load(id);
    }

    /**
     * Saves the project file. A project whose file did not exist yet is added
     * to the index; for an existing one the index entry's `Name` is synced
     * when it differs (the index is rewritten only then).
     */
    write(data: ProjectData): void {
        this.assertValidId(data.Id, 'write project');
        const filePath = this.projectFilePath(data.Id);
        const isNew = !fs.existsSync(filePath);
        writeJsonFile(filePath, data);

        const index = this.loadIndex();
        const entry = index.Projects.find((p) => p.Id === data.Id);
        if (isNew) {
            if (!entry) {
                index.Projects.push({ Id: data.Id, Name: data.Name });
                this.saveIndex(index);
            }
        } else if (entry && entry.Name !== data.Name) {
            entry.Name = data.Name;
            this.saveIndex(index);
        }
    }

    readLocalState(id: string): ProjectLocalState {
        const project = this.load(id);
        const notes: Record<string, string> = {};
        if (project) {
            for (const [wid, ws] of Object.entries(project.Workspaces ?? {})) {
                if (typeof ws.Notes === 'string') {
                    notes[wid] = ws.Notes;
                }
            }
        }
        const state: ProjectLocalState = { Notes: notes };
        if (project?.LastActivity !== undefined) {
            state.LastActivity = project.LastActivity;
        }
        return state;
    }

    writeLocalState(id: string, patch: ProjectLocalStatePatch): void {
        this.assertValidId(id, 'write local state');
        const project = this.load(id);
        if (!project) {
            return;
        }

        let changed = false;

        if (patch.LastActivity !== undefined && project.LastActivity !== patch.LastActivity) {
            project.LastActivity = patch.LastActivity;
            changed = true;
        }

        if (patch.Notes) {
            // Deletions first so a re-key patch never reads its own write.
            const entries = Object.entries(patch.Notes);
            for (const [wid, note] of entries) {
                if (note === null && hasOwnKey(project.Workspaces, wid)) {
                    const ws = project.Workspaces[wid];
                    if (hasOwnKey(ws, 'Notes')) {
                        delete ws.Notes;
                        changed = true;
                    }
                }
            }
            for (const [wid, note] of entries) {
                if (typeof note === 'string' && hasOwnKey(project.Workspaces, wid)) {
                    const ws = project.Workspaces[wid];
                    if (ws.Notes !== note) {
                        ws.Notes = note;
                        changed = true;
                    }
                }
            }
        }

        if (changed) {
            writeJsonFile(this.projectFilePath(id), project);
        }
    }

    remove(id: string): void {
        this.assertValidId(id, 'remove project');
        const index = this.loadIndex();
        const entryIndex = index.Projects.findIndex((p) => p.Id === id);
        if (entryIndex === -1) {
            throw new NotFoundError(`Cannot remove: project with ID "${id}" does not exist.`);
        }

        const filePath = this.projectFilePath(id);
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }

        index.Projects.splice(entryIndex, 1);
        this.saveIndex(index);
    }

    rename(oldId: string, data: ProjectData): void {
        this.assertValidId(oldId, 'rename project');
        this.assertValidId(data.Id, 'rename project');

        const oldFilePath = this.projectFilePath(oldId);
        if (!fs.existsSync(oldFilePath)) {
            throw new NotFoundError(`Cannot rename: project with ID "${oldId}" does not exist.`);
        }
        const index = this.loadIndex();
        if (index.Projects.some((p) => p.Id === data.Id)) {
            throw new Error(`Cannot rename: a project with ID "${data.Id}" already exists.`);
        }

        // Write the new file first so no data is lost if the subsequent
        // delete or index write fails.
        writeJsonFile(this.projectFilePath(data.Id), data);
        fs.unlinkSync(oldFilePath);

        const entry = index.Projects.find((p) => p.Id === oldId);
        if (entry) {
            entry.Id = data.Id;
        }
        this.saveIndex(index);
    }

    describe(): BackendStatus {
        return {
            storeId: this.storeId,
            kind: this.kind,
            rootPath: this.storageFolder,
            status: 'ready',
            writable: true,
            problems: [],
        };
    }
}

```
###  Path: `/src/models/store/folder-project-store.ts`

```ts
/**
 * Folder project store: projects kept in a registered folder, laid out as
 *
 * ```
 * {root}/.workspace/store.json
 * {root}/.workspace/projects/{id}/project.json
 * {root}/.workspace/projects/{id}/custom-files/{custom-file-id}/{FileName}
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
 * `remove`, `rename` or `writeMarker`, so these four methods are the single
 * place where store-tree writes happen.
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
import { customFileRelativePath } from '../project/custom-file.js';
import type { ProjectData, ProjectIndexEntry } from '../project/project.types.js';
import type { ProjectStoreBackend, ProjectStoreListResult } from './project-store-backend.js';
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
     * ID order. Machine-local state never contributes. `undefined` when the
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

        // Custom-file directories were validated against store IDs; re-check against local IDs.
        const lowerLocal = localIds.map((localId) => localId.toLowerCase());
        for (const file of parsed.project.CustomFiles ?? []) {
            const first = customFileRelativePath(file).split('/')[0].toLowerCase();
            if (lowerLocal.includes(first)) {
                fail(`Custom file "${customFileRelativePath(file)}" points into the folder of repository "${first}".`);
            }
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
        this.removeOrphans(base, new Set(files.map((file) => file.path)));
    }

    /** Removes content files under `custom-files/` that are not part of the written set. */
    private removeOrphans(projectRelativeDir: string, keep: ReadonlySet<string>): void {
        const contentRoot = `${projectRelativeDir}/${STORE_CUSTOM_FILES_DIR}`;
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
        walk(rootPath, STORE_CUSTOM_FILES_DIR);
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

```
###  Path: `/src/models/store/project-store-backend.ts`

```ts
/**
 * Persistence contract of a project store.
 *
 * Two implementations exist: `DefaultProjectStore` (the built-in storage
 * folder) and, later, a folder store. Callers never touch project files
 * directly; they go through a backend.
 */
import type { ProjectData, ProjectIndexEntry } from '../project/project.types.js';
import type {
    BackendStatus,
    ProjectLocalState,
    ProjectLocalStatePatch,
    StoreKind,
    StoreProblem,
} from './store.types.js';

/** Result of {@link ProjectStoreBackend.list}. */
export interface ProjectStoreListResult {
    entries: ProjectIndexEntry[];
    problems: StoreProblem[];
}

export interface ProjectStoreBackend {
    /** ID of the store this backend serves. */
    readonly storeId: string;

    readonly kind: StoreKind;

    /** Lists the projects of this store in stable (persisted) order. */
    list(): ProjectStoreListResult;

    /** Whether a project with this ID exists. An invalid ID is simply absent. */
    has(id: string): boolean;

    /**
     * Reads a project: shared fields composed with the machine-local state.
     * Returns `undefined` when the project does not exist (or the ID is invalid).
     */
    read(id: string): ProjectData | undefined;

    /**
     * Persists a project (shared fields; a folder store ignores machine-local
     * fields in `data` and builds repository references itself).
     *
     * @throws {Error} If `data.Id` is not a valid project ID.
     */
    write(data: ProjectData): void;

    /** Reads the machine-local state of a project; empty state when absent. */
    readLocalState(id: string): ProjectLocalState;

    /**
     * Merges a patch into the machine-local state of a project (semantics are
     * documented on {@link ProjectLocalStatePatch}). Silent for an unknown project.
     *
     * @throws {Error} If `id` is not a valid project ID.
     */
    writeLocalState(id: string, patch: ProjectLocalStatePatch): void;

    /**
     * Removes the project and its machine-local state.
     *
     * @throws {NotFoundError} If the project does not exist.
     * @throws {Error} If `id` is not a valid project ID.
     */
    remove(id: string): void;

    /**
     * Re-keys a project from `oldId` to `data.Id`, writing `data` under the new
     * ID and carrying the machine-local state along.
     *
     * @throws {NotFoundError} If `oldId` does not exist.
     * @throws {Error} If either ID is invalid or `data.Id` already exists.
     */
    rename(oldId: string, data: ProjectData): void;

    /** Status snapshot of this store. */
    describe(): BackendStatus;
}

```
###  Path: `/src/models/store/repository-alias.ts`

```ts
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

```
###  Path: `/src/models/store/repository-reference.ts`

```ts
/**
 * Pure helpers for the repository references embedded in a store project file:
 * building them from local repositories, judging a reference URL as safe to
 * register, and planning how each reference resolves on this machine.
 * No filesystem access.
 */
import { isAllowedCloneUrl } from '../../git/git-clone.js';
import { hasEmbeddedCredentials, stripEmbeddedCredentials } from '../../git/git-credentials.js';
import { remoteUrlsMatch } from '../../git/git-remote.js';
import type { RepositoryAliasMap } from './repository-alias.js';
import type { LocalRepositoryLookup } from './store.types.js';

/** A repository reference as stored in a store project file. */
export interface RepositoryReference {
    Id: string;
    Name: string;
    Description?: string;
    Url: string;
}

/** Minimal view of a registered local repository used for planning. */
export interface ResolutionLocalRepository {
    Id: string;
    Url: string;
}

export type ResolutionStatus =
    | 'match'
    | 'aliased'
    | 'create'
    | 'blocked-id-conflict'
    | 'blocked-url-conflict'
    | 'unresolvable';

export type ResolutionAction = 'alias' | 'create-as';

/** A suggested way to resolve a blocked or unresolvable row. */
export interface ResolutionSuggestion {
    action: ResolutionAction;
    localId: string;
}

/** The plan for one reference. */
export interface RepositoryResolutionRow {
    /** Store-side repository ID. */
    storeRepositoryId: string;
    reference: RepositoryReference;
    status: ResolutionStatus;

    /** Local repository the reference resolves to, for `match` and `aliased`. */
    localId?: string;

    /** `aliased` only: the alias target's URL differs from the reference URL. */
    urlDiffers?: boolean;

    /** Actions the user may choose for this row (empty for `match` and `aliased`; a `create` row may be overridden). */
    allowedActions: ResolutionAction[];

    /** Suggested resolutions for blocked rows. */
    suggestions: ResolutionSuggestion[];
}

/**
 * Builds reference records for the given local repository IDs, in order.
 * Credentials are stripped from URLs; `CredentialId`, `InfoSync` and
 * `LastRefreshedAt` are never included. IDs that are not registered are skipped.
 */
export function buildReferences(
    repositoryIds: ReadonlyArray<string>,
    lookup: LocalRepositoryLookup,
): RepositoryReference[] {
    const references: RepositoryReference[] = [];
    for (const id of repositoryIds) {
        const repo = lookup.getById(id);
        if (!repo) continue;
        const reference: RepositoryReference = {
            Id: repo.Id,
            Name: repo.Name,
            Url: stripEmbeddedCredentials(repo.Url),
        };
        if (repo.Description !== undefined) {
            reference.Description = repo.Description;
        }
        references.push(reference);
    }
    return references;
}

/** True when a URL component, raw or percent-decoded, starts with `-` (option injection). */
function startsWithDash(component: string): boolean {
    if (component.startsWith('-')) return true;
    try {
        return decodeURIComponent(component).startsWith('-');
    } catch {
        return true; // Malformed escape: refuse conservatively.
    }
}

const HOST_RE = /^[A-Za-z0-9._\-[\]:]+$/;

/**
 * True when a reference URL taken from a store is safe to register and clone:
 * https, ssh:// or scp-style (`git@host:path`) only. Rejects `file://`,
 * absolute paths, `ext::`-style transports, plain `http`/`git`, hosts and ssh
 * users starting with `-` (option injection), whitespace/control characters and embedded
 * credentials. Built on {@link isAllowedCloneUrl} so the prefix list is not duplicated.
 */
export function isSafeStoreRepositoryUrl(url: string): boolean {
    if (typeof url !== 'string' || url !== url.trim() || url.length === 0) return false;
    // eslint-disable-next-line no-control-regex
    if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
    if (!isAllowedCloneUrl(url)) return false;

    if (url.startsWith('https://') || url.startsWith('ssh://')) {
        if (hasEmbeddedCredentials(url)) return false;
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            return false;
        }
        if (parsed.password !== '') return false;
        if (parsed.protocol === 'https:' && parsed.username !== '') return false;
        if (parsed.protocol === 'ssh:' && startsWithDash(parsed.username)) return false;
        return parsed.hostname !== '' && !parsed.hostname.startsWith('-');
    }

    // SCP-style: git@host:path (isAllowedCloneUrl admits the `git@` prefix only).
    const scp = /^([^@/:]+)@([^:/]+):(.+)$/.exec(url);
    if (!scp) return false;
    const [, user, host] = scp;
    return !startsWithDash(user) && !startsWithDash(host) && HOST_RE.test(host);
}

/** Maximum suffix tried when deriving a free local ID. */
const MAX_FREE_ID_SUFFIX = 1000;

function findFreeLocalId(
    storeId: string,
    localIds: ReadonlySet<string>,
    aliases: RepositoryAliasMap,
): string | undefined {
    for (let n = 2; n <= MAX_FREE_ID_SUFFIX; n++) {
        const candidate = `${storeId}-${n}`;
        if (!localIds.has(candidate) && !aliases.hasSource(candidate)) return candidate;
    }
    return undefined;
}

/**
 * Plans how each store reference resolves against this machine's repositories
 * and the store's alias map. One row per reference, in input order.
 *
 * 1. alias exists and its target is registered -> `aliased` (URL difference noted);
 * 2. no URL -> `unresolvable` (alias only);
 * 3. same ID: URL matches -> `match`; differs -> `blocked-id-conflict`
 *    (suggest `create-as` a free `{id}-N`, plus `alias` to a repository that
 *    already has the URL, if any);
 * 4. same URL under another ID -> `blocked-url-conflict` (suggest `alias` to it);
 * 5. unsafe URL -> `unresolvable`; otherwise `create`.
 */
export function planRepositoryResolution(
    references: ReadonlyArray<RepositoryReference>,
    localRepositories: ReadonlyArray<ResolutionLocalRepository>,
    aliases: RepositoryAliasMap,
): RepositoryResolutionRow[] {
    const localById = new Map(localRepositories.map((repo) => [repo.Id, repo]));
    const localIds = new Set(localById.keys());

    return references.map((reference): RepositoryResolutionRow => {
        const row = (
            status: ResolutionStatus,
            extra: Partial<RepositoryResolutionRow> = {},
        ): RepositoryResolutionRow => ({
            storeRepositoryId: reference.Id,
            reference,
            status,
            allowedActions: [],
            suggestions: [],
            ...extra,
        });

        const hasUrl = typeof reference.Url === 'string' && reference.Url.trim() !== '';

        const aliasTarget = aliases.toLocal(reference.Id);
        if (aliasTarget !== undefined) {
            const target = localById.get(aliasTarget);
            if (target) {
                return row('aliased', {
                    localId: target.Id,
                    urlDiffers: hasUrl && !remoteUrlsMatch(reference.Url, target.Url),
                });
            }
            // Dangling alias: the target is gone, so the reference is unresolved again.
        }

        if (!hasUrl) {
            return row('unresolvable', { allowedActions: ['alias'] });
        }

        const urlMatch = localRepositories.find((repo) => remoteUrlsMatch(repo.Url, reference.Url));
        const sameId = localById.get(reference.Id);
        const safe = isSafeStoreRepositoryUrl(reference.Url);

        if (sameId) {
            if (remoteUrlsMatch(sameId.Url, reference.Url)) {
                return row('match', { localId: sameId.Id });
            }
            const suggestions: ResolutionSuggestion[] = [];
            const allowedActions: ResolutionAction[] = ['alias'];
            if (safe) {
                const freeId = findFreeLocalId(reference.Id, localIds, aliases);
                if (freeId !== undefined) {
                    suggestions.push({ action: 'create-as', localId: freeId });
                }
                allowedActions.unshift('create-as');
            }
            if (urlMatch) {
                suggestions.push({ action: 'alias', localId: urlMatch.Id });
            }
            return row('blocked-id-conflict', { allowedActions, suggestions });
        }

        if (urlMatch) {
            return row('blocked-url-conflict', {
                allowedActions: ['alias'],
                suggestions: [{ action: 'alias', localId: urlMatch.Id }],
            });
        }

        if (!safe) {
            return row('unresolvable', { allowedActions: ['alias'] });
        }
        return row('create', { allowedActions: ['create-as', 'alias'] });
    });
}

```
###  Path: `/src/models/store/store-local-state.ts`

```ts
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

```
###  Path: `/src/models/store/store-marker-reader.ts`

```ts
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

```
###  Path: `/src/models/store/store-marker.ts`

```ts
/**
 * Parse / validate / serialise logic for a store's `store.json` marker. Pure:
 * no filesystem access. The one filesystem reader of the marker is
 * `readStoreMarkerAt` in `store-marker-reader.ts`.
 */
import { MAX_STORE_DESCRIPTION_LENGTH } from '../../config/config.constants.js';
import { isValidKebabCase } from '../../utils/slug.js';
import { normalizeDescription } from '../../utils/description.js';
import { getOwn, hasOwnKey } from '../../utils/own-property.js';
import {
    DEFAULT_STORE_ID,
    STORE_MARKER_KIND,
    STORE_SCHEMA_VERSION,
    type StoreMarker,
} from './store.types.js';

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

```
###  Path: `/src/models/store/store-path.ts`

```ts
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

```
###  Path: `/src/models/store/store-project-file.ts`

```ts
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
import { validateCustomFileInput, CUSTOM_FILE_MAX_CONTENT_BYTES, type CustomFile } from '../project/custom-file.js';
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

    const workspaces: Record<string, unknown> = {};
    for (const [id, ws] of Object.entries(data.Workspaces)) {
        const record: Record<string, unknown> = {
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
        };
        if (ws.Directives !== undefined) record['Directives'] = ws.Directives.map(directiveRecord);
        workspaces[id] = record;
    }

    const files: StoreFileSet = [];
    const customFiles = data.CustomFiles?.map((file) => {
        files.push({ path: customFileContentPath(file), content: file.Content });
        return {
            Id: file.Id,
            Directory: file.Directory,
            FileName: file.FileName,
            Label: file.Label,
            Description: file.Description,
            ListInAgents: file.ListInAgents,
            DateModified: file.DateModified,
        };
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

function parseWorkspaces(raw: unknown, problems: ProblemCollector): Record<string, ProjectWorkspace> {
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
        workspaces[id] = workspace;
    }
    return workspaces;
}

/** Counts shared across the custom files of one project while parsing. */
interface ContentBudget {
    totalBytes: number;
}

function parseCustomFiles(
    raw: unknown,
    repositoryIds: readonly string[],
    source: StoreFileSource,
    problems: ProblemCollector,
): CustomFile[] {
    const accepted: CustomFile[] = [];
    if (!Array.isArray(raw)) {
        problems.add('"CustomFiles" must be an array.');
        return accepted;
    }
    if (raw.length > STORE_MAX_CUSTOM_FILES) {
        problems.add(`"CustomFiles" has more than ${STORE_MAX_CUSTOM_FILES} entries.`);
        return accepted;
    }
    const budget: ContentBudget = { totalBytes: 0 };
    const ids = new Set<string>();

    raw.forEach((entry, index) => {
        const where = `Custom file ${index + 1}`;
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

        const contentPath = customFileContentPath({ Id: id, FileName: fileName });
        // Content must be a regular, non-symlinked file whose exact-case name is listed.
        if (!source.isRegularFile(contentPath)) {
            problems.add(`${where}: content file "${contentPath}" is missing or is not a regular file.`);
            return;
        }
        if (!source.list(`${STORE_CUSTOM_FILES_DIR}/${id}`).includes(fileName)) {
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
    const workspaces = parseWorkspaces(raw['Workspaces'], problems);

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
        project.CustomFiles = parseCustomFiles(raw['CustomFiles'], repositoryIds, source, problems);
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
        customFiles: (project.CustomFiles ?? []).map((file) => ({
            directory: file.Directory,
            fileName: file.FileName,
            label: file.Label,
            description: file.Description,
            listInAgents: file.ListInAgents,
            contentSha256: sha256(file.Content),
        })),
    };
    return sha256(canonicalJson(payload));
}

```
###  Path: `/src/models/store/store-registry.ts`

```ts
/**
 * The store registry: builds the project-store backends (the built-in default
 * store first, then the registered folder stores in `config.stores` order,
 * which is the priority order), reports their status and merges their
 * projects into one shadow-aware view.
 *
 * **No cache.** When `options.configPath` is set, every call re-reads the
 * `stores` key of `config.json` (via `parseStores()`), so an external edit
 * (CLI, hand edit) is picked up without a restart. If that re-read fails the
 * registry falls back to the in-memory `config.stores` and logs one warning
 * per distinct error. Without `configPath` the in-memory `config.stores` is
 * the only source and mutations change only it: nothing is persisted, so
 * `saveConfigField()`'s tool-root default is never reached by accident.
 *
 * **Reads never write.** Listing stores or projects leaves every
 * `stores-state/` file untouched. The last-known-projects snapshot is written
 * only by {@link StoreRegistry.refreshSnapshot}, which write actions and the
 * explicit refresh call.
 *
 * Model layer: imports Storage, other models and `src/utils`, never Orchestration.
 */
import * as path from 'node:path';
import type { AppConfig, StoreRegistrationConfig } from '../../config/config.types.js';
import { parseStores, saveConfigField } from '../../config/config.js';
import { NotFoundError, StoreUnavailableError } from '../../errors.js';
import { readJsonFile } from '../../storage/json-storage.js';
import { bestEffortRealpath } from '../../utils/path-guard.js';
import type { ProjectIndexEntry } from '../project/project.types.js';
import { RepositoryManager } from '../repository/repository.manager.js';
import { DefaultProjectStore } from './default-project-store.js';
import { FolderProjectStore } from './folder-project-store.js';
import type { ProjectStoreBackend } from './project-store-backend.js';
import { RepositoryAliasMap } from './repository-alias.js';
import { StoreLocalState, type KnownProject } from './store-local-state.js';
import {
    DEFAULT_STORE_ID,
    type LocalRepositoryLookup,
    type StoreProblem,
    type StoreStatusCode,
    type StoreSummary,
} from './store.types.js';

/** Display name of the built-in store. */
export const DEFAULT_STORE_NAME = 'Default store';

/** Options of {@link StoreRegistry}. */
export interface StoreRegistryOptions {
    /**
     * Absolute path of `config.json`. When set, `stores` is re-read from it on
     * every call and mutations are persisted to it. When omitted, the registry
     * works on the in-memory `config.stores` only.
     */
    configPath?: string;

    /**
     * This machine's registered repositories: the single source for every
     * backend and alias check. Defaults to `new RepositoryManager(config)`.
     */
    repositories?: LocalRepositoryLookup;

    /** Receives configuration warnings (once per distinct message). Defaults to `console.warn`. */
    warn?: (message: string) => void;
}

/** A visible project together with the store that owns it. */
export interface StoreProjectEntry extends ProjectIndexEntry {
    StoreId: string;
}

/** A project ID present in more than one store. */
export interface StoreIdConflict {
    projectId: string;

    /** The first store in priority order: the only copy that is read and written. */
    ownerStoreId: string;

    /** The later stores holding the same ID; never read, written or regenerated. */
    shadowedStoreIds: string[];
}

/** Result of {@link StoreRegistry.listAllProjects}. */
export interface MergedProjectList {
    entries: StoreProjectEntry[];
    conflicts: StoreIdConflict[];
}

/** Where a project lives, see {@link StoreRegistry.locate}. */
export type ProjectLocation =
    | { kind: 'visible'; storeId: string; backend: ProjectStoreBackend }
    | { kind: 'unavailable'; storeId: string; rootPath: string; status: StoreStatusCode };

/** Editable fields of a registration (the ID is the key and never changes). */
export type StoreRegistrationChanges = Partial<Omit<StoreRegistrationConfig, 'id'>>;

/** Options of {@link StoreRegistry.refreshSnapshot}. */
export interface RefreshSnapshotOptions {
    /**
     * The store content fingerprint ({@link StoreRegistry.fingerprintOf})
     * captured immediately before Paralizer's own write. The reviewed
     * fingerprint is advanced to the new content only when it equalled this
     * value, so an own write never hides a foreign change.
     */
    fingerprintBefore?: string;
}

/** One backend together with the data the registry derived for it. */
interface BackendEntry {
    backend: ProjectStoreBackend;

    /** `undefined` for the default store. */
    registration?: StoreRegistrationConfig;
    localState?: StoreLocalState;
}

/** Statuses in which a store's projects are visible. */
const VISIBLE_STATUSES: ReadonlySet<StoreStatusCode> = new Set<StoreStatusCode>([
    'ready',
    'unsupported-version',
    'path-conflict',
    'read-only',
]);

export class StoreRegistry {
    private readonly repositories: LocalRepositoryLookup;
    private readonly configPath: string | undefined;
    private readonly warn: (message: string) => void;
    private readonly warned = new Set<string>();

    constructor(
        private readonly config: AppConfig,
        options: StoreRegistryOptions = {},
    ) {
        this.configPath = options.configPath;
        this.repositories = options.repositories ?? new RepositoryManager(config);
        this.warn = options.warn ?? ((message: string): void => console.warn(message));
    }

    // -------------------------------------------------------------------------
    // Registrations
    // -------------------------------------------------------------------------

    /**
     * The current registrations in priority order. Re-read from `config.json`
     * on every call when a `configPath` is set; falls back to the in-memory
     * list (one warning per distinct error) when the file cannot be used.
     */
    registrations(): StoreRegistrationConfig[] {
        if (this.configPath !== undefined) {
            try {
                const raw = readJsonFile<Record<string, unknown>>(this.configPath);
                return parseStores(raw['stores']) ?? [];
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (!this.warned.has(message)) {
                    this.warned.add(message);
                    this.warn(
                        `Could not re-read the store registrations from "${this.configPath}"; ` +
                        `using the list loaded at startup. ${message}`,
                    );
                }
            }
        }
        return (this.config.stores ?? []).map((registration) => ({ ...registration }));
    }

    /**
     * Registers a store (appended: lowest priority).
     *
     * @throws {Error} On an invalid registration, a duplicate ID or a duplicate path.
     */
    registerStore(registration: StoreRegistrationConfig): void {
        this.persist(parseStores([...this.registrations(), registration]) ?? []);
    }

    /**
     * Changes the path and/or description of a registration. A `description`
     * of `undefined` removes the field.
     *
     * @throws {NotFoundError} If the store is not registered.
     * @throws {Error} On an invalid result (e.g. a duplicate path).
     */
    updateRegistration(storeId: string, changes: StoreRegistrationChanges): void {
        const current = this.registrations();
        const index = current.findIndex((registration) => registration.id === storeId);
        if (index === -1) {
            throw new NotFoundError(`Store "${storeId}" is not registered.`);
        }
        const merged: StoreRegistrationConfig = { ...current[index] };
        for (const key of ['path', 'description'] as const) {
            if (!Object.prototype.hasOwnProperty.call(changes, key)) continue;
            const value = changes[key];
            if (value === undefined) delete merged[key];
            else (merged as unknown as Record<string, unknown>)[key] = value;
        }
        current[index] = merged;
        this.persist(parseStores(current) ?? []);
    }

    /**
     * Removes the registration only. The store folder, its content and the
     * machine-local state under `stores-state/` are left untouched.
     *
     * @returns The removed registration.
     * @throws {NotFoundError} If the store is not registered.
     */
    unregisterStore(storeId: string): StoreRegistrationConfig {
        const current = this.registrations();
        const removed = current.find((registration) => registration.id === storeId);
        if (removed === undefined) {
            throw new NotFoundError(`Store "${storeId}" is not registered.`);
        }
        this.persist(current.filter((registration) => registration.id !== storeId));
        return removed;
    }

    /**
     * Persists the list: to `config.json` when a `configPath` is set, then
     * into the shared `AppConfig` object in place so other holders agree.
     */
    private persist(stores: StoreRegistrationConfig[]): void {
        if (this.configPath !== undefined) {
            saveConfigField('stores', stores, this.configPath);
        }
        this.config.stores = stores;
    }

    // -------------------------------------------------------------------------
    // Backends
    // -------------------------------------------------------------------------

    /** Builds every backend: the default store first, then the registrations in order. */
    private buildEntries(): BackendEntry[] {
        const entries: BackendEntry[] = [{ backend: new DefaultProjectStore(this.config) }];
        const firstOwnerOfRealPath = new Map<string, string>();
        for (const registration of this.registrations()) {
            const realPath = bestEffortRealpath(path.resolve(registration.path));
            const duplicateOf = firstOwnerOfRealPath.get(realPath);
            if (duplicateOf === undefined) firstOwnerOfRealPath.set(realPath, registration.id);

            const localState = new StoreLocalState(this.config.storageFolder, registration.id);
            const backend = new FolderProjectStore(registration, localState, this.repositories, {
                storageFolder: this.config.storageFolder,
                projectsFolder: this.config.projectsFolder,
                ...(duplicateOf !== undefined ? { duplicateOf } : {}),
            });
            entries.push({ backend, registration, localState });
        }
        return entries;
    }

    private entryOf(storeId: string): BackendEntry | undefined {
        return this.buildEntries().find((entry) => entry.backend.storeId === storeId);
    }

    private requireEntry(storeId: string): BackendEntry {
        const entry = this.entryOf(storeId);
        if (entry === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        return entry;
    }

    /** The backend of a store, or `undefined` for an unknown store ID. */
    getBackend(storeId: string): ProjectStoreBackend | undefined {
        return this.entryOf(storeId)?.backend;
    }

    private static isVisible(entry: BackendEntry): boolean {
        return VISIBLE_STATUSES.has(entry.backend.describe().status);
    }

    // -------------------------------------------------------------------------
    // Projects
    // -------------------------------------------------------------------------

    /**
     * All visible projects, merged and shadow-aware: the first store in
     * priority order owns an ID, later copies are shadowed (never listed,
     * read or written) and reported as conflicts.
     */
    listAllProjects(): MergedProjectList {
        return this.mergeProjects(this.buildEntries());
    }

    private mergeProjects(entries: BackendEntry[]): MergedProjectList {
        const merged: StoreProjectEntry[] = [];
        const owners = new Map<string, StoreIdConflict | string>();
        const conflicts: StoreIdConflict[] = [];
        for (const entry of entries) {
            for (const project of entry.backend.list().entries) {
                const owner = owners.get(project.Id);
                if (owner === undefined) {
                    owners.set(project.Id, entry.backend.storeId);
                    merged.push({ ...project, StoreId: entry.backend.storeId });
                } else if (typeof owner === 'string') {
                    const conflict: StoreIdConflict = {
                        projectId: project.Id,
                        ownerStoreId: owner,
                        shadowedStoreIds: [entry.backend.storeId],
                    };
                    owners.set(project.Id, conflict);
                    conflicts.push(conflict);
                } else {
                    owner.shadowedStoreIds.push(entry.backend.storeId);
                }
            }
        }
        return { entries: merged, conflicts };
    }

    /** Project IDs that exist in more than one store. */
    findConflicts(): StoreIdConflict[] {
        return this.listAllProjects().conflicts;
    }

    /**
     * Where a project lives. A visible project resolves to its owning backend
     * (first store in priority order). A project known only from the
     * last-known snapshot of a registered store that is currently not
     * readable resolves to `unavailable`, so the caller can raise
     * `StoreUnavailableError` instead of a misleading "not found".
     */
    locate(projectId: string): ProjectLocation | undefined {
        const entries = this.buildEntries();
        for (const entry of entries) {
            if (StoreRegistry.isVisible(entry) && entry.backend.has(projectId)) {
                return { kind: 'visible', storeId: entry.backend.storeId, backend: entry.backend };
            }
        }
        for (const entry of entries) {
            const { status, rootPath } = entry.backend.describe();
            if (VISIBLE_STATUSES.has(status) || entry.localState === undefined) continue;
            if (entry.localState.getKnownProjects()?.some((known) => known.Id === projectId)) {
                return { kind: 'unavailable', storeId: entry.backend.storeId, rootPath, status };
            }
        }
        return undefined;
    }

    /** All visible backends holding a project ID (more than one only mid-move or on an ID conflict). */
    holdersOf(projectId: string): ProjectStoreBackend[] {
        return this.buildEntries()
            .filter((entry) => StoreRegistry.isVisible(entry) && entry.backend.has(projectId))
            .map((entry) => entry.backend);
    }

    /** The backend owning a visible project; `undefined` when unknown or its store is unavailable (see {@link locate}). */
    backendOf(projectId: string): ProjectStoreBackend | undefined {
        const location = this.locate(projectId);
        return location?.kind === 'visible' ? location.backend : undefined;
    }

    /**
     * The store holding (or, from the last-known snapshot, reserving) a
     * project ID, or `undefined` when the ID is free. Disconnected stores
     * reserve nothing.
     */
    findIdOwner(id: string): string | undefined {
        return this.locate(id)?.storeId;
    }

    /** True when any visible store holds the ID or a registered, unreadable store last knew it. */
    isIdTaken(id: string): boolean {
        return this.findIdOwner(id) !== undefined;
    }

    // -------------------------------------------------------------------------
    // Stores
    // -------------------------------------------------------------------------

    /** Summaries of all stores, the default store first. */
    listStores(): StoreSummary[] {
        const entries = this.buildEntries();
        const { conflicts } = this.mergeProjects(entries);
        return entries.map((entry) => this.summarise(entry, conflicts));
    }

    /**
     * Summary of one store.
     *
     * @throws {NotFoundError} If the store does not exist.
     */
    describe(storeId: string): StoreSummary {
        const entries = this.buildEntries();
        const entry = entries.find((candidate) => candidate.backend.storeId === storeId);
        if (entry === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        return this.summarise(entry, this.mergeProjects(entries).conflicts);
    }

    private summarise(entry: BackendEntry, conflicts: StoreIdConflict[]): StoreSummary {
        const { backend, registration, localState } = entry;
        const status = backend.describe();
        const storeConflicts = conflicts.filter(
            (conflict) => conflict.ownerStoreId === backend.storeId || conflict.shadowedStoreIds.includes(backend.storeId),
        ).length;

        if (!(backend instanceof FolderProjectStore) || registration === undefined || localState === undefined) {
            return {
                ...status,
                name: DEFAULT_STORE_NAME,
                conflicts: storeConflicts,
                danglingAliases: 0,
                contentChangedSinceReview: false,
            };
        }

        const marker = backend.getMarker();
        const problems: StoreProblem[] = [...status.problems, ...backend.list().problems];
        const reviewed = localState.getReviewedFingerprint();
        const current = reviewed === undefined ? undefined : backend.computeContentFingerprint();
        const description = marker?.Description ?? registration.description;
        const quarantinePath = localState.getQuarantinePath();

        const summary: StoreSummary = {
            ...status,
            problems,
            name: marker?.Name ?? registration.id,
            conflicts: storeConflicts,
            danglingAliases: new RepositoryAliasMap(localState.getRepositoryAliases())
                .findDangling(this.repositories.list()).length,
            contentChangedSinceReview: reviewed !== undefined && current !== undefined && reviewed !== current,
        };
        if (description !== undefined) summary.description = description;
        if (quarantinePath !== undefined) summary.localStateQuarantinePath = quarantinePath;
        return summary;
    }

    // -------------------------------------------------------------------------
    // Machine-local state
    // -------------------------------------------------------------------------

    /**
     * The repository alias map of a store (empty for the default store).
     *
     * @throws {NotFoundError} If the store does not exist.
     */
    aliasesOf(storeId: string): RepositoryAliasMap {
        const entry = this.requireEntry(storeId);
        if (entry.localState === undefined) return new RepositoryAliasMap();
        return new RepositoryAliasMap(entry.localState.getRepositoryAliases());
    }

    /**
     * The machine-local state of a folder store.
     *
     * @throws {NotFoundError} If the store does not exist or is the default store (which keeps its state inline).
     */
    localStateOf(storeId: string): StoreLocalState {
        const entry = this.requireEntry(storeId);
        if (entry.localState === undefined) {
            throw new NotFoundError(`Store "${storeId}" has no separate local state; its state is kept inline.`);
        }
        return entry.localState;
    }

    // -------------------------------------------------------------------------
    // Snapshot and review state
    // -------------------------------------------------------------------------

    /**
     * Content fingerprint of a folder store, `undefined` for the default store
     * or when the store cannot be read. Capture it before an own write and
     * pass it as {@link RefreshSnapshotOptions.fingerprintBefore} afterwards.
     *
     * @throws {NotFoundError} If the store does not exist.
     */
    fingerprintOf(storeId: string): string | undefined {
        const { backend } = this.requireEntry(storeId);
        return backend instanceof FolderProjectStore ? backend.computeContentFingerprint() : undefined;
    }

    /**
     * Explicit write: stores the last-known project list of a folder store
     * (the reservation source while the store is unavailable) and advances
     * the reviewed fingerprint when it matched before the write. A no-op for
     * the default store. Called by write actions and the explicit refresh,
     * never by listing.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    refreshSnapshot(storeId: string, options: RefreshSnapshotOptions = {}): void {
        const { backend, localState } = this.requireEntry(storeId);
        if (!(backend instanceof FolderProjectStore) || localState === undefined) return;

        const status = backend.describe();
        if (!VISIBLE_STATUSES.has(status.status)) {
            throw new StoreUnavailableError(
                `Store "${storeId}" is not available at "${status.rootPath}" (${status.status}); its snapshot cannot be refreshed.`,
            );
        }
        const known: KnownProject[] = backend.list().entries.map((entry) => ({ Id: entry.Id, Name: entry.Name }));
        localState.setKnownProjects(known);

        if (options.fingerprintBefore !== undefined && localState.getReviewedFingerprint() === options.fingerprintBefore) {
            const after = backend.computeContentFingerprint();
            if (after !== undefined) localState.setReviewedFingerprint(after);
        }
    }

    /**
     * Records the current store content as reviewed (create, connect and the
     * explicit acknowledgement).
     *
     * @throws {NotFoundError} If the store does not exist or is the default store.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    acknowledge(storeId: string): void {
        const { backend, localState } = this.requireEntry(storeId);
        if (!(backend instanceof FolderProjectStore) || localState === undefined) {
            throw new NotFoundError(`Store "${storeId}" is not a folder store and has nothing to review.`);
        }
        const fingerprint = backend.computeContentFingerprint();
        if (fingerprint === undefined) {
            throw new StoreUnavailableError(`Store "${storeId}" is not available; it cannot be reviewed.`);
        }
        localState.setReviewedFingerprint(fingerprint);
    }
}

```
###  Path: `/src/models/store/store-trust.ts`

```ts
/**
 * Fixed user-facing notices for connecting and disconnecting project stores.
 */

/** Shown before a folder store is connected; the user must confirm it. */
export const STORE_TRUST_WARNING =
    'A project store can push instructions to AI agents, write executable files into your workspaces ' +
    'and name repositories to be cloned. Only connect stores you trust.';

/** Shown before a store is disconnected. */
export const STORE_DISCONNECT_NOTICE =
    'Disconnecting removes only the registration of this store. The store folder, its project files, ' +
    'workspace folders, generated files and your local notes, activity and repository aliases are left ' +
    'untouched. Its projects disappear from this machine until the folder is connected again.';

/** How an {@link AutoExecutingConfigPath} pattern is matched against a (lower-cased) relative path. */
export type AutoExecutingMatchKind = 'exact' | 'prefix' | 'suffix';

/** One entry of {@link AUTO_EXECUTING_CONFIG_PATHS}. */
export interface AutoExecutingConfigPath {
    /** Lower-case pattern: a full path (`exact`), a folder with trailing `/` (`prefix`) or a file-name ending (`suffix`). */
    pattern: string;
    kind: AutoExecutingMatchKind;
    /** Why a file at this path can run code without the user starting it. */
    why: string;
}

/**
 * Relative paths of tool configuration that an editor, an AI agent or a shell
 * may execute automatically when the folder is opened or a command is run.
 * The store preview flags matching custom files so the user looks at them
 * before trusting a store.
 *
 * This is a HEURISTIC aid, not a security boundary: it cannot know every tool,
 * and teams legitimately share such files, so a match is flagged, never
 * rejected. {@link STORE_TRUST_WARNING} and the explicit trust acknowledgement
 * remain the actual gate.
 */
export const AUTO_EXECUTING_CONFIG_PATHS: readonly AutoExecutingConfigPath[] = [
    { pattern: '.vscode/tasks.json', kind: 'exact', why: 'VS Code tasks can run on folder open (`runOn: folderOpen`).' },
    { pattern: '.vscode/settings.json', kind: 'exact', why: 'VS Code settings can point to executables (terminal profiles, tool paths).' },
    { pattern: '.vscode/launch.json', kind: 'exact', why: 'VS Code launch configurations start programs and pre-launch tasks.' },
    { pattern: '.code-workspace', kind: 'suffix', why: 'A VS Code workspace file can carry tasks, settings and launch configurations.' },
    { pattern: '.claude/settings.json', kind: 'exact', why: 'Claude Code settings can define hooks and permissions that run commands.' },
    { pattern: '.claude/settings.local.json', kind: 'exact', why: 'Claude Code local settings can define hooks and permissions that run commands.' },
    { pattern: '.claude/hooks/', kind: 'prefix', why: 'Claude Code hook scripts are run by the agent on its events.' },
    { pattern: '.mcp.json', kind: 'exact', why: 'MCP server definitions start local processes for AI agents.' },
    { pattern: '.envrc', kind: 'exact', why: 'direnv evaluates this shell script when entering the folder.' },
    { pattern: '.devcontainer/', kind: 'prefix', why: 'Dev container configuration runs lifecycle commands and builds images.' },
    { pattern: '.githooks/', kind: 'prefix', why: 'Git hook scripts run on git operations when `core.hooksPath` points here.' },
    { pattern: '.husky/', kind: 'prefix', why: 'Husky git hooks run on git operations.' },
    { pattern: '.idea/runconfigurations/', kind: 'prefix', why: 'JetBrains run configurations start programs and scripts.' },
];

/**
 * Whether a project-relative custom file path matches
 * {@link AUTO_EXECUTING_CONFIG_PATHS} (case-insensitive; `\` and a leading
 * `./` are normalised). Heuristic, see the list.
 */
export function isAutoExecutingConfigPath(relativePath: string): boolean {
    const normalised = relativePath.replace(/\\/g, '/').replace(/^(\.\/)+/, '').toLowerCase();
    return AUTO_EXECUTING_CONFIG_PATHS.some(({ pattern, kind }) => {
        switch (kind) {
            case 'exact': return normalised === pattern;
            case 'prefix': return normalised.startsWith(pattern);
            case 'suffix': return normalised.endsWith(pattern);
        }
    });
}

```
###  Path: `/src/models/store/store.types.ts`

```ts
/**
 * Shared types and constants of the project-store model.
 *
 * This module sits in the model layer: it may import Storage, other models,
 * `src/utils` and `src/git` helpers, never Orchestration.
 *
 * The store registration type is NOT defined here; the single config type
 * `StoreRegistrationConfig` lives in `src/config/config.types.ts`.
 */
import type { RepositoryManager } from '../repository/repository.manager.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** ID of the built-in store. Reserved: no folder store may use it. */
export const DEFAULT_STORE_ID = 'default';

/**
 * Folder inside a store root that holds the shareable files.
 *
 * Deliberately duplicated from `REPOSITORY_INFO_FOLDER_NAME`
 * (`src/orchestration/repository-info.ts`): a model-layer module must not
 * import from Orchestration. `store-folder-name.test.ts` guards against drift.
 */
export const STORE_FOLDER_NAME = '.workspace';

/** File name of the store marker, relative to {@link STORE_FOLDER_NAME}. */
export const STORE_MARKER_FILE = 'store.json';

/** Folder holding one sub-folder per project, relative to {@link STORE_FOLDER_NAME}. */
export const STORE_PROJECTS_DIR = 'projects';

/** Current `store.json` schema version. */
export const STORE_SCHEMA_VERSION = 1;

/** Folder in the storage folder holding machine-local per-store state files. */
export const STORE_LOCAL_STATE_DIR = 'stores-state';

/** Value of the `Kind` field in every valid `store.json`. */
export const STORE_MARKER_KIND = 'paralizer-store';

/** Problem code: a path inside the store tree is a symlink or escapes the root. */
export const STORE_PATH_REFUSED = 'path-refused';

// ---------------------------------------------------------------------------
// Status and problems
// ---------------------------------------------------------------------------

/** The kind of a store backend. */
export type StoreKind = 'default' | 'folder';

/**
 * Runtime status of a store. Only `ready` is writable.
 * `unsupported-version`, `path-conflict` and `read-only` stores stay readable.
 */
export type StoreStatusCode =
    | 'ready'
    | 'unavailable'
    | 'invalid-marker'
    | 'unsupported-version'
    | 'path-conflict'
    | 'read-only';

/**
 * Statuses of a store whose projects cannot be read at all (as opposed to the
 * readable-but-not-writable ones). Every caller that must tell "unavailable"
 * from "read-only" uses this set, so a new store-aware caller cannot forget one.
 */
export const UNAVAILABLE_STORE_STATUSES: ReadonlySet<StoreStatusCode> = new Set<StoreStatusCode>([
    'unavailable',
    'invalid-marker',
]);

/** Whether `status` is one of {@link UNAVAILABLE_STORE_STATUSES}. */
export function isUnavailableStoreStatus(status: StoreStatusCode): boolean {
    return UNAVAILABLE_STORE_STATUSES.has(status);
}

/** A problem found while reading a store or one of its projects. */
export interface StoreProblem {
    /** Machine-readable problem code (e.g. `invalid-project`, `alias-collision`). */
    code: string;

    /** The affected project, when the problem is project-specific. */
    projectId?: string;

    /** Human-readable description. */
    message: string;
}

// ---------------------------------------------------------------------------
// Backend and summary
// ---------------------------------------------------------------------------

/** Status snapshot reported by a store backend. */
export interface BackendStatus {
    storeId: string;
    kind: StoreKind;

    /** Absolute path: the storage folder for the default store, the store root for a folder store. */
    rootPath: string;

    status: StoreStatusCode;
    writable: boolean;
    problems: StoreProblem[];
}

/** A store as presented to the GUI and CLI. */
export interface StoreSummary extends BackendStatus {
    name: string;
    description?: string;

    /** Number of project IDs in conflict with another store. */
    conflicts: number;

    /** Number of repository aliases whose target is no longer registered. */
    danglingAliases: number;

    /** True when the store content changed since the user last reviewed it. */
    contentChangedSinceReview: boolean;

    /** Path of a quarantined (corrupt) local-state file, when one exists. */
    localStateQuarantinePath?: string;
}

// ---------------------------------------------------------------------------
// Marker
// ---------------------------------------------------------------------------

/** Parsed content of a store's `store.json`. */
export interface StoreMarker {
    /** Always {@link STORE_MARKER_KIND}. */
    Kind: typeof STORE_MARKER_KIND;

    /** Kebab-case store ID, never {@link DEFAULT_STORE_ID}. */
    Id: string;

    /** Display name, 1-120 characters, not required to be unique. */
    Name: string;

    /** Optional shared description. */
    Description?: string;

    SchemaVersion: number;
}

// ---------------------------------------------------------------------------
// Local repositories and machine-local project state
// ---------------------------------------------------------------------------

/** Read-only view of this machine's registered repositories. */
export type LocalRepositoryLookup = Pick<RepositoryManager, 'list' | 'getById'>;

/** Machine-local project state, never written to a store tree. */
export interface ProjectLocalState {
    LastActivity?: string;

    /** Notes keyed by workspace ID. */
    Notes: Record<string, string>;
}

/**
 * A partial update of {@link ProjectLocalState}.
 *
 * **Merge semantics:**
 * - An absent field or key leaves the stored value unchanged.
 * - `Notes[wid] = string` sets that workspace's note (the empty string included).
 * - `Notes[wid] = null` deletes that workspace's entry.
 * - Other workspace keys are untouched.
 * - `LastActivity` equal to the stored value is a no-op that writes nothing.
 * - A workspace re-key is one patch `{ Notes: { [oldId]: null, [newId]: text } }`,
 *   applied in a single write.
 */
export interface ProjectLocalStatePatch {
    LastActivity?: string;
    Notes?: Record<string, string | null>;
}

```
###  Path: `/src/models/workspace/workspace.manager.ts`

```ts
// `import type` used here intentionally: ProjectManager is injected via the constructor
// and never constructed inside this module, so no runtime import is needed.
import type { ProjectManager } from '../project/project.manager.js';
import { isValidWorkspaceId } from '../../utils/slug.js';
import { hasOwnKey, getOwn } from '../../utils/own-property.js';
import { NotFoundError } from '../../errors.js';
import { MAX_WORKSPACE_DESCRIPTION_LENGTH } from '../../config/config.constants.js';
import { assertMaxLength } from '../../utils/description.js';
import { STABLE_WORKSPACE_ID } from './workspace.types.js';
import type { WorkspaceInfo } from './workspace.types.js';

/**
 * Rejects a non-string workspace description (untyped REST input can reach the
 * manager despite its `string` parameter type) or one over the length cap.
 * The value itself is stored untrimmed.
 */
function assertWorkspaceDescription(description: unknown): void {
    if (typeof description !== 'string') {
        throw new Error('Workspace description must be a string.');
    }
    assertMaxLength(description, MAX_WORKSPACE_DESCRIPTION_LENGTH, 'Workspace description');
}

/**
 * Provides CRUD operations over the Workspaces collection embedded in each
 * project's storage file.
 *
 * All persistence is delegated to ProjectManager — WorkspaceManager has no
 * storage files of its own. Every public method is stateless between calls.
 *
 * ## STABLE workspace invariant
 *
 * Every project is guaranteed to have exactly one workspace with the ID
 * `"STABLE"`. This workspace is auto-created by `ProjectManager.create()` and
 * cannot be removed or renamed:
 *
 * - `remove()` throws if `workspaceId` is `"STABLE"`.
 * - `rename()` throws if `oldId` is `"STABLE"`.
 *
 * The `isStable()` helper captures the definition of "STABLE" in a single
 * place. All protection checks call it so that any future change to the
 * reserved ID only needs to be made in one location.
 */
export class WorkspaceManager {
    constructor(
        private readonly projectManager: ProjectManager,
    ) {}

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private now(): string {
        return new Date().toISOString();
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Returns all workspaces for the given project as flat WorkspaceInfo objects.
     *
     * @throws {Error} If the project does not exist.
     */
    list(projectId: string): WorkspaceInfo[] {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot list workspaces: project with ID "${projectId}" does not exist.`
            );
        }
        return Object.entries(project.Workspaces).map(([wsId, ws]) => ({
            ProjectID: projectId,
            WorkspaceID: wsId,
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
            Notes: ws.Notes ?? '',
        }));
    }

    /**
     * Returns the WorkspaceInfo for a single workspace, or `undefined` if not found.
     *
     * @throws {Error} If the project does not exist.
     */
    getById(projectId: string, workspaceId: string): WorkspaceInfo | undefined {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot get workspace: project with ID "${projectId}" does not exist.`
            );
        }
        const ws = getOwn(project.Workspaces, workspaceId);
        if (!ws) {
            return undefined;
        }
        return {
            ProjectID: projectId,
            WorkspaceID: workspaceId,
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
            Notes: ws.Notes ?? '',
        };
    }

    /**
     * Creates a new workspace in the given project.
     *
     * - Validates `workspaceId` format via `isValidWorkspaceId()`.
     * - Validates that no workspace with the same ID already exists in the project.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If `workspaceId` is not 2–10 uppercase ASCII letters.
     * @throws {Error} If a workspace with `workspaceId` already exists in the project.
     * @throws {Error} If `description` is not a string (`Workspace description must be a string.`) or exceeds the length cap.
     */
    create(projectId: string, workspaceId: string, description?: string): WorkspaceInfo {
        if (!isValidWorkspaceId(workspaceId)) {
            throw new Error(
                `Invalid workspace ID "${workspaceId}": must be 2–10 uppercase ASCII letters (A–Z) ` +
                `with no digits or special characters.`
            );
        }

        if (description !== undefined) {
            assertWorkspaceDescription(description);
        }

        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot create workspace: project with ID "${projectId}" does not exist.`
            );
        }

        if (hasOwnKey(project.Workspaces, workspaceId)) {
            throw new Error(
                `A workspace with ID "${workspaceId}" already exists in project "${projectId}".`
            );
        }

        const timestamp = this.now();
        const workspace = {
            Description: description ?? '',
            DateCreated: timestamp,
            DateModified: timestamp,
        };

        this.projectManager.addWorkspace(projectId, workspaceId, workspace);

        return {
            ProjectID: projectId,
            WorkspaceID: workspaceId,
            Description: workspace.Description,
            DateCreated: timestamp,
            DateModified: timestamp,
            Notes: '',
        };
    }

    /**
     * Updates the `Description` and/or `Notes` of an existing workspace.
     * Always updates `DateModified` on the workspace entry.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the workspace does not exist.
     * @throws {Error} If `Description` is not a string (`Workspace description must be a string.`) or exceeds the length cap.
     */
    update(projectId: string, workspaceId: string, changes: { Description?: string; Notes?: string }): WorkspaceInfo {
        if (changes.Description !== undefined) {
            assertWorkspaceDescription(changes.Description);
        }

        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot update workspace: project with ID "${projectId}" does not exist.`
            );
        }

        if (!hasOwnKey(project.Workspaces, workspaceId)) {
            throw new NotFoundError(
                `Cannot update: workspace "${workspaceId}" does not exist in project "${projectId}".`
            );
        }

        // A Notes-only change is machine-local for folder-store projects and
        // must not bump any DateModified: it takes the explicit Notes operation.
        const updated = changes.Notes !== undefined && changes.Description === undefined
            ? this.projectManager.setWorkspaceNotes(projectId, workspaceId, changes.Notes)
            : this.projectManager.updateWorkspace(projectId, workspaceId, {
                Description: changes.Description,
                Notes: changes.Notes,
                DateModified: this.now(),
            });

        const ws = updated.Workspaces[workspaceId];
        return {
            ProjectID: projectId,
            WorkspaceID: workspaceId,
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
            Notes: ws.Notes ?? '',
        };
    }

    /**
     * Renames a workspace by changing its ID.
     *
     * - Protects the STABLE workspace: `oldId` must not be `"STABLE"`.
     * - Validates the new ID format via `isValidWorkspaceId()`.
     * - Validates the new ID is unique within the project.
     * - Updates `DateModified` on the workspace entry.
     *
     * @throws {Error} If attempting to rename the STABLE workspace.
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the workspace does not exist.
     * @throws {Error} If `newId` is not 2–10 uppercase ASCII letters.
     * @throws {Error} If a workspace with `newId` already exists in the project.
     */
    rename(projectId: string, oldId: string, newId: string): WorkspaceInfo {
        if (this.isStable(oldId)) {
            throw new Error(
                `Cannot rename the STABLE workspace: it is the default workspace for ` +
                `project "${projectId}" and cannot be renamed.`
            );
        }

        if (!isValidWorkspaceId(newId)) {
            throw new Error(
                `Invalid workspace ID "${newId}": must be 2–10 uppercase ASCII letters (A–Z) ` +
                `with no digits or special characters.`
            );
        }

        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot rename workspace: project with ID "${projectId}" does not exist.`
            );
        }

        if (!hasOwnKey(project.Workspaces, oldId)) {
            throw new NotFoundError(
                `Cannot rename: workspace "${oldId}" does not exist in project "${projectId}".`
            );
        }

        if (hasOwnKey(project.Workspaces, newId)) {
            throw new Error(
                `Cannot rename: a workspace with ID "${newId}" already exists in project "${projectId}".`
            );
        }

        const dateModified = this.now();
        const updated = this.projectManager.renameWorkspace(projectId, oldId, newId, dateModified);

        const ws = updated.Workspaces[newId];
        return {
            ProjectID: projectId,
            WorkspaceID: newId,
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
            Notes: ws.Notes ?? '',
        };
    }

    /**
     * Removes a workspace from the project.
     *
     * @throws {Error} If attempting to remove the STABLE workspace.
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the workspace does not exist.
     */
    remove(projectId: string, workspaceId: string): void {
        if (this.isStable(workspaceId)) {
            throw new Error(
                `Cannot remove the STABLE workspace: it is the default workspace for ` +
                `project "${projectId}" and cannot be deleted.`
            );
        }

        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot remove workspace: project with ID "${projectId}" does not exist.`
            );
        }

        if (!hasOwnKey(project.Workspaces, workspaceId)) {
            throw new NotFoundError(
                `Cannot remove: workspace "${workspaceId}" does not exist in project "${projectId}".`
            );
        }

        this.projectManager.removeWorkspace(projectId, workspaceId);
    }

    /**
     * Returns `true` if and only if `workspaceId` is `"STABLE"`.
     */
    isStable(workspaceId: string): boolean {
        return workspaceId === STABLE_WORKSPACE_ID;
    }
}

```
###  Path: `/src/models/workspace/workspace.manager.ts`

```ts
// `import type` used here intentionally: ProjectManager is injected via the constructor
// and never constructed inside this module, so no runtime import is needed.
import type { ProjectManager } from '../project/project.manager.js';
import { isValidWorkspaceId } from '../../utils/slug.js';
import { hasOwnKey, getOwn } from '../../utils/own-property.js';
import { NotFoundError } from '../../errors.js';
import { MAX_WORKSPACE_DESCRIPTION_LENGTH } from '../../config/config.constants.js';
import { assertMaxLength } from '../../utils/description.js';
import { STABLE_WORKSPACE_ID } from './workspace.types.js';
import type { WorkspaceInfo } from './workspace.types.js';

/**
 * Rejects a non-string workspace description (untyped REST input can reach the
 * manager despite its `string` parameter type) or one over the length cap.
 * The value itself is stored untrimmed.
 */
function assertWorkspaceDescription(description: unknown): void {
    if (typeof description !== 'string') {
        throw new Error('Workspace description must be a string.');
    }
    assertMaxLength(description, MAX_WORKSPACE_DESCRIPTION_LENGTH, 'Workspace description');
}

/**
 * Provides CRUD operations over the Workspaces collection embedded in each
 * project's storage file.
 *
 * All persistence is delegated to ProjectManager — WorkspaceManager has no
 * storage files of its own. Every public method is stateless between calls.
 *
 * ## STABLE workspace invariant
 *
 * Every project is guaranteed to have exactly one workspace with the ID
 * `"STABLE"`. This workspace is auto-created by `ProjectManager.create()` and
 * cannot be removed or renamed:
 *
 * - `remove()` throws if `workspaceId` is `"STABLE"`.
 * - `rename()` throws if `oldId` is `"STABLE"`.
 *
 * The `isStable()` helper captures the definition of "STABLE" in a single
 * place. All protection checks call it so that any future change to the
 * reserved ID only needs to be made in one location.
 */
export class WorkspaceManager {
    constructor(
        private readonly projectManager: ProjectManager,
    ) {}

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private now(): string {
        return new Date().toISOString();
    }

    // -------------------------------------------------------------------------
    // Public API
    // -------------------------------------------------------------------------

    /**
     * Returns all workspaces for the given project as flat WorkspaceInfo objects.
     *
     * @throws {Error} If the project does not exist.
     */
    list(projectId: string): WorkspaceInfo[] {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot list workspaces: project with ID "${projectId}" does not exist.`
            );
        }
        return Object.entries(project.Workspaces).map(([wsId, ws]) => ({
            ProjectID: projectId,
            WorkspaceID: wsId,
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
            Notes: ws.Notes ?? '',
        }));
    }

    /**
     * Returns the WorkspaceInfo for a single workspace, or `undefined` if not found.
     *
     * @throws {Error} If the project does not exist.
     */
    getById(projectId: string, workspaceId: string): WorkspaceInfo | undefined {
        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot get workspace: project with ID "${projectId}" does not exist.`
            );
        }
        const ws = getOwn(project.Workspaces, workspaceId);
        if (!ws) {
            return undefined;
        }
        return {
            ProjectID: projectId,
            WorkspaceID: workspaceId,
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
            Notes: ws.Notes ?? '',
        };
    }

    /**
     * Creates a new workspace in the given project.
     *
     * - Validates `workspaceId` format via `isValidWorkspaceId()`.
     * - Validates that no workspace with the same ID already exists in the project.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If `workspaceId` is not 2–10 uppercase ASCII letters.
     * @throws {Error} If a workspace with `workspaceId` already exists in the project.
     * @throws {Error} If `description` is not a string (`Workspace description must be a string.`) or exceeds the length cap.
     */
    create(projectId: string, workspaceId: string, description?: string): WorkspaceInfo {
        if (!isValidWorkspaceId(workspaceId)) {
            throw new Error(
                `Invalid workspace ID "${workspaceId}": must be 2–10 uppercase ASCII letters (A–Z) ` +
                `with no digits or special characters.`
            );
        }

        if (description !== undefined) {
            assertWorkspaceDescription(description);
        }

        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot create workspace: project with ID "${projectId}" does not exist.`
            );
        }

        if (hasOwnKey(project.Workspaces, workspaceId)) {
            throw new Error(
                `A workspace with ID "${workspaceId}" already exists in project "${projectId}".`
            );
        }

        const timestamp = this.now();
        const workspace = {
            Description: description ?? '',
            DateCreated: timestamp,
            DateModified: timestamp,
        };

        this.projectManager.addWorkspace(projectId, workspaceId, workspace);

        return {
            ProjectID: projectId,
            WorkspaceID: workspaceId,
            Description: workspace.Description,
            DateCreated: timestamp,
            DateModified: timestamp,
            Notes: '',
        };
    }

    /**
     * Updates the `Description` and/or `Notes` of an existing workspace.
     * Always updates `DateModified` on the workspace entry.
     *
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the workspace does not exist.
     * @throws {Error} If `Description` is not a string (`Workspace description must be a string.`) or exceeds the length cap.
     */
    update(projectId: string, workspaceId: string, changes: { Description?: string; Notes?: string }): WorkspaceInfo {
        if (changes.Description !== undefined) {
            assertWorkspaceDescription(changes.Description);
        }

        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot update workspace: project with ID "${projectId}" does not exist.`
            );
        }

        if (!hasOwnKey(project.Workspaces, workspaceId)) {
            throw new NotFoundError(
                `Cannot update: workspace "${workspaceId}" does not exist in project "${projectId}".`
            );
        }

        // A Notes-only change is machine-local for folder-store projects and
        // must not bump any DateModified: it takes the explicit Notes operation.
        const updated = changes.Notes !== undefined && changes.Description === undefined
            ? this.projectManager.setWorkspaceNotes(projectId, workspaceId, changes.Notes)
            : this.projectManager.updateWorkspace(projectId, workspaceId, {
                Description: changes.Description,
                Notes: changes.Notes,
                DateModified: this.now(),
            });

        const ws = updated.Workspaces[workspaceId];
        return {
            ProjectID: projectId,
            WorkspaceID: workspaceId,
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
            Notes: ws.Notes ?? '',
        };
    }

    /**
     * Renames a workspace by changing its ID.
     *
     * - Protects the STABLE workspace: `oldId` must not be `"STABLE"`.
     * - Validates the new ID format via `isValidWorkspaceId()`.
     * - Validates the new ID is unique within the project.
     * - Updates `DateModified` on the workspace entry.
     *
     * @throws {Error} If attempting to rename the STABLE workspace.
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the workspace does not exist.
     * @throws {Error} If `newId` is not 2–10 uppercase ASCII letters.
     * @throws {Error} If a workspace with `newId` already exists in the project.
     */
    rename(projectId: string, oldId: string, newId: string): WorkspaceInfo {
        if (this.isStable(oldId)) {
            throw new Error(
                `Cannot rename the STABLE workspace: it is the default workspace for ` +
                `project "${projectId}" and cannot be renamed.`
            );
        }

        if (!isValidWorkspaceId(newId)) {
            throw new Error(
                `Invalid workspace ID "${newId}": must be 2–10 uppercase ASCII letters (A–Z) ` +
                `with no digits or special characters.`
            );
        }

        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot rename workspace: project with ID "${projectId}" does not exist.`
            );
        }

        if (!hasOwnKey(project.Workspaces, oldId)) {
            throw new NotFoundError(
                `Cannot rename: workspace "${oldId}" does not exist in project "${projectId}".`
            );
        }

        if (hasOwnKey(project.Workspaces, newId)) {
            throw new Error(
                `Cannot rename: a workspace with ID "${newId}" already exists in project "${projectId}".`
            );
        }

        const dateModified = this.now();
        const updated = this.projectManager.renameWorkspace(projectId, oldId, newId, dateModified);

        const ws = updated.Workspaces[newId];
        return {
            ProjectID: projectId,
            WorkspaceID: newId,
            Description: ws.Description,
            DateCreated: ws.DateCreated,
            DateModified: ws.DateModified,
            Notes: ws.Notes ?? '',
        };
    }

    /**
     * Removes a workspace from the project.
     *
     * @throws {Error} If attempting to remove the STABLE workspace.
     * @throws {Error} If the project does not exist.
     * @throws {Error} If the workspace does not exist.
     */
    remove(projectId: string, workspaceId: string): void {
        if (this.isStable(workspaceId)) {
            throw new Error(
                `Cannot remove the STABLE workspace: it is the default workspace for ` +
                `project "${projectId}" and cannot be deleted.`
            );
        }

        const project = this.projectManager.getById(projectId);
        if (!project) {
            throw new NotFoundError(
                `Cannot remove workspace: project with ID "${projectId}" does not exist.`
            );
        }

        if (!hasOwnKey(project.Workspaces, workspaceId)) {
            throw new NotFoundError(
                `Cannot remove: workspace "${workspaceId}" does not exist in project "${projectId}".`
            );
        }

        this.projectManager.removeWorkspace(projectId, workspaceId);
    }

    /**
     * Returns `true` if and only if `workspaceId` is `"STABLE"`.
     */
    isStable(workspaceId: string): boolean {
        return workspaceId === STABLE_WORKSPACE_ID;
    }
}

```
###  Path: `/src/models/workspace/workspace.types.ts`

```ts
import type { ProjectWorkspace } from '../project/project.types.js';

export type { ProjectWorkspace };

/**
 * The reserved workspace ID for the default stable workspace.
 * Every project is guaranteed to have exactly one workspace with this ID.
 */
export const STABLE_WORKSPACE_ID = 'STABLE';

/**
 * Flat view of a workspace that includes its parent project ID.
 * Returned by WorkspaceManager.list() and WorkspaceManager.getById().
 */
export interface WorkspaceInfo {
    /** ID of the project this workspace belongs to. */
    ProjectID: string;

    /** Unique workspace identifier (2–10 uppercase ASCII letters, e.g. "STABLE", "DEV"). */
    WorkspaceID: string;

    /** Human-readable description of this workspace. */
    Description: string;

    /** ISO 8601 timestamp when this workspace was created. */
    DateCreated: string;

    /** ISO 8601 timestamp when this workspace was last modified. */
    DateModified: string;

    /** Free-text notes about this workspace. Empty string when none have been set. */
    Notes: string;
}

```
###  Path: `/src/models/workspace/workspace.types.ts`

```ts
import type { ProjectWorkspace } from '../project/project.types.js';

export type { ProjectWorkspace };

/**
 * The reserved workspace ID for the default stable workspace.
 * Every project is guaranteed to have exactly one workspace with this ID.
 */
export const STABLE_WORKSPACE_ID = 'STABLE';

/**
 * Flat view of a workspace that includes its parent project ID.
 * Returned by WorkspaceManager.list() and WorkspaceManager.getById().
 */
export interface WorkspaceInfo {
    /** ID of the project this workspace belongs to. */
    ProjectID: string;

    /** Unique workspace identifier (2–10 uppercase ASCII letters, e.g. "STABLE", "DEV"). */
    WorkspaceID: string;

    /** Human-readable description of this workspace. */
    Description: string;

    /** ISO 8601 timestamp when this workspace was created. */
    DateCreated: string;

    /** ISO 8601 timestamp when this workspace was last modified. */
    DateModified: string;

    /** Free-text notes about this workspace. Empty string when none have been set. */
    Notes: string;
}

```
---
**File Statistics**
- **Size**: 373.54 KB
- **Lines**: 9608
File: `modules/models/architecture-core.md`
