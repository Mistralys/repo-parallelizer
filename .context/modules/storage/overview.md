# Storage - Overview
```
// Structure of documents
└── src/
    └── storage/
        └── README.md

```
###  Path: `/src/storage/README.md`

```md
# Storage Layer

Low-level JSON file persistence primitives. Provides typed read/write operations and storage directory initialization.

## Key Concepts

- **BaseStore**: Every JSON store has a `SchemaVersion` field for future migration support.
- **Plain writes**: `writeJsonFile()` serializes objects to JSON with consistent formatting; it is not atomic.
- **Atomic writes**: `writeFileAtomic()` / `writeJsonFileAtomic()` write a temp file in the same directory and `rename` it over the target (temp removed on failure). Used for folder stores, which sync tools may observe concurrently.
- **Initialization**: `initializeStorage()` creates the storage directory structure and seed files on first run.

## Integration Points

- **Dependencies**: None (uses Node.js `fs` only).
- **Consumed by**: Models layer (RepositoryManager, ProjectManager).

```
---
**File Statistics**
- **Size**: 1.09 KB
- **Lines**: 34
File: `modules/storage/overview.md`
