import type { CustomFile } from '../models/project/custom-file.js';
import { builtinLookup } from '../models/variables/builtin-variables.js';
import type { VariableIssue } from '../models/variables/variable-issue.js';
import { renderCustomFileForWorkspace } from '../orchestration/custom-file-rendering.js';
import type { CustomFilePreviewBody } from './custom-file-body.js';

/** Response body of the custom-file preview routes. */
export type CustomFilePreviewResponse =
    | { ok: true; content: string; executable: boolean; lineEnding: 'lf' | 'crlf' | null }
    | { ok: false; issues: VariableIssue[] };

/**
 * Renders unsaved content for one workspace without writing anything.
 *
 * Builds a synthetic file carrying the body's line-ending setting as given
 * (absent means the legacy policy and answers `null`) and renders it through
 * `renderCustomFileForWorkspace`, the same function the write path uses, so
 * preview and written content cannot disagree. Line endings are applied by
 * that function only.
 */
export function previewCustomFile(
    body: CustomFilePreviewBody,
    projectsFolder: string,
    projectId: string,
    workspaceId: string,
): CustomFilePreviewResponse {
    const file: CustomFile = {
        Id: 'preview',
        Directory: body.directory,
        FileName: body.fileName,
        Label: '',
        Description: '',
        Content: body.content,
        ListInAgents: false,
        ...(body.lineEnding !== undefined ? { LineEnding: body.lineEnding } : {}),
        DateModified: new Date().toISOString(),
    };
    const result = renderCustomFileForWorkspace(file, builtinLookup({ projectsFolder, projectId, workspaceId }));
    if (!result.ok) {
        return { ok: false, issues: result.issues };
    }
    return {
        ok: true,
        content: result.content,
        executable: result.executable,
        lineEnding: body.lineEnding ?? null,
    };
}
