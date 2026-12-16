import type { RemoteProbeResult } from '../git/git-remote.js';
import type { Repository } from '../models/repository/repository.types.js';

/**
 * Timeout applied to `cloneRepository()` calls in orchestrators.
 * Generous default to accommodate large repositories on slow connections.
 * Extract to `AppConfig` in a future phase if user-configurability is needed.
 */
export const CLONE_TIMEOUT_MS = 120_000;

/**
 * Timeout applied to `fetchAndGetStatus()` calls in orchestrators.
 * Shorter than clone timeout because fetches are incremental.
 */
export const FETCH_TIMEOUT_MS = 30_000;

/**
 * Timeout applied to `pushHead()` calls in orchestrators.
 * Pushes are typically small (a single commit touching a handful of
 * synced files), so this is shorter than `CLONE_TIMEOUT_MS` but allows more
 * headroom than `FETCH_TIMEOUT_MS` for a slow or congested remote.
 */
export const PUSH_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------
// Orchestration result types
// ---------------------------------------------------------------------------

/**
 * Per-repository outcome of a clone operation performed by an orchestrator.
 */
export interface OrchestrationRepoResult {
    /** The repository ID this outcome pertains to. */
    repositoryId: string;

    /** True when the operation completed without error. */
    success: boolean;

    /** Human-readable error description when `success` is false. */
    error?: string;
}

/**
 * Aggregate result returned by orchestration operations that act on
 * multiple repositories (e.g. workspace creation, addRepositoryToProject).
 */
export interface OrchestrationResult {
    /** Per-repository outcomes, one entry per repository processed. */
    results: OrchestrationRepoResult[];
}

// ---------------------------------------------------------------------------
// Repository orchestration result types
// ---------------------------------------------------------------------------

/**
 * Per-workspace clone outcome produced by `RepositoryOrchestrator.addRepositoryToProject()`.
 */
export interface WorkspaceCloneResult {
    /** The workspace ID this outcome pertains to. */
    workspaceId: string;

    /** True when the clone operation completed without error. */
    success: boolean;

    /** Human-readable error description when `success` is false. */
    error?: string;
}

/**
 * Aggregate result returned by `RepositoryOrchestrator.addRepositoryToProject()`.
 */
export interface AddRepositoryResult {
    /** Per-workspace clone outcomes, one entry per workspace processed. */
    workspaceResults: WorkspaceCloneResult[];
}

// ---------------------------------------------------------------------------
// Branch switch result types
// ---------------------------------------------------------------------------

/**
 * Per-repository outcome of a branch-switch operation.
 */
export interface BranchSwitchRepoResult {
    /** True when the branch switch completed without error. */
    success: boolean;

    /** True when the operation encountered a merge conflict. */
    conflict: boolean;

    /** Human-readable error description when `success` is false. */
    error?: string;
}

/**
 * Aggregate result returned by `BranchOrchestrator.switchBranches()`.
 * Keyed by repository ID so callers can look up individual outcomes directly.
 */
export interface BranchSwitchResult {
    /**
     * Per-repository branch-switch outcomes, keyed by repository ID.
     * Every repository included in `branchAssignments` will have an entry here.
     */
    results: Record<string, BranchSwitchRepoResult>;
}

// ---------------------------------------------------------------------------
// Remote re-point result types
// ---------------------------------------------------------------------------

/** Timeout applied to the optional post-re-point `git ls-remote` probe. */
export const REPOINT_PROBE_TIMEOUT_MS = 15_000;

/**
 * Addresses one local clone of a repository by ID, never by path: a workspace
 * clone (`{projectId}/{workspaceId}`) or the managed main folder.
 */
export type CloneTarget =
    | { kind: 'workspace'; projectId: string; workspaceId: string }
    | { kind: 'main' };

/** A clone of a repository and the state of its `origin`, as reported by `RemoteRepointOrchestrator.listClones()`. */
export interface CloneRemoteState {
    target: CloneTarget;

    /** Human-readable location: `{projectId}/{workspaceId}` or `main folder`. */
    location: string;

    /** The clone's `origin` URL, credential-stripped; `null` when it has no readable `origin`. */
    currentUrl: string | null;

    /** Whether `currentUrl` is equivalent to the repository's registered URL. */
    matches: boolean;
}

/** Outcome of re-pointing one clone. */
export interface CloneRepointResult {
    target: CloneTarget;
    location: string;

    /** `updated`: `origin` was rewritten; `unchanged`: already correct; `failed`: see `error`. */
    outcome: 'updated' | 'unchanged' | 'failed';

    /** Credential-stripped `origin` URL before the re-point (`null` when unreadable). */
    oldUrl: string | null;

    /** Credential-stripped `origin` URL after the re-point (the target URL for failed clones). */
    newUrl: string | null;

    /** Credential-stripped failure description when `outcome` is `failed`. */
    error?: string;
}

/** Aggregate result of `RemoteRepointOrchestrator.repointRepository()`. */
export interface RepointResult {
    /** One entry per clone, in enumeration order; a failing clone never aborts the rest. */
    clones: CloneRepointResult[];

    /** IDs of unavailable project stores whose projects could not be checked. */
    skippedStores: string[];

    /** Present only when `verify` was requested; credential-stripped. */
    probe?: RemoteProbeResult;
}

// ---------------------------------------------------------------------------
// Credential switch types
// ---------------------------------------------------------------------------

/** The URL parts a credential switch can change. */
export type CredentialSwitchUrlPart = 'transport' | 'user' | 'host' | 'port' | 'path';

/** Optional leading-prefix rewrite applied to the repository path (`from` is replaced by `to`). */
export interface CredentialSwitchPathRewrite {
    from: string;
    to: string;
}

/** One repository's planned credential switch. */
export interface CredentialSwitchRow {
    repositoryId: string;
    name: string;

    /** The registered URL, credential-stripped. */
    currentUrl: string;

    /** The URL the credential implies; `null` when the current URL cannot be parsed (`invalid`). */
    proposedUrl: string | null;

    /**
     * `ready`: the switch can be applied; `unchanged`: URL and credential already match;
     * `conflict`: the proposed URL duplicates another repository; `invalid`: the proposed URL is unsafe or unparseable.
     */
    status: 'ready' | 'unchanged' | 'conflict' | 'invalid';

    /** Exactly the differing parts between current and proposed URL (empty when the URL is unchanged). */
    urlChanges: CredentialSwitchUrlPart[];

    /** ID of the repository holding the duplicate URL, for `conflict` rows. */
    conflictWith?: string;
}

/** Preview of switching a set of repositories to one credential. */
export interface CredentialSwitchPreview {
    credentialId: string;
    rows: CredentialSwitchRow[];
}

/** Aggregate result of `CredentialSwitchOrchestrator.switchCredential()`. */
export interface CredentialSwitchResult {
    /** The updated repository record. */
    repository: Repository;

    /** Per-clone re-point outcomes (a failed clone does not roll back the registry change). */
    clones: CloneRepointResult[];

    /** IDs of unavailable project stores whose projects could not be checked. */
    skippedStores: string[];
}
