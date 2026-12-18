# Changelog

## v1.8.0 - **WIP; UNRELEASED**

- Credentials: Git credentials are now either a token or an SSH kind; the kind is saved explicitly.
- Credentials: Automatic selection matches host and transport: tokens for HTTPS, SSH for SSH URLs.
- Credentials: An explicit credential with a mismatched host or transport is rejected, naming both.
- Credentials: Existing configs load unchanged; a missing kind or legacy host map means token.
- Credentials: SSH entries accept an optional user and port, validated on save.
- Credentials: Invalid values, unknown kinds, and a token on an SSH entry are rejected per field.
- Credentials: Duplicate IDs are now rejected across kinds.
- Credentials: Public views still mask tokens and expose no secret for SSH entries.
- Credentials: Setting a credential or editing a URL clears one that no longer fits, with audit entry.
- Credentials: Credential options are filtered by host and transport and now include the kind.
- REST: Added an endpoint listing each clone's remotes and any skipped stores.
- REST: Added re-pointing of one or all clones to the registered URL, with optional verify.
- REST: Added a combined credential-and-URL switch; a rejected switch changes nothing.
- REST: Added a dry-run preview of a credential switch across repositories.
- REST: Added a connection test with a 20 s timeout and categorised failures with hints.
- CLI: New `remotes` group: `list`, `repoint [--verify]`, `test`, and bulk `switch-credential` (previews unless `--apply`).
- GUI: Repository page shows the credential as text with a "Change credential..." wizard button.
- GUI: Repository page header, Credential and "Clones & remotes" sections refresh after the wizard.
- GUI: Repositories list gained select checkboxes with tri-state select-all.
- GUI: "Change credential... (N)" opens the wizard for all selected repositories.
- GUI: Repository selection survives refreshes and clears once changes are applied.
- GUI: Repository edit dialog notes that existing clones keep their remote; use Update clones.
- GUI: Git credentials help page gained an SSH and switching section; Settings link renamed.
- Git: SSH repositories now work in workspace setup, add-to-project, managed clones, info-sync, and push.
- Git: HTTPS token behaviour is unchanged.
- Code: Info-sync refresh and commit & push share one origin-setting routine with credential-stripped failures.
- Git: Clones, fetches, status polling, and pushes over SSH no longer hang on a password or host-key prompt; they fail fast instead.
- Git: A user's own `GIT_SSH_COMMAND` or `core.sshCommand` setting is respected and never overridden.
- GUI: The Workspace directives section now shows the project's directives read-only above the editable list, with a link to the project page.
- CLI: Added `paralizer custom-files` with list, show, add, update, and delete subcommands.
- CLI: Added `paralizer help`, printing the full command documentation.
- Workspaces: The generated AGENTS.md gets a "Paralizer CLI" section pointing to the installation and `paralizer help`.
- Workspaces: The generated `.code-workspace` file now declares only the workspace root folder, so the workspace-level README.md, AGENTS.md and CLAUDE.md show in VS Code and Copilot and Claude Code see the same structure. Existing files are migrated on the next regeneration.
- Workspaces: On Windows, "Open in VS Code" now reports a clear error when `code` is not on the PATH, instead of a false success.
- CLI: Fixed "Check install" failing on Windows because `npm` could not be started; start errors are now shown.
- CLI: The launchers (`menu.sh`, `menu.cmd`, `start-paralizer.cmd`) now rebuild `dist/` when it is older than `src/`, not only when it is missing.
- Launcher: Added `start-paralizer.cmd` (Windows), which starts the GUI server directly, for use as a taskbar shortcut.

## v1.7.0 - Project Stores & Directives

**Projects can now live in shared project stores, connected through an explicit trust check.**
Owners can define directive rules for the generated workspace AGENTS.md and give each repository
an optional role, from the command line or the GUI. The generated AGENTS.md also lists the
project's other workspaces and gives clearer git and instruction-file guidance. The local API
and store handling are hardened against forged markers and malicious store content.

- Stores: Projects can live in shared folder stores that are connected through a trust check.
- CLI: Added `paralizer storage` to manage project stores, including trust-gated connect.
- CLI: Added `paralizer regenerate [<project-id>] [--workspace <ID>] [--store <store-id>]` to refresh generated files.
- REST: Added `/api/stores` endpoints; projects accept `storeId` and move via `PUT /api/projects/:id/store`.
- GUI: Project page gained a Storage section to see the current store and move the project.
- GUI: Dashboard create-project form gained a store select and project cards a store badge.
- GUI: Materialize dialog and alias form validate inline and keep typed values after a rejected add.
- GUI: Store and repository IDs are checked for kebab-case before submitting.
- Stores: Unavailable or invalid stores now answer 409; malformed materialize resolutions answer 400.
- Stores: The too-many-projects problem now names the first ignored project.
- Stores: A store marker with a whitespace-only Name is now invalid.
- Stores: The unused git setting in store registrations was removed.
- Projects: A project Name that is blank after trimming is now rejected on create and update.
- Projects: Moving a project through the REST API now writes the `move-project` audit entry.
- CLI: Added `paralizer directives` to list, add, update, and delete project and workspace directives.
- GUI: Added a Directives tab on the project page and a Workspace directives section.
- REST: Added project and workspace directive endpoints and a repository role endpoint.
- CLI: Added `paralizer repo-roles` to list, set, and clear per-project repository roles.
- GUI: Project repository table gained a click-to-edit Role / relations column.
- CLI: Repository role changes refresh generated workspace files; a failed refresh exits with code 2.
- CLI: All command groups now share one service graph, honour `PARALIZER_CONFIG_PATH`, and log errors.
- CLI: `paralizer help` lists the new commands; AGENTS.md hints at the directives and repo-roles commands.
- Workspaces: AGENTS.md Agent Directives now list project and workspace rules, project rules first.
- Workspaces: README and AGENTS Repositories table gained an optional Role / relations column.
- Workspaces: AGENTS.md now has a Workspaces table of sibling workspaces, STABLE first, current marked.
- Workspaces: Sibling workspaces' Workspaces table refreshes after create, rename, or delete.
- Workspaces: A failed sibling refresh is logged as a warning and never affects the operation.
- Workspaces: AGENTS.md now guides agents to check git state with read-only git commands.
- Workspaces: AGENTS.md now lists each repository's instruction files to read, in table order.
- Workspaces: AGENTS.md directives are scoped to the generated overview and apply to every repository.
- Workspaces: AGENTS.md always mentions the `.workspace/` folder; Custom/Repository Files gained an intro.
- Workspaces: Fixed GUI regeneration omitting the Repository Files section; it now matches the CLI.
- Workspaces: Renaming a workspace to an invalid ID is now rejected before anything is written.
- Workspaces: It is now possible to add workspace-specific custom files.
- Workspaces: Added a tab navigation to improve navigation in the screen.
- Security: Table cell and directive text can no longer forge generated markers; line breaks are collapsed.
- Security: The local API rejects foreign Host headers, cross-origin writes and non-JSON write bodies.
- Security: Re-pointing a store now requires a trust acknowledgement; `storage edit --path` needs `--trust`.
- Security: Store preview refuses symlinked `.workspace` folders or markers and caps the marker size.
- Security: Store repository URLs like `ssh://-user@host/...` are rejected; the path-overlap check always runs.
- Security: Store previews flag custom files that can auto-run code (`[AUTO-RUN CONFIG]` in the CLI, badge in the GUI).
- Security: CLI output escapes terminal control, line separator and bidi characters in store-sourced text.
- Security: Project Name (200), project Description (2000) and workspace Description (2000) are length-capped.
- Security: A store lists at most 1000 projects; moving a project and store regenerate are audit-logged.
- Code: Store path guard, overlap check and marker reader share one implementation.
- Code: API routes parse request bodies with one shared helper; error responses are unchanged.
- Tests: Added coverage for stores, directives, repository roles, the Workspaces section and CLI commands.
- Tests: Added golden baselines with a `capture-golden` script and boundary tests for the size caps.

## v1.6.0 - Workspace Info & Custom Files

**Projects can now define custom files that are written into every workspace.**
Each file has a target folder, name, label, description, and text content, and stays in sync
with the project definition. Repositories can also opt in to sync their name, description, and
custom files through git. Agents and scripts can manage custom files from the command line.

- Custom Files: Projects can define files that are written into all of their workspaces.
- Custom Files: Copies are kept in sync on save and removed from all workspaces on delete or move.
- Repositories: Added an opt-in "Sync workspace info" setting backed by a managed clone.
- Repositories: Repository-level custom files, such as wrapper scripts, can now be synced via git.
- GUI: Added a Custom Files tab to the project view for adding, editing, and deleting files.
- GUI: Repository detail page gained a Workspace Info Sync section with status, import, and push.
- CLI: Added `paralizer custom-files` with list, show, add, update, and delete subcommands.
- CLI: Added `paralizer help`, printing the full command documentation.
- CLI: Added a "Check install" menu action that updates dependencies and rebuilds when stale.
- Workspaces: Custom files can be listed in a "Custom Files" table in the generated AGENTS.md.
- Workspaces: AGENTS.md now has a "Paralizer CLI" section with install path and help command.
- GUI: Repositories list gained a Sync column showing whether sync is on or off.
- GUI: Commit & push now names the pushed commit and branch in its confirmation toast.
- GUI: Sync actions show an info notice when the remote lacks partial-clone filtering support.
- GUI: Fix actions on health alerts no longer get stuck if the fix fails or is cancelled.
- GUI: Project view now remembers the active tab after saving or deleting.
- Repositories: Sync now logs files it skipped or removed.
- Security: Custom file paths cannot escape the workspace or overwrite generated index files.
- Security: Imported repository files are now validated like files added by hand.
- Security: Synced files never store credentials; git error output strips credential-bearing URLs.

## v1.5.0 - Workspace Index Files

**Workspaces now get auto-generated README, AGENTS.md, and CLAUDE.md index files.**
These files summarize the project, workspace, and repository list, and stay in sync
as data changes while preserving any hand-added content. Repositories and workspaces
can now also carry a short description, shown throughout the GUI.

- Workspaces: AGENTS.md, README, and CLAUDE.md index files are now auto-generated per workspace.
- GUI: Added description fields to repositories and workspaces.
- Workspaces: Health checks now flag missing or hand-edited index files.
- Security: Added path-traversal protections when generating workspace files.

## v1.4.0 - Terminal Launch Button

- GUI: Added an "Open in Terminal" button to launch a terminal window at a workspace's folder.
- Server: Added cross-platform terminal launching, matching the existing VS Code/GitHub Desktop launchers.

## v1.3.0 - Multi-Credential Support & Repository Modal

**Repositories can now be configured with multiple named Git credentials, selectable per repository.**
A new modal form replaces inline editing for creating and editing repositories. Credential host
matching is also more reliable, and a new in-app guide walks through setting up Git tokens.

- Credentials: Added support for multiple named Git credentials, selectable per repository.
- GUI: Added credential selection controls and status badges to repository and workspace views.
- GUI: Added a modal form for creating and editing repositories.
- Credentials: Fixed credential matching for hosts with different letter casing.
- GUI: Added a Git token setup guide linked from the settings page.
- Credentials: Updating a credential's label no longer requires re-entering its host and token.
- GUI: Clarified credential selection hints and removed confusing auto-preselection.
- GUI: Fixed a missing page title on the Notes view.

## v1.2.0 - Notes Display Settings
- GUI: Added Notes Display section to the settings page with card height and column count controls.
- GUI: Notes Collected view now applies saved card height and column layout.
- Config: Added `notesColumns` and `notesCardHeight` config fields with range validation.
- Docs: Updated contributing guide.

## v1.1.0 - Workspace Notes
- Workspace: Added `notes` field to workspace and project models.
- Server: Added notes API endpoint for reading and persisting workspace notes.
- GUI: Added notes textarea to the workspace detail view.
- GUI: Added "Notes Collected" view aggregating notes across all workspaces.

## v1.0.1 - Page Titles
- GUI: The browser page title now displays helpful titles.

## v1.0.0 - Project Filtering & Repositories Overview
> First stable release

- GUI: Added filtering and sorting controls to the projects list.
- GUI: Added dedicated repository detail view.
- GUI: Added footer displaying app and GUI version numbers.
- CLI: Added staleness check with auto-rebuild.
- CLI: Added menu refresh after a successful build.
- CLI: Fixed Windows cmd launcher script path.

---

Older versions are archived in [docs/changelog-history](docs/changelog-history).
Most recent archive: [v0.5](docs/changelog-history/v0/v0.5.md).
