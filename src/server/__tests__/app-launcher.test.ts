import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchApplication, buildTerminalCommand, isCommandOnPath } from '../app-launcher.js';

// ---------------------------------------------------------------------------
// launchApplication
// ---------------------------------------------------------------------------

test('launchApplication: resolves when spawning a known-good command', async () => {
    // `node --version` is a safe, cross-platform command that exits cleanly.
    // Because the process is detached and unref'd we only care that spawn
    // succeeds — we do not wait for the child to exit.
    await assert.doesNotReject(() => launchApplication('node', ['--version']));
});

test('launchApplication: rejects with a descriptive error for a non-existent command', async () => {
    const bogus = '__non_existent_command_paralizer_test__';

    await assert.rejects(
        () => launchApplication(bogus, []),
        (err: unknown) => {
            assert.ok(err instanceof Error, 'should be an Error instance');
            assert.ok(
                err.message.includes(bogus),
                `error message should mention the command — got: ${err.message}`,
            );
            assert.ok(
                err.message.startsWith('Failed to launch application'),
                `error message should start with the expected prefix — got: ${err.message}`,
            );
            return true;
        },
    );
});

// ---------------------------------------------------------------------------
// buildTerminalCommand
// ---------------------------------------------------------------------------

test('buildTerminalCommand: returns the macOS "open -a Terminal" command', () => {
    const result = buildTerminalCommand('/some/dir', 'darwin');

    assert.deepEqual(result, {
        command: 'open',
        args: ['-a', 'Terminal', '/some/dir'],
    });
});

test('buildTerminalCommand: returns the Windows "cmd /c start cmd" command with cwd', () => {
    const result = buildTerminalCommand('/some/dir', 'win32');

    assert.deepEqual(result, {
        command: 'cmd',
        args: ['/c', 'start', 'cmd'],
        cwd: '/some/dir',
    });
});

test('buildTerminalCommand: returns the "x-terminal-emulator" command with cwd for other platforms', () => {
    const result = buildTerminalCommand('/some/dir', 'linux');

    assert.deepEqual(result, {
        command: 'x-terminal-emulator',
        args: [],
        cwd: '/some/dir',
    });
});

// ---------------------------------------------------------------------------
// isCommandOnPath
// ---------------------------------------------------------------------------

test('isCommandOnPath: always true on non-Windows platforms (spawn reports ENOENT itself)', () => {
    assert.strictEqual(isCommandOnPath('__non_existent_command_paralizer_test__', 'linux'), true);
    assert.strictEqual(isCommandOnPath('__non_existent_command_paralizer_test__', 'darwin'), true);
});

test('isCommandOnPath: on Windows, finds a command that is on the PATH', { skip: process.platform !== 'win32' }, () => {
    assert.strictEqual(isCommandOnPath('node', 'win32'), true);
});

test('isCommandOnPath: on Windows, reports a missing command as not found', { skip: process.platform !== 'win32' }, () => {
    assert.strictEqual(isCommandOnPath('__non_existent_command_paralizer_test__', 'win32'), false);
});

test('launchApplication: on Windows, a command missing from the PATH rejects with a PATH hint', { skip: process.platform !== 'win32' }, async () => {
    await assert.rejects(
        () => launchApplication('__non_existent_command_paralizer_test__', []),
        (err: unknown) => {
            assert.ok(err instanceof Error);
            assert.ok(err.message.includes('not found on the PATH'), `got: ${err.message}`);
            return true;
        },
    );
});
