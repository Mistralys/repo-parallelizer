/**
 * The store template file format: the ONLY module that knows how a file
 * template is laid out inside a store.
 *
 * Layout of one template (paths relative to the store root):
 *
 * ```
 * templates/{id}/template.json            definition, no content
 * templates/{id}/content/{FileName}       raw content, byte for byte
 * ```
 *
 * Content lives one level below the definition so a template whose file is
 * named `template.json` can never collide with the definition.
 *
 * The module is pure: it never touches the filesystem. Reading goes through
 * the abstract {@link StoreFileSource} (rooted at the store root). Everything
 * read is untrusted and re-validated; a template that fails validation yields
 * {@link StoreProblem}s and is excluded.
 */
import { createHash } from 'node:crypto';
import { hasOwnKey } from '../../utils/own-property.js';
import { errorMessage, isRecord, MAX_COLLECTED_PROBLEMS, readStringOrError } from './store-format-helpers.js';
import { containsGeneratedMarker } from '../../utils/single-paragraph-text.js';
import { CUSTOM_FILE_MAX_CONTENT_BYTES, isLineEndingSetting, type LineEndingSetting } from '../project/custom-file.js';
import { validateFileTemplateInput, type FileTemplate } from '../template/file-template.js';
import {
    STORE_MAX_TOTAL_CONTENT_BYTES,
    type StoreFileEntry,
    type StoreFileSet,
    type StoreFileSource,
} from './store-project-file.js';
import type { StoreProblem } from './store.types.js';

/** Directory (store root relative) holding one folder per template. */
export const STORE_TEMPLATES_DIR = 'templates';

/** Name of the definition file inside a template folder. */
export const STORE_TEMPLATE_FILE = 'template.json';

/** Maximum number of templates read from one store. */
export const STORE_MAX_TEMPLATES = 200;

/** Maximum size of `template.json`, in bytes. */
export const STORE_TEMPLATE_FILE_MAX_BYTES = 64 * 1024;

/** Current `SchemaVersion` of `template.json`. */
export const STORE_TEMPLATE_SCHEMA_VERSION = 1;

/** Maximum number of problems reported for one store read (bounds a hostile store). */
const MAX_PROBLEMS = MAX_COLLECTED_PROBLEMS;

/** Subfolder of a template folder that holds the raw content. */
const CONTENT_DIR = 'content';

/** Shape of a template ID used as a folder name (UUIDs fit). */
const TEMPLATE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Whether `id` is usable as a template ID (and so as a template folder name). */
export function isValidTemplateId(id: unknown): id is string {
    return typeof id === 'string' && TEMPLATE_ID_RE.test(id);
}

/** Problem code for every template problem. */
const PROBLEM_CODE = 'invalid-template';

/** Result of parsing one template. */
export type ParseTemplateResult =
    | { ok: true; template: FileTemplate }
    | { ok: false; problems: StoreProblem[] };

/** Result of parsing every template of a store. */
export interface ParseTemplatesResult {
    templates: FileTemplate[];
    problems: StoreProblem[];
}

/** Running total of content bytes shared across the templates of one read. */
export interface TemplateContentBudget {
    totalBytes: number;
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** Path of the definition file of a template. */
export function templateDefinitionPath(id: string): string {
    return `${STORE_TEMPLATES_DIR}/${id}/${STORE_TEMPLATE_FILE}`;
}

/** Path of the raw content file of a template. */
export function templateContentPath(template: Pick<FileTemplate, 'Id' | 'FileName'>): string {
    return `${STORE_TEMPLATES_DIR}/${template.Id}/${CONTENT_DIR}/${template.FileName}`;
}

// ---------------------------------------------------------------------------
// Serialise
// ---------------------------------------------------------------------------

/**
 * Serialises a template into store files: content first, definition last (an
 * interrupted write never leaves a definition that references missing content).
 *
 * @throws {Error} When the template is invalid.
 */
export function serialiseTemplate(template: FileTemplate): StoreFileSet {
    if (typeof template.Id !== 'string' || !TEMPLATE_ID_RE.test(template.Id)) {
        throw new Error('The template Id must be 1-64 letters, digits, "_" or "-".');
    }
    const validated = validateFileTemplateInput({
        Directory: template.Directory,
        FileName: template.FileName,
        Label: template.Label,
        Description: template.Description,
        Content: template.Content,
        ListInAgents: template.ListInAgents,
        ...(template.LineEnding !== undefined ? { LineEnding: template.LineEnding } : {}),
    });
    if (validated.FileName !== template.FileName) {
        throw new Error('The template file name must not have leading or trailing whitespace.');
    }
    if (containsGeneratedMarker(validated.Label) || containsGeneratedMarker(validated.Description)) {
        throw new Error('The template label and description must not contain generated-marker text.');
    }
    const content: StoreFileEntry = {
        path: templateContentPath({ Id: template.Id, FileName: validated.FileName }),
        content: validated.Content,
    };
    const definition = {
        SchemaVersion: STORE_TEMPLATE_SCHEMA_VERSION,
        Id: template.Id,
        Directory: validated.Directory,
        FileName: validated.FileName,
        Label: validated.Label,
        Description: validated.Description,
        ListInAgents: validated.ListInAgents,
        ...(validated.LineEnding !== undefined ? { LineEnding: validated.LineEnding } : {}),
        DateModified: template.DateModified,
    };
    return [content, { path: templateDefinitionPath(template.Id), content: `${JSON.stringify(definition, null, 2)}\n` }];
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

/**
 * Parses and validates one template. `source` is rooted at the store root.
 *
 * @param budget Shared content-byte budget; pass one value across calls to bound a whole store.
 */
export function parseTemplate(
    source: StoreFileSource,
    templateId: string,
    budget: TemplateContentBudget = { totalBytes: 0 },
): ParseTemplateResult {
    const fail = (message: string): ParseTemplateResult => ({
        ok: false,
        problems: [{ code: PROBLEM_CODE, message: `Template "${String(templateId).slice(0, 80)}": ${message}` }],
    });

    if (typeof templateId !== 'string' || !TEMPLATE_ID_RE.test(templateId)) {
        return fail('the folder name is not a valid template ID (1-64 letters, digits, "_" or "-").');
    }
    const definitionPath = templateDefinitionPath(templateId);
    if (!source.isRegularFile(definitionPath)) {
        return fail(`"${definitionPath}" is missing or is not a regular file.`);
    }
    let raw: unknown;
    try {
        raw = JSON.parse(source.readText(definitionPath, STORE_TEMPLATE_FILE_MAX_BYTES));
    } catch (error) {
        return fail(`"${definitionPath}" cannot be read as JSON: ${errorMessage(error)}`);
    }
    if (!isRecord(raw)) return fail(`"${definitionPath}" must contain a JSON object.`);

    const version = raw['SchemaVersion'];
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
        return fail('"SchemaVersion" must be a positive integer.');
    }
    if (version > STORE_TEMPLATE_SCHEMA_VERSION) {
        return fail(`schema version ${version} is newer than the supported version ${STORE_TEMPLATE_SCHEMA_VERSION}.`);
    }

    const fields: Record<string, string | undefined> = {};
    for (const [key, required] of [
        ['Id', true], ['Directory', true], ['FileName', true], ['Label', true],
        ['Description', false], ['DateModified', true],
    ] as const) {
        const value = readStringOrError(raw, key, required);
        if (value instanceof Error) return fail(value.message);
        fields[key] = value;
    }
    if (fields['Id'] !== templateId) {
        return fail(`the Id "${String(fields['Id'])}" does not match its folder name.`);
    }
    let listInAgents = false;
    if (hasOwnKey(raw, 'ListInAgents') && raw['ListInAgents'] !== undefined) {
        if (typeof raw['ListInAgents'] !== 'boolean') return fail('"ListInAgents" must be a boolean.');
        listInAgents = raw['ListInAgents'];
    }
    let lineEnding: LineEndingSetting | undefined;
    if (hasOwnKey(raw, 'LineEnding') && raw['LineEnding'] !== undefined) {
        if (!isLineEndingSetting(raw['LineEnding'])) return fail('"LineEnding" must be "lf" or "crlf".');
        lineEnding = raw['LineEnding'];
    }
    const fileName = fields['FileName'] as string;
    // Validate the name before any filesystem probe (content is checked in full below).
    try {
        validateFileTemplateInput({
            Directory: fields['Directory'] as string,
            FileName: fileName,
            Label: fields['Label'] as string,
            Description: fields['Description'] ?? '',
            Content: '',
            ListInAgents: false,
        });
    } catch (error) {
        return fail(errorMessage(error));
    }
    if (fileName.trim() !== fileName) {
        return fail('"FileName" must not have leading or trailing whitespace.');
    }
    const label = fields['Label'] as string;
    const description = fields['Description'] ?? '';
    if (containsGeneratedMarker(label) || containsGeneratedMarker(description)) {
        return fail('"Label" and "Description" must not contain generated-marker text.');
    }

    // Content must be a regular, non-symlinked file whose exact-case name is listed.
    const contentPath = templateContentPath({ Id: templateId, FileName: fileName });
    const contentDir = `${STORE_TEMPLATES_DIR}/${templateId}/${CONTENT_DIR}`;
    if (!source.isRegularFile(contentPath) || !source.list(contentDir).includes(fileName)) {
        return fail(`content file "${contentPath}" is missing or is not a regular file.`);
    }
    let content: string;
    try {
        content = source.readText(contentPath, CUSTOM_FILE_MAX_CONTENT_BYTES);
    } catch (error) {
        return fail(`content file cannot be read: ${errorMessage(error)}`);
    }
    if (budget.totalBytes + Buffer.byteLength(content, 'utf8') > STORE_MAX_TOTAL_CONTENT_BYTES) {
        return fail('the combined size of the template contents is too large.');
    }

    let validated;
    try {
        validated = validateFileTemplateInput({
            Directory: fields['Directory'] as string,
            FileName: fileName,
            Label: label,
            Description: description,
            Content: content,
            ListInAgents: listInAgents,
            ...(lineEnding !== undefined ? { LineEnding: lineEnding } : {}),
        });
    } catch (error) {
        return fail(errorMessage(error));
    }
    if (validated.FileName !== fileName) {
        return fail('"FileName" must not have leading or trailing whitespace.');
    }
    // Only a fully valid template counts against the shared budget.
    budget.totalBytes += Buffer.byteLength(content, 'utf8');
    return {
        ok: true,
        template: {
            Id: templateId,
            Directory: validated.Directory,
            FileName: validated.FileName,
            Label: validated.Label,
            Description: validated.Description,
            Content: validated.Content,
            ListInAgents: validated.ListInAgents,
            ...(validated.LineEnding !== undefined ? { LineEnding: validated.LineEnding } : {}),
            DateModified: fields['DateModified'] as string,
        },
    };
}

/**
 * Parses every template folder of a store (sorted by folder name). Invalid
 * templates are excluded and reported; templates past {@link STORE_MAX_TEMPLATES}
 * are excluded with one `too-many-templates` problem.
 */
export function parseTemplates(source: StoreFileSource): ParseTemplatesResult {
    const templates: FileTemplate[] = [];
    const problems: StoreProblem[] = [];
    const addProblems = (list: StoreProblem[]): void => {
        for (const problem of list) {
            if (problems.length < MAX_PROBLEMS) problems.push(problem);
        }
    };
    const budget: TemplateContentBudget = { totalBytes: 0 };
    let overflow = false;

    for (const name of [...source.list(STORE_TEMPLATES_DIR)].sort()) {
        if (templates.length >= STORE_MAX_TEMPLATES) {
            overflow = true;
            break;
        }
        const result = parseTemplate(source, name, budget);
        if (result.ok) templates.push(result.template);
        else addProblems(result.problems);
    }
    if (overflow) {
        addProblems([{
            code: 'too-many-templates',
            message: `The store has more than ${STORE_MAX_TEMPLATES} templates; the rest are ignored.`,
        }]);
    }
    return { templates, problems };
}

// ---------------------------------------------------------------------------
// Fingerprint
// ---------------------------------------------------------------------------

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Content fingerprint of one template: SHA-256 over the Id, the definition
 * fields and a hash of the content. `DateModified` is excluded, so only a real
 * change of the template changes it.
 */
export function computeTemplateFingerprint(template: FileTemplate): string {
    return sha256(JSON.stringify({
        version: 1,
        id: template.Id,
        directory: template.Directory,
        fileName: template.FileName,
        label: template.Label,
        description: template.Description,
        listInAgents: template.ListInAgents,
        ...(template.LineEnding !== undefined ? { lineEnding: template.LineEnding } : {}),
        contentSha256: sha256(template.Content),
    }));
}
