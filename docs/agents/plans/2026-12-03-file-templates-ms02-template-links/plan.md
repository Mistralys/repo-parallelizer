
# Plan — Repo Parallelizer File Templates MS02: Template Links

> **STUB — do not implement, decompose, review, or run this plan.** Scope only; no research has been done. Finalize it with the Planner first, once MS04 has been implemented (run order: MS01, MS03, MS04, MS02).

## Milestones

| Milestone | Plan | Delivers |
|-----------|------|----------|
| MS01 | `file-templates` | Template management in any store, and creating project-level and workspace-level custom files from a template as an independent copy; GUI, REST and CLI; plus workspace-level CLI add/update/delete, transfer route tests and the narrow-viewport fix |
| MS02 | `file-templates-ms02-template-links` (this plan) | Linked instances: a read-only custom file that follows its template's whole definition (path, name, label, description, AGENTS flag, content), with propagation, detach, and the effects of store moves (with a confirmation dialog and explicit REST/CLI choices), disconnects and git sharing |
| MS03 | `file-templates-ms03-custom-file-variables` | The variable command syntax (`{showvar: $WORKSPACE.ID}`) rendered into every project-level and workspace-level custom file when it is written into a workspace folder; built-in variables; save-time validation and preview; a per-file line-ending setting |
| MS04 | `file-templates-ms04-custom-variables` | User-defined variables in three layers (store, project, workspace; the narrowest wins), scalar and object variables, management in GUI, REST and CLI, store trust coverage, and the cross-store copy choice for undefined variables |

## Summary

Adds the LINK mode to creating a custom file from a template, at project and workspace level. A linked instance follows everything its template defines — path, file name, label, description, the listed-in-AGENTS flag and content — so it is effectively a symlink of the template's whole definition. It is read-only until detached; detaching turns it into an independent copy, and a user who wants different values makes a copy instead. The purpose is less maintenance by centralizing files. A link resolves only inside the project's own store (decision D1 of the MS01 plan). The milestone also defines what happens to links when a template changes or is deleted, when a store is refreshed after a git pull, and when a project is moved to another store.

## Scope

- A link mode next to copy in the create-from-template action, through GUI, REST and CLI with parity. Link creation accepts no overrides (D8 of the MS01 plan).
- An optional link reference on custom files for linked instances only; copies keep carrying none. The instance keeps a snapshot of the full definition, refreshed on propagation, so a dangling link and a store read without the template stay usable (D9).
- Read-only linked instances in list, show, `--json`, REST and the GUI table: a visible "linked to {template}" marker, Edit disabled, row actions Detach, Copy, Delete; update refused with a hint; delete removes the link only; copy yields an independent copy of the resolved values; move refused until detached (D9).
- Detach as a first-class action in CLI, REST and GUI; the result is an independent copy.
- Propagation: a template edit rewrites every linked instance, including its path, and regenerates the affected workspaces. A path change moves the on-disk copy in every workspace; the update is validated against all linked owners first and refused as a whole on any collision, naming each one (D6).
- At most one link of a template per project, counting project level and all workspaces (D7).
- Dangling links: a linked file whose template is missing is shown as such and can be detached.
- Template deletion with linked instances: refused with the list of instances, or detach-all.
- Project move between stores (decision D10, decided): moving a project always shows a confirmation dialog with a summary of consequences. With no links it is a plain confirmation. With links the dialog lists the affected links and offers three choices: detach them into independent copies, delete the linked files (destructive; the dialog lists exactly which files), or cancel. The same choices exist in REST and CLI as explicit parameters, so an agent decides deliberately and never meets a prompt. As found when this stub was written (verify when finalizing), the move is `PUT /api/projects/:id/store` (`StoreOrchestrator.moveProject`) and `paralizer storage move <project-id> <store-id>`; both gain the link handling here, and the audit entry records the choice. The same dialog also lists the variable consequences of the move (MS04): user-defined variables the project's files use whose values change or become undefined because the project resolves against the new store's store-level layer. Built-in variables (MS03) are IDs and paths that a store move does not change. Neither MS03 nor MS04 adds an interim check, since nothing ships between milestones.
- Visibility: which files of a project are linked, and which instances a template has.
- Trust: template edits change content written into workspaces, so the store fingerprint and review flow must cover it.
- Template deletion hardening (from the MS01 synthesis `docs/agents/plans/2026-12-17-file-templates/synthesis.md`, Security, WP-005): the folder store's template removal uses a recursive delete after its path guard, leaving a theoretical symlink-swap window; harden it here, where template deletion gains the linked-instance handling.
- Propagation and the line-ending setting (MS03): a link follows the template's `LineEnding` like every other field of its definition, and propagated content is validated by MS03's save-time variable check before it is written.

Decisions D4 and D6–D10 are decided by the owner and specified in the MS01 plan under "Decisions to Confirm"; the finalizing session takes them from there.

## Dependencies

- MS01: template storage, template manager, the copy path, the store-level policy for template use, the template-inclusive store fingerprint, the GUI row-action menu (where Detach joins), and the `mode` field of the from-template routes.
- MS03: linked instances are rendered per workspace through MS03's write path; the template-use core MS03 moved into orchestration and its error codes are where the link mode joins.
- MS04: the variable consequences of a project move are handled once, in this milestone's move dialog, because neither MS03 nor MS04 adds a pre-move check.

## Out of Scope

- Cross-store links — rejected by D1 of the MS01 plan; revisit only if the product owner reverses D1.
- Repository-level templates — not wanted at all, final (D5 of the MS01 plan): repository-level files are narrow-use, gitignored local-clone supporting files (temporary docs, shell scripts) and do not need templates.
- Overrides on a link, or a content-only link — the owner decided that a link follows everything (D4); different values are obtained by copying.
- Variables and placeholder rendering — delivered by MS03 (engine, built-ins) and MS04 (user-defined variables) before this milestone runs. A linked instance keeps the template's placeholders as plain stored content and is rendered per workspace by the MS03 write path.
