import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runVariablesCommand, VARIABLES_HELP, EXIT_OK, EXIT_ERROR, type VariablesCliDeps } from '../cli/variables.js';
import { BUILTIN_VARIABLES } from '../models/variables/builtin-variables.js';

async function run(args: string[]) {
    let out = '';
    let err = '';
    const deps: VariablesCliDeps = {
        out: (t) => { out += t; },
        err: (t) => { err += t; },
        stdoutIsTerminal: false,
    };
    const code = await runVariablesCommand(args, deps);
    return { code, out, err };
}

test('builtins prints every built-in variable and the showvar usage', async () => {
    const { code, out } = await run(['builtins']);
    assert.strictEqual(code, EXIT_OK);
    for (const v of BUILTIN_VARIABLES) assert.ok(out.includes(`$${v.name}`), v.name);
    assert.ok(out.includes('{showvar: $PROJECT.ID}'));
});

test('builtins --json carries variables and commands', async () => {
    const { code, out } = await run(['builtins', '--json']);
    assert.strictEqual(code, EXIT_OK);
    const parsed = JSON.parse(out) as { variables: { name: string }[]; commands: { name: string }[] };
    assert.deepStrictEqual(parsed.variables.map((v) => v.name), BUILTIN_VARIABLES.map((v) => v.name));
    assert.deepStrictEqual(parsed.commands.map((c) => c.name), ['showvar']);
});

test('output goes through the terminal-safe writers', async () => {
    let err = '';
    const deps: VariablesCliDeps = { out: () => undefined, err: (t) => { err += t; }, stdoutIsTerminal: true };
    // The unknown subcommand is echoed in the error text; the escape character must be neutralised at the sink.
    const code = await runVariablesCommand(['bad\u001b[31m'], deps);
    assert.strictEqual(code, EXIT_ERROR);
    assert.ok(err.length > 0);
    assert.ok(!err.includes('\u001b'));
});

test('help prints the help; empty args and unknown arguments fail', async () => {
    const help = await run(['help']);
    assert.strictEqual(help.code, EXIT_OK);
    assert.ok(help.out.includes(VARIABLES_HELP));
    assert.strictEqual((await run([])).code, EXIT_ERROR);
    const extra = await run(['builtins', '--nope']);
    assert.strictEqual(extra.code, EXIT_ERROR);
    assert.ok(extra.err.length > 0);
});
