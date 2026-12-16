/**
 * Shared parser and formatter for Git remote URLs.
 *
 * Understands the forms a repository remote can take in this application:
 * `https://[user@]host[:port]/path`, `ssh://[user@]host[:port]/path`,
 * SCP-style `[user@]host:path`, `file://` URLs and absolute local paths.
 * Anything else (including `ext::` style transports, plain `http`/`git`,
 * empty strings and strings containing whitespace or control characters)
 * yields `null`.
 *
 * Pure string handling; no filesystem or process access. Passwords are never
 * retained: a parsed URL carries at most a user name.
 */

/** The wire transport a remote URL uses. */
export type RemoteTransport = 'https' | 'ssh' | 'file';

/**
 * The syntactic form of a remote URL: a scheme URL (`https://…`, `ssh://…`,
 * `file://…`), SCP-style (`user@host:path`) or a bare absolute local path.
 */
export type RemoteStyle = 'url' | 'scp' | 'path';

/** A remote URL broken into its components. */
export interface ParsedRemoteUrl {
    transport: RemoteTransport;
    style: RemoteStyle;

    /** User name, when present. Never a password. */
    user?: string;

    /** Lowercased host; an empty string for `file` remotes. */
    host: string;

    /** Explicit port (`https` and `ssh://` URLs only). */
    port?: string;

    /**
     * Path portion exactly as written (including any `.git` suffix). Starts
     * with `/` for scheme URLs and absolute paths; for SCP it is the text
     * after the colon.
     */
    path: string;
}

// eslint-disable-next-line no-control-regex
const FORBIDDEN_CHARS_RE = /[\s\u0000-\u001f\u007f]/;
const SCP_RE = /^(?:([^@/:\s]+)@)?([A-Za-z0-9._-]+):(.*)$/;
const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):\/\//;

/**
 * Parses a remote URL.
 *
 * @param url - The remote URL to parse.
 * @returns The parsed components, or `null` for empty input, input containing
 *   whitespace/control characters, and any disallowed or unrecognised form.
 */
export function parseRemoteUrl(url: string): ParsedRemoteUrl | null {
    if (typeof url !== 'string' || url.length === 0) return null;
    if (FORBIDDEN_CHARS_RE.test(url)) return null;

    const schemeMatch = SCHEME_RE.exec(url);
    if (schemeMatch) {
        return parseSchemeUrl(url, schemeMatch[1].toLowerCase());
    }

    if (url.startsWith('/')) {
        return { transport: 'file', style: 'path', host: '', path: url };
    }

    const scp = SCP_RE.exec(url);
    if (!scp) return null;
    const [, user, host, path] = scp;
    // `ext::cmd` and similar: an empty or colon-led path is never a repository path.
    if (path.length === 0 || path.startsWith(':')) return null;
    // A leading '-' in user or host could be read as an option by ssh/git.
    if (user?.startsWith('-') || host.startsWith('-')) return null;

    const parsed: ParsedRemoteUrl = {
        transport: 'ssh',
        style: 'scp',
        host: host.toLowerCase(),
        path,
    };
    if (user !== undefined) parsed.user = user;
    return parsed;
}

function parseSchemeUrl(url: string, scheme: string): ParsedRemoteUrl | null {
    if (scheme !== 'https' && scheme !== 'ssh' && scheme !== 'file') return null;

    let u: URL;
    try {
        u = new URL(url);
    } catch {
        return null;
    }

    if (scheme === 'file') {
        return { transport: 'file', style: 'url', host: '', path: u.pathname };
    }

    const host = u.hostname.toLowerCase();
    if (host === '') return null;

    const parsed: ParsedRemoteUrl = { transport: scheme, style: 'url', host, path: u.pathname };
    if (u.username !== '') {
        try {
            parsed.user = decodeURIComponent(u.username);
        } catch {
            // Malformed percent-escape in userinfo: not a recognisable remote.
            return null;
        }
    }
    if (u.port !== '') parsed.port = u.port;
    return parsed;
}

/**
 * Serialises parsed components back to a URL string, in the same style they
 * were parsed from. `formatRemoteUrl(parseRemoteUrl(u))` reproduces `u` for
 * well-formed `https`, `ssh://` and SCP URLs (default ports and a missing
 * path on `https` aside).
 *
 * @param parsed - The components to serialise.
 */
export function formatRemoteUrl(parsed: ParsedRemoteUrl): string {
    const userinfo = parsed.user !== undefined ? `${encodeUserinfo(parsed)}@` : '';

    if (parsed.style === 'path') return parsed.path;
    if (parsed.transport === 'file') return `file://${parsed.path}`;
    if (parsed.style === 'scp') return `${userinfo}${parsed.host}:${parsed.path}`;

    const port = parsed.port !== undefined ? `:${parsed.port}` : '';
    return `${parsed.transport}://${userinfo}${parsed.host}${port}${parsed.path}`;
}

function encodeUserinfo(parsed: ParsedRemoteUrl): string {
    // SCP user names are literal; URL user names may need percent-encoding.
    const user = parsed.user ?? '';
    return parsed.style === 'scp' ? user : encodeURIComponent(user);
}

/**
 * Returns the host of an `https` or `ssh` remote (URL or SCP style), or
 * `null` for `file` remotes, local paths and unparseable input.
 *
 * @param url - The remote URL.
 */
export function extractRemoteHost(url: string): string | null {
    const parsed = parseRemoteUrl(url);
    if (parsed === null || parsed.transport === 'file') return null;
    return parsed.host;
}
