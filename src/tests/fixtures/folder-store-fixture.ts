/**
 * Shared fixture for the folder-store backend tests: builds a store folder BY
 * HAND (never through the serialiser), so hostile or hand-edited content can
 * be exercised exactly as a teammate's sync tool would deliver it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { FolderProjectStore } from '../../models/store/folder-project-store.js';
import { StoreLocalState } from '../../models/store/store-local-state.js';
import type { LocalRepositoryLookup } from '../../models/store/store.types.js';
import type { ProjectData } from '../../models/project/project.types.js';
import type { Repository } from '../../models/repository/repository.types.js';
import { createTempDirTracker, makeTestConfig } from '../test-helpers.js';

const makeTempDir = createTempDirTracker('paralizer-folder-store-test-');

export const STORE_ID = 'team';

export function repo(id: string, url = `https://example.com/org/${id}.git`): Repository {
    return { Id: id, Name: `Repo ${id}`, Url: url };
}

export interface FixtureOptions {
    repos?: Repository[];
    marker?: Record<string, unknown> | null;
    /** Skips creating the store folder at all. */
    missingRoot?: boolean;
}

export function makeFixture(options: FixtureOptions = {}) {
    const base = makeTempDir();
    const config = makeTestConfig(base);
    fs.mkdirSync(config.storageFolder, { recursive: true });
    const root = path.join(base, 'store-root');
    if (options.missingRoot !== true) fs.mkdirSync(root, { recursive: true });

    const marker = options.marker === undefined
        ? { Kind: 'paralizer-store', Id: STORE_ID, Name: 'Team', SchemaVersion: 1 }
        : options.marker;
    if (marker !== null && options.missingRoot !== true) {
        fs.mkdirSync(path.join(root, '.workspace', 'projects'), { recursive: true });
        fs.writeFileSync(path.join(root, '.workspace', 'store.json'), JSON.stringify(marker));
    }

    const repos: Repository[] = options.repos ?? [];
    const lookup = {
        list: () => repos.map((r) => ({ ...r })),
        getById: (id: string) => repos.find((r) => r.Id === id),
    } as unknown as LocalRepositoryLookup;
    const localState = new StoreLocalState(config.storageFolder, STORE_ID);
    const store = new FolderProjectStore({ id: STORE_ID, path: root }, localState, lookup, config);
    return { base, config, root, repos, lookup, localState, store };
}

export function projectDir(root: string, id: string): string {
    return path.join(root, '.workspace', 'projects', id);
}

/** Writes a project directory by hand: `json` is the raw `project.json` object, `files` are content files. */
export function handWriteProject(
    root: string,
    id: string,
    json: Record<string, unknown>,
    files: Record<string, string> = {},
): void {
    const dir = projectDir(root, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(json, null, 2));
    for (const [rel, content] of Object.entries(files)) {
        const target = path.join(dir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    }
}

/** A minimal valid `project.json` object in store-side IDs. */
export function storeProjectJson(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        SchemaVersion: 1,
        Id: id,
        Name: `Project ${id}`,
        Description: '',
        DateCreated: '2026-01-01T00:00:00.000Z',
        DateModified: '2026-01-01T00:00:00.000Z',
        Repositories: [],
        Workspaces: {
            STABLE: { Description: 'Stable', DateCreated: '2026-01-01T00:00:00.000Z', DateModified: '2026-01-01T00:00:00.000Z' },
        },
        ...extra,
    };
}

/** Project data (local IDs) as the manager would hand it to `write`. */
export function sampleProject(id: string, extra: Partial<ProjectData> = {}): ProjectData {
    return {
        Id: id,
        Name: `Project ${id}`,
        Description: '',
        DateCreated: '2026-01-01T00:00:00.000Z',
        DateModified: '2026-01-01T00:00:00.000Z',
        Repositories: [],
        Workspaces: {
            STABLE: { Description: 'Stable', DateCreated: '2026-01-01T00:00:00.000Z', DateModified: '2026-01-01T00:00:00.000Z' },
        },
        SchemaVersion: 1,
        ...extra,
    };
}

export function customFile(id: string, fileName: string, content: string, directory = '') {
    return {
        Id: id,
        Directory: directory,
        FileName: fileName,
        Label: `Label ${id}`,
        Description: '',
        Content: content,
        ListInAgents: false,
        DateModified: '2026-01-01T00:00:00.000Z',
    };
}

/** Recursive listing of relative file paths below `dir` (sorted, `/`-separated). */
export function tree(dir: string): string[] {
    const out: string[] = [];
    const walk = (current: string, rel: string): void => {
        if (!fs.existsSync(current)) return;
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const next = rel === '' ? entry.name : `${rel}/${entry.name}`;
            if (entry.isDirectory()) walk(path.join(current, entry.name), next);
            else out.push(next);
        }
    };
    walk(dir, '');
    return out.sort();
}
