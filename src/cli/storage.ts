/**
 * `paralizer storage` — non-interactive management of project stores: the
 * built-in default store and registered folder stores that hold shareable
 * project definitions.
 *
 * Every subcommand goes through the store orchestrators; this module only
 * parses arguments, enforces the confirmation flags (`--trust`, `--yes`,
 * `--apply`) and formats output. `list` and `show` never write.
 *
 * The command logic is dependency-injected ({@link StorageCliDeps}) so it can
 * be tested without a config file, a TTY, or the real process streams.
 *
 * Exit codes: 0 success, 1 usage error / refused or rejected action,
 * 2 the action ran but the follow-up regeneration failed.
 */
import type { StoreRegistry } from '../models/store/store-registry.js';
import type { StoreSummary } from '../models/store/store.types.js';
import { STORE_TRUST_WARNING } from '../models/store/store-trust.js';
import { StoreTrustRequiredError, type StoreOrchestrator, type StorePreview } from '../orchestration/store-orchestrator.js';
import type {
    StoreMaterializeOrchestrator,
    MaterializeResolution,
    MaterializePreview,
    MaterializeApplyResult,
} from '../orchestration/store-materialize-orchestrator.js';
import {
    EXIT_OK,
    EXIT_ERROR,
    EXIT_SYNC_FAILED,
    UsageError,
    parseCommandArgs,
    requirePositionals,
} from './file-command-helpers.js';
import { createStoreServices } from './store-services.js';
import { toJsonTerminalSafe, toTerminalSafe } from '../utils/terminal-text.js';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Exit codes returned by {@link runStorageCommand}. */
export { EXIT_OK, EXIT_ERROR, EXIT_SYNC_FAILED };

/** Collaborators of the command; replaced by fakes in tests. */
export interface StorageCliDeps {
    registry: Pick<StoreRegistry, 'listStores'>;
    stores: Pick<
        StoreOrchestrator,
        | 'previewStore' | 'createStore' | 'connectStore' | 'editStore' | 'previewDisconnect'
        | 'disconnectStore' | 'refreshStore' | 'acknowledgeStore' | 'listAliases' | 'setAlias'
        | 'removeAlias' | 'moveProject'
    >;
    materialize: Pick<StoreMaterializeOrchestrator, 'previewMaterialize' | 'applyMaterialize'>;
    /** Writes to standard output (no newline is appended). */
    out: (text: string) => void;
    /** Writes to standard error (no newline is appended). */
    err: (text: string) => void;
}

/**
 * Collaborators as the handlers see them: `out` and `err` are the
 * terminal-safe wrappers, and `writeJson` is the lossless JSON channel.
 * Handlers never receive the raw injected writers.
 */
interface StorageIo extends StorageCliDeps {
    /** Writes `value` as pretty-printed JSON plus a newline; DEL and C1 characters are escaped. */
    writeJson: (value: unknown) => void;
}

/** Help text for the `storage` command group. */
export const STORAGE_HELP = `Project stores — the built-in default store plus registered folder stores that hold
shareable project definitions (synced through the folder's own version control).

Usage:
  paralizer storage <subcommand> [arguments] [options]

Subcommands:
  list                               List the stores (Id, Name, Description, status)
  show <store-id>                    Show one store, its problems and its aliases
  create <path> --id <id> --name <name> [--description <text>]
                                     Create a new store in an empty folder and register it
  connect <path> [--trust]           Register an existing store folder
  edit <store-id> [--trust]          Change --name, --description ("" clears it) and/or --path
                                     (--path to a different folder needs --trust)
  disconnect <store-id> [--yes]      Remove the registration only
  refresh <store-id>                 Re-read the store and refresh its project snapshot
  review <store-id> [--trust]        Mark changed store content as reviewed
  move <project-id> <store-id>       Move a project to another store
  alias list <store-id>              List the repository aliases of a store
  alias set <store-id> <store-repo-id> <local-repo-id>
                                     Alias a store repository to a local one
  alias remove <store-id> <store-repo-id>
                                     Remove an alias
  materialize <store-id>             Preview how the store's repositories resolve locally
  help                               Show this help

Options:
  --trust            Confirm that you trust the store (connect, review, edit --path)
  --yes              Confirm the disconnect
  --apply            Apply the materialize plan (materialize); without it only a preview is shown
  --alias <a>=<b>    Resolve store repository <a> as local repository <b> (materialize --apply, repeatable)
  --accept-suggested Take the first suggested resolution of every blocked row (materialize --apply)
  --json             Machine-readable output (list, materialize)

Connecting a store is a trust decision: ${STORE_TRUST_WARNING}
Without --trust, 'connect' and 'review' print the warning and a preview and exit 1;
so does 'edit --path' when it re-points the store to a different folder.
Without --yes, 'disconnect' prints the projects that would disappear and exits 1.

Exit codes: 0 success, 1 usage error or refused/rejected action, 2 follow-up regeneration failed.

Examples:
  paralizer storage list
  paralizer storage connect ../team-store            (preview, exit 1)
  paralizer storage connect ../team-store --trust
  paralizer storage materialize team --apply --alias app=my-app --accept-suggested
  paralizer storage disconnect team --yes
  paralizer regenerate --store team`;

/**
 * Runs one `storage` invocation.
 *
 * @param args - Arguments after `storage`.
 * @returns The process exit code; this function never throws for user errors.
 */
export async function runStorageCommand(args: string[], rawDeps: StorageCliDeps): Promise<number> {
    // Every line leaves through these wrapped writers, so store-sourced text
    // can never reach the terminal with a raw control character.
    const deps: StorageIo = {
        ...rawDeps,
        out: (text) => { rawDeps.out(toTerminalSafe(text)); },
        err: (text) => { rawDeps.err(toTerminalSafe(text)); },
        writeJson: (value) => { rawDeps.out(`${toJsonTerminalSafe(JSON.stringify(value, null, 2))}\n`); },
    };
    try {
        const [subcommand, ...rest] = args;
        switch (subcommand) {
            case undefined:
            case 'help':
            case '--help':
            case '-h':
                deps.out(`${STORAGE_HELP}\n`);
                return subcommand === undefined ? EXIT_ERROR : EXIT_OK;
            case 'list': return handleList(rest, deps);
            case 'show': return handleShow(rest, deps);
            case 'create': return handleCreate(rest, deps);
            case 'connect': return handleConnect(rest, deps);
            case 'edit': return handleEdit(rest, deps);
            case 'disconnect': return handleDisconnect(rest, deps);
            case 'refresh': return handleRefresh(rest, deps);
            case 'review': return handleReview(rest, deps);
            case 'move': return handleMove(rest, deps);
            case 'alias': return handleAlias(rest, deps);
            case 'materialize': return handleMaterialize(rest, deps);
            default:
                deps.err(`Unknown storage subcommand "${subcommand}". Run 'paralizer help' for usage.\n`);
                return EXIT_ERROR;
        }
    } catch (err) {
        deps.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        return EXIT_ERROR;
    }
}

/**
 * Builds the real dependencies: loads `config.json` and wires the store
 * registry (with `getConfigPath()`, so `PARALIZER_CONFIG_PATH` applies), both
 * store orchestrators and the process streams.
 *
 * @throws {Error} If the config cannot be loaded.
 */
export function createDefaultStorageDeps(): StorageCliDeps {
    const { registry, storeOrchestrator, materializeOrchestrator } = createStoreServices();
    return {
        registry,
        stores: storeOrchestrator,
        materialize: materializeOrchestrator,
        out: (text) => { process.stdout.write(text); },
        err: (text) => { process.stderr.write(text); },
    };
}

// ---------------------------------------------------------------------------
// Subcommand handlers
// ---------------------------------------------------------------------------

const OPTIONS = {
    json: { type: 'boolean' },
    trust: { type: 'boolean' },
    yes: { type: 'boolean' },
    apply: { type: 'boolean' },
    'accept-suggested': { type: 'boolean' },
    alias: { type: 'string', multiple: true },
    id: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string' },
    path: { type: 'string' },
} as const;

function handleList(args: string[], deps: StorageIo): number {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 0, 'list [--json]', 'storage');
    const stores = deps.registry.listStores();
    if (values.json === true) {
        deps.writeJson(stores);
        return EXIT_OK;
    }
    for (const store of stores) {
        deps.out(formatStore(store));
    }
    return EXIT_OK;
}

function handleShow(args: string[], deps: StorageIo): number {
    const { positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 1, 'show <store-id>', 'storage');
    const store = requireStore(deps, positionals[0]);
    deps.out(formatStore(store));
    deps.out(`    Path:     ${store.rootPath}\n`);
    deps.out(`    Conflicts: ${store.conflicts}, dangling aliases: ${store.danglingAliases}, changed since review: ${store.contentChangedSinceReview ? 'yes' : 'no'}\n`);
    for (const problem of store.problems) {
        deps.out(`    Problem:  ${problem.projectId !== undefined ? `[${problem.projectId}] ` : ''}${problem.message}\n`);
    }
    if (store.kind === 'folder') {
        const aliases = deps.stores.listAliases(store.storeId);
        if (aliases.length === 0) {
            deps.out('    Aliases:  none\n');
        } else {
            for (const alias of aliases) {
                deps.out(`    Alias:    ${alias.storeRepositoryId} -> ${alias.localRepositoryId}${alias.dangling ? ' (dangling)' : ''}\n`);
            }
        }
    }
    return EXIT_OK;
}

function handleCreate(args: string[], deps: StorageIo): number {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 1, 'create <path> --id <id> --name <name> [--description <text>]', 'storage');
    if (values.id === undefined || values.name === undefined) {
        throw new UsageError('create requires --id <id> and --name <name>.');
    }
    const summary = deps.stores.createStore({
        path: positionals[0],
        id: values.id,
        name: values.name,
        ...(values.description !== undefined ? { description: values.description } : {}),
    });
    deps.out(`Created and registered store "${summary.storeId}" at ${summary.rootPath}.\n`);
    return EXIT_OK;
}

function handleConnect(args: string[], deps: StorageIo): number {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 1, 'connect <path> [--trust]', 'storage');
    const storePath = positionals[0];

    if (values.trust !== true) {
        deps.err(`Connecting a store requires --trust. ${STORE_TRUST_WARNING}\n`);
        deps.out(formatPreview(deps.stores.previewStore(storePath)));
        deps.err('Nothing was registered. Review the preview, then re-run with --trust.\n');
        return EXIT_ERROR;
    }
    const summary = deps.stores.connectStore(storePath, true);
    deps.out(`Connected store "${summary.storeId}" at ${summary.rootPath}.\n`);
    return EXIT_OK;
}

function handleEdit(args: string[], deps: StorageIo): number {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 1, 'edit <store-id> [--name <name>] [--description <text>] [--path <path>]', 'storage');
    if (values.name === undefined && values.description === undefined && values.path === undefined) {
        throw new UsageError('edit requires at least one of --name, --description or --path.');
    }
    // No pre-check: only the orchestrator knows whether the path is a real re-point.
    try {
        const summary = deps.stores.editStore(positionals[0], {
            ...(values.name !== undefined ? { name: values.name } : {}),
            ...(values.description !== undefined ? { description: values.description } : {}),
            ...(values.path !== undefined ? { path: values.path } : {}),
            trustAcknowledged: values.trust === true,
        });
        deps.out(`Updated store "${summary.storeId}".\n`);
        return EXIT_OK;
    } catch (error) {
        if (!(error instanceof StoreTrustRequiredError)) throw error;
        deps.err(`${error.message}\n`);
        deps.out(formatPreview(error.preview));
        deps.err('Nothing was changed. Review the preview, then re-run with --trust.\n');
        return EXIT_ERROR;
    }
}

function handleDisconnect(args: string[], deps: StorageIo): number {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 1, 'disconnect <store-id> [--yes]', 'storage');
    const storeId = positionals[0];

    if (values.yes !== true) {
        const preview = deps.stores.previewDisconnect(storeId);
        deps.out(`Disconnecting store "${storeId}" would remove these projects from this machine's lists:\n`);
        deps.out(preview.vanishedProjectIds.length === 0
            ? '  (none)\n'
            : `${preview.vanishedProjectIds.map((id) => `  ${id}\n`).join('')}`);
        deps.out(`${preview.notice}\n`);
        deps.err('Nothing was changed. Re-run with --yes to disconnect.\n');
        return EXIT_ERROR;
    }
    const result = deps.stores.disconnectStore(storeId);
    deps.out(`Disconnected store "${storeId}" (registration removed only). ${result.notice}\n`);
    return EXIT_OK;
}

function handleRefresh(args: string[], deps: StorageIo): number {
    const { positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 1, 'refresh <store-id>', 'storage');
    const summary = deps.stores.refreshStore(positionals[0]);
    deps.out(`Refreshed store "${summary.storeId}" (status: ${summary.status}).\n`);
    return EXIT_OK;
}

function handleReview(args: string[], deps: StorageIo): number {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 1, 'review <store-id> [--trust]', 'storage');
    const store = requireStore(deps, positionals[0]);

    if (!store.contentChangedSinceReview) {
        deps.out(`Store "${store.storeId}" has no unreviewed changes.\n`);
        return EXIT_OK;
    }
    if (values.trust !== true) {
        deps.err(`The content of store "${store.storeId}" changed since you last reviewed it. ${STORE_TRUST_WARNING}\n`);
        deps.out(formatPreview(deps.stores.previewStore(store.rootPath)));
        deps.err('Nothing was marked as reviewed. Review the preview, then re-run with --trust.\n');
        return EXIT_ERROR;
    }
    deps.stores.acknowledgeStore(store.storeId);
    deps.out(`Marked the content of store "${store.storeId}" as reviewed.\n`);
    return EXIT_OK;
}

function handleMove(args: string[], deps: StorageIo): number {
    const { positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 2, 'move <project-id> <store-id>', 'storage');
    const [projectId, storeId] = positionals;
    deps.stores.moveProject(projectId, storeId);
    deps.out(`Moved project "${projectId}" to store "${storeId}".\n`);
    return EXIT_OK;
}

function handleAlias(args: string[], deps: StorageIo): number {
    const [action, ...rest] = args;
    const { positionals } = parseCommandArgs(rest, OPTIONS);
    switch (action) {
        case 'list': {
            requirePositionals(positionals, 1, 'alias list <store-id>', 'storage');
            const aliases = deps.stores.listAliases(positionals[0]);
            if (aliases.length === 0) {
                deps.out('No aliases.\n');
            }
            for (const alias of aliases) {
                deps.out(`${alias.storeRepositoryId} -> ${alias.localRepositoryId}${alias.dangling ? ' (dangling: target not registered)' : ''}\n`);
            }
            return EXIT_OK;
        }
        case 'set': {
            requirePositionals(positionals, 3, 'alias set <store-id> <store-repo-id> <local-repo-id>', 'storage');
            deps.stores.setAlias(positionals[0], positionals[1], positionals[2]);
            deps.out(`Aliased "${positionals[1]}" to "${positionals[2]}" in store "${positionals[0]}".\n`);
            return EXIT_OK;
        }
        case 'remove': {
            requirePositionals(positionals, 2, 'alias remove <store-id> <store-repo-id>', 'storage');
            deps.stores.removeAlias(positionals[0], positionals[1]);
            deps.out(`Removed the alias of "${positionals[1]}" in store "${positionals[0]}".\n`);
            return EXIT_OK;
        }
        default:
            throw new UsageError('Usage: paralizer storage alias list|set|remove <store-id> ...');
    }
}

function handleMaterialize(args: string[], deps: StorageIo): number {
    const { values, positionals } = parseCommandArgs(args, OPTIONS);
    requirePositionals(positionals, 1, 'materialize <store-id> [--apply] [--alias <a>=<b>] [--accept-suggested] [--json]', 'storage');
    const storeId = positionals[0];
    const aliasFlags = values.alias ?? [];

    if (values.apply !== true) {
        if (aliasFlags.length > 0 || values['accept-suggested'] === true) {
            throw new UsageError('--alias and --accept-suggested require --apply.');
        }
        const preview = deps.materialize.previewMaterialize(storeId);
        if (values.json === true) deps.writeJson(preview);
        else deps.out(formatMaterializePreview(preview));
        return EXIT_OK;
    }

    const resolutions = buildResolutions(
        aliasFlags,
        values['accept-suggested'] === true ? deps.materialize.previewMaterialize(storeId) : undefined,
    );
    const result = deps.materialize.applyMaterialize(storeId, resolutions);
    if (values.json === true) deps.writeJson(result);
    else deps.out(formatApplyResult(result));

    if (result.rows.some((row) => row.outcome === 'blocked')) return EXIT_ERROR;
    const regenerateFailed = result.regenerateError !== undefined
        || (result.regenerate?.projects.some((project) => project.failed.length > 0) ?? false);
    return regenerateFailed ? EXIT_SYNC_FAILED : EXIT_OK;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * @returns The summary of the store.
 * @throws {Error} The store does not exist.
 */
function requireStore(deps: StorageIo, storeId: string): StoreSummary {
    const store = deps.registry.listStores().find((candidate) => candidate.storeId === storeId);
    if (store === undefined) {
        throw new Error(`Store "${storeId}" does not exist. Run 'paralizer storage list' to see the stores.`);
    }
    return store;
}

/**
 * Builds the resolutions of an apply: explicit `--alias a=b` flags first, then
 * (with `--accept-suggested`) the first suggestion of every other row that has one.
 *
 * @throws {UsageError} An `--alias` value is not `<store-repo-id>=<local-id>` or names a row twice.
 */
function buildResolutions(aliasFlags: readonly string[], preview: MaterializePreview | undefined): MaterializeResolution[] {
    const resolutions = new Map<string, MaterializeResolution>();
    for (const flag of aliasFlags) {
        const separator = flag.indexOf('=');
        const storeRepositoryId = separator > 0 ? flag.slice(0, separator).trim() : '';
        const localId = separator > 0 ? flag.slice(separator + 1).trim() : '';
        if (storeRepositoryId === '' || localId === '') {
            throw new UsageError(`Invalid --alias "${flag}": expected <store-repo-id>=<local-repo-id>.`);
        }
        if (resolutions.has(storeRepositoryId)) {
            throw new UsageError(`More than one --alias was given for "${storeRepositoryId}".`);
        }
        resolutions.set(storeRepositoryId, { storeRepositoryId, action: 'alias', localId });
    }
    for (const project of preview?.projects ?? []) {
        for (const row of project.rows) {
            const suggestion = row.suggestions[0];
            if (suggestion !== undefined && !resolutions.has(row.storeRepositoryId)) {
                resolutions.set(row.storeRepositoryId, {
                    storeRepositoryId: row.storeRepositoryId,
                    action: suggestion.action,
                    localId: suggestion.localId,
                });
            }
        }
    }
    return [...resolutions.values()];
}

/** One store as an Id / Name / Description block. */
function formatStore(store: StoreSummary): string {
    const description = store.description !== undefined && store.description !== '' ? store.description : '(none)';
    return `${store.storeId} [${store.kind}, ${store.status}]\n    Name:        ${store.name}\n    Description: ${description}\n`;
}

function formatPreview(preview: StorePreview): string {
    const lines = [
        `Store "${preview.marker.id}" (${preview.marker.name}) at ${preview.path}`,
        `  Status: ${preview.status}${preview.idRegistered ? ' (already registered)' : ''}`,
    ];
    for (const problem of preview.problems) lines.push(`  Problem: ${problem.message}`);
    for (const conflict of preview.conflicts) {
        lines.push(`  Conflict: project "${conflict.projectId}" already exists in store "${conflict.ownerStoreId}"`);
    }
    lines.push(preview.projects.length === 0 ? '  Projects: none' : '  Projects:');
    for (const project of preview.projects) {
        lines.push(`    ${project.id} (${project.name}): ${project.directives.project} project directives, ${project.directives.workspaces} workspace directives`);
        for (const file of project.customFiles) {
            lines.push(`      file ${file.path}${file.executable ? ' [EXECUTABLE]' : ''}${file.autoExecuting ? ' [AUTO-RUN CONFIG]' : ''}`);
        }
        for (const repository of project.repositories) {
            lines.push(`      repository ${repository.id} <- ${repository.url}`);
        }
    }
    return `${lines.join('\n')}\n`;
}

function formatMaterializePreview(preview: MaterializePreview): string {
    const lines = [`Materialize preview for store "${preview.storeId}" (nothing was written):`];
    for (const project of preview.projects) {
        lines.push(`  ${project.projectId}`);
        for (const row of project.rows) {
            const target = row.localId !== undefined ? ` -> ${row.localId}` : '';
            lines.push(`    ${row.storeRepositoryId}: ${row.status}${target}`);
            for (const suggestion of row.suggestions) {
                lines.push(`      suggestion: ${suggestion.action} ${suggestion.localId}`);
            }
        }
    }
    for (const warning of preview.warnings) lines.push(`  Warning: ${warning.message}`);
    lines.push(preview.help, 'Re-run with --apply (and --alias / --accept-suggested) to apply.');
    return `${lines.join('\n')}\n`;
}

function formatApplyResult(result: MaterializeApplyResult): string {
    const lines = [`Materialized store "${result.storeId}":`];
    for (const row of result.rows) {
        const target = row.localId !== undefined ? ` -> ${row.localId}` : '';
        lines.push(`  ${row.storeRepositoryId}: ${row.outcome}${target}${row.reason !== undefined ? ` (${row.reason})` : ''}`);
    }
    if (result.regenerateError !== undefined) {
        lines.push(`  Regeneration could not start: ${result.regenerateError}`);
    }
    for (const project of result.regenerate?.projects ?? []) {
        for (const failure of project.failed) {
            lines.push(`  Regeneration failed for ${project.projectId}/${failure.workspaceId}: ${failure.error}`);
        }
    }
    for (const workspace of result.notSetUp) {
        lines.push(`  Not set up: ${workspace.projectId}/${workspace.workspaceId} (missing: ${workspace.missingRepositoryIds.join(', ')})`);
    }
    return `${lines.join('\n')}\n`;
}
