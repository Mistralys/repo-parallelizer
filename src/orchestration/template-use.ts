import type { CustomFile } from '../models/project/custom-file.js';
import type { CustomFileOwner, ProjectManager } from '../models/project/project.manager.js';
import type { TemplateManager } from '../models/template/template.manager.js';
import { RiskAcknowledgementRequiredError } from '../errors.js';

/** The notices a copy-from-template answer carries. */
export interface TemplateCopyNotices {
    executable: boolean;
    autoExecuting: boolean;
    crossStore: boolean;
}

/** Result of {@link copyTemplateIntoOwner}. */
export interface TemplateCopyResult {
    created: CustomFile;
    notices: TemplateCopyNotices;
}

/** A request to use (copy) a template into a project or workspace. */
export interface TemplateUseRequest {
    templateStoreId: string;
    templateId: string;
    /** Optional replacements for the template's default path. */
    overrides: { directory?: string; fileName?: string };
    /** The caller confirms the risk of an executable or auto-executing template (decision D3). */
    acknowledgeRisk: boolean;
}

/**
 * The shared core of the from-template REST routes and `paralizer templates
 * use`: resolves the template exactly once, enforces the risk gate
 * (decision D3) and copies the resolved template value into the target.
 *
 * The gate, the notices and the created file all derive from the single
 * `resolveForUse` result, so they can never disagree about the content.
 * Regeneration of the target's artefacts is the caller's job.
 *
 * @throws {RiskAcknowledgementRequiredError} When acknowledgement is required
 *   and missing; otherwise whatever `resolveForUse` or the custom-file add
 *   rules throw (unknown template/store/workspace, policy, validation,
 *   collision, limits).
 */
export function copyTemplateIntoOwner(
    templateManager: Pick<TemplateManager, 'resolveForUse'>,
    projectManager: Pick<ProjectManager, 'getStoreIdOf' | 'listWorkspaceCustomFiles' | 'createCustomFileFromTemplate'>,
    owner: CustomFileOwner,
    request: TemplateUseRequest,
): TemplateCopyResult {
    const targetStoreId = projectManager.getStoreIdOf(owner.projectId);
    // Fail for an unknown workspace before the template is read.
    if (owner.kind === 'workspace') {
        projectManager.listWorkspaceCustomFiles(owner.projectId, owner.workspaceId);
    }
    const resolution = templateManager.resolveForUse(
        { storeId: request.templateStoreId, templateId: request.templateId },
        targetStoreId,
        request.overrides,
    );
    if (resolution.riskAcknowledgementRequired && !request.acknowledgeRisk) {
        throw new RiskAcknowledgementRequiredError(
            'This template is executable or configures an auto-executing tool; ' +
            'set acknowledgeRisk to true to confirm the copy.',
        );
    }
    const created = projectManager.createCustomFileFromTemplate(
        resolution.template,
        owner,
        { directory: resolution.directory, fileName: resolution.fileName },
    );
    return {
        created,
        notices: {
            executable: resolution.executable,
            autoExecuting: resolution.autoExecuting,
            crossStore: resolution.crossStore,
        },
    };
}
