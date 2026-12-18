/**
 * File templates — reusable file definitions kept in a project store and
 * copied as independent custom files.
 *
 * This module is pure (no filesystem access). A template carries the same
 * field set as a {@link CustomFile}; its path is only a default suggestion, so
 * two templates may share one. Validation reuses the custom-file rules so
 * path-segment, reserved-name, label, description and content rules stay
 * single-sourced.
 */

import {
    isExecutableFile,
    type LineEndingSetting,
    validateCustomFileInput,
    type CustomFileInput,
} from '../project/custom-file.js';
import { isAutoExecutingConfigPath } from '../store/store-trust.js';

/** A stored file template. Same field set as {@link CustomFile}. */
export interface FileTemplate {
    /** Stable unique identifier (UUID). */
    Id: string;
    /** Default directory relative to the workspace root (`/` separators, no leading/trailing slash). */
    Directory: string;
    /** Default file name including extension. */
    FileName: string;
    /** Short human-readable label. */
    Label: string;
    /** Description of what the file is for. May be empty. */
    Description: string;
    /** UTF-8 text content, copied verbatim. */
    Content: string;
    /** Whether a copy is listed in the generated workspace `AGENTS.md` by default. */
    ListInAgents: boolean;
    /** Optional line-ending setting; absent means the default policy. */
    LineEnding?: LineEndingSetting;
    /** ISO 8601 timestamp of the last change. */
    DateModified: string;
}

/** Mutable user-supplied fields of a template (identical to a custom file's). */
export type FileTemplateInput = CustomFileInput;

/** Addresses a template across stores. */
export interface TemplateRef {
    storeId: string;
    templateId: string;
}

/** Result of classifying a file path and content for the risk gate and previews. */
export interface TemplateFileClassification {
    /** A script (shebang or executable extension). */
    executable: boolean;
    /** Tool configuration that may run code automatically (heuristic). */
    autoExecuting: boolean;
}

/**
 * Everything a caller needs to use a template once: the template as read, the
 * final path, and the risk classification of that final path and content.
 * Produced once per request by `TemplateManager.resolveForUse`; the gate, the
 * notices and the copy all consume this one value.
 */
export interface TemplateUseResolution {
    template: FileTemplate;
    /** Final directory (template default or override), normalised. */
    directory: string;
    /** Final file name (template default or override). */
    fileName: string;
    /** True when the template's store differs from the target project's store. */
    crossStore: boolean;
    executable: boolean;
    autoExecuting: boolean;
    /** True for a flagged template from a folder store (decision D3). */
    riskAcknowledgementRequired: boolean;
}

/**
 * Validates and normalises template input with the custom-file rules.
 *
 * @throws {Error} With a user-presentable message on the first violation.
 */
export function validateFileTemplateInput(input: FileTemplateInput): FileTemplateInput {
    return validateCustomFileInput(input, []);
}

/**
 * The single executable / auto-executing classifier of the template feature:
 * the store preview, `resolveForUse` and the risk gate all use it.
 *
 * @param relativePath Workspace-relative path (`dir/name`, or just the name).
 * @param content      File content (for shebang detection).
 */
export function classifyTemplateFile(relativePath: string, content: string): TemplateFileClassification {
    const normalised = relativePath.replace(/\\/g, '/');
    const fileName = normalised.slice(normalised.lastIndexOf('/') + 1);
    return {
        executable: isExecutableFile(fileName, content),
        autoExecuting: isAutoExecutingConfigPath(normalised),
    };
}
