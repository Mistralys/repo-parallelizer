import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setupConfigurableFakeGit, setupFakeGit } from './test-helpers.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paralizer-test-helpers-test-'));
process.on('exit', () => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

function freshDir(): string {
    return fs.mkdtempSync(path.join(tmpDir, 'case-'));
}

function runFake(dir: string, args: string[], env: Record<string, string> = {}) {
    return spawnSync(path.join(dir, 'git'), args, {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', ...env },
    });
}

test('setupConfigurableFakeGit() returns configured exit code and output per subcommand', () => {
    const dir = freshDir();
    setupConfigurableFakeGit(dir, {
        commands: { config: { stdout: 'remote.origin.url x\n', exitCode: 0 }, fetch: { stderr: 'boom', exitCode: 7 } },
    });
    const config = runFake(dir, ['config', '--get-regexp', 'x']);
    assert.equal(config.status, 0);
    assert.equal(config.stdout, 'remote.origin.url x\n');
    const fetch = runFake(dir, ['fetch']);
    assert.equal(fetch.status, 7);
    assert.equal(fetch.stderr, 'boom');
});

test('setupConfigurableFakeGit() exits 128 with no output for an unlisted subcommand', () => {
    const dir = freshDir();
    setupConfigurableFakeGit(dir, { commands: { config: {} } });
    const result = runFake(dir, ['push', 'origin']);
    assert.equal(result.status, 128);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.equal(runFake(dir, ['config']).status, 0, 'a listed subcommand defaults to exit 0');
});

test('setupConfigurableFakeGit() records args and one GIT_SSH_COMMAND line per invocation', () => {
    const dir = freshDir();
    const { argsFile, envFile } = setupConfigurableFakeGit(dir, { commands: { fetch: {} } });
    runFake(dir, ['fetch', 'origin'], { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' });
    runFake(dir, ['fetch', 'origin']);
    assert.deepEqual(fs.readFileSync(argsFile, 'utf8').trim().split('\n'), ['fetch origin', 'fetch origin']);
    assert.deepEqual(fs.readFileSync(envFile, 'utf8').trim().split('\n'), [
        'fetch GIT_SSH_COMMAND=ssh -o BatchMode=yes',
        'fetch GIT_SSH_COMMAND=',
    ]);
});

test('setupConfigurableFakeGit() createGitDir creates <dest>/.git for a plain clone', () => {
    const dir = freshDir();
    setupConfigurableFakeGit(dir, { commands: { clone: { createGitDir: true } } });
    const dest = path.join(dir, 'plain-dest');
    assert.equal(runFake(dir, ['clone', 'https://example.com/r.git', dest]).status, 0);
    assert.ok(fs.existsSync(path.join(dest, '.git')));
});

test('setupConfigurableFakeGit() createGitDir targets the last argument of an option-laden clone', () => {
    const dir = freshDir();
    setupConfigurableFakeGit(dir, { commands: { clone: { createGitDir: true } } });
    const dest = path.join(dir, 'opts-dest');
    const url = path.join(dir, 'url-position');
    runFake(dir, ['clone', '--depth', '1', '--filter=blob:none', '--no-checkout', url, dest]);
    assert.ok(fs.existsSync(path.join(dest, '.git')));
    for (const stray of [url, path.join(dir, '1'), path.join(dir, '--depth'), path.join(dir, '--no-checkout')]) {
        assert.ok(!fs.existsSync(stray), `nothing may be created at ${stray}`);
    }
});

test('setupConfigurableFakeGit() echoes a fixture containing a single quote verbatim', () => {
    const dir = freshDir();
    const text = `it's a "quoted" $HOME \`value\`\n`;
    setupConfigurableFakeGit(dir, { commands: { config: { stdout: text, stderr: text } } });
    const result = runFake(dir, ['config']);
    assert.equal(result.stdout, text);
    assert.equal(result.stderr, text);
});

test('setupFakeGit() is unchanged: exits 128 and records arguments', () => {
    const dir = freshDir();
    const argsFile = setupFakeGit(dir);
    assert.equal(runFake(dir, ['clone', 'a', 'b']).status, 128);
    assert.equal(fs.readFileSync(argsFile, 'utf8').trim(), 'clone a b');
});
