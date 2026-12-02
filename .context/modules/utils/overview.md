# Utilities - Overview
```
// Structure of documents
└── src/
    └── utils/
        └── README.md

```
###  Path: `/src/utils/README.md`

```md
# Utilities

Shared helper functions used across all layers.

## Files

| File | Responsibility |
|---|---|
| `paths.ts` | Path resolution: tool root, config path, project/workspace folder computation |
| `description.ts` | `normalizeDescription(value, maxLength, label)` — the shared description rule (trim, inclusive length cap, empty means absent, non-string rejected) used by `RepositoryManager` and `parseStores()`. |
| `slug.ts` | Slug generation and validation: `toKebabCase()`, `isValidKebabCase()`, `inferSlugFromUrl()`, `isValidWorkspaceId()` |
| `path-guard.ts` | Shared filesystem path-containment and symlink-escape guards (lexical containment → realpath symlink-escape → directory-shape), extracted from `workspace-index.ts`'s original write-guard chain so every writer that targets a bounded root — generated index files, `custom-files.ts`'s workspace-folder writer, `repository-files.ts`'s managed-main-folder writer (Milestone 2), and `repository-orchestrator.ts`'s clone-folder delete guard — shares one hardened implementation instead of re-deriving it. Also exposes the composite `guardedFileTarget()`/`pruneEmptyParents()` helpers used by the two file writers above. |
| `own-property.ts` | `hasOwnKey(record, key)` and `getOwn<T>(record, key)`: own-property-only lookups for records keyed by untrusted strings (e.g. workspace IDs), so `__proto__`, `constructor` and `toString` never resolve. Work on prototype-free objects. |
| `single-paragraph-text.ts` | Shared generated-marker safety and single-line helpers: `GENERATED_MARKER_TOKEN`, `containsGeneratedMarker()`, `neutraliseGeneratedMarkers()`, `collapseToSingleLine()`. Importable by models and orchestration alike; changes output only for marker-containing input (and line breaks, for `collapseToSingleLine`). Line breaks are CR, LF, CRLF and the Unicode separators U+2028, U+2029 and U+0085, each collapsed to a single space. |
| `terminal-text.ts` | CLI sink sanitisers for store-sourced text: `toTerminalSafe()` escapes C0 controls except LF, DEL and C1 as `\xNN`, and the Unicode line/paragraph separators U+2028/U+2029 and the strong bidi controls U+202A-202E and U+2066-2069 as `\uNNNN`; LRM/RLM/ALM and other weak marks are left untouched. `toJsonTerminalSafe()` does the same for serialised JSON (lossless: `JSON.parse` of the result equals the original). Applied once at the writer through `terminalSafeWriters()` in `src/cli/terminal-safe-io.ts`. |
| `version.ts` | `getToolVersion()` — reads the tool's own `version` field from its `package.json` via `getToolRoot()`; returns `'unknown'` rather than throwing when the file is missing/unreadable/malformed. |

## Integration Points

- **Consumed by**: Models, Orchestration, Git, Server layers.

```
---
**File Statistics**
- **Size**: 2.42 KB
- **Lines**: 38
File: `modules/utils/overview.md`
