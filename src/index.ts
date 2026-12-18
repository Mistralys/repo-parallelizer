#!/usr/bin/env node

/**
 * CLI entry point for repo-parallelizer.
 *
 * Dispatches to the appropriate action based on the first CLI argument:
 *
 *   paralizer           → Interactive CLI menu (default)
 *   paralizer menu      → Interactive CLI menu
 *   paralizer serve     → Start the HTTP server directly (requires config.json)
 *   paralizer setup     → Run the setup wizard (no config.json required)
 *   paralizer custom-files <subcommand> → Manage a project's custom files (non-interactive)
 *   paralizer directives <subcommand> → Manage agent directives (non-interactive)
 *   paralizer repo-files <subcommand> → Manage a repository's files (non-interactive)
 *   paralizer repo-roles <subcommand> → Manage per-project repository roles (non-interactive)
 *   paralizer remotes <subcommand> → Inspect, re-point and switch repository remotes (non-interactive)
 *   paralizer storage <subcommand> → Manage project stores (non-interactive)
 *   paralizer templates <subcommand> → Manage and use file templates (non-interactive)
 *   paralizer variables <subcommand> → Show the variables usable in custom file content (non-interactive)
 *   paralizer regenerate [<project-id>] → Re-render generated workspace files (non-interactive)
 *   paralizer help      → Print the full command documentation and exit with code 0
 *   paralizer <other>   → Print usage help and exit with code 1
 *
 * Options:
 *   --verbose   (with 'serve') Print detailed configuration before starting.
 */
import * as path from 'node:path';
import { loadConfig } from './config/config.js';
import { startServer } from './server/index.js';
import { showMenu } from './cli/menu.js';
import { runSetup } from './cli/setup.js';
import {
    CUSTOM_FILES_HELP,
    createDefaultCustomFilesDeps,
    runCustomFilesCommand,
    EXIT_ERROR,
} from './cli/custom-files.js';
import {
    DIRECTIVES_HELP,
    createDefaultDirectivesDeps,
    runDirectivesCommand,
} from './cli/directives.js';
import {
    REPO_FILES_HELP,
    createDefaultRepoFilesDeps,
    runRepoFilesCommand,
} from './cli/repo-files.js';
import {
    REPO_ROLES_HELP,
    createDefaultRepoRolesDeps,
    runRepoRolesCommand,
} from './cli/repo-roles.js';
import {
    REMOTES_HELP,
    createDefaultRemotesDeps,
    runRemotesCommand,
} from './cli/remotes.js';
import {
    STORAGE_HELP,
    createDefaultStorageDeps,
    runStorageCommand,
} from './cli/storage.js';
import {
    TEMPLATES_HELP,
    createDefaultTemplatesDeps,
    runTemplatesCommand,
} from './cli/templates.js';
import {
    VARIABLES_HELP,
    createDefaultVariablesDeps,
    runVariablesCommand,
} from './cli/variables.js';
import {
    REGENERATE_HELP,
    createDefaultRegenerateDeps,
    runRegenerateCommand,
} from './cli/regenerate.js';
import { getToolRoot } from './utils/paths.js';

// ---------------------------------------------------------------------------
// Command dispatch
// ---------------------------------------------------------------------------

const command = process.argv[2] ?? 'menu';

(async () => {
    switch (command) {
        case 'menu':
            await showMenu();
            break;

        case 'serve':
            await startServerCommand();
            break;

        case 'setup':
            await runSetup();
            break;

        case 'custom-files':
            await runCommandGroup({
                help: CUSTOM_FILES_HELP,
                createDeps: createDefaultCustomFilesDeps,
                run: runCustomFilesCommand,
                emptyArgsShowsHelp: true,
            });
            break;

        case 'directives':
            await runCommandGroup({
                help: DIRECTIVES_HELP,
                createDeps: createDefaultDirectivesDeps,
                run: runDirectivesCommand,
                emptyArgsShowsHelp: true,
            });
            break;

        case 'repo-files':
            await runCommandGroup({
                help: REPO_FILES_HELP,
                createDeps: createDefaultRepoFilesDeps,
                run: runRepoFilesCommand,
                emptyArgsShowsHelp: true,
            });
            break;

        case 'repo-roles':
            await runCommandGroup({
                help: REPO_ROLES_HELP,
                createDeps: createDefaultRepoRolesDeps,
                run: runRepoRolesCommand,
                emptyArgsShowsHelp: true,
            });
            break;

        case 'remotes':
            await runCommandGroup({
                help: REMOTES_HELP,
                createDeps: createDefaultRemotesDeps,
                run: runRemotesCommand,
                emptyArgsShowsHelp: true,
            });
            break;

        case 'storage':
            await runCommandGroup({
                help: STORAGE_HELP,
                createDeps: createDefaultStorageDeps,
                run: runStorageCommand,
                emptyArgsShowsHelp: true,
            });
            break;

        case 'templates':
            await runCommandGroup({
                help: TEMPLATES_HELP,
                createDeps: createDefaultTemplatesDeps,
                run: runTemplatesCommand,
                emptyArgsShowsHelp: true,
            });
            break;

        case 'variables':
            await runCommandGroup({
                help: VARIABLES_HELP,
                createDeps: createDefaultVariablesDeps,
                run: runVariablesCommand,
                emptyArgsShowsHelp: true,
            });
            break;

        case 'regenerate':
            await runCommandGroup({
                help: REGENERATE_HELP,
                createDeps: createDefaultRegenerateDeps,
                run: runRegenerateCommand,
                emptyArgsShowsHelp: false,
            });
            break;

        case 'help':
        case '--help':
        case '-h':
            printFullHelp();
            break;

        default:
            printUsage();
            process.exit(1);
    }
})().catch((err) => {
    process.stderr.write(`repo-parallelizer: unexpected error: ${(err as Error).message}\n`);
    process.exit(1);
});

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/**
 * Loads config and starts the HTTP server directly (the 'serve' command).
 *
 * Exits with code 1 if config cannot be loaded, printing a helpful suggestion
 * to run 'paralizer setup'.
 *
 * Supports --verbose to print a detailed config summary before starting.
 */
async function startServerCommand(): Promise<void> {
    let config;
    try {
        config = loadConfig();
    } catch (err) {
        process.stderr.write(`repo-parallelizer error: ${(err as Error).message}\n`);
        process.stderr.write(`Run 'paralizer setup' to create a config file.\n`);
        process.exit(1);
    }

    console.log('repo-parallelizer: Configuration loaded successfully.');

    if (process.argv.includes('--verbose')) {
        console.log(`  projectsFolder:            ${config.projectsFolder}`);
        console.log(`  storageFolder:             ${config.storageFolder}`);
        console.log(`  cloneDepth:                ${config.cloneDepth}`);
        console.log(`  serverPort:                ${config.serverPort}`);
        console.log(`  gitPollingIntervalSeconds: ${config.gitPollingIntervalSeconds}`);
    }

    // __dirname is natively available because this project compiles to CommonJS
    // (no "type": "module" in package.json + tsconfig module:Node16 → CJS output).
    // Do NOT replace with fileURLToPath(import.meta.url) — that is ESM-only and
    // would fail to compile in CJS mode.
    const staticDir = path.resolve(getToolRoot(), 'gui', 'public');

    try {
        await startServer({
            appConfig: config,
            staticDir,
            serverPort: config.serverPort,
            pollIntervalSeconds: config.gitPollingIntervalSeconds,
        });
        console.log(`repo-parallelizer: Server listening on http://localhost:${config.serverPort}`);
    } catch (err) {
        process.stderr.write(`repo-parallelizer error: ${(err as Error).message}\n`);
        process.exit(1);
    }
}

/** Describes one CLI command group for {@link runCommandGroup}. */
interface CommandGroupSpec<TDeps> {
    /** Help text printed for `help`, `--help`, `-h` (and for empty args when `emptyArgsShowsHelp`). */
    help: string;
    /** Builds the group's dependencies; throws when `config.json` cannot be loaded. */
    createDeps: () => TDeps;
    /** Runs the group's subcommand and resolves with the process exit code. */
    run: (args: string[], deps: TDeps) => Promise<number>;
    /** When true, empty args print help and exit 1; otherwise empty args are passed to `run`. */
    emptyArgsShowsHelp: boolean;
}

/**
 * Runs a command group (`custom-files`, `directives`, ...). The help subcommand
 * needs no config; everything else loads `config.json` first. Sets
 * `process.exitCode` rather than calling `process.exit()` so piped output is
 * flushed.
 */
async function runCommandGroup<TDeps>(spec: CommandGroupSpec<TDeps>): Promise<void> {
    const args = process.argv.slice(3);
    const emptyShowsHelp = spec.emptyArgsShowsHelp && args.length === 0;
    const wantsHelp = emptyShowsHelp || (args.length > 0 && ['help', '--help', '-h'].includes(args[0]));

    if (wantsHelp) {
        // Help never touches the data layer, so it works without a config file.
        console.log(spec.help);
        process.exitCode = emptyShowsHelp ? EXIT_ERROR : 0;
        return;
    }

    let deps: TDeps;
    try {
        deps = spec.createDeps();
    } catch (err) {
        process.stderr.write(`repo-parallelizer error: ${(err as Error).message}\n`);
        process.stderr.write(`Run 'paralizer setup' to create a config file.\n`);
        process.exitCode = EXIT_ERROR;
        return;
    }

    process.exitCode = await spec.run(args, deps);
}

/**
 * Prints the full command documentation (`paralizer help`) to stdout.
 * This is the single place agents are pointed to, so it includes the
 * documentation of every command group.
 */
function printFullHelp(): void {
    printUsage();
    console.log(`\n${CUSTOM_FILES_HELP}`);
    console.log(`\n${DIRECTIVES_HELP}`);
    console.log(`\n${REPO_FILES_HELP}`);
    console.log(`\n${REPO_ROLES_HELP}`);
    console.log(`\n${REMOTES_HELP}`);
    console.log(`\n${STORAGE_HELP}`);
    console.log(`\n${TEMPLATES_HELP}`);
    console.log(`\n${VARIABLES_HELP}`);
    console.log(`\n${REGENERATE_HELP}`);
}

/**
 * Prints a concise usage / help message to stdout.
 */
function printUsage(): void {
    console.log(`Usage: paralizer [command]

Commands:
  menu    Interactive CLI menu (default)
  serve   Start the GUI server directly
  setup   Run the setup wizard
  custom-files  Manage a project's custom files (list, show, add, update, delete, copy, move)
  directives    Manage agent directives (list, add, update, delete)
  repo-files    Manage a repository's files (list, show, add, update, delete)
  repo-roles    Manage per-project repository roles (list, set, clear)
  remotes       Inspect, re-point and switch repository remotes (list, repoint, test, switch-credential)
  storage       Manage project stores (list, show, create, connect, edit, disconnect, materialize, ...)
  templates     Manage and use file templates (list, show, add, update, delete, save, use)
  variables     Show the variables and commands usable in custom file content (builtins)
  regenerate    Re-render the generated workspace files of all or one project/workspace
  help    Show this help including the full command documentation

Options:
  --verbose  Show detailed configuration (with 'serve')`);
}
