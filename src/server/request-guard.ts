import type { IncomingMessage } from 'node:http';

/** Result of {@link checkLocalRequest}: `null` when the request may proceed. */
export interface RequestRejection {
    status: 403 | 415;
    message: string;
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

/** Host names under which the loopback-bound server may legitimately be addressed. */
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost'];

function firstHeader(value: string | string[] | undefined): string | undefined {
    return Array.isArray(value) ? value[0] : value;
}

/**
 * Cross-site protection for the unauthenticated local API.
 *
 * The server binds to 127.0.0.1 only, but any web page the user visits can
 * still send requests to it. Three checks close that gap:
 *  - `Host` must be a loopback name with the server's own port (defeats DNS rebinding).
 *  - A state-changing request (POST/PUT/DELETE/PATCH) carrying an `Origin`
 *    header must come from the app's own origin (defeats cross-site writes).
 *  - A state-changing request must declare `Content-Type: application/json`,
 *    which a cross-site "simple" request cannot do without a CORS preflight
 *    (which this server never grants).
 *
 * @param req  Incoming request.
 * @param port TCP port the server is listening on.
 * @returns `null` when the request is acceptable, otherwise the rejection to send.
 */
export function checkLocalRequest(req: IncomingMessage, port: number): RequestRejection | null {
    const headers = req.headers ?? {};
    const allowedHosts = LOOPBACK_HOSTS.map((h) => `${h}:${port}`);

    const host = firstHeader(headers.host)?.toLowerCase();
    if (host === undefined || !allowedHosts.includes(host)) {
        return { status: 403, message: 'Forbidden: unexpected Host header.' };
    }

    const method = (req.method ?? 'GET').toUpperCase();
    if (!STATE_CHANGING_METHODS.has(method)) {
        return null;
    }

    const origin = firstHeader(headers.origin);
    if (origin !== undefined && !allowedHosts.some((h) => origin.toLowerCase() === `http://${h}`)) {
        return { status: 403, message: 'Forbidden: cross-origin request.' };
    }

    const contentType = firstHeader(headers['content-type']);
    const mediaType = contentType?.split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
        return { status: 415, message: 'Unsupported Media Type: Content-Type must be application/json.' };
    }

    return null;
}
