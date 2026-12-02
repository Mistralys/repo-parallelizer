/**
 * Terminal-safe text for CLI output that carries store-sourced strings.
 *
 * Store content (project names, paths, repository IDs, problem messages) comes
 * from a folder that may belong to someone else, so it can carry escape
 * sequences that rewrite the terminal. These are sink-level sanitisers: apply
 * them once where text leaves the process, not per field.
 */

/**
 * C0 controls except LF (U+000A), DEL and the C1 range, plus the Unicode
 * line/paragraph separators (U+2028, U+2029), the bidi embedding/override
 * controls (U+202A-U+202E) and the bidi isolates (U+2066-U+2069).
 */
// eslint-disable-next-line no-control-regex
const TERMINAL_UNSAFE = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

/**
 * DEL, the C1 range and the Unicode set: the characters `JSON.stringify`
 * leaves raw (it only escapes C0 controls, quotes and backslashes).
 */
// eslint-disable-next-line no-control-regex
const JSON_UNSAFE = /[\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

function hex(char: string, digits: number): string {
    return char.charCodeAt(0).toString(16).padStart(digits, '0');
}

function escapeChar(char: string): string {
    if (char.charCodeAt(0) <= 0xff) {
        return `\\x${hex(char, 2)}`;
    }
    return `\\u${hex(char, 4).toUpperCase()}`;
}

/**
 * Replaces every character that can alter terminal state or visually reorder
 * a line with a visible escape:
 *
 * - `\xNN` for U+0000-U+0009, U+000B-U+001F, U+007F and U+0080-U+009F (this
 *   covers ESC, CR, TAB, NUL, DEL and the C1 CSI U+009B).
 * - `\uNNNN` (upper-case hex) for the Unicode line and paragraph separators
 *   U+2028 and U+2029, the bidi embedding/override controls U+202A-U+202E and
 *   the bidi isolates U+2066-U+2069 (Trojan Source style reordering).
 *
 * The weak directional marks U+200E (LRM), U+200F (RLM) and U+061C (ALM) are
 * intentionally left untouched: they occur in legitimate right-to-left text
 * and cannot reorder a line on their own.
 *
 * This is a sink-level sanitiser: the text it receives is usually a joined,
 * multi-line block, so LF (U+000A) is kept on purpose. An unescaped LF can
 * only start a new line, because CR and ESC, which could overwrite or restyle
 * one, are escaped. Other printable Unicode is left unchanged.
 */
export function toTerminalSafe(text: string): string {
    return text.replace(TERMINAL_UNSAFE, escapeChar);
}

/**
 * Makes serialised JSON safe to print without changing its meaning: raw DEL
 * and C1 characters, the Unicode line/paragraph separators (U+2028, U+2029),
 * the bidi embedding/override controls (U+202A-U+202E) and the bidi isolates
 * (U+2066-U+2069), which `JSON.stringify` emits as-is, become `\uNNNN`
 * escapes. These characters can only occur inside JSON string literals, where
 * the escape parses back to the identical character, so `JSON.parse` of the
 * result deep-equals the original value. C0 controls are already escaped by
 * `JSON.stringify`.
 *
 * The weak directional marks U+200E (LRM), U+200F (RLM) and U+061C (ALM) are
 * intentionally left untouched, as they appear in normal right-to-left text.
 */
export function toJsonTerminalSafe(json: string): string {
    return json.replace(JSON_UNSAFE, (char) => `\\u${hex(char, 4).toUpperCase()}`);
}
