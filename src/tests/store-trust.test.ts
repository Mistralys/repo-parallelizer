import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AUTO_EXECUTING_CONFIG_PATHS, isAutoExecutingConfigPath } from '../models/store/store-trust.js';

// T-14: the heuristic list, case-insensitive, with documented entries.
test('isAutoExecutingConfigPath matches every listed path, case-insensitively', () => {
    const matches = [
        '.vscode/tasks.json',
        '.vscode/settings.json',
        '.vscode/launch.json',
        'project.code-workspace',
        'sub/dir/Team.CODE-WORKSPACE',
        '.claude/settings.json',
        '.claude/settings.local.json',
        '.claude/hooks/pre-tool.sh',
        '.mcp.json',
        '.envrc',
        '.devcontainer/devcontainer.json',
        '.githooks/pre-commit',
        '.husky/pre-push',
        '.idea/runConfigurations/Run.xml',
        '.VSCode/Tasks.JSON',
        './.envrc',
        '.vscode\\tasks.json',
    ];
    for (const candidate of matches) {
        assert.strictEqual(isAutoExecutingConfigPath(candidate), true, candidate);
    }
});

test('isAutoExecutingConfigPath rejects look-alike and unrelated paths', () => {
    for (const candidate of ['docs/tasks.json', 'tasks.json', 'notes.txt', 'src/.vscode/tasks.json', '.vscode/extensions.json', '.claude/commands/x.md', 'envrc']) {
        assert.strictEqual(isAutoExecutingConfigPath(candidate), false, candidate);
    }
});

test('every list entry documents why it can run code', () => {
    for (const entry of AUTO_EXECUTING_CONFIG_PATHS) {
        assert.ok(entry.why.length > 0, entry.pattern);
        assert.strictEqual(entry.pattern, entry.pattern.toLowerCase());
    }
});
