import type { CustomFile } from '../models/project/custom-file.js';
import type { CustomFileOwner, ProjectManager } from '../models/project/project.manager.js';
import type { TemplateManager } from '../models/template/template.manager.js';
import type { CustomFileFromTemplateBody } from './custom-file-body.js';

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

/**
 * The shared handler core of the from-template routes (project and workspace
 * level): resolves the template exactly once, enforces the risk gate
 * (decision D3) and copies the resolved template value into the target.
 *
 * The gate, the notices and the created file all derive from the single
 * `resolveForUse` result, so they can never disagree about the content.
 * Regeneration of the target's artefacts is the caller's job.
 *
 * @throws {Error} With status 400 semantics when acknowledgement is required
 *   and missing; otherwise whatever `resolveForUse` or the custom-file add
 *   rules throw (unknown template/store, policy, validation, collision, limits).
 */
export function copyTemplateIntoOwner(
    templateManager: TemplateManager,
    projectManager: ProjectManager,
    owner: CustomFileOwner,
    body: CustomFileFromTemplateBody,
): TemplateCopyResult {
    const targetStoreId = projectManager.getStoreIdOf(owner.projectId);
    // Fail with 404 for an unknown workspace before the template is read.
    if (owner.kind === 'workspace') {
        projectManager.listWorkspaceCustomFiles(owner.projectId, owner.workspaceId);
    }
    const resolution = templateManager.resolveForUse(
        { storeId: body.templateStoreId, templateId: body.templateId },
        targetStoreId,
        body.overrides,
    );
    if (resolution.riskAcknowledgementRequired && !body.acknowledgeRisk) {
        throw new Error(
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
