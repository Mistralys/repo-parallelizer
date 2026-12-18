import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';

const ENTRY = path.resolve(__dirname, '..', 'index.js');

test('T-43: `paralizer help` exits 0 and lists the regenerate command', () => {
    const result = spawnSync(process.execPath, [ENTRY, 'help'], { encoding: 'utf8' });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /^\s+regenerate\s/m);
    assert.match(result.stdout, /paralizer regenerate \[<project-id>\]/);
});

test('T-43: `paralizer help` lists the directives command', () => {
    const result = spawnSync(process.execPath, [ENTRY, 'help'], { encoding: 'utf8' });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /^\s+directives\s/m);
    assert.match(result.stdout, /paralizer directives <subcommand>/);
});

test('T-43: `paralizer help` lists the repo-roles command', () => {
    const result = spawnSync(process.execPath, [ENTRY, 'help'], { encoding: 'utf8' });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /^\s+repo-roles\s/m);
    assert.match(result.stdout, /paralizer repo-roles <subcommand>/);
});

test('`paralizer help` lists the remotes command', () => {
    const result = spawnSync(process.execPath, [ENTRY, 'help'], { encoding: 'utf8' });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /^\s+remotes\s/m);
    assert.match(result.stdout, /paralizer remotes <subcommand>/);
});

test('`paralizer help` lists the storage command', () => {
    const result = spawnSync(process.execPath, [ENTRY, 'help'], { encoding: 'utf8' });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /^\s+storage\s/m);
    assert.match(result.stdout, /paralizer storage <subcommand>/);
});

test('`paralizer help` lists the templates command', () => {
    const result = spawnSync(process.execPath, [ENTRY, 'help'], { encoding: 'utf8' });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /^\s+templates\s/m);
    assert.match(result.stdout, /paralizer templates <subcommand>/);
});

test('`paralizer help` lists the variables command', () => {
    const result = spawnSync(process.execPath, [ENTRY, 'help'], { encoding: 'utf8' });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /^\s+variables\s/m);
    assert.match(result.stdout, /paralizer variables <subcommand>/);
});

test('variables builtins runs without a config file', () => {
    const result = spawnSync(process.execPath, [ENTRY, 'variables', 'builtins'], {
        encoding: 'utf8',
        env: { ...process.env, PARALIZER_CONFIG_PATH: path.join(MISSING_CONFIG_DIR, 'missing', 'config.json') },
    });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /\$WORKSPACE\.ID/);
});

test('`paralizer help` documents --workspace for custom-files add / update / delete', () => {
    const result = spawnSync(process.execPath, [ENTRY, 'help'], { encoding: 'utf8' });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /Options for add \/ update \/ delete:\n\s+--workspace <ID>/);
});

// ---------------------------------------------------------------------------
// Command-group runner behaviour (shared runCommandGroup)
// ---------------------------------------------------------------------------

const GROUPS = ['custom-files', 'directives', 'repo-files', 'repo-roles', 'remotes', 'storage', 'templates', 'regenerate'];
const MISSING_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-cli-help-'));
process.on('exit', () => fs.rmSync(MISSING_CONFIG_DIR, { recursive: true, force: true }));

function runGroup(args: string[]) {
    return spawnSync(process.execPath, [ENTRY, ...args], {
        encoding: 'utf8',
        env: { ...process.env, PARALIZER_CONFIG_PATH: path.join(MISSING_CONFIG_DIR, 'missing', 'config.json') },
    });
}

for (const group of GROUPS) {
    for (const flag of ['help', '--help', '-h']) {
        test(`${group} ${flag} exits 0 without a config file`, () => {
            const result = runGroup([group, flag]);
            assert.strictEqual(result.status, 0);
            assert.match(result.stdout, new RegExp(`paralizer ${group}`));
            assert.strictEqual(result.stderr, '');
        });
    }

    test(`${group}: a missing config prints the setup hint and exits 1`, () => {
        // `regenerate` with no args means "regenerate everything", so it reaches config loading.
        const result = runGroup(group === 'regenerate' ? [group] : [group, 'list']);
        assert.strictEqual(result.status, 1);
        const lines = result.stderr.trim().split('\n');
        assert.strictEqual(lines.length, 2);
        assert.match(lines[0], /^repo-parallelizer error: /);
        assert.strictEqual(lines[1], "Run 'paralizer setup' to create a config file.");
    });
}

for (const group of GROUPS.filter((g) => g !== 'regenerate')) {
    test(`${group}: empty args print help and exit 1`, () => {
        const result = runGroup([group]);
        assert.strictEqual(result.status, 1);
        assert.match(result.stdout, new RegExp(`paralizer ${group}`));
    });
}

test('regenerate: empty args do not print help (they regenerate everything)', () => {
    const result = runGroup(['regenerate']);
    assert.doesNotMatch(result.stdout, /paralizer regenerate/);
});
