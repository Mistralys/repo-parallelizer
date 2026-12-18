# CLI Reference

Paralizer ships a `paralizer` command (available after `npm link`). Without a global install, use `./menu.sh` (Unix / macOS) or `menu.cmd` (Windows) from the repository root; both build the project on first use and open the interactive menu.

## Commands

| Command | Description |
|---------|-------------|
| `paralizer` | Open the interactive CLI menu |
| `paralizer serve` | Start the GUI server directly (`--verbose` prints the detailed configuration first) |
| `paralizer setup` | Run the setup wizard |
| `paralizer custom-files <subcommand>` | Manage a project's custom files: `list`, `show`, `add`, `update`, `delete`, `copy`, `move`, `preview`. `add`/`update` accept `--line-ending lf\|crlf` (also on `templates add\|update`); `preview <project-id> <file> [--workspace <ID> \| --for <WS>]` prints the file as written into a workspace (`--for` defaults to `STABLE`; `--workspace` and `--for` are mutually exclusive; variable issues go to stderr with exit 1) |
| `paralizer repo-files <subcommand>` | Manage a repository's own files, synced via git: `list`, `show`, `add`, `update`, `delete`. The command never commits or pushes; publish changes with Commit & Push in the GUI |
| `paralizer directives <subcommand>` | Manage owner-defined agent directives for a project or, with `--workspace <ID>`, a single workspace: `list`, `add`, `update`, `delete`. Rules are rendered into the `AGENTS.md` of every affected workspace |
| `paralizer repo-roles <subcommand>` | Manage per-project repository roles (the `Role / relations` text in the generated workspace files): `list`, `set`, `clear`. `--json` for `list`; exit 0 success, 1 error, 2 saved but workspace sync failed |
| `paralizer remotes <subcommand>` | Inspect and migrate repository remotes: `list <repo-id>` (clones and their `origin`), `repoint <repo-id> [--verify]` (rewrite every clone's `origin` to the registered URL and credential), `test <repo-id\|url> [--credential <id>]` (probe with `git ls-remote`), `switch-credential <repo-id>...\|--all-on-host <host> --credential <id> [--path-from <p> --path-to <p>] [--url <repo-id>=<url>]... [--apply]` (preview unless `--apply`; then updates the registered URL and credential and re-points every clone). Exit 0 success, 1 error or any failed repository, clone or probe |
| `paralizer variables builtins [--json]` | List the built-in variables (name, safety class, description) and the `showvar` command syntax usable in custom file content, e.g. `{showvar: $WORKSPACE.ID}`. Needs no configuration file |
| `paralizer regenerate [<project-id>] [--workspace <ID>]` | Re-render the generated workspace files for all workspaces, one project, or one workspace, without changing stored data. Use it after upgrading so existing workspaces get new generated text. Custom files whose variable commands fail to render are listed as `<project>/<workspace>: render failed: <path>: <message>` and the command exits 2 (as it does when a workspace fails to regenerate); `--store <store-id>` regenerates every project of a store |
| `paralizer help` | Show all commands and their options |

Run `paralizer custom-files help`, `paralizer repo-files help`, `paralizer directives help` or `paralizer repo-roles help`, `paralizer remotes help` for the full option list of each command group.

## Managing files from scripts and agents

Each workspace's generated `AGENTS.md` points to the Paralizer install and to `paralizer help`, so scripts and agents can manage custom files from the command line:

```bash
paralizer custom-files update my-project scripts/deploy.sh --content-file ./deploy.sh
```

Custom-file changes are validated and then synced to all workspaces of the project. Workspace copies are overwritten on each sync, so edit the definition with this command, never the copy inside a workspace.

### Line endings and preview

`custom-files add|update` and `templates add|update` take `--line-ending lf|crlf` to set the line endings of the written copies (default: by file type); `list` and `show` (and `--json`) include `LineEnding`. To check what a file looks like once its variable commands are rendered, without writing anything:

```bash
paralizer custom-files preview my-project scripts/build.sh --for DEV
```

The rendered content goes to stdout. Variable problems are printed to stderr, one per line with line and column, and the command exits 1. A failed save prints the same issue list. Workspace-scoped changes report "The workspace is in sync." instead of "All workspaces are in sync."
