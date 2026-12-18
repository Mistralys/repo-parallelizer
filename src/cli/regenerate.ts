/**
 * `paralizer regenerate` — re-renders the generated workspace artefacts
 * (`.code-workspace`, `README.md`, `AGENTS.md`, `CLAUDE.md`) without mutating
 * any stored project data, so existing workspaces pick up new generated text
 * after a Paralizer upgrade.
 *
 * Each workspace is regenerated independently through the artefact
 * choke-point (`WorkspaceArtifactsOrchestrator.regenerateWorkspace`); a
 * failure in one workspace is reported and does not stop the others.
 *
 * The command logic is dependency-injected ({@link RegenerateCliDeps}) so it
 * can be tested without a config file, a TTY, or the real process streams.
 */
import type { ProjectManager } from '../models/project/project.manager.js';
import type { WorkspaceArtifactsOrchestrator } from '../orchestration/workspace-artifacts.js';
import type { StoreMaterializeOrchestrator } from '../orchestration/store-materialize-orchestrator.js';
import { renderFailureMessage } from '../orchestration/custom-files.js';
import { createStoreServices } from './store-services.js';
import {
    EXIT_OK,
    EXIT_ERROR,
    EXIT_SYNC_FAILED,
    UsageError,
    parseCommandArgs,
} from './file-command-helpers.js';
import { terminalSafeWriters, type SafeCliWriters } from './terminal-safe-io.js';

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Collaborators of the command; replaced by fakes in tests. */
export interface RegenerateCliDeps {
    projectManager: Pick<ProjectManager, 'list' | 'getById'>;
    artifacts: Pick<WorkspaceArtifactsOrchestrator, 'regenerateWorkspace'>;
    /** Store-wide regeneration (`--store`); never used for project/workspace regeneration. */
    storeRegenerator: Pick<StoreMaterializeOrchestrator, 'regenerateStore'>;
    /** Writes to standard output (no newline is appended). */
    out: (text: string) => void;
    /** Writes to standard error (no newline is appended). */
    err: (text: string) => void;
}

/** The deps as handlers see them: `out`/`err` are terminal-safe, plus the JSON channel. */
type SafeDeps = RegenerateCliDeps & SafeCliWriters;

/** Help text for the `regenerate` command. */
export const REGENERATE_HELP = `Regenerate — re-render the generated workspace files without changing any data.

Usage:
  paralizer regenerate [<project-id>] [--workspace <ID>]
  paralizer regenerate --store <store-id>

Regenerates the .code-workspace file, README.md, AGENTS.md and CLAUDE.md of
  - every workspace of every project (no arguments),
  - every workspace of one project (<project-id>),
  - a single workspace (<project-id> --workspace <ID>), or
  - every workspace of every project of one project store (--store).

Use it after upgrading paralizer so existing workspaces receive new generated text.
Text outside the generated markers is preserved. No stored project data is written.

Options:
  --workspace <ID>   Only regenerate this workspace (requires <project-id>)
  --store <store-id> Regenerate every project of this store (cannot be combined
                     with <project-id> or --workspace)

Output: one line per workspace, "ok" or "failed: <message>", followed by one
line per custom file whose variables could not be rendered ("render failed: <path>: <message>").
Exit codes: 0 all ok, 1 usage error or unknown project/workspace/store, 2 a workspace failed or a custom file failed to render.

Examples:
  paralizer regenerate
  paralizer regenerate my-project
  paralizer regenerate my-project --workspace DEV
  paralizer regenerate --store team-store`;

/**
 * Runs one `regenerate` invocation.
 *
 * @param args - Arguments after `regenerate`.
 * @returns The process exit code; this function never throws for user errors.
 */
export async function runRegenerateCommand(args: string[], rawDeps: RegenerateCliDeps): Promise<number> {
    // Every line leaves through these wrapped writers, so store-sourced text
    // can never reach the terminal with a raw control character.
    const deps: SafeDeps = { ...rawDeps, ...terminalSafeWriters(rawDeps) };
    try {
        if (['help', '--help', '-h'].includes(args[0])) {
            deps.out(`${REGENERATE_HELP}\n`);
            return EXIT_OK;
        }
        const { values, positionals } = parseCommandArgs(args, {
            workspace: { type: 'string' },
            store: { type: 'string' },
        });
        if (values.store !== undefined) {
            if (positionals.length > 0 || values.workspace !== undefined) {
                throw new UsageError('--store cannot be combined with a <project-id> or --workspace. Usage: paralizer regenerate --store <store-id>');
            }
            return regenerateStore(values.store, deps);
        }
        if (positionals.length > 1) {
            throw new UsageError('Usage: paralizer regenerate [<project-id>] [--workspace <ID>]');
        }
        const projectId = positionals[0];
        if (values.workspace !== undefined && projectId === undefined) {
            throw new UsageError('--workspace requires a <project-id>. Usage: paralizer regenerate [<project-id>] [--workspace <ID>]');
        }

        const targets = resolveTargets(projectId, values.workspace, deps);
        if (targets.length === 0) {
            deps.out('No workspaces to regenerate.\n');
            return EXIT_OK;
        }

        let failed = 0;
        for (const { projectId: pid, workspaceId } of targets) {
            try {
                const regenerated = deps.artifacts.regenerateWorkspace(pid, workspaceId);
                deps.out(`${pid}/${workspaceId}: ok\n`);
                for (const failure of regenerated.customFiles.failed) {
                    failed++;
                    deps.out(`${pid}/${workspaceId}: render failed: ${failure.path}: ${renderFailureMessage(failure)}\n`);
                }
            } catch (err) {
                failed++;
                deps.out(`${pid}/${workspaceId}: failed: ${err instanceof Error ? err.message : String(err)}\n`);
            }
        }
        return failed > 0 ? EXIT_SYNC_FAILED : EXIT_OK;
    } catch (err) {
        deps.err(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
        return EXIT_ERROR;
    }
}

/**
 * Builds the real dependencies: loads `config.json`, instantiates the
 * managers, the artefact orchestrator (including `repositoryFileManager`, so
 * the "Repository Files" section is rendered) and the store orchestrator used
 * for `--store`, and wires the process streams. The store registry is built
 * with `getConfigPath()`.
 *
 * @throws {Error} If the config cannot be loaded.
 */
export function createDefaultRegenerateDeps(): RegenerateCliDeps {
    const { projectManager, artifacts, materializeOrchestrator } = createStoreServices();
    return {
        projectManager,
        artifacts,
        storeRegenerator: materializeOrchestrator,
        out: (text) => { process.stdout.write(text); },
        err: (text) => { process.stderr.write(text); },
    };
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/**
 * Regenerates every project of one store through the injected store
 * regenerator: one line per workspace and one per unreadable project.
 *
 * @throws {Error} The store does not exist or cannot be read.
 */
function regenerateStore(storeId: string, deps: SafeDeps): number {
    const result = deps.storeRegenerator.regenerateStore(storeId);
    if (result.projects.length === 0) {
        deps.out('No workspaces to regenerate.\n');
        return EXIT_OK;
    }
    let failed = 0;
    for (const project of result.projects) {
        for (const workspaceId of project.refreshed) {
            deps.out(`${project.projectId}/${workspaceId}: ok\n`);
            for (const failure of project.renderFailures.filter((f) => f.workspaceId === workspaceId)) {
                failed++;
                deps.out(`${project.projectId}/${workspaceId}: render failed: ${failure.path}: ${failure.message}\n`);
            }
        }
        for (const failure of project.failed) {
            failed++;
            deps.out(`${project.projectId}/${failure.workspaceId}: failed: ${failure.error}\n`);
        }
    }
    return failed > 0 ? EXIT_SYNC_FAILED : EXIT_OK;
}

interface RegenerateTarget {
    projectId: string;
    workspaceId: string;
}

/**
 * Expands the command line into (project, workspace) pairs.
 *
 * @throws {Error} The named project or workspace does not exist.
 */
function resolveTargets(
    projectId: string | undefined,
    workspaceId: string | undefined,
    deps: SafeDeps,
): RegenerateTarget[] {
    const projectIds = projectId !== undefined ? [projectId] : deps.projectManager.list().map((p) => p.Id);
    const targets: RegenerateTarget[] = [];

    for (const pid of projectIds) {
        const project = deps.projectManager.getById(pid);
        if (!project) {
            throw new Error(`Project "${pid}" does not exist.`);
        }
        const ids = Object.keys(project.Workspaces);
        if (workspaceId !== undefined) {
            if (!ids.includes(workspaceId)) {
                throw new Error(`Workspace "${workspaceId}" does not exist in project "${pid}".`);
            }
            targets.push({ projectId: pid, workspaceId });
        } else {
            for (const id of ids) targets.push({ projectId: pid, workspaceId: id });
        }
    }
    return targets;
}
