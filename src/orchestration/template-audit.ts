/**
 * Audit trail of template mutations in folder stores: adapts the
 * {@link TemplateManager} mutation listener to the shared `store-audit` entry
 * format of the store orchestrator.
 */
import type { ErrorLogManager } from '../error-log/error-log.manager.js';
import type { TemplateMutationEvent, TemplateMutationListener } from '../models/template/template.manager.js';
import { appendStoreAudit } from './store-orchestrator.js';

const VERBS: Record<TemplateMutationEvent['operation'], string> = {
    'create-template': 'Created',
    'update-template': 'Updated',
    'delete-template': 'Deleted',
};

/** Builds the listener that writes one `store-audit` entry per template mutation. */
export function createTemplateAuditListener(errorLogManager: Pick<ErrorLogManager, 'append'>): TemplateMutationListener {
    return (event) => {
        const { template } = event;
        appendStoreAudit(
            errorLogManager,
            event.operation,
            event.storeId,
            `${VERBS[event.operation]} template "${template.Label}" (${template.Id}) in store "${event.storeId}".`,
            { TemplateId: template.Id, Label: template.Label, Directory: template.Directory, FileName: template.FileName },
        );
    };
}
