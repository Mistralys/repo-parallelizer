/**
 * Template use policy (decision D1): which stores a template may be used from.
 *
 * COPY: allowed from any available store into a project of any store. A copy
 * is a snapshot holding no reference, so disconnects, git sharing and project
 * moves cannot break it. LINK (a later milestone) will add a same-store rule.
 *
 * The rule lives in this one function so a later reversal is a local change.
 */

/** How a template is used. Widens when links are introduced. */
export type TemplateUseMode = 'copy';

/** Which stores a copy may cross. */
export type TemplateCopyRule = 'any-store' | 'same-store';

/** The standing rule for copies (D1). */
export const TEMPLATE_COPY_RULE: TemplateCopyRule = 'any-store';

export interface TemplateUseRequest {
    templateStoreId: string;
    targetStoreId: string;
    mode: TemplateUseMode;
}

export interface TemplateUseDecision {
    /** True when the template's store differs from the target's. */
    crossStore: boolean;
}

/**
 * @param copyRule Overridable for tests only; production callers use the standing rule.
 * @throws {Error} With a user-presentable message when the rule forbids the use.
 */
export function assertTemplateUsable(
    request: TemplateUseRequest,
    copyRule: TemplateCopyRule = TEMPLATE_COPY_RULE,
): TemplateUseDecision {
    if (request.mode !== 'copy') {
        throw new Error('Templates can only be copied.');
    }
    const crossStore = request.templateStoreId !== request.targetStoreId;
    if (crossStore && copyRule === 'same-store') {
        throw new Error(
            `The template lives in store "${request.templateStoreId}" and cannot be used in a project of store ` +
            `"${request.targetStoreId}": templates are only usable inside their own store.`,
        );
    }
    return { crossStore };
}
