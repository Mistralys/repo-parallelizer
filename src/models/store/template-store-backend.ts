/**
 * Persistence contract for the file templates of one store.
 *
 * `ProjectStoreBackend` extends this interface, so one backend per store serves
 * both projects and templates and templates inherit the store's status,
 * writability, path guarding and unavailability handling.
 *
 * Everything returned by a reader is validated; a template that fails
 * validation is excluded and reported as a {@link StoreProblem}.
 */
import type { FileTemplate } from '../template/file-template.js';
import type { StoreProblem } from './store.types.js';

/** Result of {@link TemplateStoreBackend.listTemplates}. */
export interface TemplateStoreListResult {
    templates: FileTemplate[];
    problems: StoreProblem[];
}

export interface TemplateStoreBackend {
    /** Lists the valid templates of this store (stable order). A store that cannot be read lists none. */
    listTemplates(): TemplateStoreListResult;

    /** Reads one template; `undefined` when absent, invalid, or the ID is invalid. */
    readTemplate(id: string): FileTemplate | undefined;

    /**
     * Creates or replaces a template (matched by `template.Id`).
     *
     * @throws {Error} If the template or its ID is invalid.
     * @throws {StoreReadOnlyError} If the store is not writable.
     */
    writeTemplate(template: FileTemplate): void;

    /**
     * Removes a template and any files it left behind.
     *
     * @throws {NotFoundError} If the template does not exist.
     * @throws {Error} If `id` is not a valid template ID.
     * @throws {StoreReadOnlyError} If the store is not writable.
     */
    removeTemplate(id: string): void;
}
