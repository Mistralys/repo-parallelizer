import {
    applyLineEnding,
    isExecutableFile,
    type CustomFile,
} from '../models/project/custom-file.js';
import { renderVariableContent, type VariableLookup } from '../models/variables/variable-renderer.js';
import type { VariableIssue } from '../models/variables/variable-issue.js';

/** Outcome of rendering one custom file for one workspace. */
export type CustomFileRenderResult =
    | { ok: true; content: string; executable: boolean }
    | { ok: false; issues: VariableIssue[] };

/**
 * Renders a custom file for one workspace: substitutes its variable commands
 * through `lookup`, applies the file's line-ending setting to the result and
 * derives the executable flag from the rendered content (so a rendered `#!`
 * first line counts). Stored content is never modified.
 *
 * Pure: no filesystem access. This is the single rendering entry point used by
 * `writeCustomFiles`; the write path is the only place a file is rendered for
 * disk.
 */
export function renderCustomFileForWorkspace(file: CustomFile, lookup: VariableLookup): CustomFileRenderResult {
    const rendered = renderVariableContent(file.Content, lookup);
    if (!rendered.ok) {
        return { ok: false, issues: rendered.issues };
    }
    return {
        ok: true,
        content: applyLineEnding(rendered.content, file.LineEnding, file.FileName),
        executable: isExecutableFile(file.FileName, rendered.content),
    };
}
