
# Plan — Repo Parallelizer File Templates MS03: Custom File Variables

> **STUB — do not implement, decompose, review, or run this plan.** Scope only; no research has been done. Finalize it with the Planner first, once MS01 has been implemented (it does not need MS02).

## Milestones

| Milestone | Plan | Delivers |
|-----------|------|----------|
| MS01 | `file-templates` | Template management in any store, and creating project-level and workspace-level custom files from a template as an independent copy; GUI, REST and CLI; plus workspace-level CLI add/update/delete, transfer route tests and the narrow-viewport fix |
| MS02 | `file-templates-ms02-template-links` | Linked instances: a read-only custom file that follows its template's whole definition (path, name, label, description, AGENTS flag, content), with propagation, detach, and the effects of store moves (with a confirmation dialog and explicit REST/CLI choices), disconnects and git sharing |
| MS03 | `file-templates-ms03-custom-file-variables` (this plan) | Declarative variable commands (`{showvar: $WORKSPACE_ID}` style) rendered into every custom file, project-level and workspace-level, template-derived or not, when files are written into workspace folders; built-in variables and, leaning yes, user-defined ones managed beside templates |

## Summary

Adds declarative variable commands to custom file content, rendered when the files are written into workspace folders. Variables apply to ALL custom files, project-level and workspace-level, whether derived from a template or not, and resolve per owner (for example per workspace). The stored definition keeps its placeholders, so a copy or a linked instance of a template keeps them too and is rendered per workspace. The preferred syntax is a simple command form such as `{showvar: $WORKSPACE_ID}`, borrowing the command-name and parameter style of the owner's Mailcode language (https://github.com/Mistralys/mailcode) without rebuilding it. This milestone records the owner's decision D11 of the MS01 plan.

## Scope

- A command syntax with dedicated command names and a simple, easily parsed grammar (`{command: $VARIABLE "quoted parameter"}`), with a pure parser and renderer module that is independent of the stores and of templates.
- Rendering in the one existing write path (as found when this stub was written; verify when finalizing): `writeCustomFiles` in `src/orchestration/custom-files.ts`, driven by the workspace artefact sync (`src/orchestration/workspace-artifacts.ts`), for project-level and workspace-level files alike. Stored content is never rewritten; only the on-disk copy is rendered.
- Built-in variables (the usual set: workspace ID and path, project ID and metadata, and similar), each classified for safety.
- User-defined variables in three layers (see Decisions Made): store-level ("global"), project and workspace, with the narrowest layer winning, managed through GUI, REST and CLI.
- Save-time validation and a preview of the rendered result, so errors surface when a file is edited and not only when a workspace is synced.
- A per-file line-ending setting (Linux or Windows, preset by file type; absent on existing files, which keep today's policy) across model, REST, CLI and GUI.
- Parity: the feature is visible in REST, CLI and GUI (syntax help, preview, variable management) like every custom-file capability.
- Trust and safety: the risk gate and trust preview cover template and custom-file content that uses variables, and the line-ending setting and executable rule apply to the rendered content.

## Dependencies

- MS01: the store-level layer of user-defined variables ("global") lives in the store next to the templates, so it needs MS01's template-store backend, write funnel, fingerprint and trust preview. The project and workspace layers only need the existing write path and custom-file model. MS01 also supplies the verbatim-copy rule that keeps placeholders intact.
- MS02 is not a dependency, and the owner has decided the run order MS01, then MS03, then MS02 (decision D12 of the MS01 plan). Linked instances, when MS02 ships, are rendered per workspace through the same write path; MS02's finalization checks that.

## Out of Scope

- Rebuilding Mailcode, its control structures (conditionals, loops, assignments) or its full command set — the owner wants only a simple, easily parsed command syntax; richer commands can be a later milestone.
- Variables in repository-level files — not requested; repository-level files are narrow-use gitignored local files (decision D5), and the owner scoped variables to project-level and workspace-level custom files.
- Cross-store links and repository-level templates — rejected by the MS01 plan, unrelated to variables.

## Decisions Made

- **Undefined variable: fail loudly** (owner decision). The file is not written and the error names the file and the variable. Validation at save time should catch it earlier where the variable set is known.
- **Naming: Mailcode's convention** (owner decision). Variable names are uppercase with dot-separated segments (for example `$WORKSPACE_ID`, `$PROJECT.NAME`); the guide defines no further character rules, so the character set is fixed separately (see "Name character set").
- **Custom variables have three layers; the narrowest wins** (owner decision): store-level ("global", part of template management), project, workspace. Each layer can define variables, and a same-name variable at a narrower layer overrides the wider one (workspace over project over global).
- **Escaping: close the Mailcode gap** (owner decision). Mailcode's model is the base (user guide, section "Escaping": https://github.com/Mistralys/mailcode/blob/main/docs/user-guide/mailcode-documentation.md): a literal command is written with both braces escaped, `\{showvar: $X\}`, inner quotes as `\"`. Mailcode's `\\{` cannot produce a literal backslash before a brace; this plan closes that with the rule under "Backslash before a command" below. Constraints that rule meets: (1) a file that contains no known command renders byte-identical, so existing custom files (shell, regex, `.bat`, LaTeX, JSON with `\{`) never change; (2) escapes act only at a known command boundary (`\{` followed by a known command name), never on arbitrary braces or backslashes; (3) the "backslashes before a command" case must be expressible, for example an even/odd count of backslashes directly before the brace.
- **Run order: MS01, then MS03 (variables), then MS02 (links)** (owner decision, D12 of the MS01 plan).
- **Custom variables are reserved-name-safe by prefix** (owner decision): every user-defined variable name must start with `CUSTOM_` (for example `$CUSTOM_DEPLOY_HOST`), so custom variables are unmistakable in a file. Built-in names are reserved and never use that prefix; defining a custom variable without the prefix, or with a built-in name, is rejected at save time. The prefix makes shadowing a built-in impossible by construction. The prefix combines with the dotted naming as described under "Custom variables can be objects".
- **Trust follows the planner's recommendations** (owner decision): variables defined in a connected folder store are untrusted content that can inject into rendered, possibly executable files. The trust preview lists store-level variable definitions, the store content fingerprint covers them (a changed definition flags the store as changed since review, and a store without variables keeps its current fingerprint), and the risk gate treats a file that uses variables like the content it can produce. Built-ins are limited to safe values (IDs and paths), with free-text metadata kept out of rendered files.
- **Name character set** (owner decision): segments use only `A-Z`, `0-9` and underscores (no hyphens, no lowercase), and a dot separates the segments of object-style variables, where the dot accesses a property (for example `$PROJECT.NAME`). A segment starts with a letter (planner recommendation, adopted).
- **Custom variables can be objects** (owner decision): a custom variable is either a scalar (`$CUSTOM_DEPLOY_HOST`) or an object, a flat list of key and value pairs read with the dot (`$CUSTOM_SERVER.HOST`), which keeps related values together as a readable set. Rules (planner proposals, listed under Open Questions for confirmation): objects are one level deep, so keys are single segments following the name rules and values are strings; the object name carries the `CUSTOM_` prefix and the keys do not. Each key resolves on its own through the layers (workspace over project over global), so a narrower layer can override one key without repeating the whole set. A name is either scalar or object in every layer, and a layer that defines it the other way is rejected at save time. Using an object name without a key (`{showvar: $CUSTOM_SERVER}`) or a missing key is an error, covered by the fail-loudly rule. The REST, CLI and GUI variable management edit objects as key and value rows.
- **Line endings are a per-file choice with defaults** (owner decision): each custom file gets a line-ending setting, "Linux" (LF) or "Windows" (CRLF), preset by file type. Windows script types (for example `.bat`, `.cmd`, `.ps1`) default to Windows, everything else to Linux. The setting applies when the rendered content is written; stored content is not rewritten. Planner constraints: files saved before this feature have no setting and keep today's policy (`applyLineEndingPolicy`: `.bat`/`.cmd` CRLF, executable LF, otherwise as typed), so no existing file changes; the preset applies to files created or edited afterwards, and the editor shows the preset choice so it is never silent; a copy or transfer carries the setting, and a template carries it for its instances. This extends the custom-file model, REST, CLI and GUI, so it is a work package of its own in this milestone.
- **Size: the existing 256 KB limit stays** (owner decision). `FILE_DEFINITION_MAX_CONTENT_BYTES` applies to stored content as today and to the rendered output, so a file that saves can also render, and rendering that exceeds it fails loudly.
- **Backslash before a command: planner recommendation adopted** (owner decision). Only backslashes directly before the opening brace of a known command count: an odd number escapes the command (the output has half of them rounded down, and the command is written out literally, its closing brace written `\}`); an even number leaves the command live and the output has half of the backslashes. Backslashes anywhere else, and braces that do not start a known command, are never touched. This closes Mailcode's `\\{` gap and keeps the byte-identical invariant for files without commands.
- **A copy of a template keeps its placeholders** (owner decision), consistent with the verbatim copy of MS01.
- **Executable bit** (owner decision): shell scripts get it, using the existing rule (shell extension or `#!` first line) evaluated on the rendered content.
- **Cross-store copy follows the planner recommendation** (owner decision): the variables a template uses are derived from its content. The cross-store notice of the MS01 copy flow lists those not defined in the target project's layers, and the owner chooses to define them first, or to copy their store-A values into the target project's project layer. That copy is always explicit, never implicit.
- **Project move between stores: no interim solution** (owner decision): the milestones only split the work into manageable chunks and nothing is deployed between them. The variable consequences of a move (changed values, undefined variables) are therefore handled once, in the D10 move dialog of MS02, and MS03 adds no pre-move check.

## Open Questions

- Confirm the object-variable rules proposed under "Custom variables can be objects": one level deep, string values, `CUSTOM_` prefix on the object name only, per-key resolution through the layers, scalar-or-object fixed per name.
- Confirm that variables need no store namespaces: they resolve only inside the project's own store, so a same-named variable in two stores never meets. The store-level layer lives in the store like templates, travels with it through git and is untrusted content like everything else in a folder store.
