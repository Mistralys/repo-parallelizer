/**
 * Terminal-safe text for CLI output that carries store-sourced strings.
 *
 * Store content (project names, paths, repository IDs, problem messages) comes
 * from a folder that may belong to someone else, so it can carry escape
 * sequences that rewrite the terminal. These are sink-level sanitisers: apply
 * them once where text leaves the process, not per field.
 */

/** C0 controls except LF (U+000A), DEL, and the C1 range. */
// eslint-disable-next-line no-control-regex
const TERMINAL_UNSAFE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;

/** DEL and the C1 range: the control characters `JSON.stringify` leaves raw. */
// eslint-disable-next-line no-control-regex
const JSON_UNSAFE = /[\u007F-\u009F]/g;

function hex2(char: string): string {
    return char.charCodeAt(0).toString(16).padStart(2, '0');
}

/**
 * Replaces every control character that can alter terminal state with a
 * visible `\xNN` escape: U+0000-U+0009, U+000B-U+001F, U+007F and
 * U+0080-U+009F (this covers ESC, CR, TAB, NUL, DEL and the C1 CSI U+009B).
 *
 * This is a sink-level sanitiser: the text it receives is usually a joined,
 * multi-line block, so LF (U+000A) is kept on purpose. An unescaped LF can
 * only start a new line, because CR and ESC, which could overwrite or restyle
 * one, are escaped. Printable Unicode is left unchanged.
 */
export function toTerminalSafe(text: string): string {
    return text.replace(TERMINAL_UNSAFE, (char) => `\\x${hex2(char)}`);
}

/**
 * Makes serialised JSON safe to print without changing its meaning: raw DEL
 * and C1 characters (which `JSON.stringify` emits as-is) become `\u00NN`
 * escapes. These characters can only occur inside JSON string literals, where
 * the escape parses back to the identical character, so `JSON.parse` of the
 * result deep-equals the original value. C0 controls are already escaped by
 * `JSON.stringify`.
 */
export function toJsonTerminalSafe(json: string): string {
    return json.replace(JSON_UNSAFE, (char) => `\\u00${hex2(char)}`);
}
