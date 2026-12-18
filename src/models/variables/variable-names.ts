/**
 * Variable-name rules (decision V3): uppercase dot-separated segments of
 * `A-Z`, `0-9` and `_`, each segment starting with a letter (`PROJECT.ID`).
 * This is the one definition of those rules.
 */

/** Reserved prefix of user-defined variable names; built-ins never use it. */
export const CUSTOM_VARIABLE_PREFIX = 'CUSTOM_';

const VARIABLE_NAME_PATTERN = /^[A-Z][A-Z0-9_]*(?:\.[A-Z][A-Z0-9_]*)*$/;

/** Whether `name` (without the leading `$`) is a well-formed variable name. */
export function isValidVariableName(name: string): boolean {
    return VARIABLE_NAME_PATTERN.test(name);
}

/** Whether `name` (without the leading `$`) carries the reserved user-defined prefix. */
export function isCustomVariableName(name: string): boolean {
    return name.startsWith(CUSTOM_VARIABLE_PREFIX);
}
