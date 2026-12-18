import * as fs from 'node:fs';
import * as path from 'node:path';
import { guardedFileTarget, pruneEmptyParents } from '../utils/path-guard.js';
import {
    customFileRelativePath,
    RESERVED_ROOT_FILE_NAMES,
    type CustomFile,
} from '../models/project/custom-file.js';
import type { VariableIssue } from '../models/variables/variable-issue.js';
import type { VariableLookup } from '../models/variables/variable-renderer.js';
import { renderCustomFileForWorkspace } from './custom-file-rendering.js';

/**
 * Writes and removes a project's custom files inside a workspace folder.
 *
 * Every target goes through the same guard chain as the generated index files
 * (lexical containment → realpath symlink-escape → directory-shape) against
 * the *workspace folder* as root, so a custom file can never be written
 * outside the workspace — not via `..`, not via a symlink planted in a
 * sub-folder. A target that fails a guard is reported in `skipped` and never
 * throws.
 *
 * The workspace folder must already exist: like the index files, custom files
 * are a no-op for an uninitialised workspace (no `mkdir` of the root).
 *
 * Local edits to a copy are intentionally overwritten on every sync — the
 * project definition is the single source of truth.
 *
 * Exception: a file inside a *repository folder* (a clone owned by the
 * repository, not by Paralizer) is only ever touched if Paralizer created it.
 * Created files are listed in {@link MANAGED_REPO_FILES_NAME} at the workspace
 * root; a listed file is kept in sync (overwritten, removed with its
 * definition) like any other copy, while a file that exists but is not listed
 * belongs to the repository and is never overwritten or removed.
 */

/** Workspace-root record of the repository-folder files Paralizer created (JSON array of relative paths). */
export const MANAGED_REPO_FILES_NAME = '.paralizer-managed-files.json';

function loadManaged(workspaceFolder: string): Set<string> {
    try {
        const raw: unknown = JSON.parse(fs.readFileSync(path.join(workspaceFolder, MANAGED_REPO_FILES_NAME), 'utf8'));
        if (Array.isArray(raw)) return new Set(raw.filter((v): v is string => typeof v === 'string'));
    } catch {
        // Missing or unreadable record: nothing is known to be ours — the safe default.
    }
    return new Set();
}

function saveManaged(workspaceFolder: string, managed: ReadonlySet<string>): void {
    const target = path.join(workspaceFolder, MANAGED_REPO_FILES_NAME);
    try {
        if (managed.size === 0) {
            fs.rmSync(target, { force: true });
        } else {
            fs.writeFileSync(target, JSON.stringify([...managed].sort(), null, 2) + '\n', 'utf8');
        }
    } catch {
        // Best effort: a lost record only makes Paralizer more cautious (it will not overwrite).
    }
}

/** Result of a write or remove pass. Values are workspace-relative paths. */
export interface CustomFilesResult {
    written: string[];
    skipped: string[];
    /**
     * Files whose variable commands could not be rendered. A failed file is not
     * written and any existing on-disk copy is left as it is.
     */
    failed: CustomFileRenderFailure[];
}

/** A custom file that could not be rendered for a workspace. */
export interface CustomFileRenderFailure {
    /** Workspace-relative path of the file. */
    path: string;
    issues: VariableIssue[];
}

/** One-line description of a render failure: the issue messages joined with `; `. */
export function renderFailureMessage(failure: CustomFileRenderFailure): string {
    return failure.issues.map((issue) => issue.message).join('; ');
}

function workspaceFolderOf(projectsFolder: string, projectId: string, workspaceId: string): string {
    return path.join(projectsFolder, projectId, workspaceId);
}

/** `true` when the first segment of `rel` names one of `repositoryIds` (case-insensitive). */
function isInRepositoryFolder(rel: string, repositoryIds: readonly string[]): boolean {
    const first = rel.split('/')[0].toLowerCase();
    return repositoryIds.some((id) => id.toLowerCase() === first);
}

/** `true` when something (including a broken symlink) exists at `target`. */
function pathExists(target: string): boolean {
    try {
        fs.lstatSync(target);
        return true;
    } catch {
        return false;
    }
}

/**
 * Syncs `files` into one workspace: creates missing directories, overwrites
 * the content, and applies the executable bit (POSIX only — on Windows
 * `chmod` has no effect and scripts run by extension).
 *
 * Inside a repository folder only files Paralizer created are overwritten; an
 * existing file it did not create is left alone and reported in neither
 * `written` nor `skipped`.
 * Files that collide with a generated root index file are skipped as a
 * defence-in-depth counterpart to the save-time validation.
 *
 * Each file is rendered for this workspace through `lookup` (variable
 * commands, then line endings); the executable bit derives from the rendered
 * content. A file that fails to render is reported in `failed` and never
 * written, and its existing copy is kept.
 */
export function writeCustomFiles(
    projectsFolder: string,
    projectId: string,
    workspaceId: string,
    files: readonly CustomFile[],
    repositoryIds: readonly string[],
    lookup: VariableLookup,
): CustomFilesResult {
    const workspaceFolder = workspaceFolderOf(projectsFolder, projectId, workspaceId);
    const result: CustomFilesResult = { written: [], skipped: [], failed: [] };

    if (!fs.existsSync(workspaceFolder)) return result;

    const managed = loadManaged(workspaceFolder);
    let managedChanged = false;

    for (const file of files) {
        const rel = customFileRelativePath(file);

        const reserved = file.Directory === ''
            && RESERVED_ROOT_FILE_NAMES.some((n) => n.toLowerCase() === file.FileName.toLowerCase());
        if (reserved) {
            result.skipped.push(rel);
            continue;
        }

        const target = guardedFileTarget(workspaceFolder, rel);
        if (target === null) {
            result.skipped.push(rel);
            continue;
        }

        const rendered = renderCustomFileForWorkspace(file, lookup);
        if (!rendered.ok) {
            result.failed.push({ path: rel, issues: rendered.issues });
            continue;
        }

        const inRepository = isInRepositoryFolder(rel, repositoryIds);
        // Exclusive create unless the file is recorded as ours — never clobber a repository's file.
        const createOnly = inRepository && !managed.has(rel);
        if (createOnly && pathExists(target)) continue;

        try {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            // Re-check after mkdir: a directory component may have been a symlink created in between.
            if (guardedFileTarget(workspaceFolder, rel) === null) {
                result.skipped.push(rel);
                continue;
            }
            // 'wx' fails if the file appeared since the check above — never overwrite a repository's file.
            fs.writeFileSync(target, rendered.content, { encoding: 'utf8', flag: createOnly ? 'wx' : 'w' });
            if (process.platform !== 'win32') {
                fs.chmodSync(target, rendered.executable ? 0o755 : 0o644);
            }
            if (createOnly) {
                managed.add(rel);
                managedChanged = true;
            }
            result.written.push(rel);
        } catch {
            result.skipped.push(rel);
        }
    }

    if (managedChanged) saveManaged(workspaceFolder, managed);
    return result;
}

/**
 * Deletes the copy of `file` from one workspace, then prunes any directories
 * that became empty (stopping at the workspace root, which is never removed).
 * Tolerates a missing file or workspace as a silent no-op.
 *
 * A file inside a repository folder (`repositoryIds`) is deleted only when
 * Paralizer created it (it is in the managed-files record), and pruning stops
 * at the repository folder — a file the repository owns is never removed.
 *
 * @returns `true` when a file was deleted.
 */
export function removeCustomFileCopy(
    projectsFolder: string,
    projectId: string,
    workspaceId: string,
    file: CustomFile,
    repositoryIds: readonly string[] = [],
): boolean {
    const workspaceFolder = workspaceFolderOf(projectsFolder, projectId, workspaceId);
    if (!fs.existsSync(workspaceFolder)) return false;

    const rel = customFileRelativePath(file);
    const target = guardedFileTarget(workspaceFolder, rel);
    if (target === null) return false;
    const inRepository = isInRepositoryFolder(rel, repositoryIds);

    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(target);
    } catch {
        return false;
    }
    const managed = inRepository ? loadManaged(workspaceFolder) : null;
    if (managed !== null) {
        if (!stat.isFile() || !managed.has(rel)) return false;
    } else if (!stat.isFile() && !stat.isSymbolicLink()) {
        return false;
    }

    fs.rmSync(target);
    if (managed !== null) {
        managed.delete(rel);
        saveManaged(workspaceFolder, managed);
    }

    // Prune empty parents up to (not including) the workspace root — or, inside a repository, its folder.
    const pruneRoot = inRepository ? path.join(workspaceFolder, rel.split('/')[0]) : workspaceFolder;
    pruneEmptyParents(path.dirname(target), pruneRoot);
    return true;
}
