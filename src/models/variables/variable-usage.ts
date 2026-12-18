import { VariableIssueError } from '../../errors.js';
import { VARIABLE_COMMANDS } from './variable-commands.js';
import { isCustomVariableName } from './variable-names.js';
import type { VariableIssue } from './variable-issue.js';
import { containsCommandBoundary, parseVariableContent } from './variable-syntax.js';

/**
 * Checks the variable commands of `content` without rendering: syntax errors
 * and variables `isKnown` rejects. `CUSTOM_` names that are not known get the
 * "user-defined variables are not available yet" message.
 */
export function validateVariableUsage(content: string, isKnown: (name: string) => boolean): VariableIssue[] {
    if (!containsCommandBoundary(content)) {
        return [];
    }
    const issues: VariableIssue[] = [];
    for (const segment of parseVariableContent(content).segments) {
        if (segment.kind === 'issue') {
            issues.push({ kind: 'syntax', message: segment.message, line: segment.line, column: segment.column });
        } else if (segment.kind === 'command') {
            for (const name of VARIABLE_COMMANDS.get(segment.name)?.variables(segment.args) ?? []) {
                if (isKnown(name)) {
                    continue;
                }
                issues.push({
                    kind: 'undefined-variable',
                    message: isCustomVariableName(name)
                        ? `Variable $${name} is not available: user-defined variables are not available yet.`
                        : `Variable $${name} is not available here.`,
                    line: segment.line,
                    column: segment.column,
                    variable: name,
                });
            }
        }
    }
    return issues;
}

/** Throws a `VariableIssueError` naming every offending variable and its line. */
export function assertVariableUsage(content: string, isKnown: (name: string) => boolean): void {
    const issues = validateVariableUsage(content, isKnown);
    if (issues.length === 0) {
        return;
    }
    const where = (issue: VariableIssue): string => (issue.line === undefined ? '' : ` (line ${issue.line})`);
    const variables = issues.filter((issue) => issue.kind === 'undefined-variable' && issue.variable !== undefined);
    const syntax = issues.filter((issue) => issue.kind === 'syntax');
    const parts: string[] = [];
    if (variables.length > 0) {
        parts.push(`The content uses variables that are not available here: ${variables.map((issue) => `$${issue.variable}${where(issue)}`).join(', ')}.`);
        if (variables.some((issue) => issue.variable !== undefined && isCustomVariableName(issue.variable))) {
            parts.push('Note: user-defined variables are not available yet.');
        }
    }
    if (syntax.length > 0) {
        parts.push(`The content has variable syntax errors: ${syntax.map((issue) => `${issue.message}${where(issue)}`).join(' ')}`);
    }
    throw new VariableIssueError(parts.join(' '), issues);
}
