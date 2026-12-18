# Repository Parallelizer

Manage multiple related git repositories as a single project, with parallel workspaces and a web-based GUI.

## What Is This?

When a project spans several git repositories, keeping them in sync is tedious: cloning each one, switching branches across all of them, remembering which repos belong together. **Repository Parallelizer** treats a group of repos as one project and lets you create isolated **workspaces**, each with its own branch configuration, cloned copies, and a ready-to-open VS Code `.code-workspace` file.

Set up a project once, then spin up parallel workspaces for the main branch, a feature, or a hotfix without stepping on your own toes.

## Features

- **Group repositories into projects** — register repositories once, then combine them into projects.
- **Parallel workspaces** — create multiple independent workspaces per project, each with its own branch assignments and cloned copies.
- **Coordinated branch switching** — switch branches across the repos in a workspace in one operation, with conflict detection.
- **Open in VS Code** — generated `.code-workspace` files let you open a workspace right away.
- **Workspace index files** — each workspace gets a generated `README.md`, `AGENTS.md`, and `CLAUDE.md` listing its repositories, directives, and an optional role per repository; content you add by hand outside the generated block is preserved.
- **Project custom files** — define scripts, notes, or config once on a project and have them written into its workspaces.
- **Workspace custom files** — give a single workspace its own files, for example a marker that identifies a development workspace.
- **Git status overview** — see current branches, uncommitted changes, and unfetched commits in the GUI.
- **Workspace health checks** — detect and fix drift such as missing repos, stale workspace files, and credential errors.
- **Share repository info through git** — opt in per repository to sync its name, description, and custom files.
- **Private repository support** — per-host credential management for cloning private repositories.
- **Agent directives and repository roles** — define durable rules and per-repository roles once, and have them rendered into the generated workspace files.
- **Project stores** — keep project definitions in the built-in store or in shared folder stores (for example a git checkout).
- **Web GUI and command line** — manage everything in the browser, or use the interactive terminal menu.

## Project stores

A **project store** holds project definitions: name, description, repositories, directives, repository roles and custom files. The built-in **default store** lives in Paralizer's own storage and always exists. You can add **folder stores**: ordinary folders (often a git checkout) whose project definitions others can share.

- **Create or connect** a folder store in **Settings > Storage**, or with `paralizer storage create` / `paralizer storage connect`.
- **Trust:** connecting a store that others wrote is trust-gated. Its content ends up in generated workspace files read by agents, so review the preview and acknowledge it before connecting; a changed store asks for a new review. Re-pointing a store to a different folder (`paralizer storage edit --path`) needs the same trust acknowledgement (`--trust`), and the preview flags custom files that auto-run (`[AUTO-RUN CONFIG]`).
- **Materialize and aliases:** repositories in a store are referenced by URL. Materialize registers the store's repositories locally; an alias maps a store repository to one you already have registered under another ID.
- **Move** a project between stores from its **Storage** tab, or with `paralizer storage move`.
- **Disconnect and reconnect** a store at any time. Disconnecting only unregisters the folder; its content is never deleted, and project IDs stay unique across all connected stores.
- **No built-in sync:** Paralizer does not sync stores. Keep a store folder under git, in a sync tool of your choice, or local only.
- **Notes stay local:** workspace and repository notes are machine-local and never written into a store.

```bash
paralizer storage list
paralizer storage connect ../team-store
paralizer repo-roles set my-project my-repo --text "Backend API"
```

## Requirements

- **Node.js** >= 18
- **npm** >= 9
- **git** >= 2.28

## Quick Start

```bash
git clone https://github.com/Mistralys/repo-parallelizer.git
cd repo-parallelizer
npm install
npm run build
npm link
paralizer setup
paralizer serve
```

The setup wizard creates a `config.json` with your projects folder and storage location. Once the server is running, open `http://localhost:4200` in your browser (the default port).

## Start from the Windows taskbar

To start the server with one click, without opening the CLI menu and without starting it with Windows, pin a "Start paralizer" shortcut to the taskbar. The repository includes `start-paralizer.cmd` for this; it runs `paralizer serve` directly and does not require `npm link`.

1. Right-click the desktop and select **New** > **Shortcut**.
2. Set the target to the full path of the script, for example:
   ```
   "C:\path\to\repo-parallelizer\start-paralizer.cmd"
   ```
3. Name it `Start paralizer`.
4. Right-click the shortcut, select **Properties** > **Change Icon**, and pick an icon (optional).
5. Right-click the shortcut, select **Show more options** > **Pin to taskbar**. (Dragging the shortcut onto the taskbar works too.)

Clicking the pinned item opens a console window running the server; open `http://localhost:4200` (or your bookmark) as usual.

- **Stop the server** by closing the console window, or press `Ctrl+C`.
- **If it fails to start** (for example because the port is already in use), the window stays open so you can read the error.
- **First run:** the script installs dependencies and builds the project if that has not been done yet.

## Learn More

| Resource | Description |
|----------|-------------|
| [CLI Reference](docs/cli-reference.md) | All `paralizer` commands and options |
| [Worktrees Comparison](docs/worktrees-comparison.md) | When to use this tool instead of Git worktrees |
| [Start with Windows](docs/start-with-windows.md) | Launch the GUI server at Windows login |
| [Contributing](CONTRIBUTING.md) | Development setup, build commands, and test instructions |
| [Changelog](CHANGELOG.md) | Release history |
| [Project Manifest](docs/agents/project-manifest/README.md) | Architecture, REST API, and technical reference |

## License

[ISC](LICENSE)
