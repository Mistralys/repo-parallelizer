/**
 * `paralizer custom-files` — non-interactive management of a project's custom
 * files, so that agents (and scripts) can change them without the GUI.
 *
 * Every mutation goes through the same code path as the REST API:
 * `ProjectManager` validates and persists the definition, then the artefact
 * choke-point (`WorkspaceArtifactsOrchestrator`) syncs all workspaces. A
 * moved/renamed file has its previous copies removed first, exactly like
 * `PUT /api/projects/:id/custom-files/:fileId`.
 *
 * The command logic is dependency-injected ({@link CustomFilesCliDeps}) so it
 * can be tested without a config file, a TTY, or the real process streams.
 */
import { createCoreServices } from './store-services.js';
import type { ProjectManager } from '../models/project/project.manager.js';
import type { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import {
    customFileRelativePath,
    isExecutableFile,
    type CustomFile,
    type CustomFileInput,
} from '../models/project/custom-file.js';
import {
    EXIT_OK,
    EXIT_ERROR,
    EXIT_SYNC_FAILED,
    UsageError,
    parseCommandArgs,
    requirePositionals,
    FILE_FIELD_OPTIONS,
    readContentSource,
    readFlagPair,
    readLineEnding,
    resolveFileReference,
    readStdin,
    formatVariableIssues,
    printCommandError,
} from './file-command-helpers.js';
import { renderCustomFileForWorkspace } from '../orchestration/custom-file-rendering.js';
import { builtinLookup } from '../models/variables/builtin-variables.js';
import { STABLE_WORKSPACE_ID } from '../models/workspace/workspace.types.js';
import { terminalSafeWriters, type SafeCliWriters } from './terminal-safe-io.js';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Exit codes returned by {@link runCustomFilesCommand}. */
export { EXIT_OK, EXIT_ERROR, EXIT_SYNC_FAILED };

/** The `--workspace <ID>` option shared by the per-owner subcommands. */
const WORKSPACE_OPTION = { workspace: { type: 'string' } } as const;

/** Collaborators of the command; replaced by fakes in tests. */
export interface CustomFilesCliDeps {
    projectManager: Pick<
        ProjectManager,
        'listCustomFiles' | 'addCustomFile' | 'updateCustomFile' | 'removeCustomFile'
        | 'listWorkspaceCustomFiles' | 'addWorkspaceCustomFile' | 'updateWorkspaceCustomFile'
        | 'removeWorkspaceCustomFile' | 'transferCustomFile'
    >;
    artifacts: Pick<
        WorkspaceArtifactsOrchestrator,
        'regenerateProject' | 'removeCustomFileCopies' | 'regenerateWorkspace' | 'removeWorkspaceCustomFileCopy'
    >;
    /** The absolute projects folder from the configuration (resolves `$WORKSPACE.PATH` and friends in `preview`). */
    projectsFolder: string;
    /** Reads all of standard input as UTF-8 text. */
    readStdin: () => Promise<string>;
    /** Writes to standard output (no newline is appended). */
    out: (text: string) => void;
    /** Writes to standard error (no newline is appended). */
    err: (text: string) => void;
    /** Whether standard output is a terminal; piped `show` content stays byte-exact, terminal output is escaped. */
    stdoutIsTerminal: boolean;
}

/** The deps as handlers see them: `out`/`err` are terminal-safe, plus the JSON and content channels. */
type SafeDeps = CustomFilesCliDeps & SafeCliWriters;

/** Help text for the `custom-files` command group. */
export const CUSTOM_FILES_HELP = `Custom files — project files that paralizer copies into every workspace.

Usage:
  paralizer custom-files <subcommand> <project-id> [file] [options]

Subcommands:
  list   <project-id>           List the project's custom files
  show   <project-id> <file>    Print a file's content to stdout (--json: full definition)
  preview <project-id> <file>   Print the file as it is written into a workspace (variables rendered)
  add    <project-id>           Create a custom file
  update <project-id> <file>    Change a custom file; only the given options are changed
  delete <project-id> <file>    Delete a custom file and its copies in all workspaces
  copy   <project-id> <file> --to <target>   Copy a file to another project (keeps the original)
  move   <project-id> <file> --to <target>   Move a file to another project (removes the original)
  help                          Show this help

<file> is the file's ID (a unique prefix of at least 4 characters is enough) or its
workspace-relative path, e.g. scripts/deploy.sh. Use 'list' to see both.

Options for add / update:
  --file-name <name>        File name incl. extension (add: required)
  --label <text>            Short human-readable label (add: required)
  --directory <dir>         Folder relative to the workspace root (default: the root)
  --description <text>      What the file is for
  --list-in-agents          List the file in the generated workspace AGENTS.md
  --no-list-in-agents       Do not list it (update only)
  --content-file <path>     Read the content from a file ('-' reads standard input)
  --stdin                   Read the content from standard input
  --content <text>          Use the given text as content
  --line-ending <lf|crlf>   Line endings of the written copies (default: by file type)
  (add requires exactly one content source; update changes the content only when one is given)

Options for add / update / delete:
  --workspace <ID>          Act on the files of this workspace instead of the project's:
                            only that workspace is changed and synced; project files stay untouched

Options for copy / move:
  --to <target>             Target project ID (with --workspace: target workspace ID)
  --workspace <ID>          Work on the files of this workspace instead of the project's:
                            the file is copied/moved to another workspace of the same project
  --directory <dir>         New folder in the target (default: keep the source's)
  --file-name <name>        New file name in the target (default: keep the source's)
  (levels are never mixed: project files go to projects, workspace files to workspaces of
   one project; a copy to the same owner needs a new --directory/--file-name; a move needs
   a different owner)

Options for list / show:
  --json                    Machine-readable output (includes LineEnding)
  --workspace <ID>          List/show the files of that workspace only (written into it only)

Options for preview:
  --workspace <ID>          The file is one of this workspace's own files; rendered for that workspace
  --for <WS>                Workspace to render a project file for (default: STABLE)
  (the rendered content goes to stdout; variable problems are listed on stderr, exit code 1;
   nothing is written to disk)

Notes:
  - Every change is validated and then synced to all workspaces of the project
    (with --workspace: to that workspace only).
    Workspace copies are overwritten on each sync: edit the definition with this
    command, never the copy inside a workspace.
  - Moving or renaming a file (update --directory / --file-name) removes the old copies.
  - copy / move validate the target like add; a move removes the source's copies and syncs both sides.
  - Content may use variable commands such as {showvar: $WORKSPACE.ID}; they are rendered per
    workspace when the copy is written. The stored content is never rewritten.
  - Content is UTF-8 text, max 256 KB. Shell scripts become executable automatically.
  - Exit codes: 0 success, 1 error (nothing changed), 2 saved but workspace sync failed.
  - On a terminal, control characters in the content are shown as escapes; redirected output is byte-exact.

Examples:
  paralizer custom-files list my-project
  paralizer custom-files show my-project scripts/deploy.sh > /tmp/deploy.sh
  paralizer custom-files update my-project scripts/deploy.sh --content-file ./deploy.sh
  paralizer custom-files add my-project --directory scripts --file-name build.sh \\
      --label "Build script" --list-in-agents --content-file ./build.sh
  paralizer custom-files delete my-project scripts/build.sh
  paralizer custom-files preview my-project scripts/build.sh --for DEV
  paralizer custom-files add my-project --workspace DEV --file-name marker.txt \\
      --label "Marker" --content "dev only"
  paralizer custom-files update my-project marker.txt --workspace DEV --content "changed"
  paralizer custom-files delete my-project marker.txt --workspace DEV
  paralizer custom-files copy my-project scripts/build.sh --to other-project
  paralizer custom-files move my-project scripts/marker.txt --workspace DEV --to TEST`;

/**
 * Runs one `custom-files` invocation.
 *
 * @param args - Arguments after `custom-files` (subcommand first).
 * @returns The process exit code; this function never throws for user errors.
 */
export async function runCustomFilesCommand(args: string[], rawDeps: CustomFilesCliDeps): Promise<number> {
    // Every line leaves through these wrapped writers, so store-sourced text
    // can never reach the terminal with a raw control character.
    const deps: SafeDeps = { ...rawDeps, ...terminalSafeWriters(rawDeps, { stdoutIsTerminal: rawDeps.stdoutIsTerminal }) };
    const [subcommand, ...rest] = args;

    if (subcommand === undefined || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
        deps.out(`${CUSTOM_FILES_HELP}\n`);
        return subcommand === undefined ? EXIT_ERROR : EXIT_OK;
    }

    try {
        switch (subcommand) {
            case 'list':
                return handleList(rest, deps);
            case 'show':
                return handleShow(rest, deps);
            case 'preview':
                return handlePreview(rest, deps);
            case 'add':
                return await handleAdd(rest, deps);
            case 'update':
                return await handleUpdate(rest, deps);
            case 'delete':
                return handleDelete(rest, deps);
            case 'copy':
            case 'move':
                return handleTransfer(subcommand, rest, deps);
            default:
                deps.err(`Unknown custom-files subcommand "${subcommand}". Run 'paralizer help' for usage.\n`);
                return EXIT_ERROR;
        }
    } catch (err) {
        printCommandError(err, deps.err);
        return EXIT_ERROR;
    }
}

/**
 * Builds the real dependencies from the shared core service graph
 * (`createCoreServices()`) and wires the process streams.
 *
 * @throws {Error} If the config cannot be loaded.
 */
export function createDefaultCustomFilesDeps(): CustomFilesCliDeps {
    const { projectManager, artifacts, config } = createCoreServices();
    return {
        projectManager,
        artifacts,
        projectsFolder: config.projectsFolder,
        readStdin,
        out: (text) => { process.stdout.write(text); },
        err: (text) => { process.stderr.write(text); },
        stdoutIsTerminal: process.stdout.isTTY === true,
    };
}

// ---------------------------------------------------------------------------
// Subcommand handlers
// ---------------------------------------------------------------------------

function handleList(args: string[], deps: SafeDeps): number {
    const { values, positionals } = parseCommandArgs(args, { json: { type: 'boolean' }, workspace: { type: 'string' } });
    requirePositionals(positionals, 1, 'list <project-id> [--workspace <ID>] [--json]', 'custom-files');

    const files = listFiles(deps, positionals[0], values.workspace);
    if (values.json === true) {
        deps.writeJson(files);
        return EXIT_OK;
    }
    if (files.length === 0) {
        deps.out('No custom files.\n');
        return EXIT_OK;
    }
    for (const file of files) {
        const flags = file.ListInAgents ? ' [listed in AGENTS.md]' : '';
        deps.out(`${customFileRelativePath(file)}\n    id: ${file.Id}\n    label: ${file.Label}${flags}\n`);
        if (file.LineEnding !== undefined) deps.out(`    LineEnding: ${file.LineEnding}\n`);
        if (file.Description !== '') deps.out(`    description: ${file.Description}\n`);
    }
    return EXIT_OK;
}

/** Resolves a custom-file reference within `files`, with scope-specific messages. */
function resolveCustomFile(files: readonly CustomFile[], ref: string): CustomFile {
    return resolveFileReference(files, ref, {
        relativePath: customFileRelativePath,
        noun: 'custom file',
        listHint: 'paralizer custom-files list <project-id> [--workspace <ID>]',
    });
}

function handleShow(args: string[], deps: SafeDeps): number {
    const { values, positionals } = parseCommandArgs(args, { json: { type: 'boolean' }, workspace: { type: 'string' } });
    requirePositionals(positionals, 2, 'show <project-id> <file> [--workspace <ID>] [--json]', 'custom-files');

    const file = resolveCustomFile(listFiles(deps, positionals[0], values.workspace), positionals[1]);
    if (values.json === true) deps.writeJson(file);
    else deps.writeContent(file.Content);
    return EXIT_OK;
}

/**
 * `preview`: renders a stored file for one workspace exactly as the write path
 * does (`renderCustomFileForWorkspace`) and prints the result; nothing is
 * written to disk. A project file is rendered for `--for` (default `STABLE`);
 * a workspace file (`--workspace`) is rendered for its own workspace.
 */
function handlePreview(args: string[], deps: SafeDeps): number {
    const { values, positionals } = parseCommandArgs(args, { ...WORKSPACE_OPTION, for: { type: 'string' } });
    requirePositionals(positionals, 2, 'preview <project-id> <file> [--workspace <ID>] [--for <WS>]', 'custom-files');
    const projectId = positionals[0];
    if (values.workspace !== undefined && values.for !== undefined) {
        throw new UsageError('Use only one of --workspace (a workspace file, rendered for that workspace) and --for.');
    }

    const file = resolveCustomFile(listFiles(deps, projectId, values.workspace), positionals[1]);
    const workspaceId = values.workspace ?? values.for?.trim() ?? STABLE_WORKSPACE_ID;
    // Refuse an unknown workspace (listWorkspaceCustomFiles throws for it).
    if (values.workspace === undefined) deps.projectManager.listWorkspaceCustomFiles(projectId, workspaceId);

    const result = renderCustomFileForWorkspace(
        file,
        builtinLookup({ projectsFolder: deps.projectsFolder, projectId, workspaceId }),
    );
    if (!result.ok) {
        deps.err(`Error: ${customFileRelativePath(file)} cannot be rendered for workspace ${workspaceId}:\n`);
        for (const line of formatVariableIssues(result.issues)) deps.err(`${line}\n`);
        return EXIT_ERROR;
    }
    deps.writeContent(result.content);
    return EXIT_OK;
}

async function handleAdd(args: string[], deps: SafeDeps): Promise<number> {
    const { values, positionals } = parseCommandArgs(args, { ...FILE_FIELD_OPTIONS, ...WORKSPACE_OPTION });
    requirePositionals(
        positionals, 1,
        'add <project-id> [--workspace <ID>] --file-name <name> --label <text> (--content-file <path> | --stdin | --content <text>)',
        'custom-files',
    );
    const projectId = positionals[0];

    if (values['file-name'] === undefined || values.label === undefined) {
        throw new UsageError('add requires --file-name and --label.');
    }
    const content = await readContentSource(values, deps.readStdin);
    if (content === undefined) {
        throw new UsageError('add requires a content source: --content-file <path>, --stdin or --content <text>.');
    }
    const listFlag = readFlagPair(values, 'list-in-agents');
    const lineEnding = readLineEnding(values);

    const input: CustomFileInput = {
        Directory: values.directory ?? '',
        FileName: values['file-name'],
        Label: values.label,
        Description: values.description ?? '',
        Content: content,
        ListInAgents: listFlag === true,
        ...(lineEnding !== undefined ? { LineEnding: lineEnding } : {}),
    };
    const workspaceId = values.workspace;
    const created = workspaceId === undefined
        ? deps.projectManager.addCustomFile(projectId, input)
        : deps.projectManager.addWorkspaceCustomFile(projectId, workspaceId, input);

    const syncFailure = syncOwner(deps, projectId, workspaceId, undefined);
    return report(deps, `Created ${describe(created)}.`, syncFailure, workspaceId);
}

async function handleUpdate(args: string[], deps: SafeDeps): Promise<number> {
    const { values, positionals } = parseCommandArgs(args, { ...FILE_FIELD_OPTIONS, ...WORKSPACE_OPTION });
    requirePositionals(positionals, 2, 'update <project-id> <file> [--workspace <ID>] [options]', 'custom-files');
    const projectId = positionals[0];
    const workspaceId = values.workspace;

    const current = resolveCustomFile(listFiles(deps, projectId, workspaceId), positionals[1]);
    const content = await readContentSource(values, deps.readStdin);
    const listFlag = readFlagPair(values, 'list-in-agents');
    const lineEnding = readLineEnding(values) ?? current.LineEnding;

    const input: CustomFileInput = {
        Directory: values.directory ?? current.Directory,
        FileName: values['file-name'] ?? current.FileName,
        Label: values.label ?? current.Label,
        Description: values.description ?? current.Description,
        Content: content ?? current.Content,
        ListInAgents: listFlag ?? current.ListInAgents,
        ...(lineEnding !== undefined ? { LineEnding: lineEnding } : {}),
    };

    const { previous, updated } = workspaceId === undefined
        ? deps.projectManager.updateCustomFile(projectId, current.Id, input)
        : deps.projectManager.updateWorkspaceCustomFile(projectId, workspaceId, current.Id, input);
    const moved = previous.Directory !== updated.Directory || previous.FileName !== updated.FileName;

    const syncFailure = syncOwner(deps, projectId, workspaceId, moved ? previous : undefined);
    return report(deps, `Updated ${describe(updated)}.`, syncFailure, workspaceId);
}

function handleDelete(args: string[], deps: SafeDeps): number {
    const { values, positionals } = parseCommandArgs(args, WORKSPACE_OPTION);
    requirePositionals(positionals, 2, 'delete <project-id> <file> [--workspace <ID>]', 'custom-files');
    const projectId = positionals[0];
    const workspaceId = values.workspace;

    const file = resolveCustomFile(listFiles(deps, projectId, workspaceId), positionals[1]);
    const removed = workspaceId === undefined
        ? deps.projectManager.removeCustomFile(projectId, file.Id)
        : deps.projectManager.removeWorkspaceCustomFile(projectId, workspaceId, file.Id);

    const syncFailure = syncOwner(deps, projectId, workspaceId, removed);
    return report(deps, `Deleted ${customFileRelativePath(removed)} (id: ${removed.Id}).`, syncFailure, workspaceId);
}

/**
 * `copy` / `move`: transfers a file to another owner of the same level via
 * `ProjectManager.transferCustomFile` (the REST transfer routes' code path),
 * then syncs like they do. Without `--workspace` the owners are projects
 * (`--to` is a project ID); with it they are workspaces of `<project-id>`
 * (`--to` is a workspace ID).
 */
function handleTransfer(mode: 'copy' | 'move', args: string[], deps: SafeDeps): number {
    const { values, positionals } = parseCommandArgs(args, {
        to: { type: 'string' },
        workspace: { type: 'string' },
        directory: { type: 'string' },
        'file-name': { type: 'string' },
    });
    requirePositionals(
        positionals, 2,
        `${mode} <project-id> <file> --to <target> [--workspace <ID>] [--directory <dir>] [--file-name <name>]`,
        'custom-files',
    );
    if (values.to === undefined || values.to.trim() === '') {
        throw new UsageError(`${mode} requires --to <${values.workspace === undefined ? 'project-id' : 'workspace-id'}>.`);
    }
    const projectId = positionals[0];
    const to = values.to.trim();
    const workspaceId = values.workspace;

    const file = resolveCustomFile(listFiles(deps, projectId, workspaceId), positionals[1]);
    const overrides: { Directory?: string; FileName?: string } = {};
    if (values.directory !== undefined) overrides.Directory = values.directory;
    if (values['file-name'] !== undefined) overrides.FileName = values['file-name'];

    const source = workspaceId === undefined
        ? { kind: 'project', projectId } as const
        : { kind: 'workspace', projectId, workspaceId } as const;
    const target = workspaceId === undefined
        ? { kind: 'project', projectId: to } as const
        : { kind: 'workspace', projectId, workspaceId: to } as const;

    const { created, removed } = deps.projectManager.transferCustomFile(source, file.Id, target, mode, overrides);

    const syncFailure = syncTransfer(deps, projectId, workspaceId, to, removed);
    const where = workspaceId === undefined ? `project ${to}` : `workspace ${to}`;
    return report(deps, `${mode === 'move' ? 'Moved' : 'Copied'} ${customFileRelativePath(file)} to ${where} as ${describe(created)}.`, syncFailure, workspaceId);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** The project's custom files, or — with `--workspace` — that workspace's own files. */
function listFiles(deps: SafeDeps, projectId: string, workspaceId: string | undefined): CustomFile[] {
    return workspaceId === undefined
        ? deps.projectManager.listCustomFiles(projectId)
        : deps.projectManager.listWorkspaceCustomFiles(projectId, workspaceId);
}

/**
 * Syncs all workspaces after a mutation (mirrors the REST handlers).
 *
 * @param previous - Previous definition to purge first, when the file moved.
 * @returns A failure message, or `undefined` on success.
 */
function syncProject(deps: SafeDeps, projectId: string, previous: CustomFile | undefined): string | undefined {
    try {
        if (previous !== undefined) deps.artifacts.removeCustomFileCopies(projectId, previous);
        deps.artifacts.regenerateProject(projectId);
        return undefined;
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}

/**
 * Syncs after a mutation of the project's files (`workspaceId` undefined: all
 * workspaces) or of one workspace's own files (that workspace only). Mirrors
 * the REST handlers: the previous copy is purged first.
 *
 * @param previous - Definition whose copy to purge first (moved, renamed or deleted file).
 * @returns A failure message, or `undefined` on success.
 */
function syncOwner(
    deps: SafeDeps,
    projectId: string,
    workspaceId: string | undefined,
    previous: CustomFile | undefined,
): string | undefined {
    if (workspaceId === undefined) return syncProject(deps, projectId, previous);
    try {
        if (previous !== undefined) deps.artifacts.removeWorkspaceCustomFileCopy(projectId, workspaceId, previous);
        deps.artifacts.regenerateWorkspace(projectId, workspaceId);
        return undefined;
    } catch (err) {
        return err instanceof Error ? err.message : String(err);
    }
}

/**
 * Syncs after a copy/move: the target owner, and the source owner when it differs;
 * `removed` (a move) has its copies purged from the source first.
 */
function syncTransfer(
    deps: SafeDeps,
    projectId: string,
    workspaceId: string | undefined,
    to: string,
    removed: CustomFile | undefined,
): string | undefined {
    const source = syncOwner(deps, projectId, workspaceId, removed);
    if (workspaceId === undefined) {
        // The target is another project (or the same one, already synced above).
        if (to === projectId) return source;
        const target = syncProject(deps, to, undefined);
        return source ?? target;
    }
    if (to === workspaceId) return source;
    const target = syncOwner(deps, projectId, to, undefined);
    return source ?? target;
}

function describe(file: CustomFile): string {
    const exec = isExecutableFile(file.FileName, file.Content) ? ', executable' : '';
    return `${customFileRelativePath(file)} (id: ${file.Id}${exec})`;
}

function report(
    deps: SafeDeps,
    message: string,
    syncFailure: string | undefined,
    workspaceId: string | undefined,
): number {
    if (syncFailure === undefined) {
        deps.out(`${message} ${workspaceId === undefined ? 'All workspaces are in sync.' : 'The workspace is in sync.'}\n`);
        return EXIT_OK;
    }
    deps.out(`${message}\n`);
    deps.err(`Warning: the definition was saved, but syncing the workspaces failed: ${syncFailure}\n`);
    return EXIT_SYNC_FAILED;
}
