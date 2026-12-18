import { VARIABLE_COMMANDS, type VariableCommandArg } from './variable-commands.js';
import { isValidVariableName } from './variable-names.js';

/** Position of a command or problem in the source content (1-based line and column, 0-based offset). */
export interface VariableSourcePosition {
    offset: number;
    line: number;
    column: number;
}

export type ContentSegment =
    | { kind: 'literal'; text: string }
    | ({ kind: 'command'; name: string; args: VariableCommandArg[] } & VariableSourcePosition)
    | ({ kind: 'issue'; message: string } & VariableSourcePosition);

export interface ParsedContent {
    segments: ContentSegment[];
}

interface CommandOpen {
    /** Offset of the first backslash of the run directly before the brace (equals the brace offset when none). */
    runStart: number;
    slashes: number;
    name: string;
}

/**
 * Finds the next known command opening (`{name:`) at or after `from`, together
 * with the backslash run directly before it. Linear: uses indexOf and counts
 * backslashes backwards once per match, never backtracking over a run.
 */
function findCommandOpen(content: string, from: number, nextByName: Map<string, number>): CommandOpen | null {
    let best: { index: number; name: string } | null = null;
    for (const name of VARIABLE_COMMANDS.keys()) {
        let index = nextByName.get(name) ?? from;
        if (index !== -1 && index < from) {
            index = from;
        }
        if (index !== -1) {
            index = content.indexOf(`{${name}:`, index);
        }
        nextByName.set(name, index);
        if (index !== -1 && (best === null || index < best.index)) {
            best = { index, name };
        }
    }
    if (best === null) {
        return null;
    }
    let runStart = best.index;
    while (runStart > from && content[runStart - 1] === '\\') {
        runStart--;
    }
    return { runStart, slashes: best.index - runStart, name: best.name };
}

/** Whether `content` contains the opening of any known command (cheap pre-check for the V5 short-circuit). */
export function containsCommandBoundary(content: string): boolean {
    for (const name of VARIABLE_COMMANDS.keys()) {
        if (content.includes(`{${name}:`)) {
            return true;
        }
    }
    return false;
}

/** Incremental line/column lookup for monotonically increasing offsets (avoids rescanning from the start). */
function createPositionTracker(content: string): (offset: number) => { line: number; column: number } {
    let line = 1;
    let lineStart = 0;
    let scanned = 0;
    return (offset) => {
        for (let i = content.indexOf('\n', scanned); i !== -1 && i < offset; i = content.indexOf('\n', scanned)) {
            line++;
            lineStart = i + 1;
            scanned = i + 1;
        }
        return { line, column: offset - lineStart + 1 };
    };
}

interface BodyResult {
    /** Offset just past the closing brace; for a broken body the end of the line, so the scan never repeats. */
    end: number;
    args: VariableCommandArg[];
    error?: string;
}

/** Parses the arguments of a live command, starting directly after the colon. Commands end at `}` and never span lines. */
function parseBody(content: string, start: number): BodyResult {
    const args: VariableCommandArg[] = [];
    let i = start;
    while (i < content.length) {
        const ch = content[i];
        if (ch === '}') {
            return { end: i + 1, args };
        }
        if (ch === '\n' || ch === '\r') {
            break;
        }
        if (ch === ' ' || ch === '\t') {
            i++;
        } else if (ch === '$') {
            let j = i + 1;
            while (j < content.length && /[A-Za-z0-9_.]/.test(content[j])) {
                j++;
            }
            const name = content.slice(i + 1, j);
            if (!isValidVariableName(name)) {
                return { end: closeAfter(content, j), args, error: `Invalid variable name "$${name}".` };
            }
            args.push({ kind: 'variable', name });
            i = j;
        } else if (ch === '"') {
            let value = '';
            let j = i + 1;
            let closed = false;
            while (j < content.length && content[j] !== '\n' && content[j] !== '\r') {
                if (content[j] === '\\' && content[j + 1] === '"') {
                    value += '"';
                    j += 2;
                } else if (content[j] === '"') {
                    closed = true;
                    j++;
                    break;
                } else {
                    value += content[j];
                    j++;
                }
            }
            if (!closed) {
                return { end: closeAfter(content, j), args, error: 'Unterminated quoted parameter.' };
            }
            args.push({ kind: 'quoted', value });
            i = j;
        } else {
            return { end: closeAfter(content, i), args, error: `Unexpected character "${ch}".` };
        }
    }
    return { end: i, args, error: 'The command is not closed with "}".' };
}

/** Offset past the next `}` on the same line, or the end of the line when there is none. */
function closeAfter(content: string, from: number): number {
    let i = from;
    while (i < content.length && content[i] !== '\n' && content[i] !== '\r') {
        if (content[i] === '}') {
            return i + 1;
        }
        i++;
    }
    return i;
}

/**
 * Parses content into literal text, live commands and syntax issues in one
 * left-to-right scan. A `{` starts a command only when a known command name
 * and `:` follow it directly. Backslashes count only directly before such a
 * brace (V4): an odd run escapes the command (half the backslashes rounded
 * down, then the command written literally with `\}` as `}` and `\"` as `"`);
 * an even run leaves it live (half the backslashes).
 */
export function parseVariableContent(content: string): ParsedContent {
    const segments: ContentSegment[] = [];
    let literal = '';
    const flush = (): void => {
        if (literal !== '') {
            segments.push({ kind: 'literal', text: literal });
            literal = '';
        }
    };

    const nextByName = new Map<string, number>();
    const positionAt = createPositionTracker(content);
    // End of a line already known to hold no closing brace after an escaped opener (keeps rescans linear).
    let noCloseLineEnd = -1;
    let cursor = 0;
    for (let match = findCommandOpen(content, 0, nextByName); match !== null; match = findCommandOpen(content, cursor, nextByName)) {
        const runStart = match.runStart;
        const slashes = match.slashes;
        const braceOffset = runStart + slashes;
        const afterColon = braceOffset + match.name.length + 2;
        literal += content.slice(cursor, runStart) + '\\'.repeat(Math.floor(slashes / 2));

        if (slashes % 2 === 1) {
            // Escaped: write the command out literally up to its closing brace.
            let i = afterColon;
            let text = `{${match.name}:`;
            let closed = false;
            while (afterColon >= noCloseLineEnd && i < content.length && content[i] !== '\n' && content[i] !== '\r') {
                if (content[i] === '\\' && (content[i + 1] === '}' || content[i + 1] === '"')) {
                    text += content[i + 1];
                    i += 2;
                    if (content[i - 1] === '}') {
                        closed = true;
                        break;
                    }
                } else if (content[i] === '}') {
                    text += '}';
                    i++;
                    closed = true;
                    break;
                } else {
                    text += content[i];
                    i++;
                }
            }
            if (closed) {
                literal += text;
                cursor = i;
            } else {
                // No closing brace on the line: only the opening is escaped, the rest stays as written.
                if (afterColon >= noCloseLineEnd) {
                    noCloseLineEnd = i;
                }
                literal += `{${match.name}:`;
                cursor = afterColon;
            }
            continue;
        }

        const body = parseBody(content, afterColon);
        const where = { offset: braceOffset, ...positionAt(braceOffset) };
        const spec = VARIABLE_COMMANDS.get(match.name);
        const argsError = body.error ?? (spec === undefined ? undefined : spec.checkArgs(body.args));
        flush();
        if (argsError !== undefined || spec === undefined) {
            segments.push({ kind: 'issue', message: argsError ?? 'Unknown command.', ...where });
            cursor = body.end;
        } else {
            segments.push({ kind: 'command', name: spec.name, args: body.args, ...where });
            cursor = body.end;
        }
    }
    literal += content.slice(cursor);
    flush();
    return { segments };
}
