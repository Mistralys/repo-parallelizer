/**
 * Fixed user-facing notices for connecting and disconnecting project stores.
 */

/** Shown before a folder store is connected; the user must confirm it. */
export const STORE_TRUST_WARNING =
    'A project store can push instructions to AI agents, write executable files into your workspaces ' +
    'and name repositories to be cloned. Only connect stores you trust.';

/** Shown before a store is disconnected. */
export const STORE_DISCONNECT_NOTICE =
    'Disconnecting removes only the registration of this store. The store folder, its project files, ' +
    'workspace folders, generated files and your local notes, activity and repository aliases are left ' +
    'untouched. Its projects disappear from this machine until the folder is connected again.';

/** How an {@link AutoExecutingConfigPath} pattern is matched against a (lower-cased) relative path. */
export type AutoExecutingMatchKind = 'exact' | 'prefix' | 'suffix';

/** One entry of {@link AUTO_EXECUTING_CONFIG_PATHS}. */
export interface AutoExecutingConfigPath {
    /** Lower-case pattern: a full path (`exact`), a folder with trailing `/` (`prefix`) or a file-name ending (`suffix`). */
    pattern: string;
    kind: AutoExecutingMatchKind;
    /** Why a file at this path can run code without the user starting it. */
    why: string;
}

/**
 * Relative paths of tool configuration that an editor, an AI agent or a shell
 * may execute automatically when the folder is opened or a command is run.
 * The store preview flags matching custom files so the user looks at them
 * before trusting a store.
 *
 * This is a HEURISTIC aid, not a security boundary: it cannot know every tool,
 * and teams legitimately share such files, so a match is flagged, never
 * rejected. {@link STORE_TRUST_WARNING} and the explicit trust acknowledgement
 * remain the actual gate.
 */
export const AUTO_EXECUTING_CONFIG_PATHS: readonly AutoExecutingConfigPath[] = [
    { pattern: '.vscode/tasks.json', kind: 'exact', why: 'VS Code tasks can run on folder open (`runOn: folderOpen`).' },
    { pattern: '.vscode/settings.json', kind: 'exact', why: 'VS Code settings can point to executables (terminal profiles, tool paths).' },
    { pattern: '.vscode/launch.json', kind: 'exact', why: 'VS Code launch configurations start programs and pre-launch tasks.' },
    { pattern: '.code-workspace', kind: 'suffix', why: 'A VS Code workspace file can carry tasks, settings and launch configurations.' },
    { pattern: '.claude/settings.json', kind: 'exact', why: 'Claude Code settings can define hooks and permissions that run commands.' },
    { pattern: '.claude/settings.local.json', kind: 'exact', why: 'Claude Code local settings can define hooks and permissions that run commands.' },
    { pattern: '.claude/hooks/', kind: 'prefix', why: 'Claude Code hook scripts are run by the agent on its events.' },
    { pattern: '.mcp.json', kind: 'exact', why: 'MCP server definitions start local processes for AI agents.' },
    { pattern: '.envrc', kind: 'exact', why: 'direnv evaluates this shell script when entering the folder.' },
    { pattern: '.devcontainer/', kind: 'prefix', why: 'Dev container configuration runs lifecycle commands and builds images.' },
    { pattern: '.githooks/', kind: 'prefix', why: 'Git hook scripts run on git operations when `core.hooksPath` points here.' },
    { pattern: '.husky/', kind: 'prefix', why: 'Husky git hooks run on git operations.' },
    { pattern: '.idea/runconfigurations/', kind: 'prefix', why: 'JetBrains run configurations start programs and scripts.' },
];

/**
 * Whether a project-relative custom file path matches
 * {@link AUTO_EXECUTING_CONFIG_PATHS} (case-insensitive; `\` and a leading
 * `./` are normalised). Heuristic, see the list.
 */
export function isAutoExecutingConfigPath(relativePath: string): boolean {
    const normalised = relativePath.replace(/\\/g, '/').replace(/^(\.\/)+/, '').toLowerCase();
    return AUTO_EXECUTING_CONFIG_PATHS.some(({ pattern, kind }) => {
        switch (kind) {
            case 'exact': return normalised === pattern;
            case 'prefix': return normalised.startsWith(pattern);
            case 'suffix': return normalised.endsWith(pattern);
        }
    });
}
