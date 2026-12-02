# Utilities - Architecture
_SOURCE: Path resolution and slug utility functions_
# Path resolution and slug utility functions
```
// Structure of documents
└── src/
    └── utils/
        └── description.ts
        └── own-property.ts
        └── path-guard.ts
        └── paths.ts
        └── single-paragraph-text.ts
        └── slug.ts
        └── terminal-text.ts
        └── version.ts

```
###  Path: `/src/utils/description.ts`

```ts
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
    assertMaxLength(trimmed, maxLength, `${label} description`);
    return trimmed === '' ? undefined : trimmed;
}

/**
 * Length-only rule shared by every description/name cap. Does not trim: the
 * value is measured as given, so callers that persist untrimmed values keep
 * their stored bytes unchanged.
 *
 * @param value     String to measure.
 * @param maxLength Maximum allowed length (inclusive).
 * @param label     Subject name used in the error message (e.g. `Project name`).
 *
 * @throws {Error} If `value.length` exceeds `maxLength`.
 */
export function assertMaxLength(value: string, maxLength: number, label: string): void {
    if (value.length > maxLength) {
        throw new Error(`${label} exceeds the maximum length of ${maxLength} characters.`);
    }
}

```
###  Path: `/src/utils/own-property.ts`

```ts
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

```
###  Path: `/src/utils/path-guard.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Filesystem path-containment and symlink-escape guards.
 *
 * Extracted from `src/orchestration/workspace-index.ts`'s write-guard chain
 * (allowlist → realpath symlink-escape → shape) so the same, carefully
 * hardened logic can be reused by a second consumer without duplicating a
 * security-sensitive fix.
 *
 * Consumers:
 * - `src/orchestration/workspace-index.ts` — `writeWorkspaceIndexFiles()`'s
 *   guard chain, protecting generated index-file writes.
 * - `src/orchestration/repository-orchestrator.ts` — `removeRepositoryFromProject()`'s
 *   clone-folder deletion guard.
 * - `src/orchestration/custom-files.ts` — `writeCustomFiles()` and
 *   `removeCustomFileCopy()`, via the composite {@link guardedFileTarget} and
 *   {@link pruneEmptyParents} helpers below.
 */

// ---------------------------------------------------------------------------
// Guards (lexical containment -> realpath symlink-escape -> shape)
// ---------------------------------------------------------------------------

/**
 * Lexical containment check: does `resolvedTarget` sit strictly under
 * `resolvedRoot`? Purely string-based — does not touch the filesystem, and
 * therefore cannot see through a symlink (see {@link escapesRootViaRealpath}
 * for that layer).
 */
export function isLexicallyContained(resolvedTarget: string, resolvedRoot: string): boolean {
    return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

/**
 * Walks upward from `targetPath` to the deepest ancestor that actually
 * exists on disk. `targetPath` itself is expected not to exist yet in the
 * common case (a file this writer is about to create).
 */
function findDeepestExistingAncestor(targetPath: string): string {
    let current = targetPath;
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) {
            // Reached the filesystem root without finding anything that
            // exists — return it so the caller's realpath call still
            // resolves to something rather than looping forever.
            return current;
        }
        current = parent;
    }
    return current;
}

/** Upper bound on symlink chain length {@link bestEffortRealpath} will follow before giving up. */
export const MAX_SYMLINK_RESOLUTION_DEPTH = 40;

/**
 * Resolves the link target of the symlink at `linkPath`, as an absolute path.
 * A relative link target is resolved against the symlink's own directory,
 * matching POSIX symlink semantics.
 */
function resolveSymlinkTarget(linkPath: string): string {
    const linkTarget = fs.readlinkSync(linkPath);
    return path.isAbsolute(linkTarget) ? linkTarget : path.resolve(path.dirname(linkPath), linkTarget);
}

/**
 * Best-effort realpath resolution that, unlike `fs.realpathSync`, does not
 * require the final path component to exist — so it also resolves a
 * *broken* symlink (one whose target does not exist).
 *
 * `fs.existsSync()` (used by {@link findDeepestExistingAncestor}) follows
 * symlinks and returns `false` for a broken symlink, exactly as it does for
 * a path that plainly does not exist. That made a broken symlink planted at
 * a write target invisible to the ancestor walk: the walk skipped straight
 * over the symlink itself and landed on its parent directory, which sits
 * inside the root, so the escape was never detected even though the symlink
 * pointed outside it. This function closes that gap by `lstat`-ing the exact
 * target path first — before ever asking whether it "exists" — so a symlink
 * is always followed explicitly, whether or not it is broken.
 *
 * Follows an arbitrary chain of symlinks (including one where an
 * intermediate hop is itself broken) up to {@link MAX_SYMLINK_RESOLUTION_DEPTH}
 * levels, then throws — the caller treats that as an escape, matching the
 * existing conservative-on-error behaviour of this guard chain.
 */
export function bestEffortRealpath(targetPath: string, depth = 0): string {
    if (depth > MAX_SYMLINK_RESOLUTION_DEPTH) {
        throw new Error(`Too many levels of symbolic links while resolving "${targetPath}"`);
    }

    let lst: fs.Stats | null;
    try {
        lst = fs.lstatSync(targetPath);
    } catch {
        lst = null;
    }

    if (lst !== null && lst.isSymbolicLink()) {
        return bestEffortRealpath(resolveSymlinkTarget(targetPath), depth + 1);
    }

    const ancestor = findDeepestExistingAncestor(targetPath);
    const resolvedAncestor = fs.realpathSync(ancestor);
    const suffix = path.relative(ancestor, targetPath);
    return suffix === '' ? resolvedAncestor : path.resolve(resolvedAncestor, suffix);
}

/**
 * Resolves `projectsFolder`'s own real path, for use as the root compared
 * against a realpath'd target ancestor in {@link escapesRootViaRealpath}.
 * Falls back to a lexical `path.resolve` if the root itself cannot be
 * realpath'd (e.g. it does not exist yet) — a case that should not arise in
 * practice, since a workspace folder existing under it implies the root
 * exists too, but the fallback keeps this helper crash-free regardless.
 */
export function resolveRootRealPath(projectsFolder: string): string {
    try {
        return fs.realpathSync(projectsFolder);
    } catch {
        return path.resolve(projectsFolder);
    }
}

/**
 * Real-path symlink-escape check: resolves `targetPath` — following any
 * symlink along the way, including a symlink at the target's own leaf
 * position, even when that symlink is broken — and reports whether the
 * resolved path escapes `resolvedRoot`. Catches a symlink planted under an
 * otherwise lexically-valid path that points outside the intended root — the
 * one class of escape a lexical check alone cannot see.
 */
export function escapesRootViaRealpath(targetPath: string, resolvedRoot: string): boolean {
    try {
        const resolved = bestEffortRealpath(targetPath);
        return !isLexicallyContained(resolved, resolvedRoot);
    } catch {
        // Unresolvable target (e.g. a symlink cycle or permission error) is
        // treated conservatively as an escape.
        return true;
    }
}

/**
 * True when two paths overlap: they are equal, or one contains the other.
 * Checked lexically and again after realpath resolution, so an overlap that
 * only exists through a symlinked parent is found too.
 *
 * **Equality counts as overlap.** `pathsOverlap(a, a)` is `true`; callers that
 * need "strictly nested" must compare for equality themselves.
 *
 * @throws {Error} When realpath resolution fails (e.g. a symlink cycle).
 */
export function pathsOverlap(a: string, b: string): boolean {
    const pairs: Array<[string, string]> = [
        [path.resolve(a), path.resolve(b)],
        [bestEffortRealpath(path.resolve(a)), bestEffortRealpath(path.resolve(b))],
    ];
    return pairs.some(([x, y]) => x === y || isLexicallyContained(x, y) || isLexicallyContained(y, x));
}

/**
 * Shape check: rejects a target path that already exists on disk as a
 * directory, so a degenerate collision (e.g. something named `README.md`
 * that is actually a folder) is reported as rejected rather than crashing
 * on the subsequent write call.
 */
export function isDirectoryShaped(targetPath: string): boolean {
    try {
        return fs.statSync(targetPath).isDirectory();
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------------------
// Composite helpers (built on the guards above)
// ---------------------------------------------------------------------------

/**
 * Runs the full guard chain (lexical containment → realpath symlink-escape →
 * directory-shape) for one file target, resolved from `root` and a
 * `/`-separated workspace-relative path.
 *
 * Returns the resolved absolute path when the target is safe to write to or
 * delete, or `null` when it must be skipped — the target sits outside
 * `root` (lexically or via a symlink escape), equals `root` itself, or
 * already exists on disk as a directory.
 *
 * Callers that create intermediate directories before writing (e.g. via
 * `fs.mkdirSync(..., { recursive: true })`) should call this a second time
 * after that `mkdir` — a directory component may have been replaced by a
 * symlink in between the two calls.
 */
export function guardedFileTarget(root: string, relativePath: string): string | null {
    const target = path.resolve(root, ...relativePath.split('/'));
    const resolvedRoot = path.resolve(root);

    if (target === resolvedRoot || !isLexicallyContained(target, resolvedRoot)) return null;
    if (escapesRootViaRealpath(target, resolveRootRealPath(root))) return null;
    if (isDirectoryShaped(target)) return null;
    return target;
}

/**
 * Prunes empty directories upward from `dir`, stopping at (not including)
 * `stopAt`, which is never removed. Stops as soon as a directory is found to
 * be non-empty, outside `stopAt`, or fails to read/remove (e.g. a permission
 * error) — all treated as "nothing more to prune" rather than thrown.
 */
export function pruneEmptyParents(dir: string, stopAt: string): void {
    const resolvedStop = path.resolve(stopAt);
    let current = path.resolve(dir);

    while (current !== resolvedStop && isLexicallyContained(current, resolvedStop)) {
        try {
            if (fs.readdirSync(current).length > 0) break;
            fs.rmdirSync(current);
        } catch {
            break;
        }
        current = path.dirname(current);
    }
}

```
###  Path: `/src/utils/paths.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Shape of the folder-path section of config.json.
 *
 * Both properties accept either a **relative** path or an **absolute** path:
 * - **Relative paths** are resolved against the tool root (the directory that
 *   contains `package.json`), regardless of the process's current working
 *   directory.
 * - **Absolute paths** are returned as-is without any modification.
 *
 * Example config.json values:
 * ```json
 * { "storageFolder": "data/storage", "projectsFolder": "/Users/me/projects" }
 * ```
 */
export interface FolderConfig {
    /** Path to the storage directory (relative to tool root, or absolute). */
    storageFolder: string;
    /** Path to the projects directory (relative to tool root, or absolute). */
    projectsFolder: string;
}

let _toolRoot: string | undefined;

/**
 * Returns the tool's root directory (the directory containing package.json),
 * regardless of the current working directory. Result is cached after the
 * first call to avoid repeated filesystem walks.
 */
export function getToolRoot(): string {
    if (_toolRoot !== undefined) {
        return _toolRoot;
    }
    let dir = __dirname;
    while (true) {
        if (fs.existsSync(path.join(dir, 'package.json'))) {
            _toolRoot = dir;
            return _toolRoot;
        }
        const parent = path.dirname(dir);
        if (parent === dir) {
            throw new Error(
                'Could not locate tool root: no package.json found while walking up from ' +
                __dirname
            );
        }
        dir = parent;
    }
}

/**
 * Returns the absolute path to the tool's config.json file.
 *
 * The path can be overridden via the `PARALIZER_CONFIG_PATH` environment
 * variable, which is useful in tests and CI to avoid writing to the real
 * project-root config.json.
 */
export function getConfigPath(): string {
    const override = process.env['PARALIZER_CONFIG_PATH'];
    if (override) {
        return override;
    }
    return path.join(getToolRoot(), 'config.json');
}

/**
 * Resolves the storage folder path.
 * Relative paths are resolved against the tool root; absolute paths are returned unchanged.
 */
export function getStorageFolder(config: FolderConfig): string {
    const { storageFolder } = config;
    return path.isAbsolute(storageFolder)
        ? storageFolder
        : path.resolve(getToolRoot(), storageFolder);
}

/**
 * Resolves the projects folder path.
 * Relative paths are resolved against the tool root; absolute paths are returned unchanged.
 */
export function getProjectsFolder(config: FolderConfig): string {
    const { projectsFolder } = config;
    return path.isAbsolute(projectsFolder)
        ? projectsFolder
        : path.resolve(getToolRoot(), projectsFolder);
}

```
###  Path: `/src/utils/single-paragraph-text.ts`

```ts
/**
 * Shared helpers for embedding user-supplied text into generated Markdown
 * files without letting it interfere with the generated-region markers or the
 * surrounding line structure.
 *
 * The marker rule is a safety property: a value containing a literal
 * generated begin/end marker would corrupt the region merge in
 * `workspace-index.ts` (`mergeGeneratedContent` truncates at the first end
 * marker). It lives here, in `src/utils/`, so models, orchestration and the
 * renderer all share one implementation.
 *
 * Every helper here is the identity function for input that contains no
 * generated-marker text (collapseToSingleLine additionally rewrites line
 * breaks); output changes only for marker-containing input.
 */

/**
 * Substring common to both generated-region markers
 * (`<!-- paralizer:generated:begin -->` and `<!-- paralizer:generated:end -->`).
 * Any text containing it is treated as marker text.
 */
export const GENERATED_MARKER_TOKEN = 'paralizer:generated:';

/** Replacement for {@link GENERATED_MARKER_TOKEN}; no longer matches a marker. */
const NEUTRALISED_MARKER_TOKEN = 'paralizer-generated:';

/**
 * Whether the text contains generated-marker text (a begin/end marker or the
 * bare {@link GENERATED_MARKER_TOKEN}).
 */
export function containsGeneratedMarker(value: string): boolean {
    return value.includes(GENERATED_MARKER_TOKEN);
}

/**
 * Rewrites every occurrence of {@link GENERATED_MARKER_TOKEN} so the text can
 * no longer be recognised as a generated marker. Identity for marker-free text.
 */
export function neutraliseGeneratedMarkers(value: string): string {
    return value.split(GENERATED_MARKER_TOKEN).join(NEUTRALISED_MARKER_TOKEN);
}

/**
 * Collapses CR, LF, CRLF and the Unicode line separators U+2028, U+2029 and
 * U+0085 to a single space each and trims leading/trailing whitespace,
 * yielding a single line.
 */
export function collapseToSingleLine(value: string): string {
    return value.replace(/\r\n|[\r\n\u2028\u2029\u0085]/g, ' ').trim();
}

/**
 * Validates and normalises user-supplied text that must render as a single
 * paragraph (one Markdown list item): line breaks collapse to single spaces,
 * the result is trimmed, and it must be non-empty, at most `maxLength`
 * characters, and free of generated-marker text.
 *
 * @param raw       Raw user input.
 * @param maxLength Maximum length of the normalised text, in characters.
 * @param what      Field name used in error messages (e.g. `Directive`).
 * @returns The normalised text.
 * @throws {Error} With a user-presentable message naming `what`.
 */
export function normaliseSingleParagraph(raw: string, maxLength: number, what: string): string {
    const text = collapseToSingleLine(raw);
    if (text === '') throw new Error(`${what} is required.`);
    if (text.length > maxLength) {
        throw new Error(`${what} must be at most ${maxLength} characters.`);
    }
    if (containsGeneratedMarker(text)) {
        throw new Error(`${what} must not contain generated-region marker text ("${GENERATED_MARKER_TOKEN}").`);
    }
    return text;
}

```
###  Path: `/src/utils/slug.ts`

```ts
/**
 * Converts a string to kebab-case.
 *
 * - Trims leading/trailing whitespace.
 * - Lowercases all characters.
 * - Replaces runs of non-alphanumeric characters with a single hyphen.
 * - Strips any leading or trailing hyphens that result from the replacement.
 *
 * **Non-ASCII characters** (accented letters, CJK, emoji, etc.) are stripped
 * rather than transliterated — e.g. `"héllo"` → `"h-llo"`. Users with
 * non-Latin project names should be aware the output may be shorter than
 * expected.
 *
 * **All-special input** (e.g. `"!@#$%"`) returns an empty string. Callers
 * that accept arbitrary user input should guard against empty output and fall
 * back to a default slug if needed.
 *
 * Examples:
 *   "My Cool Project"     → "my-cool-project"
 *   "  hello   world  "  → "hello-world"
 *   "foo___bar--baz"      → "foo-bar-baz"
 *   "123 My Project"      → "123-my-project"
 *   "héllo"               → "h-llo"
 *   "!@#$%"               → ""
 */
export function toKebabCase(input: string): string {
    return input
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

/**
 * Returns true if the input is a valid kebab-case string:
 * one or more lowercase alphanumeric segments separated by single hyphens,
 * with no leading/trailing hyphens.
 *
 * Examples:
 *   "my-project"  → true
 *   "My_Project"  → false
 *   "foo--bar"    → false
 *   "-leading"    → false
 */
export function isValidKebabCase(input: string): boolean {
    return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(input);
}

/**
 * Infers a kebab-case slug from a Git remote URL.
 * Supports both HTTPS (https://github.com/user/repo.git) and SSH
 * (git@github.com:user/repo.git) formats. Strips the trailing ".git" suffix.
 *
 * **Malformed or empty input** does not throw — instead it returns an empty
 * string. Callers must guard against empty-string output before using the
 * result as a workspace or project identifier.
 *
 * Examples:
 *   "https://github.com/user/my-repo.git"  → "my-repo"
 *   "git@github.com:user/my-repo.git"      → "my-repo"
 *   ""                                      → ""
 *   "not-a-url"                             → "not-a-url"
 */
export function inferSlugFromUrl(url: string): string {
    const withoutGit = url.replace(/\.git$/i, '');
    // Split on both '/' and ':' to handle SSH and HTTPS URL formats
    const segments = withoutGit.split(/[/:]/);
    const repoName = segments[segments.length - 1];
    return toKebabCase(repoName);
}

/**
 * Returns true if the string is a valid workspace identifier:
 * 2–10 uppercase ASCII letters.
 *
 * **Digits are not accepted** — workspace IDs must consist of letters only
 * (A–Z). For example, `"AB1"` returns false. If your workflow requires
 * alphanumeric IDs the regex `^[A-Z]{2,10}$` will need to be updated.
 *
 * Examples:
 *   "AB"      → true
 *   "a"       → false   (too short, wrong case)
 *   "TOOLONGNAME" → false   (exceeds 10 characters)
 *   "AB1"         → false   (digit not permitted)
 */
export function isValidWorkspaceId(id: string): boolean {
    return /^[A-Z]{2,10}$/.test(id);
}

```
###  Path: `/src/utils/terminal-text.ts`

```ts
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

```
###  Path: `/src/utils/version.ts`

```ts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getToolRoot } from './paths.js';

/**
 * Returns the tool's own version string, read from its `package.json`
 * (located at {@link getToolRoot}).
 *
 * No-argument by design: unlike a generic `readVersion(pkgPath)` reader,
 * callers never need to know where the tool's own `package.json` lives —
 * that knowledge is resolved internally via `getToolRoot()`.
 *
 * @returns The `version` field from the tool's `package.json`, or `'unknown'`
 *          when the file is missing, unreadable, or does not contain a
 *          non-empty string `version` field. Never throws.
 */
export function getToolVersion(): string {
    try {
        const pkgPath = path.join(getToolRoot(), 'package.json');
        const raw = fs.readFileSync(pkgPath, 'utf8');
        const pkg = JSON.parse(raw) as { version?: unknown };
        return typeof pkg.version === 'string' && pkg.version.length > 0
            ? pkg.version
            : 'unknown';
    } catch {
        return 'unknown';
    }
}

```
---
**File Statistics**
- **Size**: 25.96 KB
- **Lines**: 701
File: `modules/utils/architecture-core.md`
