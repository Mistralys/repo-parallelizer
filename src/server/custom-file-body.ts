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
