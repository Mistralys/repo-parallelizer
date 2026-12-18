/**
 * Workspace custom files section — Repo Parallelizer GUI.
 *
 * Files written into this one workspace's folder (for example a marker that
 * identifies a development workspace). Project-wide files, which go into every
 * workspace, are managed on the project page. Mounted by `workspace-detail.js`
 * below the workspace directives.
 *
 * The list is fetched on its own and this section re-renders only its own
 * body after a mutation, so the host view never re-renders. The list, editor
 * and delete flow are the shared ones from `project-custom-files.js`, bound to
 * the workspace endpoints through a {@link CustomFilesScope}.
 *
 * @module workspace-custom-files
 */

import { api } from '../api.js';
import { normaliseWorkspace } from '../utils/normalise.js';
import { buildCustomFilesSection } from './project-custom-files.js';

/**
 * Build the "Workspace custom files" section.
 *
 * @param {string} projectId
 * @param {string} wid - Workspace ID.
 * @returns {HTMLElement} The section; its content is filled in once loaded.
 */
export function buildWorkspaceCustomFilesSection(projectId, wid) {
    const section = document.createElement('section');
    section.className = 'workspace-custom-files-section';

    const heading = document.createElement('h3');
    heading.className = 'workspace-custom-files-heading';
    heading.textContent = 'Workspace custom files';
    section.appendChild(heading);

    const body = document.createElement('div');
    body.className = 'workspace-custom-files-body';
    body.textContent = 'Loading custom files…';
    section.appendChild(body);

    const scope = {
        intro:
            `Files listed here are written into the ${wid} workspace only and kept in sync. ` +
            'Edits made to a copy are overwritten on the next sync, and deleting an entry (or changing its ' +
            'path or name) removes the old copy. Files that every workspace needs are managed on the project page.',
        caption: `Custom files of the ${wid} workspace`,
        deleteEffect: `The copy in the ${wid} workspace is removed from disk.`,
        pathPrefixLabel: `${wid}/`,
        create: (payload) => api.workspaces.customFiles.create(projectId, wid, payload),
        update: (fileId, payload) => api.workspaces.customFiles.update(projectId, wid, fileId, payload),
        remove: (fileId) => api.workspaces.customFiles.remove(projectId, wid, fileId),
        targetLabel: 'Target workspace',
        loadTargets: async () => {
            const list = await api.workspaces.list(projectId);
            return list.map(normaliseWorkspace).map((w) => ({ value: w.id, label: w.id, self: w.id === wid }));
        },
        transfer: (fileId, t) => api.workspaces.customFiles.transfer(projectId, wid, fileId, {
            mode: t.mode, targetWorkspaceId: t.targetId, directory: t.directory, fileName: t.fileName,
        }),
        previewContent: (payload) => api.workspaces.customFiles.previewWorkspaceCustomFile(projectId, wid, payload),
        previewWorkspaceId: wid,
        templateContextLabel: `Workspace "${wid}"`,
        loadTemplates: () => api.templates.list(),
        // The resolve route is project-scoped; it only previews the final path and risk notices.
        resolveTemplate: (storeId, templateId, overrides) => api.templates.resolve(storeId, templateId, { projectId, ...overrides }),
        createFromTemplate: (payload) => api.workspaces.customFiles.fromTemplate(projectId, wid, payload),
        saveAsTemplate: (fileId, storeId) => api.templates.fromCustomFile(storeId, { projectId, workspaceId: wid, fileId }),
    };

    /** Re-reads the list and replaces the body; a load failure is shown inline. */
    async function load() {
        try {
            const files = await api.workspaces.customFiles.list(projectId, wid);
            body.replaceChildren(buildCustomFilesSection(projectId, files, load, scope));
        } catch (err) {
            const failure = document.createElement('p');
            failure.className = 'form-error';
            failure.setAttribute('role', 'alert');
            failure.textContent = (err && err.message) || 'Failed to load custom files.';
            body.replaceChildren(failure);
        }
    }

    load();
    return section;
}
