import { FILE_DEFINITION_MAX_CONTENT_BYTES } from '../file-definition.js';
import { VARIABLE_COMMANDS, type VariableLookup } from './variable-commands.js';
import type { VariableIssue } from './variable-issue.js';
import { containsCommandBoundary, parseVariableContent } from './variable-syntax.js';

export type { VariableLookup } from './variable-commands.js';

export type VariableRenderResult =
    | { ok: true; content: string }
    | { ok: false; issues: VariableIssue[] };

/**
 * Renders the variable commands of `content`. Content without a known command
 * boundary is returned as the identical string (V5). The output is held to the
 * stored-content size limit (V8). All problems are collected, not just the first.
 */
export function renderVariableContent(content: string, lookup: VariableLookup): VariableRenderResult {
    if (!containsCommandBoundary(content)) {
        return { ok: true, content };
    }

    const issues: VariableIssue[] = [];
    let output = '';
    for (const segment of parseVariableContent(content).segments) {
        if (segment.kind === 'literal') {
            output += segment.text;
        } else if (segment.kind === 'issue') {
            issues.push({ kind: 'syntax', message: segment.message, line: segment.line, column: segment.column });
        } else {
            const spec = VARIABLE_COMMANDS.get(segment.name);
            const result = spec?.render(segment.args, lookup);
            if (result === undefined) {
                issues.push({ kind: 'syntax', message: `Unknown command "${segment.name}".`, line: segment.line, column: segment.column });
            } else if (result.ok) {
                output += result.value;
            } else {
                issues.push({
                    kind: 'undefined-variable',
                    message: `Variable $${result.variable} is not defined.`,
                    line: segment.line,
                    column: segment.column,
                    variable: result.variable,
                });
            }
        }
    }

    if (issues.length > 0) {
        return { ok: false, issues };
    }
    if (Buffer.byteLength(output, 'utf8') > FILE_DEFINITION_MAX_CONTENT_BYTES) {
        return {
            ok: false,
            issues: [{ kind: 'too-large', message: `The rendered content exceeds the ${FILE_DEFINITION_MAX_CONTENT_BYTES} byte limit.` }],
        };
    }
    return { ok: true, content: output };
}
