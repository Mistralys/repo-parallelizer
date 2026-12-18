/**
 * A single problem found while validating the variable commands of a custom
 * file (types only). Carried by `VariableIssueError` and returned to REST
 * clients as `issues`.
 */
export interface VariableIssue {
    /** `syntax`: malformed command; `undefined-variable`: unknown `$NAME`; `too-large`: output exceeds the size limit. */
    kind: 'syntax' | 'undefined-variable' | 'too-large';
    message: string;
    /** 1-based line of the problem in the stored content, when known. */
    line?: number;
    /** 1-based column of the problem in the stored content, when known. */
    column?: number;
    /** The variable name concerned (for `undefined-variable`). */
    variable?: string;
}
