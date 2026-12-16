/**
 * Workspace directives section — Repo Parallelizer GUI.
 *
 * Workspace-specific agent directives: owner-defined single-paragraph rules
 * that paralizer renders into the generated AGENTS.md of this one workspace
 * (project-wide directives are managed on the project page). Mounted by
 * `workspace-detail.js` below the Notes section.
 *
 * The list is fetched on its own (`api.workspaces.directives.list`) and the
 * shared `directive-list-editor.js` component re-reads it after each
 * mutation, so the host view never re-renders.
 *
 * Above the editor, the project-wide directives that also apply to this
 * workspace are shown read-only (`api.projects.directives.list`, fetched once;
 * no edit controls), so the owner sees the full rule set while editing the
 * workspace-specific part. A failure to load them never affects the editor.
 *
 * @module workspace-directives
 */

import { api } from '../api.js';
import { buildDirectiveListEditor } from '../components/directive-list-editor.js';
import { DIRECTIVE_MAX_LENGTH, DIRECTIVES_MAX_COUNT } from './project-directives.js';

/**
 * Build the read-only "Project directives" block.
 *
 * @param {string} projectId
 * @returns {HTMLElement} The block; its list is filled in once loaded.
 */
function buildProjectDirectivesReadonly(projectId) {
    const block = document.createElement('div');
    block.className = 'project-directives-readonly';

    const headingId = `project-directives-readonly-heading-${projectId}`;
    block.setAttribute('role', 'group');
    block.setAttribute('aria-labelledby', headingId);

    const heading = document.createElement('h4');
    heading.className = 'project-directives-readonly-heading';
    heading.id = headingId;
    heading.textContent = 'Project directives (read-only)';
    block.appendChild(heading);

    const note = document.createElement('p');
    note.className = 'text-secondary directives-intro';
    note.append('These apply to every workspace of this project and are shown here for reference. Edit them on the ');
    const link = document.createElement('a');
    link.href = `#/projects/${encodeURIComponent(projectId)}`;
    link.textContent = 'project page';
    note.append(link, ' (Directives tab).');
    block.appendChild(note);

    const status = document.createElement('p');
    status.className = 'text-secondary';
    status.textContent = 'Loading project directives…';
    block.appendChild(status);

    api.projects.directives.list(projectId).then(
        (directives) => {
            if (!Array.isArray(directives) || directives.length === 0) {
                status.className = 'empty-state-inline text-secondary';
                status.textContent = 'No project directives.';
                return;
            }
            const list = document.createElement('ul');
            list.className = 'directive-list project-directive-list';
            list.setAttribute('aria-label', 'Project directives (read-only)');
            for (const directive of directives) {
                const item = document.createElement('li');
                item.className = 'project-directive-item';
                const text = document.createElement('p');
                text.className = 'directive-text';
                text.textContent = directive.Text;
                item.appendChild(text);
                list.appendChild(item);
            }
            status.replaceWith(list);
        },
        (err) => {
            status.className = 'form-error';
            status.setAttribute('role', 'alert');
            status.textContent = `Project directives could not be loaded: ${(err && err.message) || 'unknown error'}`;
        },
    );

    return block;
}

/**
 * Build the "Workspace directives" section.
 *
 * @param {string} projectId
 * @param {string} wid - Workspace ID.
 * @returns {HTMLElement} The section; its list is filled in once loaded.
 */
export function buildWorkspaceDirectivesSection(projectId, wid) {
    const section = document.createElement('section');
    section.className = 'workspace-directives-section';

    const heading = document.createElement('h3');
    heading.className = 'workspace-directives-heading';
    heading.textContent = 'Workspace directives';
    section.appendChild(heading);

    const intro = document.createElement('p');
    intro.className = 'text-secondary directives-intro';
    intro.textContent =
        'Directives are rules written into the generated AGENTS.md of this workspace only, ' +
        'so agents entering it follow them. Project-wide directives are managed on the project page.';
    section.appendChild(intro);

    section.appendChild(buildProjectDirectivesReadonly(projectId));

    const ownHeading = document.createElement('h4');
    ownHeading.className = 'workspace-directives-own-heading';
    ownHeading.textContent = 'This workspace';
    section.appendChild(ownHeading);

    const body = document.createElement('div');
    body.className = 'directives-body';
    body.textContent = 'Loading directives…';
    section.appendChild(body);

    const reload = () => api.workspaces.directives.list(projectId, wid);

    reload().then(
        (directives) => {
            body.replaceChildren(buildDirectiveListEditor({
                directives,
                maxLength: DIRECTIVE_MAX_LENGTH,
                maxCount: DIRECTIVES_MAX_COUNT,
                scopeLabel: 'workspace',
                onCreate: (text) => api.workspaces.directives.create(projectId, wid, text),
                onUpdate: (id, text) => api.workspaces.directives.update(projectId, wid, id, text),
                onDelete: (id) => api.workspaces.directives.remove(projectId, wid, id),
                reload,
            }));
        },
        (err) => {
            const failure = document.createElement('p');
            failure.className = 'form-error';
            failure.setAttribute('role', 'alert');
            failure.textContent = (err && err.message) || 'Failed to load directives.';
            body.replaceChildren(failure);
        },
    );

    return section;
}
