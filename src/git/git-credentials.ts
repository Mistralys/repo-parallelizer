/**
 * Utility functions for resolving and injecting credentials into git remote URLs.
 *
 * Token injection applies to HTTPS URLs only. SSH URLs (`git@...`) are left
 * unchanged because SSH authentication is handled by the SSH agent or key — not
 * by inline tokens.
 *
 * ## Credential resolution pipeline
 *
 * The intended call sequence for authenticated git operations is:
 *
 * 1. **{@link resolveCredential}** — given a repository URL and the configured
 *    credential array, returns the matching {@link GitCredentialEntry}, a typed
 *    mismatch, or `null`.
 * 2. **{@link injectCredentialToken}** — for a `token` credential, embed the
 *    token into the URL as the WHATWG URL username.
 *
 * Callers should normally use `resolveRemoteAccess()` (`orchestration/remote-auth.ts`),
 * which performs this whole sequence and adds the SSH environment.
 *
 */

import type { GitCredentialEntry, GitCredentialKind } from '../config/config.types.js';
import { parseRemoteUrl } from './remote-url.js';

/**
 * Extracts the hostname from an HTTPS git URL.
 *
 * @param url - The remote URL to inspect (e.g. "https://github.com/org/repo.git").
 * @returns The hostname string (e.g. "github.com"), or `null` when the URL is
 *   not a valid HTTPS URL (SSH, malformed, or empty).
 */
export function extractHost(url: string): string | null {
    const parsed = parseRemoteUrl(url);
    if (parsed === null || parsed.transport !== 'https') return null;
    return parsed.host || null;
}

/**
 * Case-insensitive hostname equality. Hostnames are not case-sensitive (RFC 4343),
 * and `extractHost()` always returns a lowercased hostname (WHATWG URL parser
 * behaviour) while a stored `GitCredentialEntry.host` is only ever trimmed — so a
 * plain `===` comparison would silently never match a credential host typed with
 * different casing (e.g. "GitHub.com").
 *
 * @param a - A hostname to compare.
 * @param b - The other hostname to compare.
 * @returns Whether `a` and `b` are the same hostname, ignoring case.
 */
export function hostsEqual(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
}

/**
 * Why an explicitly referenced credential cannot be used for a URL.
 *
 * - `host` — the credential's host differs from the URL's host.
 * - `transport` — the credential kind does not fit the URL's transport
 *   (a `token` credential for an SSH URL, or an `ssh` credential for an
 *   HTTPS URL).
 */
export type CredentialMismatchReason = 'host' | 'transport';

/**
 * Outcome of {@link resolveCredential}.
 *
 * - `{ credential }` — the credential to use.
 * - `{ mismatch }` — an explicit credential ID was found but does not fit the
 *   URL; the credential is reported so callers can name both sides in a message.
 * - `null` — nothing resolves (stale ID, no match, ambiguous, or a URL that
 *   needs no credential).
 */
export type CredentialResolution =
    | { credential: GitCredentialEntry }
    | { mismatch: { credential: GitCredentialEntry; reason: CredentialMismatchReason } }
    | null;

/**
 * Resolves the credential to use for a given repository URL.
 *
 * The credential kind follows the URL's transport: `token` credentials serve
 * HTTPS URLs, `ssh` credentials serve SCP-style and `ssh://` URLs.
 *
 * Resolution strategy:
 *
 * 1. **Explicit ID (`credentialId` provided):** Looks up the entry by `id`;
 *    `null` for a stale reference. The entry is then checked against the URL:
 *    a kind that does not fit the transport yields a `transport` mismatch, a
 *    differing host a `host` mismatch. Transport is checked first.
 * 2. **Auto-selection (`credentialId` omitted):** Filters `credentials` by the
 *    kind matching the URL's transport and by host (via {@link hostsEqual}).
 *    - Exactly one match → that entry.
 *    - Zero matches → `null`.
 *    - Multiple matches → `null` (ambiguous within that transport; the user
 *      must assign a `CredentialId` to the repository explicitly).
 *
 * URLs without a credential-bearing transport (`file`, local paths,
 * unparseable input) auto-resolve to `null`; an explicit ID is returned as-is.
 *
 * @param url          - The repository's remote URL.
 * @param credentials  - The full array of configured credential entries.
 * @param credentialId - Optional explicit credential ID to look up.
 * @returns A {@link CredentialResolution}.
 */
export function resolveCredential(
    url: string,
    credentials: GitCredentialEntry[],
    credentialId?: string,
): CredentialResolution {
    const parsed = parseRemoteUrl(url);
    const wantedKind: GitCredentialKind | null =
        parsed === null || parsed.transport === 'file'
            ? null
            : parsed.transport === 'https' ? 'token' : 'ssh';

    if (credentialId !== undefined) {
        const credential = credentials.find((c) => c.id === credentialId);
        if (credential === undefined) return null;
        if (parsed === null || wantedKind === null) return { credential };
        if (credential.kind !== wantedKind) {
            return { mismatch: { credential, reason: 'transport' } };
        }
        if (!hostsEqual(credential.host, parsed.host)) {
            return { mismatch: { credential, reason: 'host' } };
        }
        return { credential };
    }

    if (parsed === null || wantedKind === null || parsed.host === '') return null;

    const matches = credentials.filter(
        (c) => c.kind === wantedKind && hostsEqual(c.host, parsed.host),
    );
    return matches.length === 1 ? { credential: matches[0] } : null;
}

/**
 * Injects a single token into an HTTPS URL as the userinfo component.
 *
 * Accepts a pre-resolved token string directly (obtained from a
 * {@link GitCredentialEntry} via {@link resolveCredential}) and embeds it as
 * the WHATWG URL username. No string concatenation is used — special characters
 * in the token are automatically percent-encoded by the URL serialiser.
 *
 * The token is written as the WHATWG URL username only (no password component)
 * since Personal Access Tokens are typically passed in the username field.
 *
 * @param url   - The remote URL to modify.
 * @param token - The credential token to inject.
 * @returns The URL with the token injected, or the original URL unchanged for
 *   non-HTTPS or malformed URLs.
 */
export function injectCredentialToken(url: string, token: string): string {
    const host = extractHost(url);
    if (host === null) return url;

    try {
        const parsed = new URL(url);
        parsed.username = token;
        parsed.password = '';
        return parsed.toString();
    } catch {
        return url;
    }
}

/**
 * Returns `true` when the URL contains an embedded username (and optional password)
 * in the userinfo section (e.g. `https://token@github.com/...`).
 *
 * Always returns `false` for non-HTTPS or malformed URLs.
 *
 * @param url - The URL to inspect.
 */
export function hasEmbeddedCredentials(url: string): boolean {
    if (!url) return false;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:') return false;
        return parsed.username !== '';
    } catch {
        return false;
    }
}

/**
 * Redacts embedded HTTPS credentials from a URL or arbitrary string (e.g. a
 * git error message such as `"fatal: repository 'https://token@host/...' not found"`).
 *
 * Pure HTTPS URLs are sanitised via the WHATWG URL object (clean user/password
 * removal). All other inputs — non-HTTPS URLs, prose strings, and unparseable
 * values — fall through to a regex scrub that replaces any `https?://…@` pattern
 * with `https://***@`, preserving the host and path while redacting the token.
 *
 * @param input - The URL or string to sanitise.
 * @returns The sanitised string, or the original if no embedded credentials are
 *   found.
 */
export function stripEmbeddedCredentials(input: string): string {
    if (!input) return input;
    try {
        const parsed = new URL(input);
        if (parsed.protocol === 'https:') {
            parsed.username = '';
            parsed.password = '';
            return parsed.toString();
        }
        // Non-HTTPS valid URL (e.g. git:// or a prose string the WHATWG parser
        // accepted with a non-standard scheme like "fatal:") — fall through to
        // the regex scrub below to redact any embedded https credentials.
    } catch {
        // Not parseable as a URL — fall through to regex scrub.
    }
    // Scrub any embedded https credential patterns present in prose strings
    // (e.g. git error: "fatal: repository 'https://token@host/...' not found").
    return input.replace(/(https?:\/\/)[^@\s]*@/g, '$1***@');
}
