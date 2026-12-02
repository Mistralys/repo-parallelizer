
## Synthesis

### Completion Status
- Date: 2026-12-02
- Status: COMPLETE
- Completed by: Web GUI Specialist Agent
- Research brief: none found
- Archived in Ledger: 2026-12-02

### Outcome Summary

The "path points into the folder of repository ..." validation is gone, so custom files (project and workspace level) can target a repository folder, e.g. a marker file that identifies a DEV workspace. To keep that safe, Paralizer records the files it creates there: those stay overwritable and removable like any custom file, while pre-existing files it did not create are never overwritten or removed.

### Interface Implementation Summary
- Save-time validation, store import parsing and the post-alias-translation store re-check no longer reject repository-folder paths; the unused `repositoryIds` plumbing was removed.
- `writeCustomFiles()` and `removeCustomFileCopy()` track Paralizer-created repository-folder files in a workspace-root record: recorded files are synced and removed normally, unrecorded existing files are never touched, and the repository folder is never pruned.
- No GUI code changed; the former error message simply no longer appears.

### Documentation Updates
- Project manifest (`constraints.md`, `data-flows.md`, `rest-api.md`, `api-surface.md`) updated for the new rule and changed signatures.
- CHANGELOG not touched (curated at release time).

### Verification Summary
- Browser checks: not run — no GUI markup, styling or client code changed; behaviour verified through the REST/model/orchestration test suites.
- Accessibility and responsive audit: not applicable (no UI change).
- Tests run: `npm test` (tsc build + server/model suites), `npm run test:gui`.
- Static analysis run: `tsc` strict build via `npm test`; no separate linter configured.
- Result: PASS

### Interface Insights

#### Implementation Decisions
- [HIGH] (decision) src/orchestration/custom-files.ts: Only Paralizer-created repository-folder files (tracked in a workspace-root record) are overwritten or removed; pre-existing files are never touched (exclusive-create closes the check/write race), honouring "adding is fine, overwriting is not" without tracking what was created.
- [MEDIUM] (decision) src/models/project/custom-file.ts: Dropped the dead `repositoryIds` parameter from `validateCustomFileInput` and the store parser helpers, and removed the alias re-check in `folder-project-store.ts`.

#### Follow-Up Items
- [LOW] (improvement) .paralizer-managed-files.json: Extra record file in the workspace root; consider mentioning it in generated docs.
- [LOW] (improvement) src/orchestration/custom-files.ts: Created files show as untracked in the repository's git status; a marker may need a `.git/info/exclude` entry.

### Rework (2026-12-02)
- Feedback: Paralizer-created files must stay overwritable; only files Paralizer did not create are protected.
- Resolved: `writeCustomFiles()`/`removeCustomFileCopy()` now use a workspace-root record (`.paralizer-managed-files.json`) of files Paralizer created in repository folders. Recorded files are overwritten/removed like any copy; unrecorded existing files are never touched. Replaces the earlier create-only and content-match rules (the first two Follow-Up items about stale content no longer apply). Manifest docs updated; tests re-run (see below).

### Additional Comments
- Deleting a definition whose file was changed in the repository leaves that file in place by design.
