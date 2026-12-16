## Summary

When editing a workspace's directives on the workspace detail page, the project-wide directives that also apply to that workspace are not visible. This change shows them in a read-only list inside the "Workspace directives" section, so the owner sees the full rule set while editing the workspace-specific part.

## Scope

- Show the project's directives, read-only, within the Workspace directives section of the workspace detail view.
- Clearly label them as project-wide and point to the project page for editing.
- No edit, delete or add controls for them; empty and error states handled; accessible and responsive.
- Update the GUI frontend manifest.

## Out of Scope

- Overriding project directives per workspace.
- Any backend or API change.

> Ad-hoc plan created from a direct user request; no formal planning pass was run.
