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
