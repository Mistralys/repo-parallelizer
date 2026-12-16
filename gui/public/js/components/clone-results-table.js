/**
 * Clone Results Table.
 *
 * Shared by the repository "Clones & remotes" section and the credential
 * switch wizard: renders the per-clone outcome of a re-point as a table with
 * a summary line and a per-row Retry button on failures.
 *
 * Accessibility contract:
 *  - No `aria-live` on rows. The owner supplies one status region (`announce`)
 *    and one alert region (`alert`); retry outcomes go there.
 *  - Status is plain text (Updated / Unchanged / Failed: {message}).
 *  - The component never calls a modal's `setBusy`; per-row pending state is
 *    local to the Retry button.
 *
 * @module clone-results-table
 */

import { api } from '../api.js';
import { clearElement } from '../utils/dom.js';

/**
 * Human-readable location of a clone target.
 *
 * @param {{ kind: string, projectId?: string, workspaceId?: string }} target
 * @returns {string}
 */
export function formatCloneLocation(target) {
    if (target && target.kind === 'workspace') {
        return `${target.projectId} / ${target.workspaceId}`;
    }
    return 'Main folder';
}

/**
 * Plain-text status of a clone result.
 *
 * @param {{ outcome: string, error?: string }} result
 * @returns {string}
 */
export function formatCloneStatus(result) {
    if (result.outcome === 'updated') return 'Updated';
    if (result.outcome === 'unchanged') return 'Unchanged';
    return `Failed: ${result.error || 'unknown error'}`;
}

/**
 * Summary line, e.g. "3 of 4 clones updated, 1 failed".
 *
 * @param {Array<{ outcome: string }>} results
 * @returns {string}
 */
export function summariseCloneResults(results) {
    const total = results.length;
    const updated = results.filter((r) => r.outcome === 'updated').length;
    const unchanged = results.filter((r) => r.outcome === 'unchanged').length;
    const failed = results.filter((r) => r.outcome === 'failed').length;

    if (total === 0) return 'No clones to update';

    let text = `${updated} of ${total} clones updated`;
    if (unchanged > 0) text += `, ${unchanged} unchanged`;
    if (failed > 0) text += `, ${failed} failed`;
    return text;
}

/**
 * @typedef {Object} CloneResultsOptions
 * @property {string} repositoryId
 * @property {Array<Object>} results       - `CloneRepointResult[]`.
 * @property {HTMLElement} [container]     - When given, the table element is appended to it.
 * @property {(message: string) => void} [announce] - Receives retry outcomes (status region).
 * @property {(message: string) => void} [alert]    - Receives failures (alert region).
 */

/**
 * Render the clone results table.
 *
 * @param {CloneResultsOptions} options
 * @returns {{ element: HTMLElement, update: (results: Array<Object>) => void }}
 */
export function renderCloneResults({ repositoryId, results, container, announce, alert }) {
    let current = Array.isArray(results) ? results.slice() : [];

    const element = document.createElement('div');
    element.className = 'clone-results';

    function replaceResult(index, next) {
        current = current.map((r, i) => (i === index ? next : r));
        render();
    }

    async function retry(index, button, statusCell) {
        const result = current[index];
        const location = formatCloneLocation(result.target);

        button.disabled = true;
        button.textContent = 'Updating…';
        statusCell.textContent = 'Updating…';

        try {
            const next = await api.repositories.repoint(repositoryId, { target: result.target });
            replaceResult(index, next);
            if (next.outcome === 'failed') {
                if (alert) alert(`${location}: ${formatCloneStatus(next)}`);
            } else if (announce) {
                announce(`${location}: ${formatCloneStatus(next)}`);
            }
        } catch (err) {
            const message = (err && err.message) || 'Request failed';
            replaceResult(index, { ...result, outcome: 'failed', error: message });
            if (alert) alert(`${location}: Failed: ${message}`);
        }
    }

    function render() {
        clearElement(element);

        const summary = document.createElement('p');
        summary.className = 'clone-results-summary';
        summary.textContent = summariseCloneResults(current);
        element.appendChild(summary);

        if (current.length === 0) return;

        const scroll = document.createElement('div');
        scroll.className = 'scroll-region clone-list';
        scroll.tabIndex = 0;
        scroll.setAttribute('role', 'region');
        scroll.setAttribute('aria-label', 'Clone results');

        const table = document.createElement('table');
        table.className = 'table clone-table';

        const thead = document.createElement('thead');
        const headRow = document.createElement('tr');
        ['Location', 'Status', 'Actions'].forEach((text) => {
            const th = document.createElement('th');
            th.scope = 'col';
            th.textContent = text;
            headRow.appendChild(th);
        });
        thead.appendChild(headRow);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        current.forEach((result, index) => {
            const location = formatCloneLocation(result.target);
            const tr = document.createElement('tr');

            const locCell = document.createElement('td');
            locCell.textContent = location;
            tr.appendChild(locCell);

            const statusCell = document.createElement('td');
            statusCell.className = 'clone-status';
            statusCell.textContent = formatCloneStatus(result);
            tr.appendChild(statusCell);

            const actionCell = document.createElement('td');
            actionCell.className = 'actions';
            if (result.outcome === 'failed') {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'btn btn-secondary btn-sm';
                btn.textContent = 'Retry';
                btn.setAttribute('aria-label', `Retry ${location}`);
                btn.addEventListener('click', () => retry(index, btn, statusCell));
                actionCell.appendChild(btn);
            }
            tr.appendChild(actionCell);

            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        scroll.appendChild(table);
        element.appendChild(scroll);
    }

    render();
    if (container) container.appendChild(element);

    return {
        element,
        update(nextResults) {
            current = Array.isArray(nextResults) ? nextResults.slice() : [];
            render();
        },
    };
}
