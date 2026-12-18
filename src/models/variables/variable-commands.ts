/**
 * The variable-command registry: the single list of "known commands" on which
 * the escaping rule (V4) depends. Later commands are additive entries.
 */

/** Looks a variable up by name (without `$`); `undefined` when unknown. */
export type VariableLookup = (name: string) => string | undefined;

/** One parsed argument of a command. */
export type VariableCommandArg =
    | { kind: 'variable'; name: string }
    | { kind: 'quoted'; value: string };

/** Result of rendering one command. */
export type VariableCommandRenderResult =
    | { ok: true; value: string }
    | { ok: false; variable: string };

export interface VariableCommandSpec {
    /** Command name as written after the opening brace. */
    name: string;
    /** One-line description of what the command does (for help output). */
    description: string;
    /** Usage example showing the syntax (for help output). */
    usage: string;
    /** Returns an error message when the arguments do not fit the command, otherwise `undefined`. */
    checkArgs(args: readonly VariableCommandArg[]): string | undefined;
    /** Names of the variables the (valid) arguments reference. */
    variables(args: readonly VariableCommandArg[]): string[];
    /** Renders the command for valid arguments. */
    render(args: readonly VariableCommandArg[], lookup: VariableLookup): VariableCommandRenderResult;
}

const showvar: VariableCommandSpec = {
    name: 'showvar',
    description: 'Inserts the value of a variable.',
    usage: '{showvar: $PROJECT.ID}',
    checkArgs(args) {
        if (args.some((arg) => arg.kind === 'quoted')) {
            return 'The showvar command takes no quoted parameters.';
        }
        if (args.length !== 1) {
            return 'The showvar command takes exactly one variable, for example {showvar: $PROJECT.ID}.';
        }
        return undefined;
    },
    variables(args) {
        return args.flatMap((arg) => (arg.kind === 'variable' ? [arg.name] : []));
    },
    render(args, lookup) {
        const first = args[0];
        const name = first !== undefined && first.kind === 'variable' ? first.name : '';
        const value = lookup(name);
        return value === undefined ? { ok: false, variable: name } : { ok: true, value };
    },
};

/** All known commands by name. */
export const VARIABLE_COMMANDS: ReadonlyMap<string, VariableCommandSpec> = new Map([[showvar.name, showvar]]);
