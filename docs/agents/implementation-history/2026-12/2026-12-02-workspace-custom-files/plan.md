# Workspace-Level Custom Files

## Summary
Paralizer currently lets users define custom files only at the project level, where each file is copied into every workspace of the project. This change adds custom files scoped to a single workspace, so that, for example, a DEV workspace can carry its own marker file that identifies it as a development workspace. Workspace files are managed in the workspace detail view and are written only into that workspace's folder.

## Scope
- Data: optional `CustomFiles` on each project workspace (no schema bump); travels with the workspace on rename and is removed with it on delete.
- Validation reuses the project custom-file rules; a workspace file's path must also be unique against the project's own custom files and against the workspace's other files (case-insensitive).
- Sync: workspace files are written into that workspace's folder only, on every existing regeneration trigger; copies are removed when a file is deleted or moved.
- Folder-store persistence: workspace files are stored and parsed alongside project files.
- REST: CRUD endpoints under `/api/projects/:id/workspaces/:workspaceId/custom-files`.
- GUI: a "Custom Files" section in the workspace detail view reusing the shared file-definition editor.
- Tests and manifest/documentation updates.

## Out of Scope
- CLI support for workspace-level files (`paralizer custom-files` stays project-level) — recorded as a follow-up.
- Overriding a project file per workspace (colliding paths are rejected).

> Ad-hoc plan created from a direct user request; no formal planning pass was run.
