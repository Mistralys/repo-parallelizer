/**
 * Shared custom-file owner stub for the project and workspace route tests.
 *
 * `makeMockCustomFileOwner()` returns a fake of the `ProjectManager` methods the
 * custom-file transfer and from-template routes call, with the real methods'
 * observable error contract: `NotFoundError` for an unknown project, workspace
 * or file, a plain `Error` (-> 400) for a move onto the same owner or an
 * invalid file name. It records every transfer and every created copy so tests
 * can assert on the arguments the routes passed.
 *
 * **Exports**
 * - `STORED_FILE` / `makeStoredCustomFile(id, over?)` — a stored custom file value.
 * - `makeMockCustomFileOwner(opts?)` — the manager fake plus its call records.
 * - `makeStubTemplateManager(resolution?)` — a `resolveForUse` stub for from-template routes.
 *
 * **Consumers**
 * - `src/server/__tests__/routes/projects.test.ts`
 * - `src/server/__tests__/routes/workspaces.test.ts`
 */
import { ConflictError, NotFoundError } from '../../../errors.js';

/** A stored custom file as the routes serialise it. */
export const STORED_FILE = {
    Id: 'f1', Directory: '', FileName: 'a.txt', Label: 'A', Description: '', Content: 'x',
    ListInAgents: false, DateModified: '2026-01-01T00:00:00.000Z',
};

/** Builds a stored custom file, overriding any field. */
export function makeStoredCustomFile(id: string, over: Record<string, unknown> = {}): typeof STORED_FILE {
    return { ...STORED_FILE, Id: id, ...over };
}

/** An owner reference as `ProjectManager` takes it. */
export type MockOwner = { kind: 'project'; projectId: string } | { kind: 'workspace'; projectId: string; workspaceId: string };

export interface TransferCall {
    source: MockOwner;
    fileId: string;
    target: MockOwner;
    mode: string;
    overrides: { Directory?: string; FileName?: string };
}

export interface MockCustomFileOwnerOptions {
    /** Project IDs that exist; default `['proj-a', 'a', 'b']`. */
    projects?: string[];
    /** Workspace IDs that exist in every known project; default `['DEV', 'TEST']`. */
    workspaces?: string[];
}

/** Fake of the `ProjectManager` owner-level methods plus their call records. */
export function makeMockCustomFileOwner(opts: MockCustomFileOwnerOptions = {}) {
    const projects = opts.projects ?? ['proj-a', 'a', 'b'];
    const workspaces = opts.workspaces ?? ['DEV', 'TEST'];
    const transfers: TransferCall[] = [];
    const created: Array<{ template: unknown; owner: MockOwner; location: { directory: string; fileName: string } }> = [];

    const guard = (owner: MockOwner): void => {
        if (!projects.includes(owner.projectId)) {
            throw new NotFoundError(`Project "${owner.projectId}" does not exist.`);
        }
        if (owner.kind === 'workspace' && !workspaces.includes(owner.workspaceId)) {
            throw new NotFoundError(`Workspace "${owner.workspaceId}" does not exist.`);
        }
    };
    const sameOwner = (a: MockOwner, b: MockOwner): boolean =>
        a.kind === b.kind && a.projectId === b.projectId
        && (a.kind === 'project' || (b.kind === 'workspace' && a.workspaceId === b.workspaceId));

    return {
        transfers,
        created,
        getStoreIdOf(projectId: string): string {
            guard({ kind: 'project', projectId });
            return 'default';
        },
        listWorkspaceCustomFiles(projectId: string, workspaceId: string) {
            guard({ kind: 'workspace', projectId, workspaceId });
            return [STORED_FILE];
        },
        transferCustomFile(source: MockOwner, fileId: string, target: MockOwner, mode: string, overrides: TransferCall['overrides']) {
            transfers.push({ source, fileId, target, mode, overrides });
            guard(source);
            guard(target);
            if (fileId !== 'f1') throw new NotFoundError(`Custom file "${fileId}" does not exist in the source.`);
            if (mode === 'move' && sameOwner(source, target)) throw new Error('Choose a different target to move the file to.');
            if (overrides.FileName === 'bad/../name') throw new Error('Invalid file name.');
            const file = makeStoredCustomFile('f2', { FileName: overrides.FileName ?? STORED_FILE.FileName });
            return mode === 'move' ? { created: file, removed: STORED_FILE } : { created: file };
        },
        createCustomFileFromTemplate(
            template: { Content?: string },
            owner: MockOwner,
            location: { directory: string; fileName: string },
        ) {
            created.push({ template, owner, location });
            guard(owner);
            if (location.fileName === 'clash') throw new Error('Another custom file already uses the path "clash".');
            return makeStoredCustomFile('f3', { Directory: location.directory, FileName: location.fileName, Content: template.Content ?? '' });
        },
    };
}

/** Flags a stubbed template resolution can override. */
export interface StubResolution {
    directory?: string;
    fileName?: string;
    crossStore?: boolean;
    executable?: boolean;
    autoExecuting?: boolean;
    riskAcknowledgementRequired?: boolean;
    /** Throws this from `resolveForUse` instead (e.g. a `StoreUnavailableError` for a 409). */
    throws?: Error;
}

/** A `TemplateManager` stub whose `resolveForUse` answers a fixed resolution or throws. */
export function makeStubTemplateManager(resolution: StubResolution = {}) {
    const calls: unknown[][] = [];
    return {
        calls,
        resolveForUse(...args: unknown[]) {
            calls.push(args);
            if (resolution.throws) throw resolution.throws;
            return {
                template: { Id: 't1', Content: 'TEMPLATE', Label: 'T', Description: '', ListInAgents: false, Directory: '', FileName: 'a.txt', DateModified: 'now' },
                directory: resolution.directory ?? '',
                fileName: resolution.fileName ?? 'a.txt',
                crossStore: resolution.crossStore ?? false,
                executable: resolution.executable ?? false,
                autoExecuting: resolution.autoExecuting ?? false,
                riskAcknowledgementRequired: resolution.riskAcknowledgementRequired ?? false,
            };
        },
    };
}

/** Convenience: a store-offline conflict for 409 tests. */
export function makeConflict(message = 'Store is offline.'): ConflictError {
    return new ConflictError(message);
}
