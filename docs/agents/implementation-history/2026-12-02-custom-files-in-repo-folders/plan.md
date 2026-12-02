## Summary

Adding a custom file whose path points into a repository folder of the workspace is currently rejected ("The path points into the folder of repository ... — choose a location outside repository folders."). This is to be allowed, because valid use-cases exist, e.g. a marker file that identifies a DEV workspace and has to live inside a repository. Existing files in a repository folder must never be overwritten; adding missing files is fine.

## Scope

- Remove the "path inside a repository folder" validation (save-time, store import, and store re-check after alias translation).
- Writer: files targeting a repository folder are created only when absent; an existing file is never overwritten.
- Removal of a definition must not delete a repository file that does not match the managed content.
- Update tests and the manifest/docs that describe the rule.

## Out of Scope

- GUI redesign; any change to reserved root file names or containment/symlink guards.

> Ad-hoc plan created from a direct user request; no formal planning pass was run.
