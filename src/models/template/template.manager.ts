/**
 * Template management across all project stores.
 *
 * Stateless like the other managers: every call re-reads from the stores
 * through the {@link StoreRegistry}. A template's store is chosen at creation
 * and never changes (decision D2): there is deliberately no move method.
 *
 * {@link TemplateManager.resolveForUse} is the single lookup half of using a
 * template. It reads the template once, applies the use policy, classifies the
 * final path and computes the risk-acknowledgement requirement (decision D3),
 * so the gate, the notices and the copy all consume one read.
 */
import { randomUUID } from 'node:crypto';
import { NotFoundError, StoreUnavailableError } from '../../errors.js';
import type { CustomFile } from '../project/custom-file.js';
import { joinRelativePath } from '../file-definition.js';
import { validateCustomFileInput, defaultLineEndingFor } from '../project/custom-file.js';
import { assertVariableUsage } from '../variables/variable-usage.js';
import { isBuiltinVariableName } from '../variables/builtin-variables.js';
import type { StoreRegistry } from '../store/store-registry.js';
import type { TemplateStoreBackend } from '../store/template-store-backend.js';
import { isUnavailableStoreStatus, type StoreSummary } from '../store/store.types.js';
import {
    classifyTemplateFile,
    validateFileTemplateInput,
    type FileTemplate,
    type FileTemplateInput,
    type TemplateRef,
    type TemplateUseResolution,
} from './file-template.js';
import { assertTemplateUsable, type TemplateCopyRule } from './template-policy.js';

/** The registry surface the manager needs (lets tests inject a fake). */
export type TemplateManagerRegistry = Pick<StoreRegistry, 'listStores' | 'getBackend' | 'runOwnWrite'>;

/** A template in the merged list, with the store it lives in and its risk flags. */
export interface TemplateListEntry extends FileTemplate {
    StoreId: string;
    StoreName: string;
    /** The template's default path is a script (shebang or executable extension). */
    Executable: boolean;
    /** The template's default path is auto-executing tool configuration. */
    AutoExecuting: boolean;
}

/** A store skipped by {@link TemplateManager.list} because it cannot be read. */
export interface UnavailableTemplateStore {
    storeId: string;
    storeName: string;
    status: string;
}

/** Result of {@link TemplateManager.list}. */
export interface TemplateListResult {
    templates: TemplateListEntry[];
    unavailableStores: UnavailableTemplateStore[];
}

/** Optional replacements for a template's default path. */
export interface TemplatePathOverrides {
    directory?: string;
    fileName?: string;
}

/** A template mutation in a folder store, reported to the {@link TemplateMutationListener}. */
export interface TemplateMutationEvent {
    operation: 'create-template' | 'update-template' | 'delete-template';
    storeId: string;
    template: FileTemplate;
}

/**
 * Receives every successful template mutation in a folder store (templates
 * are shared content a user must be able to trace; the default store is
 * machine-local and not reported). The listener must not throw; a throwing one
 * is ignored so it can never fail the mutation.
 */
export type TemplateMutationListener = (event: TemplateMutationEvent) => void;

export class TemplateManager {
    /**
     * @param copyRule   Overrides the standing copy rule; for tests only.
     * @param onMutation Notified of template mutations in folder stores (audit trail).
     */
    constructor(
        private readonly registry: TemplateManagerRegistry,
        private readonly copyRule?: TemplateCopyRule,
        private readonly onMutation?: TemplateMutationListener,
    ) {}

    /**
     * Templates of all available stores (default store first), sorted by
     * store order then template order. Unavailable stores are skipped and
     * named in `unavailableStores`.
     */
    list(): TemplateListResult {
        const templates: TemplateListEntry[] = [];
        const unavailableStores: UnavailableTemplateStore[] = [];
        for (const summary of this.registry.listStores()) {
            if (isUnavailableStoreStatus(summary.status)) {
                unavailableStores.push({ storeId: summary.storeId, storeName: summary.name, status: summary.status });
                continue;
            }
            const backend = this.registry.getBackend(summary.storeId);
            if (backend === undefined) continue;
            templates.push(...this.entriesOf(backend, summary));
        }
        return { templates, unavailableStores };
    }

    /**
     * Templates of one store, in store order, with store info and risk flags.
     *
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    listInStore(storeId: string): TemplateListEntry[] {
        const { backend, summary } = this.requireAvailableBackend(storeId);
        return this.entriesOf(backend, summary);
    }

    /**
     * Reads one template.
     *
     * @throws {NotFoundError} If the store or the template does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     */
    get(ref: TemplateRef): FileTemplate {
        const template = this.requireAvailableBackend(ref.storeId).backend.readTemplate(ref.templateId);
        if (template === undefined) {
            throw new NotFoundError(`Template "${ref.templateId}" does not exist in store "${ref.storeId}".`);
        }
        return template;
    }

    /**
     * Creates a template in the given store.
     *
     * @throws {Error} If the input is invalid.
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     * @throws {StoreReadOnlyError} If the store is not writable.
     */
    create(storeId: string, input: FileTemplateInput): FileTemplate {
        return this.createWith(storeId, input, true);
    }

    /** Shared body of `create`; `applyLineEndingDefault` is off for copies of a custom file. */
    private createWith(storeId: string, input: FileTemplateInput, applyLineEndingDefault: boolean): FileTemplate {
        const { backend, summary } = this.requireAvailableBackend(storeId);
        const valid = validateFileTemplateInput(input);
        assertVariableUsage(valid.Content, isBuiltinVariableName);
        const template = this.build(randomUUID(), {
            ...valid,
            ...(applyLineEndingDefault && valid.LineEnding === undefined ? { LineEnding: defaultLineEndingFor(valid.FileName) } : {}),
        });
        this.registry.runOwnWrite(storeId, () => backend.writeTemplate(template));
        this.notify(summary, 'create-template', template);
        return template;
    }

    /**
     * Replaces a template's editable fields. The store and ID are kept.
     *
     * @throws {Error} If the input is invalid.
     * @throws {NotFoundError} If the store or the template does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     * @throws {StoreReadOnlyError} If the store is not writable.
     */
    update(ref: TemplateRef, input: FileTemplateInput): FileTemplate {
        const { backend, summary } = this.requireAvailableBackend(ref.storeId);
        if (backend.readTemplate(ref.templateId) === undefined) {
            throw new NotFoundError(`Template "${ref.templateId}" does not exist in store "${ref.storeId}".`);
        }
        const valid = validateFileTemplateInput(input);
        assertVariableUsage(valid.Content, isBuiltinVariableName);
        const stored = backend.readTemplate(ref.templateId);
        const template = this.build(ref.templateId, {
            ...valid,
            ...(valid.LineEnding === undefined && stored?.LineEnding !== undefined ? { LineEnding: stored.LineEnding } : {}),
        });
        this.registry.runOwnWrite(ref.storeId, () => backend.writeTemplate(template));
        this.notify(summary, 'update-template', template);
        return template;
    }

    /**
     * Removes a template and returns the removed definition.
     *
     * @throws {NotFoundError} If the store or the template does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     * @throws {StoreReadOnlyError} If the store is not writable.
     */
    remove(ref: TemplateRef): FileTemplate {
        const removed = this.get(ref);
        const { backend, summary } = this.requireAvailableBackend(ref.storeId);
        this.registry.runOwnWrite(ref.storeId, () => backend.removeTemplate(ref.templateId));
        this.notify(summary, 'delete-template', removed);
        return removed;
    }

    /**
     * Saves a custom file as a new template in the given store. The template
     * gets a fresh ID and carries no reference back to the file.
     *
     * @throws {Error} If the file's fields are not valid template input.
     * @throws {NotFoundError} If the store does not exist.
     * @throws {StoreUnavailableError} If the store cannot be read.
     * @throws {StoreReadOnlyError} If the store is not writable.
     */
    createFromCustomFile(storeId: string, file: CustomFile): FileTemplate {
        return this.createWith(storeId, {
            Directory: file.Directory,
            FileName: file.FileName,
            Label: file.Label,
            Description: file.Description,
            Content: file.Content,
            ListInAgents: file.ListInAgents,
            ...(file.LineEnding !== undefined ? { LineEnding: file.LineEnding } : {}),
        }, false);
    }

    /**
     * Resolves a template for one copy: applies the use policy, reads the
     * template exactly once, computes the final path (template defaults
     * replaced by the overrides) and classifies it once.
     *
     * `riskAcknowledgementRequired` is the sole definition of decision D3: the
     * template comes from a folder store and is executable or auto-executing
     * on the final path. The default store never requires it.
     *
     * @param targetStoreId The store of the project that receives the copy.
     * @throws {Error} If the policy refuses the use, or the final path is invalid.
     * @throws {NotFoundError} If the store or the template does not exist.
     * @throws {StoreUnavailableError} If the template's store cannot be read.
     */
    resolveForUse(ref: TemplateRef, targetStoreId: string, pathOverrides: TemplatePathOverrides = {}): TemplateUseResolution {
        const { crossStore } = assertTemplateUsable({
            templateStoreId: ref.storeId,
            targetStoreId,
            mode: 'copy',
        }, this.copyRule);
        const { backend, summary } = this.requireAvailableBackend(ref.storeId);
        const template = backend.readTemplate(ref.templateId);
        if (template === undefined) {
            throw new NotFoundError(`Template "${ref.templateId}" does not exist in store "${ref.storeId}".`);
        }

        const finalPath = validateCustomFileInput({
            Directory: pathOverrides.directory ?? template.Directory,
            FileName: pathOverrides.fileName ?? template.FileName,
            Label: template.Label,
            Description: template.Description,
            Content: template.Content,
            ListInAgents: template.ListInAgents,
        }, []);
        assertVariableUsage(finalPath.Content, isBuiltinVariableName);
        const flags = classifyTemplateFile(joinRelativePath(finalPath.Directory, finalPath.FileName), template.Content);
        return {
            template,
            directory: finalPath.Directory,
            fileName: finalPath.FileName,
            crossStore,
            executable: flags.executable,
            autoExecuting: flags.autoExecuting,
            riskAcknowledgementRequired:
                summary.kind === 'folder' && (flags.executable || flags.autoExecuting),
        };
    }

    private entriesOf(backend: TemplateStoreBackend, summary: StoreSummary): TemplateListEntry[] {
        return backend.listTemplates().templates.map((template) => {
            const flags = classifyTemplateFile(joinRelativePath(template.Directory, template.FileName), template.Content);
            return {
                ...template,
                StoreId: summary.storeId,
                StoreName: summary.name,
                Executable: flags.executable,
                AutoExecuting: flags.autoExecuting,
            };
        });
    }

    private notify(summary: StoreSummary, operation: TemplateMutationEvent['operation'], template: FileTemplate): void {
        if (this.onMutation === undefined || summary.kind !== 'folder') return;
        try {
            this.onMutation({ operation, storeId: summary.storeId, template });
        } catch {
            // An audit failure must never fail the mutation.
        }
    }

    private build(id: string, input: FileTemplateInput): FileTemplate {
        return { Id: id, ...input, DateModified: new Date().toISOString() };
    }

    private requireAvailableBackend(storeId: string): { backend: TemplateStoreBackend; summary: StoreSummary } {
        const summary = this.registry.listStores().find((store) => store.storeId === storeId);
        if (summary === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        if (isUnavailableStoreStatus(summary.status)) {
            throw new StoreUnavailableError(
                `Store "${storeId}" is unavailable at "${summary.rootPath}" (status: ${summary.status}).`,
            );
        }
        const backend = this.registry.getBackend(storeId);
        if (backend === undefined) {
            throw new NotFoundError(`Store "${storeId}" does not exist.`);
        }
        return { backend, summary };
    }
}
