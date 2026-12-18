/**
 * Parse helpers shared by the store file formats (project and template).
 *
 * Pure and filesystem-free. Everything these helpers read is untrusted data
 * from a store, so they only ever look at own properties.
 */
import { hasOwnKey } from '../../utils/own-property.js';
import type { StoreProblem } from './store.types.js';

/** A parsed JSON object of unknown shape. */
export type RawRecord = Record<string, unknown>;

/** Maximum number of problems one {@link ProblemCollector} keeps (bounds a hostile store). */
export const MAX_COLLECTED_PROBLEMS = 50;

/** Whether `value` is a plain JSON object (not `null`, not an array). */
export function isRecord(value: unknown): value is RawRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The message of an `Error`, or the string form of any other thrown value. */
export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Collects problems for one project; stops growing at {@link MAX_COLLECTED_PROBLEMS}. */
export class ProblemCollector {
    readonly problems: StoreProblem[] = [];

    constructor(private readonly projectId: string) {}

    add(message: string, code = 'invalid-project'): void {
        if (this.problems.length >= MAX_COLLECTED_PROBLEMS) return;
        this.problems.push({ code, projectId: this.projectId, message });
    }

    get any(): boolean {
        return this.problems.length > 0;
    }
}

/**
 * Collector-style string reader: reads an own string field; adds a problem to
 * `problems` and returns `undefined` when it is missing (and required), not a
 * string, or (with `nonEmpty`) blank.
 */
export function readStringWithProblems(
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

/**
 * Error-returning string reader: returns the own string value, `undefined`
 * when an optional field is absent, or an `Error` (never thrown) when the
 * field is required-but-missing or not a string.
 */
export function readStringOrError(raw: RawRecord, key: string, required: boolean): string | undefined | Error {
    if (!hasOwnKey(raw, key) || raw[key] === undefined) {
        return required ? new Error(`"${key}" is required.`) : undefined;
    }
    return typeof raw[key] === 'string' ? (raw[key] as string) : new Error(`"${key}" must be a string.`);
}
