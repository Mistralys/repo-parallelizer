import type { VariableIssue } from './models/variables/variable-issue.js';

/**
 * Thrown by manager-layer methods when a requested entity (project, repository,
 * workspace) does not exist.  Route handlers use `instanceof NotFoundError` to
 * distinguish 404 responses from other error categories (validation, protection).
 */
export class NotFoundError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'NotFoundError';
    }
}

/**
 * Base class for errors that map to HTTP 409 (the request conflicts with the
 * current state of a resource).  Subclasses are recognised by
 * `errorStatus()` via `instanceof ConflictError`, so new conflict errors need
 * no edit to the helper.
 */
export class ConflictError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ConflictError';
    }
}

/**
 * Thrown when a project store is registered but currently unreachable
 * (folder missing, drive unmounted).  Maps to HTTP 409.
 */
export class StoreUnavailableError extends ConflictError {
    constructor(message: string) {
        super(message);
        this.name = 'StoreUnavailableError';
    }
}

/**
 * Thrown when a write targets a store that is not writable (unsupported
 * schema version, path conflict, read-only status).  Maps to HTTP 409.
 */
export class StoreReadOnlyError extends ConflictError {
    constructor(message: string) {
        super(message);
        this.name = 'StoreReadOnlyError';
    }
}

/**
 * Thrown when a store operation collides with existing state (duplicate
 * project ID across stores, alias collision).  Maps to HTTP 409.
 */
export class StoreConflictError extends ConflictError {
    constructor(message: string) {
        super(message);
        this.name = 'StoreConflictError';
    }
}

/**
 * Base class for errors that carry a stable, machine-readable `code` so
 * clients (the GUI) never have to match on message text.  REST responses
 * built with `sendErrorFrom()` include the code.
 */
export class CodedError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = 'CodedError';
        this.code = code;
    }
}

/**
 * Thrown when the content of a custom file or template uses variable
 * commands incorrectly.  Carries every problem found as `issues`.
 */
export class VariableIssueError extends CodedError {
    readonly issues: VariableIssue[];

    constructor(message: string, issues: VariableIssue[]) {
        super('variable-usage', message);
        this.name = 'VariableIssueError';
        this.issues = issues;
    }
}

/**
 * Thrown when a save needs the caller's explicit risk acknowledgement
 * (the risk gate) and none was given.
 */
export class RiskAcknowledgementRequiredError extends CodedError {
    constructor(message: string) {
        super('risk-acknowledgement-required', message);
        this.name = 'RiskAcknowledgementRequiredError';
    }
}
