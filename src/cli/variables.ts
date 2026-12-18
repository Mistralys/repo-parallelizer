/**
 * `paralizer variables` — read-only reference for the variable commands usable
 * in custom file content (for example `{showvar: $WORKSPACE.ID}`).
 *
 * `builtins` lists the built-in variables and the command syntax straight from
 * the registries, so the output never drifts from what the renderer accepts.
 * The command needs no configuration file or stored data.
 */
import { BUILTIN_VARIABLES } from '../models/variables/builtin-variables.js';
import { VARIABLE_COMMANDS } from '../models/variables/variable-commands.js';
import { terminalSafeWriters, type SafeCliWriters } from './terminal-safe-io.js';
import { EXIT_OK, EXIT_ERROR } from './file-command-helpers.js';

export { EXIT_OK, EXIT_ERROR };

/** Collaborators of the command; replaced by fakes in tests. */
export interface VariablesCliDeps {
    /** Writes to standard output (no newline is appended). */
    out: (text: string) => void;
    /** Writes to standard error (no newline is appended). */
    err: (text: string) => void;
    /** Whether standard output is a terminal. */
    stdoutIsTerminal: boolean;
}

type SafeDeps = VariablesCliDeps & SafeCliWriters;

/** Help text for the `variables` command group. */
export const VARIABLES_HELP = `Variables — placeholders usable in custom file content. A command such as
{showvar: $WORKSPACE.ID} is replaced per workspace when the file is written into the
workspace folder; the stored content is never changed.

Usage:
  paralizer variables <subcommand> [options]

Subcommands:
  builtins [--json]   List the built-in variables and the command syntax
  help                Show this help

Notes:
  - Only built-in variables (IDs and paths) are available; user-defined variables are not available yet.
  - Content with an unknown variable or a syntax error is refused when saving.

Examples:
  paralizer variables builtins`;

/**
 * Runs one `variables` invocation.
 *
 * @param args - Arguments after `variables` (subcommand first).
 * @returns The process exit code; this function never throws for user errors.
 */
export async function runVariablesCommand(args: string[], rawDeps: VariablesCliDeps): Promise<number> {
    const deps: SafeDeps = { ...rawDeps, ...terminalSafeWriters(rawDeps, { stdoutIsTerminal: rawDeps.stdoutIsTerminal }) };
    const [subcommand, ...rest] = args;

    if (subcommand === undefined || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
        deps.out(`${VARIABLES_HELP}\n`);
        return subcommand === undefined ? EXIT_ERROR : EXIT_OK;
    }

    if (subcommand === 'builtins') {
        return handleBuiltins(rest, deps);
    }
    deps.err(`Unknown variables subcommand "${subcommand}". Run 'paralizer help' for usage.\n`);
    return EXIT_ERROR;
}

/** Builds the real dependencies and wires the process streams. */
export function createDefaultVariablesDeps(): VariablesCliDeps {
    return {
        out: (text) => { process.stdout.write(text); },
        err: (text) => { process.stderr.write(text); },
        stdoutIsTerminal: process.stdout.isTTY === true,
    };
}

function handleBuiltins(args: string[], deps: SafeDeps): number {
    const json = args.includes('--json');
    const unknown = args.filter((arg) => arg !== '--json');
    if (unknown.length > 0) {
        deps.err(`Unexpected argument "${unknown[0]}". Usage: paralizer variables builtins [--json]\n`);
        return EXIT_ERROR;
    }

    const variables = BUILTIN_VARIABLES.map((v) => ({ name: v.name, description: v.description, safety: v.safety }));
    const commands = [...VARIABLE_COMMANDS.values()].map((c) => ({ name: c.name, description: c.description, usage: c.usage }));

    if (json) {
        deps.writeJson({ variables, commands });
        return EXIT_OK;
    }

    deps.out('Built-in variables:\n');
    for (const v of variables) {
        deps.out(`  $${v.name}  [${v.safety}]\n      ${v.description}\n`);
    }
    deps.out('\nCommands:\n');
    for (const c of commands) {
        deps.out(`  ${c.usage}\n      ${c.description}\n`);
    }
    return EXIT_OK;
}
