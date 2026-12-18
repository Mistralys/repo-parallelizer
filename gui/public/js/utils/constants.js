/**
 * Shared GUI constants — Repo Parallelizer.
 *
 * Centralises values that must remain consistent across multiple views and
 * components. Import from here instead of re-declaring inline.
 *
 * @module utils/constants
 */

/**
 * The workspace ID that is always treated as the stable reference workspace.
 * This value is enforced at the storage layer and must never be changed here.
 *
 * @type {string}
 */
export const STABLE_WS_ID = 'STABLE';

/**
 * ID of the built-in (default) project store.
 *
 * Mirrors `DEFAULT_STORE_ID` in `src/models/store/store.types.ts`; the GUI has
 * no build step and cannot import across the GUI/server boundary.
 *
 * @type {string}
 */
export const DEFAULT_STORE_ID = 'default';

/**
 * Kebab-case ID rule: lowercase letters and digits in groups separated by
 * single hyphens. Mirrors `isValidKebabCase` in `src/utils/slug.ts`.
 *
 * @type {RegExp}
 */
export const KEBAB_CASE_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * Short application name used in browser tab titles.
 *
 * @type {string}
 */
export const APP_NAME_SHORT = 'Paralizer';

/**
 * Sentinel substring present in credential-missing error messages emitted by
 * the workspace and repository orchestrators.
 *
 * When a clone failure's error string contains this text the workspace detail
 * view surfaces a "Missing Credential" badge instead of the generic "No data"
 * error badge.
 *
 * Must remain in sync with the error message template in:
 *   src/orchestration/workspace-orchestrator.ts
 *   src/orchestration/repository-orchestrator.ts
 *
 * @type {string}
 */
export const CREDENTIAL_MISSING_SENTINEL = 'requires a credential for host';

/**
 * Sentinel substring present in the error emitted by workspace setup when a
 * project references a repository ID that is not registered in the repository
 * store (e.g. a connected store whose repositories are missing from the local
 * workspace configuration).
 *
 * Must remain in sync with the error message template in:
 *   src/orchestration/workspace-orchestrator.ts
 *
 * @type {string}
 */
export const REPOSITORY_UNREGISTERED_SENTINEL = 'does not exist in the repository store';
