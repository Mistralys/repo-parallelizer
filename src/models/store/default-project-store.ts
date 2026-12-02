/**
 * The built-in project store: `{storageFolder}/projects-index.json` plus
 * `{storageFolder}/projects/{id}.json`.
 *
 * This is the persistence code formerly private to `ProjectManager`, with the
 * same files, bytes and index semantics. Machine-local state (`LastActivity`,
 * workspace `Notes`) lives inline in the project file.
 *
 * `ProjectManager` reaches this class through the store registry; it no longer
 * keeps its own copies of the index constants and helpers.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AppConfig } from '../../config/config.types.js';
import { readJsonFile, writeJsonFile, FileNotFoundError } from '../../storage/json-storage.js';
import { isValidKebabCase } from '../../utils/slug.js';
import { hasOwnKey } from '../../utils/own-property.js';
import { NotFoundError } from '../../errors.js';
import type { ProjectData, ProjectIndex } from '../project/project.types.js';
import type { ProjectStoreBackend, ProjectStoreListResult } from './project-store-backend.js';
import {
    DEFAULT_STORE_ID,
    type BackendStatus,
    type ProjectLocalState,
    type ProjectLocalStatePatch,
    type StoreKind,
} from './store.types.js';

const INDEX_FILE = 'projects-index.json';
const PROJECTS_SUBDIR = 'projects';
const SCHEMA_VERSION = 1;

export class DefaultProjectStore implements ProjectStoreBackend {
    readonly storeId = DEFAULT_STORE_ID;
    readonly kind: StoreKind = 'default';

    private readonly storageFolder: string;
    private readonly indexPath: string;
    private readonly projectsDir: string;

    constructor(config: Pick<AppConfig, 'storageFolder'>) {
        this.storageFolder = config.storageFolder;
        this.indexPath = path.join(config.storageFolder, INDEX_FILE);
        this.projectsDir = path.join(config.storageFolder, PROJECTS_SUBDIR);
    }

    // -------------------------------------------------------------------------
    // Private helpers
    // -------------------------------------------------------------------------

    private loadIndex(): ProjectIndex {
        try {
            return readJsonFile<ProjectIndex>(this.indexPath);
        } catch (err) {
            if (err instanceof FileNotFoundError) {
                return { Projects: [], SchemaVersion: SCHEMA_VERSION };
            }
            throw err;
        }
    }

    private saveIndex(index: ProjectIndex): void {
        writeJsonFile(this.indexPath, index);
    }

    /** Builds the project file path. The ID must already be validated. */
    private projectFilePath(id: string): string {
        return path.join(this.projectsDir, `${id}.json`);
    }

    private assertValidId(id: string, action: string): void {
        if (!isValidKebabCase(id)) {
            throw new Error(`Cannot ${action}: invalid project ID "${id}".`);
        }
    }

    private load(id: string): ProjectData | undefined {
        if (!isValidKebabCase(id)) {
            return undefined;
        }
        try {
            return readJsonFile<ProjectData>(this.projectFilePath(id));
        } catch (err) {
            if (err instanceof FileNotFoundError) {
                return undefined;
            }
            throw err;
        }
    }

    // -------------------------------------------------------------------------
    // ProjectStoreBackend
    // -------------------------------------------------------------------------

    list(): ProjectStoreListResult {
        return { entries: this.loadIndex().Projects, problems: [] };
    }

    has(id: string): boolean {
        if (!isValidKebabCase(id)) {
            return false;
        }
        return this.loadIndex().Projects.some((p) => p.Id === id) || fs.existsSync(this.projectFilePath(id));
    }

    read(id: string): ProjectData | undefined {
        return this.load(id);
    }

    /**
     * Saves the project file. A project whose file did not exist yet is added
     * to the index; for an existing one the index entry's `Name` is synced
     * when it differs (the index is rewritten only then).
     */
    write(data: ProjectData): void {
        this.assertValidId(data.Id, 'write project');
        const filePath = this.projectFilePath(data.Id);
        const isNew = !fs.existsSync(filePath);
        writeJsonFile(filePath, data);

        const index = this.loadIndex();
        const entry = index.Projects.find((p) => p.Id === data.Id);
        if (isNew) {
            if (!entry) {
                index.Projects.push({ Id: data.Id, Name: data.Name });
                this.saveIndex(index);
            }
        } else if (entry && entry.Name !== data.Name) {
            entry.Name = data.Name;
            this.saveIndex(index);
        }
    }

    readLocalState(id: string): ProjectLocalState {
        const project = this.load(id);
        const notes: Record<string, string> = {};
        if (project) {
            for (const [wid, ws] of Object.entries(project.Workspaces ?? {})) {
                if (typeof ws.Notes === 'string') {
                    notes[wid] = ws.Notes;
                }
            }
        }
        const state: ProjectLocalState = { Notes: notes };
        if (project?.LastActivity !== undefined) {
            state.LastActivity = project.LastActivity;
        }
        return state;
    }

    writeLocalState(id: string, patch: ProjectLocalStatePatch): void {
        this.assertValidId(id, 'write local state');
        const project = this.load(id);
        if (!project) {
            return;
        }

        let changed = false;

        if (patch.LastActivity !== undefined && project.LastActivity !== patch.LastActivity) {
            project.LastActivity = patch.LastActivity;
            changed = true;
        }

        if (patch.Notes) {
            // Deletions first so a re-key patch never reads its own write.
            const entries = Object.entries(patch.Notes);
            for (const [wid, note] of entries) {
                if (note === null && hasOwnKey(project.Workspaces, wid)) {
                    const ws = project.Workspaces[wid];
                    if (hasOwnKey(ws, 'Notes')) {
                        delete ws.Notes;
                        changed = true;
                    }
                }
            }
            for (const [wid, note] of entries) {
                if (typeof note === 'string' && hasOwnKey(project.Workspaces, wid)) {
                    const ws = project.Workspaces[wid];
                    if (ws.Notes !== note) {
                        ws.Notes = note;
                        changed = true;
                    }
                }
            }
        }

        if (changed) {
            writeJsonFile(this.projectFilePath(id), project);
        }
    }

    remove(id: string): void {
        this.assertValidId(id, 'remove project');
        const index = this.loadIndex();
        const entryIndex = index.Projects.findIndex((p) => p.Id === id);
        if (entryIndex === -1) {
            throw new NotFoundError(`Cannot remove: project with ID "${id}" does not exist.`);
        }

        const filePath = this.projectFilePath(id);
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }

        index.Projects.splice(entryIndex, 1);
        this.saveIndex(index);
    }

    rename(oldId: string, data: ProjectData): void {
        this.assertValidId(oldId, 'rename project');
        this.assertValidId(data.Id, 'rename project');

        const oldFilePath = this.projectFilePath(oldId);
        if (!fs.existsSync(oldFilePath)) {
            throw new NotFoundError(`Cannot rename: project with ID "${oldId}" does not exist.`);
        }
        const index = this.loadIndex();
        if (index.Projects.some((p) => p.Id === data.Id)) {
            throw new Error(`Cannot rename: a project with ID "${data.Id}" already exists.`);
        }

        // Write the new file first so no data is lost if the subsequent
        // delete or index write fails.
        writeJsonFile(this.projectFilePath(data.Id), data);
        fs.unlinkSync(oldFilePath);

        const entry = index.Projects.find((p) => p.Id === oldId);
        if (entry) {
            entry.Id = data.Id;
        }
        this.saveIndex(index);
    }

    describe(): BackendStatus {
        return {
            storeId: this.storeId,
            kind: this.kind,
            rootPath: this.storageFolder,
            status: 'ready',
            writable: true,
            problems: [],
        };
    }
}
