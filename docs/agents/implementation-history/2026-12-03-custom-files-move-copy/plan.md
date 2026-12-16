## Summary

Add move and copy actions for custom files, integrated into the shared custom-files layer so the project-level and workspace-level lists both get them. A file can be transferred only between owners of the same hierarchy level: project to another project, workspace to another workspace of the same project.

The design keeps transfer as one owner-agnostic operation (source owner, file, target owner, mode, optional path override) so a future file-template feature can reuse it with a template as the source.

## Scope

- Shared manager operation `transferCustomFile` (copy or move) enforcing same-level targets, validated like add.
- REST routes for project-level and workspace-level transfer, with on-disk cleanup for moves and regeneration of source and target.
- Shared GUI: Copy and Move row actions plus a transfer dialog (target, optional new path) wired through `CustomFilesScope`.
- Tests and manifest docs (rest-api, gui-frontend, api-surface).

## Out of Scope

- CLI subcommand, repository-level files, cross-level transfers (project to workspace), the template feature itself.

> Ad-hoc plan created from a direct user request; no formal planning pass was run.
