/**
 * Shared description rule used for repository and store descriptions.
 *
 * Trims the value and validates it against `maxLength`.
 *
 * @param value     Candidate description. `undefined`/`null` mean "absent".
 * @param maxLength Maximum allowed length of the trimmed value (inclusive).
 * @param label     Subject name used in the error message (e.g. `Repository`).
 *
 * @returns The trimmed description, or `undefined` when absent or empty after
 *          trimming — callers use this to decide whether to persist or delete
 *          the field.
 *
 * @throws {Error} If `value` is not a string, or the trimmed value exceeds `maxLength`.
 */
export function normalizeDescription(value: unknown, maxLength: number, label: string): string | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== 'string') {
        throw new Error(`${label} description must be a string.`);
    }
    const trimmed = value.trim();
    if (trimmed.length > maxLength) {
        throw new Error(`${label} description exceeds the maximum length of ${maxLength} characters.`);
    }
    return trimmed === '' ? undefined : trimmed;
}
