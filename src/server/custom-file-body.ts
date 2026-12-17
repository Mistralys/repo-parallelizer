import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CustomFileInput } from '../models/project/custom-file.js';
import { sendError, readObjectBody } from './requestUtils.js';

/**
 * Parses and type-checks a custom file request body (shared by the project
 * and the workspace custom-file routes). Request bodies are camelCase
 * (`directory`, `fileName`, `label`, `description`, `content`, `listInAgents`).
 *
 * Sends a 400 and returns `undefined` when the shape is wrong; content rules
 * (paths, size, collisions) are enforced later by `ProjectManager`.
 */
export async function readCustomFileBody(
    req: IncomingMessage,
    res: ServerResponse,
): Promise<CustomFileInput | undefined> {
    const body = await readObjectBody(req, res);
    if (body === undefined) return undefined;

    const b = body as Record<string, unknown>;
    for (const key of ['fileName', 'label', 'content'] as const) {
        if (typeof b[key] !== 'string') {
            sendError(res, 400, `Missing required field: ${key} (string).`);
            return undefined;
        }
    }
    for (const key of ['directory', 'description'] as const) {
        if (b[key] !== undefined && typeof b[key] !== 'string') {
            sendError(res, 400, `Field ${key} must be a string.`);
            return undefined;
        }
    }
    if (b['listInAgents'] !== undefined && typeof b['listInAgents'] !== 'boolean') {
        sendError(res, 400, 'Field listInAgents must be a boolean.');
        return undefined;
    }

    return {
        Directory: (b['directory'] as string | undefined) ?? '',
        FileName: b['fileName'] as string,
        Label: b['label'] as string,
        Description: (b['description'] as string | undefined) ?? '',
        Content: b['content'] as string,
        ListInAgents: b['listInAgents'] === true,
    };
}

/** Parsed body of a custom-file transfer request. */
export interface CustomFileTransferBody {
    mode: 'copy' | 'move';
    /** The target owner's ID (`targetProjectId` or `targetWorkspaceId`, per route). */
    targetId: string;
    /** Optional new path parts for the target; absent keeps the source's. */
    overrides: { Directory?: string; FileName?: string };
}

/**
 * Parses and type-checks a transfer request body (shared by the project and
 * workspace transfer routes): `{ mode: 'copy'|'move', <targetKey>: string,
 * directory?: string, fileName?: string }`.
 *
 * Sends a 400 and returns `undefined` when the shape is wrong; level rules
 * and path validation are enforced by `ProjectManager.transferCustomFile`.
 */
export async function readCustomFileTransferBody(
    req: IncomingMessage,
    res: ServerResponse,
    targetKey: 'targetProjectId' | 'targetWorkspaceId',
): Promise<CustomFileTransferBody | undefined> {
    const body = await readObjectBody(req, res);
    if (body === undefined) return undefined;

    const b = body as Record<string, unknown>;
    if (b['mode'] !== 'copy' && b['mode'] !== 'move') {
        sendError(res, 400, 'Field mode must be "copy" or "move".');
        return undefined;
    }
    if (typeof b[targetKey] !== 'string' || (b[targetKey] as string).trim() === '') {
        sendError(res, 400, `Missing required field: ${targetKey} (string).`);
        return undefined;
    }
    for (const key of ['directory', 'fileName'] as const) {
        if (b[key] !== undefined && typeof b[key] !== 'string') {
            sendError(res, 400, `Field ${key} must be a string.`);
            return undefined;
        }
    }

    const overrides: { Directory?: string; FileName?: string } = {};
    if (b['directory'] !== undefined) overrides.Directory = b['directory'] as string;
    if (b['fileName'] !== undefined) overrides.FileName = b['fileName'] as string;
    return { mode: b['mode'], targetId: (b[targetKey] as string).trim(), overrides };
}

/** Parsed body of a template resolve request. */
export interface TemplateResolveBody {
    /** The project that would receive the copy (its store is the target store). */
    projectId: string;
    /** Optional replacements for the template's default path. */
    overrides: { directory?: string; fileName?: string };
}

/**
 * Parses and type-checks a template resolve request body:
 * `{ projectId: string, directory?: string, fileName?: string }`.
 *
 * Sends a 400 and returns `undefined` when the shape is wrong; path and
 * policy rules are enforced by `TemplateManager.resolveForUse`.
 */
export async function readTemplateResolveBody(
    req: IncomingMessage,
    res: ServerResponse,
): Promise<TemplateResolveBody | undefined> {
    const body = await readObjectBody(req, res);
    if (body === undefined) return undefined;

    const b = body as Record<string, unknown>;
    if (typeof b['projectId'] !== 'string' || b['projectId'].trim() === '') {
        sendError(res, 400, 'Missing required field: projectId (string).');
        return undefined;
    }
    for (const key of ['directory', 'fileName'] as const) {
        if (b[key] !== undefined && typeof b[key] !== 'string') {
            sendError(res, 400, `Field ${key} must be a string.`);
            return undefined;
        }
    }

    const overrides: { directory?: string; fileName?: string } = {};
    if (b['directory'] !== undefined) overrides.directory = b['directory'] as string;
    if (b['fileName'] !== undefined) overrides.fileName = b['fileName'] as string;
    return { projectId: b['projectId'].trim(), overrides };
}

/** Parsed body of a save-as-template request. */
export interface TemplateFromCustomFileBody {
    projectId: string;
    /** Absent for a project-level file. */
    workspaceId?: string;
    fileId: string;
}

/**
 * Parses and type-checks a save-as-template request body:
 * `{ projectId: string, workspaceId?: string, fileId: string }`.
 *
 * Sends a 400 and returns `undefined` when the shape is wrong; existence of
 * the project, workspace and file is checked by the route.
 */
export async function readTemplateFromCustomFileBody(
    req: IncomingMessage,
    res: ServerResponse,
): Promise<TemplateFromCustomFileBody | undefined> {
    const body = await readObjectBody(req, res);
    if (body === undefined) return undefined;

    const b = body as Record<string, unknown>;
    for (const key of ['projectId', 'fileId'] as const) {
        if (typeof b[key] !== 'string' || (b[key] as string).trim() === '') {
            sendError(res, 400, `Missing required field: ${key} (string).`);
            return undefined;
        }
    }
    if (b['workspaceId'] !== undefined && (typeof b['workspaceId'] !== 'string' || b['workspaceId'].trim() === '')) {
        sendError(res, 400, 'Field workspaceId must be a non-empty string.');
        return undefined;
    }

    return {
        projectId: (b['projectId'] as string).trim(),
        ...(b['workspaceId'] !== undefined ? { workspaceId: (b['workspaceId'] as string).trim() } : {}),
        fileId: (b['fileId'] as string).trim(),
    };
}

/** Parsed body of a from-template request (project and workspace level). */
export interface CustomFileFromTemplateBody {
    templateStoreId: string;
    templateId: string;
    /** Optional replacements for the template's default path. */
    overrides: { directory?: string; fileName?: string };
    /** The caller confirms the risk of an executable or auto-executing template (decision D3). */
    acknowledgeRisk: boolean;
}

/**
 * Parses and type-checks a from-template request body:
 * `{ templateStoreId: string, templateId: string, directory?: string,
 * fileName?: string, acknowledgeRisk?: boolean }`. There is deliberately no
 * `mode` field: the copy is the only way to use a template.
 *
 * Sends a 400 and returns `undefined` when the shape is wrong; policy, path
 * and risk rules are enforced by the route through `TemplateManager.resolveForUse`.
 */
export async function readCustomFileFromTemplateBody(
    req: IncomingMessage,
    res: ServerResponse,
): Promise<CustomFileFromTemplateBody | undefined> {
    const body = await readObjectBody(req, res);
    if (body === undefined) return undefined;

    const b = body as Record<string, unknown>;
    for (const key of ['templateStoreId', 'templateId'] as const) {
        if (typeof b[key] !== 'string' || (b[key] as string).trim() === '') {
            sendError(res, 400, `Missing required field: ${key} (string).`);
            return undefined;
        }
    }
    for (const key of ['directory', 'fileName'] as const) {
        if (b[key] !== undefined && typeof b[key] !== 'string') {
            sendError(res, 400, `Field ${key} must be a string.`);
            return undefined;
        }
    }
    if (b['acknowledgeRisk'] !== undefined && typeof b['acknowledgeRisk'] !== 'boolean') {
        sendError(res, 400, 'Field acknowledgeRisk must be a boolean.');
        return undefined;
    }

    const overrides: { directory?: string; fileName?: string } = {};
    if (b['directory'] !== undefined) overrides.directory = b['directory'] as string;
    if (b['fileName'] !== undefined) overrides.fileName = b['fileName'] as string;
    return {
        templateStoreId: (b['templateStoreId'] as string).trim(),
        templateId: (b['templateId'] as string).trim(),
        overrides,
        acknowledgeRisk: b['acknowledgeRisk'] === true,
    };
}
