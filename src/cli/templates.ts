/**
 * `paralizer templates` — non-interactive management and use of file
 * templates (reusable file definitions kept in a project store).
 *
 * The mutation sequences mirror the REST routes: `TemplateManager` validates
 * and persists template changes; `use` makes exactly one
 * `TemplateManager.resolveForUse()` call, gates a flagged folder-store
 * template against `--yes`, creates the custom file from the resolved value
 * (`ProjectManager.createCustomFileFromTemplate`) and then regenerates the
 * target (best effort, like the other file commands).
 *
 * The command logic is dependency-injected ({@link TemplatesCliDeps}) so it
 * can be tested without a config file, a TTY, or the real process streams.
 */
import { createCoreServices } from './store-services.js';
import type { ProjectManager, CustomFileOwner } from '../models/project/project.manager.js';
import type { TemplateManager, TemplateListEntry } from '../models/template/template.manager.js';
import type { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import { joinRelativePath } from '../models/file-definition.js';
import { copyTemplateIntoOwner, type TemplateCopyNotices, type TemplateUseRequest } from '../orchestration/template-use.js';
import { RiskAcknowledgementRequiredError } from '../errors.js';
import { customFileRelativePath, type CustomFile } from '../models/project/custom-file.js';
import type { FileTemplate, FileTemplateInput, TemplateUseResolution } from '../models/template/file-template.js';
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
    printCommandError,
    resolveFileReference,
    readStdin,
} from './file-command-helpers.js';
import { terminalSafeWriters, type SafeCliWriters } from './terminal-safe-io.js';

/** Exit codes returned by {@link runTemplatesCommand}. */
export { EXIT_OK, EXIT_ERROR, EXIT_SYNC_FAILED };

/** Collaborators of the command; replaced by fakes in tests. */
export interface TemplatesCliDeps {
    templateManager: Pick<
        TemplateManager,
        'list' | 'listInStore' | 'get' | 'create' | 'update' | 'remove' | 'createFromCustomFile' | 'resolveForUse'
    >;
    projectManager: Pick<
        ProjectManager,
        'getStoreIdOf' | 'listCustomFiles' | 'listWorkspaceCustomFiles' | 'createCustomFileFromTemplate'
    >;
    artifacts: Pick<WorkspaceArtifactsOrchestrator, 'regenerateProject' | 'regenerateWorkspace'>;
    /** Reads all of standard input as UTF-8 text. */
    readStdin: () => Promise<string>;
    /** Writes to standard output (no newline is appended). */
    out: (text: string) => void;
    /** Writes to standard error (no newline is appended). */
    err: (text: string) => void;
    /** Whether standard output is a terminal; piped `show` content stays byte-exact, terminal output is escaped. */
    stdoutIsTerminal: boolean;
}

type SafeDeps = TemplatesCliDeps & SafeCliWriters;

const STORE_OPTION = { store: { type: 'string' } } as const;

/** Help text for the `templates` command group. */
export const TEMPLATES_HELP = `File templates — reusable file definitions saved in a project store and copied
as independent custom files into projects or workspaces.

Usage:
  paralizer templates <subcommand> [args] [options]

Subcommands:
  list   [--store <id>]                    List templates (all available stores, or one)
  show   <template> [--store <id>]         Print a template's content to stdout (--json: full definition)
  add    --store <id>                      Create a template in a store
  update <template> [--store <id>]         Change a template; only the given options are changed
  delete <template> [--store <id>]         Delete a template (existing copies are not affected)
  save   <project-id> <file> --store <id>  Save a custom file as a new template
  use    <template> <project-id>           Copy a template into a project's custom files
  help                                     Show this help

<template> is the template's ID (a unique prefix of at least 4 characters is enough) or its
label. Use 'list' to see both. --store narrows the lookup to one store.
<file> is a custom file's ID (prefix) or workspace-relative path.

Options for add / update:
  --file-name <name>        File name incl. extension (add: required)
  --label <text>            Short human-readable label (add: required)
  --directory <dir>         Default folder relative to the workspace root
  --description <text>      What the template is for
  --list-in-agents          Copies are listed in the generated workspace AGENTS.md
  --no-list-in-agents       Copies are not listed (update only)
  --content-file <path>     Read the content from a file ('-' reads standard input)
  --stdin                   Read the content from standard input
  --content <text>          Use the given text as content
  --line-ending <lf|crlf>   Line endings of the written copies (default: by file type)
  (add requires exactly one content source; update changes the content only when one is given)

Options for save / use:
  --workspace <ID>          save: take the file from this workspace's own files
                            use: copy into this workspace's own files instead of the project's
Options for use:
  --store <id>              Store of the template (narrows the lookup)
  --directory <dir>         Folder of the copy (default: the template's)
  --file-name <name>        File name of the copy (default: the template's)
  --yes                     Acknowledge the risk of an executable or auto-running template
                            from a folder store (required for such templates)
  --dry-run                 Print the final path and notices; write nothing

Options for list / show:
  --json                    Machine-readable output (includes LineEnding)

Notes:
  - A copy is independent: later changes to the template do not touch it.
  - Use notices: [EXECUTABLE] (a script), [AUTO-RUN CONFIG] (tool configuration that runs
    automatically), cross-store (template and project live in different stores).
  - A flagged template from a folder store is refused without --yes.
  - Content is UTF-8 text, max 256 KB.
  - Exit codes: 0 success, 1 error (nothing changed), 2 saved but workspace sync failed.
  - On a terminal, control characters in the content are shown as escapes; redirected output is byte-exact.

Examples:
  paralizer templates list
  paralizer templates add --store default --file-name .editorconfig --label "Editor config" --content-file ./.editorconfig
  paralizer templates show "Editor config" > /tmp/.editorconfig
  paralizer templates save my-project scripts/build.sh --store default
  paralizer templates use "Editor config" my-project --dry-run
  paralizer templates use "Editor config" my-project --workspace DEV --directory config --yes`;

/**
 * Runs one `templates` invocation.
 *
 * @param args - Arguments after `templates` (subcommand first).
 * @returns The process exit code; this function never throws for user errors.
 */
export async function runTemplatesCommand(args: string[], rawDeps: TemplatesCliDeps): Promise<number> {
    const deps: SafeDeps = { ...rawDeps, ...terminalSafeWriters(rawDeps, { stdoutIsTerminal: rawDeps.stdoutIsTerminal }) };
    const [subcommand, ...rest] = args;

    if (subcommand === undefined || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
        deps.out(`${TEMPLATES_HELP}\n`);
        return subcommand === undefined ? EXIT_ERROR : EXIT_OK;
    }

    try {
        switch (subcommand) {
            case 'list':
                return handleList(rest, deps);
            case 'show':
                return handleShow(rest, deps);
            case 'add':
                return await handleAdd(rest, deps);
            case 'update':
                return await handleUpdate(rest, deps);
            case 'delete':
                return handleDelete(rest, deps);
            case 'save':
                return handleSave(rest, deps);
            case 'use':
                return handleUse(rest, deps);
            default:
                deps.err(`Unknown templates subcommand "${subcommand}". Run 'paralizer help' for usage.\n`);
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
export function createDefaultTemplatesDeps(): TemplatesCliDeps {
    const { templateManager, projectManager, artifacts } = createCoreServices();
    return {
        templateManager,
        projectManager,
        artifacts,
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
    const { values, positionals } = parseCommandArgs(args, { json: { type: 'boolean' }, ...STORE_OPTION });
    requirePositionals(positionals, 0, 'list [--store <id>] [--json]', 'templates');

    let templates: TemplateListEntry[];
    let unavailable: { storeId: string; storeName: string; status: string }[] = [];
    if (values.store === undefined) {
        const merged = deps.templateManager.list();
        templates = merged.templates;
        unavailable = merged.unavailableStores;
    } else {
        templates = deps.templateManager.listInStore(values.store);
    }

    if (values.json === true) {
        deps.writeJson({
            templates: templates.map(({ Content: _content, ...rest }) => rest),
            unavailableStores: unavailable.map((s) => ({ id: s.storeId, name: s.storeName })),
        });
        return EXIT_OK;
    }
    for (const store of unavailable) {
        deps.err(`Warning: store "${store.storeName}" (${store.storeId}) is unavailable (${store.status}) and was skipped.\n`);
    }
    if (templates.length === 0) {
        deps.out('No templates.\n');
        return EXIT_OK;
    }
    for (const template of templates) {
        const flags = `${template.Executable ? ' [EXECUTABLE]' : ''}${template.AutoExecuting ? ' [AUTO-RUN CONFIG]' : ''}`;
        deps.out(`${template.Label}${flags}\n    id: ${template.Id}\n    store: ${template.StoreName} (${template.StoreId})\n`);
        deps.out(`    path: ${customFileRelativePath(template)}\n`);
        if (template.LineEnding !== undefined) deps.out(`    LineEnding: ${template.LineEnding}\n`);
        if (template.Description !== '') deps.out(`    description: ${template.Description}\n`);
    }
    return EXIT_OK;
}

function handleShow(args: string[], deps: SafeDeps): number {
    const { values, positionals } = parseCommandArgs(args, { json: { type: 'boolean' }, ...STORE_OPTION });
    requirePositionals(positionals, 1, 'show <template> [--store <id>] [--json]', 'templates');

    const template = deps.templateManager.get(toRef(resolveTemplate(deps, positionals[0], values.store)));
    if (values.json === true) deps.writeJson(template);
    else deps.writeContent(template.Content);
    return EXIT_OK;
}

async function handleAdd(args: string[], deps: SafeDeps): Promise<number> {
    const { values, positionals } = parseCommandArgs(args, { ...FILE_FIELD_OPTIONS, ...STORE_OPTION });
    requirePositionals(
        positionals, 0,
        'add --store <id> --file-name <name> --label <text> (--content-file <path> | --stdin | --content <text>)',
        'templates',
    );
    if (values.store === undefined || values.store.trim() === '') {
        throw new UsageError('add requires --store <id>.');
    }
    if (values['file-name'] === undefined || values.label === undefined) {
        throw new UsageError('add requires --file-name and --label.');
    }
    const content = await readContentSource(values, deps.readStdin);
    if (content === undefined) {
        throw new UsageError('add requires a content source: --content-file <path>, --stdin or --content <text>.');
    }
    const lineEnding = readLineEnding(values);
    const input: FileTemplateInput = {
        Directory: values.directory ?? '',
        FileName: values['file-name'],
        Label: values.label,
        Description: values.description ?? '',
        Content: content,
        ListInAgents: readFlagPair(values, 'list-in-agents') === true,
        ...(lineEnding !== undefined ? { LineEnding: lineEnding } : {}),
    };
    const created = deps.templateManager.create(values.store.trim(), input);
    deps.out(`Created template ${describe(created, values.store.trim())}.\n`);
    return EXIT_OK;
}

async function handleUpdate(args: string[], deps: SafeDeps): Promise<number> {
    const { values, positionals } = parseCommandArgs(args, { ...FILE_FIELD_OPTIONS, ...STORE_OPTION });
    requirePositionals(positionals, 1, 'update <template> [--store <id>] [options]', 'templates');

    const entry = resolveTemplate(deps, positionals[0], values.store);
    const current = deps.templateManager.get(toRef(entry));
    const content = await readContentSource(values, deps.readStdin);
    const lineEnding = readLineEnding(values) ?? current.LineEnding;
    const input: FileTemplateInput = {
        Directory: values.directory ?? current.Directory,
        FileName: values['file-name'] ?? current.FileName,
        Label: values.label ?? current.Label,
        Description: values.description ?? current.Description,
        Content: content ?? current.Content,
        ListInAgents: readFlagPair(values, 'list-in-agents') ?? current.ListInAgents,
        ...(lineEnding !== undefined ? { LineEnding: lineEnding } : {}),
    };
    const updated = deps.templateManager.update(toRef(entry), input);
    deps.out(`Updated template ${describe(updated, entry.StoreId)}.\n`);
    return EXIT_OK;
}

function handleDelete(args: string[], deps: SafeDeps): number {
    const { values, positionals } = parseCommandArgs(args, STORE_OPTION);
    requirePositionals(positionals, 1, 'delete <template> [--store <id>]', 'templates');

    const entry = resolveTemplate(deps, positionals[0], values.store);
    const removed = deps.templateManager.remove(toRef(entry));
    deps.out(`Deleted template ${describe(removed, entry.StoreId)}.\n`);
    return EXIT_OK;
}

/** `save`: stores a custom file (project or workspace level) as a new template. */
function handleSave(args: string[], deps: SafeDeps): number {
    const { values, positionals } = parseCommandArgs(args, { ...STORE_OPTION, workspace: { type: 'string' } });
    requirePositionals(positionals, 2, 'save <project-id> <file> --store <id> [--workspace <ID>]', 'templates');
    if (values.store === undefined || values.store.trim() === '') {
        throw new UsageError('save requires --store <id>.');
    }
    const [projectId, fileRef] = positionals;
    const files = values.workspace === undefined
        ? deps.projectManager.listCustomFiles(projectId)
        : deps.projectManager.listWorkspaceCustomFiles(projectId, values.workspace);
    const file = resolveFileReference<CustomFile>(files, fileRef, {
        relativePath: customFileRelativePath,
        noun: 'custom file',
        listHint: 'paralizer custom-files list <project-id> [--workspace <ID>]',
    });
    const created = deps.templateManager.createFromCustomFile(values.store.trim(), file);
    deps.out(`Saved ${customFileRelativePath(file)} as template ${describe(created, values.store.trim())}.\n`);
    return EXIT_OK;
}

/**
 * `use`: one `resolveForUse`, the risk gate, the copy, a best-effort sync.
 * `--dry-run` stops after printing the resolution.
 */
function handleUse(args: string[], deps: SafeDeps): number {
    const { values, positionals } = parseCommandArgs(args, {
        ...STORE_OPTION,
        workspace: { type: 'string' },
        directory: { type: 'string' },
        'file-name': { type: 'string' },
        yes: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
    });
    requirePositionals(
        positionals, 2,
        'use <template> <project-id> [--store <id>] [--workspace <ID>] [--directory <dir>] [--file-name <name>] [--yes] [--dry-run]',
        'templates',
    );
    const [templateRef, projectId] = positionals;
    const workspaceId = values.workspace;

    const owner: CustomFileOwner = workspaceId === undefined
        ? { kind: 'project', projectId }
        : { kind: 'workspace', projectId, workspaceId };
    // Refuse an unknown workspace before the template is read.
    if (owner.kind === 'workspace') {
        deps.projectManager.listWorkspaceCustomFiles(projectId, owner.workspaceId);
    }

    const entry = resolveTemplate(deps, templateRef, values.store);
    const overrides: { directory?: string; fileName?: string } = {};
    if (values.directory !== undefined) overrides.directory = values.directory;
    if (values['file-name'] !== undefined) overrides.fileName = values['file-name'];
    const where = workspaceId === undefined ? `project ${projectId}` : `workspace ${workspaceId} of project ${projectId}`;

    if (values['dry-run'] === true) {
        const targetStoreId = deps.projectManager.getStoreIdOf(projectId);
        const resolution = deps.templateManager.resolveForUse(toRef(entry), targetStoreId, overrides);
        const finalPath = joinRelativePath(resolution.directory, resolution.fileName);
        deps.out(`Would create ${finalPath} in ${where} from template "${resolution.template.Label}".\n`);
        for (const line of noticeLines(resolution)) deps.out(`  ${line}\n`);
        return EXIT_OK;
    }

    const request: TemplateUseRequest = {
        templateStoreId: entry.StoreId,
        templateId: entry.Id,
        overrides,
        acknowledgeRisk: values.yes === true,
    };
    let result;
    try {
        result = copyTemplateIntoOwner(deps.templateManager, deps.projectManager, owner, request);
    } catch (err) {
        if (err instanceof RiskAcknowledgementRequiredError) {
            const flagged = deps.templateManager.resolveForUse(
                toRef(entry), deps.projectManager.getStoreIdOf(projectId), overrides,
            );
            throw new Error(
                `Template "${flagged.template.Label}" would create ${joinRelativePath(flagged.directory, flagged.fileName)}, which is flagged:\n`
                + noticeLines(flagged).map((l) => `  ${l}\n`).join('')
                + 'Review the template (paralizer templates show) and repeat with --yes to acknowledge. Nothing was changed.',
            );
        }
        throw err;
    }
    const { created } = result;
    const notices = noticeLines(result.notices);

    let syncFailure: string | undefined;
    try {
        if (workspaceId === undefined) deps.artifacts.regenerateProject(projectId);
        else deps.artifacts.regenerateWorkspace(projectId, workspaceId);
    } catch (err) {
        syncFailure = err instanceof Error ? err.message : String(err);
    }
    const message = `Created ${customFileRelativePath(created)} (id: ${created.Id}) in ${where} from template "${entry.Label}".`;
    for (const line of notices) deps.out(`  ${line}\n`);
    if (syncFailure === undefined) {
        deps.out(`${message} ${workspaceId === undefined ? 'All workspaces are in sync.' : 'The workspace is in sync.'}\n`);
        return EXIT_OK;
    }
    deps.out(`${message}\n`);
    deps.err(`Warning: the file was saved, but syncing the workspaces failed: ${syncFailure}\n`);
    return EXIT_SYNC_FAILED;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Resolves a template reference (ID, unique ID prefix or label) across the
 * available stores, or within `storeId` when given.
 *
 * @throws {Error} When nothing or more than one template matches.
 */
function resolveTemplate(deps: SafeDeps, ref: string, storeId: string | undefined): TemplateListEntry {
    const entries = storeId === undefined
        ? deps.templateManager.list().templates
        : deps.templateManager.listInStore(storeId);
    const label = ref.trim().toLowerCase();
    const sameLabel = entries.filter((t) => t.Label.toLowerCase() === label && t.Id.toLowerCase() !== label);
    if (sameLabel.length > 1) {
        throw new Error(`"${ref}" matches several templates by label — use the ID or narrow with --store.`);
    }
    return resolveFileReference<TemplateListEntry>(entries, ref, {
        relativePath: (t) => t.Label,
        noun: 'template',
        listHint: 'paralizer templates list',
    });
}

function toRef(entry: { Id: string; StoreId: string }): { storeId: string; templateId: string } {
    return { storeId: entry.StoreId, templateId: entry.Id };
}

/** The notice lines shared by `--dry-run` and the gate message. */
function noticeLines(
    resolution: TemplateCopyNotices & { riskAcknowledgementRequired?: boolean },
): string[] {
    const lines: string[] = [];
    if (resolution.executable) lines.push('[EXECUTABLE] The copy is a script and will be made executable.');
    if (resolution.autoExecuting) lines.push('[AUTO-RUN CONFIG] The copy is tool configuration that runs automatically.');
    if (resolution.crossStore) lines.push('Cross-store: the template comes from a different store than the project.');
    if (resolution.riskAcknowledgementRequired) lines.push('Acknowledgement required: repeat with --yes to proceed.');
    return lines;
}

function describe(template: FileTemplate, storeId: string): string {
    return `"${template.Label}" (id: ${template.Id}, store: ${storeId})`;
}
