/**
 * Own-property helpers for records keyed by untrusted strings (e.g. workspace
 * IDs). Plain `record[key]` and the `in` operator resolve inherited keys such
 * as `__proto__`, `constructor` and `toString`; these helpers only ever see
 * the record's own keys, and work on prototype-free objects and on records
 * that shadow `hasOwnProperty` with an own key.
 */

/** Whether `key` is an own property of `record`. */
export function hasOwnKey(record: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(record, key);
}

/** Returns the own value stored under `key`, or `undefined` when `key` is not an own property. */
export function getOwn<T>(record: Record<string, T>, key: string): T | undefined {
    return hasOwnKey(record, key) ? record[key] : undefined;
}
