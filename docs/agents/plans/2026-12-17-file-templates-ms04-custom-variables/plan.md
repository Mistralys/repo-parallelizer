
# Plan — Repo Parallelizer File Templates MS04: Custom Variables

> **STUB — do not implement, decompose, review, or run this plan.** Scope only; no research has been done. Finalize it with the Planner first, once MS03 has been implemented (run order: MS01, MS03, MS04, MS02).

## Milestones

| Milestone | Plan | Delivers |
|-----------|------|----------|
| MS01 | `file-templates` | Template management in any store, and creating project-level and workspace-level custom files from a template as an independent copy; GUI, REST and CLI; plus workspace-level CLI add/update/delete, transfer route tests and the narrow-viewport fix |
| MS02 | `file-templates-ms02-template-links` | Linked instances: a read-only custom file that follows its template's whole definition (path, name, label, description, AGENTS flag, content), with propagation, detach, and the effects of store moves (with a confirmation dialog and explicit REST/CLI choices), disconnects and git sharing |
| MS03 | `file-templates-ms03-custom-file-variables` | The variable command syntax (`{showvar: $WORKSPACE.ID}`) rendered into every project-level and workspace-level custom file when it is written into a workspace folder; built-in variables; save-time validation and preview; a per-file line-ending setting |
| MS04 | `file-templates-ms04-custom-variables` (this plan) | User-defined variables in three layers (store, project, workspace; the narrowest wins), scalar and object variables, management in GUI, REST and CLI, store trust coverage, and the cross-store copy choice for undefined variables |

## Summary

This milestone adds user-defined variables to the variable engine MS03 delivers. There are three layers: store-level ("global", kept in the store next to the templates), project and workspace. A same-name variable at a narrower layer overrides the wider one. Variables are scalars or one-level objects, and they are managed through GUI, REST and CLI with parity. Store-level definitions are untrusted content of a folder store, covered by the trust preview, the fingerprint and the risk gate. This milestone was split out of MS03 when MS03 was finalized; the owner's decisions recorded in the MS03 plan's Decisions table and in this stub apply.

## Scope

- Three layers of user-defined variables: store-level, project and workspace, resolved narrowest first (workspace over project over store), plugged in front of MS03's built-ins through the value-source chain MS03 built.
- Naming (owner decisions): every user-defined name starts with `CUSTOM_` and follows MS03's name rules; built-in names are reserved. MS03's interim "user-defined variables are not available yet" refusal is replaced by layer-aware validation.
- Object variables (owner confirmed at the MS03 finalization): one level deep, string values, the `CUSTOM_` prefix on the object name only (keys are single segments without it), each key resolving through the layers on its own, and a name being either scalar or object in every layer (a layer that defines it the other way is rejected at save time). Using an object without a key, or a missing key, fails loudly.
- No store namespaces (owner confirmed at the MS03 finalization): variables resolve only inside the project's own store.
- Save-time validation against the layers the owner can see, extending MS03's manager save paths; preview resolves the full chain.
- Persistence: store-level variables as a third store format beside projects and templates (default store and folder store), on the store write funnel, through MS03's own-write protocol helper; project and workspace layers on the project data, persisted by both store kinds.
- Management through GUI (store-level beside templates, project and workspace layers on their pages), REST and CLI (the `variables` group MS03 created), with object variables edited as key and value rows.
- Trust (owner decision): the store trust preview lists store-level definitions; the store content fingerprint covers them (a store without variables keeps its fingerprint); the risk gate treats a file that uses user-defined variables like the content it can produce, including the executable and auto-executing classification of rendered content.
- Cross-store template copy (owner decision): the copy notice lists the template's variables that the target project's layers do not define, and the owner chooses to define them first or to copy their source-store values into the target project's project layer — always explicit, in GUI, REST and CLI, extending the shared template-use core MS03 moved into orchestration.
- Performance: store-level lookups run on every workspace sync, so the per-call backend rebuild of the store registry noted in the MS01 synthesis is addressed here.
- Test support carried from the MS01 synthesis: a shared `StorePreview` builder for CLI tests, since this milestone extends `StorePreview`.

## Dependencies

- MS03: the engine, the `VariableLookup` value-source seam (the composition of layer lookups and the template-variable reference lister are built here, next to their consumers), the name rules and the `CUSTOM_` reservation, save-time validation in the managers (one exported `assertVariableUsage` with one "known" predicate to widen), rendering and failure reporting in the write path, the own-write protocol helper, the shared store-format helpers, the template-use core in orchestration, the error-code mechanism, and the `variables` CLI group and REST route file.
- MS01: the template-store layer of each store backend (store-level variables live beside templates), the trust preview and the fingerprint.

## Out of Scope

- The variable consequences of moving a project to another store (changed or undefined values once the store layer changes). They are listed in MS02's move confirmation dialog (decision D10), which runs after this milestone, so no interim pre-move check is built here (owner decision).
- Variables in repository-level files — not requested (D5).
- Richer commands (conditionals, loops) — not requested; later commands are additive registry entries in MS03's engine.
