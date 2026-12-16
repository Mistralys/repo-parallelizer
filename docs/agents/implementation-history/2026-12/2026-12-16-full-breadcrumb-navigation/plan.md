# Full Breadcrumb Navigation

## Summary

Navigating into projects and workspaces currently offers only a single "back to previous level" link (e.g. "← Projects", "← my-project"), which does not show where the user is or let them jump several levels up. This change replaces those back links with a full, accessible breadcrumb trail that shows every ancestor level and the current page, built from one shared component.

## Scope

- Add a shared breadcrumb component used by all views that currently show a back link.
- Project detail: `Projects / {project}`.
- Workspace detail: `Projects / {project} / {workspace}`.
- Branch switch wizard: `Projects / {project} / {workspace} / Switch Branches` (already a hand-built breadcrumb; migrate to the shared component).
- Repository detail and the Git tokens docs page: same pattern (`Repositories / {repo}`, `Settings / Setting Up Git Credentials`) so the UI stays consistent.
- Ancestors are links; the last item is the current page (`aria-current="page"`), separators are decorative.
- Styles reuse existing tokens, work in light/dark theme, and wrap on narrow viewports.
- Update the GUI manifest documentation and add unit tests.

## Out of Scope

- Changes to routing, the top navigation bar, or the "Back"/"Done" buttons inside the branch-switch wizard.

> Ad-hoc plan created from a direct user request; no formal planning pass was run.
