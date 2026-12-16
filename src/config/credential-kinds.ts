import type {
    GitCredentialEntry,
    GitCredentialKind,
    SshCredentialEntry,
    TokenCredentialEntry,
} from './config.types.js';
import { MAX_CREDENTIAL_SSH_USER_LENGTH, MAX_CREDENTIAL_TOKEN_LENGTH } from './config.constants.js';

/** Allowed shape of an SSH user name. */
export const SSH_USER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/** Transport a credential kind uses to reach a remote. */
export type CredentialTransport = 'https' | 'ssh';

/** Public (API-safe) form of a credential: no secret is ever exposed. */
export type PublicCredentialEntry = SshCredentialEntry | TokenCredentialEntry;

/** All known credential kinds, in display order. */
export const GIT_CREDENTIAL_KINDS: ReadonlyArray<GitCredentialKind> = ['token', 'ssh'];

/** Type guard for a known credential kind string. */
export function isGitCredentialKind(value: unknown): value is GitCredentialKind {
    return typeof value === 'string' && (GIT_CREDENTIAL_KINDS as ReadonlyArray<string>).includes(value);
}

/**
 * Masks a credential token for display in API responses.
 * Shows the last 4 characters of the token prefixed with `****`.
 * Tokens shorter than 4 characters are fully masked as `****`.
 */
export function maskToken(token: string): string {
    return token.length < 4 ? '****' : '****' + token.slice(-4);
}

/**
 * Behaviour of one credential kind. `parseFields()` validates and normalises
 * the kind-specific fields of a raw entry (the common `id`/`label`/`host` fields
 * are handled by the caller) and returns them; `toPublic()` returns the
 * API-safe form of a full entry.
 */
export interface CredentialKindDefinition<E extends GitCredentialEntry> {
    readonly kind: E['kind'];
    readonly transport: CredentialTransport;

    /**
     * @param raw - The raw entry object.
     * @param prefix - Error path prefix, e.g. `gitCredentials[2]`.
     * @throws {Error} `Configuration error: {prefix}.{field} ...` on invalid input.
     */
    parseFields(raw: Record<string, unknown>, prefix: string): Omit<E, 'id' | 'label' | 'host'>;

    toPublic(entry: E): PublicCredentialEntry;
}

const tokenKind: CredentialKindDefinition<TokenCredentialEntry> = {
    kind: 'token',
    transport: 'https',

    parseFields(raw, prefix) {
        const token = raw['token'];
        if (typeof token !== 'string' || token.trim() === '') {
            throw new Error(`Configuration error: ${prefix}.token must be a non-empty string.`);
        }
        if (token.length > MAX_CREDENTIAL_TOKEN_LENGTH) {
            throw new Error(
                `Configuration error: ${prefix}.token must not exceed ${MAX_CREDENTIAL_TOKEN_LENGTH} characters (got ${token.length}).`
            );
        }
        for (const field of ['sshUser', 'sshPort']) {
            if (raw[field] !== undefined) {
                throw new Error(`Configuration error: ${prefix}.${field} is not allowed on a token credential.`);
            }
        }
        return { kind: 'token', token: token.trim() };
    },

    toPublic(entry) {
        return { ...entry, token: maskToken(entry.token) };
    },
};

const sshKind: CredentialKindDefinition<SshCredentialEntry> = {
    kind: 'ssh',
    transport: 'ssh',

    parseFields(raw, prefix) {
        if (raw['token'] !== undefined) {
            throw new Error(`Configuration error: ${prefix}.token is not allowed on an ssh credential.`);
        }

        const result: Omit<SshCredentialEntry, 'id' | 'label' | 'host'> = { kind: 'ssh' };

        const sshUser = raw['sshUser'];
        if (sshUser !== undefined) {
            if (typeof sshUser !== 'string') {
                throw new Error(`Configuration error: ${prefix}.sshUser must be a string.`);
            }
            const trimmed = sshUser.trim();
            if (trimmed.length > MAX_CREDENTIAL_SSH_USER_LENGTH) {
                throw new Error(
                    `Configuration error: ${prefix}.sshUser must not exceed ${MAX_CREDENTIAL_SSH_USER_LENGTH} characters (got ${trimmed.length}).`
                );
            }
            if (!SSH_USER_PATTERN.test(trimmed)) {
                throw new Error(
                    `Configuration error: ${prefix}.sshUser must match ${SSH_USER_PATTERN.source}.`
                );
            }
            result.sshUser = trimmed;
        }

        const sshPort = raw['sshPort'];
        if (sshPort !== undefined) {
            if (typeof sshPort !== 'number' || !Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65_535) {
                throw new Error(`Configuration error: ${prefix}.sshPort must be an integer between 1 and 65535.`);
            }
            result.sshPort = sshPort;
        }

        return result;
    },

    toPublic(entry) {
        return { ...entry };
    },
};

/** Registry of credential kinds. */
export const CREDENTIAL_KINDS: { readonly token: CredentialKindDefinition<TokenCredentialEntry>; readonly ssh: CredentialKindDefinition<SshCredentialEntry> } = {
    token: tokenKind,
    ssh: sshKind,
};

/** Returns the public (secret-free) form of any credential entry. */
export function credentialToPublic(entry: GitCredentialEntry): PublicCredentialEntry {
    return entry.kind === 'ssh' ? sshKind.toPublic(entry) : tokenKind.toPublic(entry);
}
