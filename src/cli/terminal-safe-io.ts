/**
 * Shared terminal-safe output channels for CLI command groups.
 *
 * Text that carries store-sourced strings must never reach the terminal with a
 * raw control character. Command groups wrap their injected writers once with
 * {@link terminalSafeWriters}, so the sanitising happens at the sink and the
 * handlers never see the raw writers.
 */
import { toJsonTerminalSafe, toTerminalSafe } from '../utils/terminal-text.js';

/** The raw text sinks of a CLI command group; no newline is appended. */
export interface CliWriters {
    /** Writes to standard output. */
    out: (text: string) => void;
    /** Writes to standard error. */
    err: (text: string) => void;
}

/**
 * The writers as handlers see them: `out` and `err` are terminal-safe, and
 * the two extra channels cover structured and verbatim output.
 */
export interface SafeCliWriters extends CliWriters {
    /** Writes `value` as pretty-printed JSON plus a newline; DEL, C1 and Unicode line/bidi characters are escaped losslessly. */
    writeJson: (value: unknown) => void;
    /**
     * Writes file content. Verbatim when standard output is not a terminal
     * (so piped content stays byte-exact), escaped otherwise.
     */
    writeContent: (text: string) => void;
}

/** Options of {@link terminalSafeWriters}. */
export interface TerminalSafeWritersOptions {
    /**
     * Whether standard output is a terminal. Only an explicit `false` makes
     * `writeContent` verbatim; an absent value means terminal.
     */
    stdoutIsTerminal?: boolean;
}

/**
 * Wraps raw writers so every line leaves terminal-safe.
 *
 * @param raw - The raw writers; they receive only sanitised text, except `writeContent` with `stdoutIsTerminal: false`.
 * @param options - Output environment.
 */
export function terminalSafeWriters(raw: CliWriters, options: TerminalSafeWritersOptions = {}): SafeCliWriters {
    const verbatimContent = options.stdoutIsTerminal === false;
    return {
        out: (text) => { raw.out(toTerminalSafe(text)); },
        err: (text) => { raw.err(toTerminalSafe(text)); },
        writeJson: (value) => { raw.out(`${toJsonTerminalSafe(JSON.stringify(value, null, 2))}\n`); },
        writeContent: (text) => { raw.out(verbatimContent ? text : toTerminalSafe(text)); },
    };
}
