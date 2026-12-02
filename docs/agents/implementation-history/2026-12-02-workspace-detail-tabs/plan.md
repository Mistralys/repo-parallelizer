# Workspace Detail Tabs

## Summary
The workspace detail screen is a single long page that stacks live git status, description, notes, directives and custom files, while the project screen already organises its content in tabs. This change moves the workspace screen's secondary content into tabs (Repositories, Notes, Directives, Custom Files) and extracts the tab behaviour into a shared, keyboard-accessible component that both screens use.

## Scope
- Header, actions and health alert stay above the tabs, always visible.
- Tabs: Repositories (refresh toolbar, status table, Switch Branches; default), Notes (Description and Notes), Directives, Custom Files.
- Panels are hidden, not rebuilt, so auto-saving fields and the status polling are unaffected by tab switches.
- The last-used tab is remembered per workspace across re-renders.
- Shared tab component with roving tabindex, arrow/Home/End keys, and `aria-labelledby` on panels; the project detail view adopts it.
- Tests updated or added; manifest and GUI docs updated.

## Out of Scope
- Tab count badges, merging tabs, and any change to the content of the sections themselves.
- The pre-existing narrow-screen overflow of the global nav.

> Ad-hoc plan created from a direct user request; no formal planning pass was run.
