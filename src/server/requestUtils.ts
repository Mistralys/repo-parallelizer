import type { IncomingMessage, ServerResponse } from 'node:http';
import { CodedError, ConflictError, NotFoundError, VariableIssueError } from '../errors.js';

const BODY_LIMIT = 1 * 1024 * 1024; // 1 MB

/**
 * Reads the body of an IncomingMessage, enforces a 1 MB size limit, and
 * resolves with the parsed JSON object.  Rejects with a descriptive error
 * if the body exceeds the limit or contains malformed JSON.
 */
export function parseJsonBody(req: IncomingMessage): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let settled = false;

        function fail(err: Error): void {
            if (!settled) {
                settled = true;
                reject(err);
            }
        }

        req.on('data', (chunk: Buffer) => {
            if (settled) return;
            totalBytes += chunk.length;
            if (totalBytes > BODY_LIMIT) {
                // Destroy the stream so no further 'data' events fire.
                // We set `settled` before calling destroy() so the 'error'
                // event that some stream implementations emit on destroy does
                // not race against our own rejection.
                settled = true;
                req.destroy();
                reject(new Error(`Request body exceeds the 1 MB limit`));
                return;
            }
            chunks.push(chunk);
        });

        req.on('end', () => {
            if (settled) return;
            const raw = Buffer.concat(chunks).toString('utf8');
            try {
                resolve(JSON.parse(raw));
                settled = true;
            } catch {
                fail(new Error(`Invalid JSON body: ${raw.slice(0, 120)}`));
            }
        });

        req.on('error', (err: Error) => {
            fail(new Error(`Error reading request body: ${err.message}`));
        });
    });
}

/**
 * Writes a JSON response with the given HTTP status code.
 * Always sets `Content-Type: application/json`.
 */
export function sendJson(res: ServerResponse, status: number, data: unknown): void {
    const body = JSON.stringify(data);
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
    });
    res.end(body);
}

/**
 * Sends a JSON error response with the shape `{ error: string }`.
 */
export function sendError(res: ServerResponse, status: number, message: string): void {
    sendJson(res, status, { error: message });
}

/**
 * Sends a JSON error response with the shape `{ error, code?, issues? }` for a
 * caught error. The status comes from `errorStatus(err, fallback)`; the message
 * is the error's own message (or `defaultMessage` for a non-Error value);
 * `code` is included for a `CodedError` and `issues` for a `VariableIssueError`.
 */
export function sendErrorFrom(res: ServerResponse, err: unknown, fallback: number, defaultMessage: string): void {
    const body: { error: string; code?: string; issues?: VariableIssueError['issues'] } = {
        error: err instanceof Error ? err.message : defaultMessage,
    };
    if (err instanceof CodedError) body.code = err.code;
    if (err instanceof VariableIssueError) body.issues = err.issues;
    sendJson(res, errorStatus(err, fallback), body);
}

/**
 * Matches `url` against a `:named`-segment pattern (e.g. `/repos/:id/branches/:branch`)
 * and returns an object mapping each named segment to its captured value.
 * Returns `null` when the URL does not match the pattern.
 *
 * Only the **pathname** portion of the URL is compared — query strings and
 * trailing slashes on the pattern side are not supported.
 *
 * Examples:
 *   extractParams('/repos/:id', '/repos/42')         → { id: '42' }
 *   extractParams('/repos/:id', '/repos/42/extra')   → null
 *   extractParams('/repos/:id', '/other/42')         → null
 */
export function extractParams(
    pattern: string,
    url: string,
): Record<string, string> | null {
    // Strip query string from the incoming URL
    const pathname = url.split('?')[0];

    const patternSegments = pattern.split('/');
    const urlSegments = pathname.split('/');

    if (patternSegments.length !== urlSegments.length) {
        return null;
    }

    const params: Record<string, string> = {};

    for (let i = 0; i < patternSegments.length; i++) {
        const p = patternSegments[i];
        const u = urlSegments[i];

        if (p.startsWith(':')) {
            // Named parameter — capture the value
            const name = p.slice(1);
            params[name] = u;
        } else if (p !== u) {
            // Static segment mismatch
            return null;
        }
    }

    return params;
}

/**
 * Narrows an `unknown` value to an object (not null, not an array).
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Maps an error to an HTTP status: `NotFoundError` -> 404, any
 * `ConflictError` -> 409, everything else -> `fallback`.
 */
export function errorStatus(err: unknown, fallback: number): number {
    if (err instanceof NotFoundError) return 404;
    if (err instanceof ConflictError) return 409;
    return fallback;
}

/**
 * Parses the JSON request body as an object. Sends a 400 and returns
 * `undefined` when the body is missing, malformed or not a JSON object
 * (array, scalar, `null`); callers return immediately on `undefined` and
 * validate their own fields afterwards.
 */
export async function readObjectBody(
    req: IncomingMessage,
    res: ServerResponse,
): Promise<Record<string, unknown> | undefined> {
    let body: unknown;
    try {
        body = await parseJsonBody(req);
    } catch (err) {
        sendError(res, 400, err instanceof Error ? err.message : 'Invalid request body.');
        return undefined;
    }
    if (!isPlainObject(body)) {
        sendError(res, 400, 'Request body must be a JSON object.');
        return undefined;
    }
    return body;
}

/** Reads a JSON object body with one required string field; sends a 400 and returns `undefined` otherwise. */
export async function readStringField(
    req: IncomingMessage,
    res: ServerResponse,
    field: string,
): Promise<string | undefined> {
    const body = await readObjectBody(req, res);
    if (body === undefined) return undefined;
    const value = body[field];
    if (typeof value !== 'string') {
        sendError(res, 400, `Missing required field: ${field} (string).`);
        return undefined;
    }
    return value;
}
