/**
 * Repository "Clones & remotes" section.
 *
 * Lists every local clone of a repository with its credential-stripped
 * `origin` URL and whether it matches the registered URL, and offers
 * "Update clones" (re-point every differing clone) and "Test connection".
 *
 * One `role="status"` region and one `role="alert"` region serve the whole
 * section; rows carry no `aria-live`.
 *
 * Contract (same as the other repository sections):
 *   `buildRepositoryRemotesSection(repo)` -> `{ element, refresh, cleanup }`.
 *   `refresh()` re-fetches and updates in place, so focus on the section's
 *   buttons survives.
 *
 * @module repository-remotes-section
 */

import { api } from '../api.js';
import { clearElement } from '../utils/dom.js';
import { createCopyButton } from '../components/copy-button.js';
import {
    renderCloneResults,
    formatCloneLocation,
    summariseCloneResults,
} from '../components/clone-results-table.js';

const ALL_MATCH_NOTE = 'All clones already match';

/**
 * Extract the SSH host from a git URL, or `null` for non-SSH URLs.
 *
 * @param {string} url
 * @returns {string|null}
 */
export function sshHostFromUrl(url) {
    if (typeof url !== 'string') return null;
    const schemeMatch = /^ssh:\/\/(?:[^@/]+@)?(\[[^\]]+\]|[^:/]+)/i.exec(url);
    if (schemeMatch) return schemeMatch[1];
    const scpMatch = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)/.exec(url);
    if (scpMatch && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return scpMatch[1];
    return null;
}

/**
 * @param {{ id: string, url?: string }} repo
 * @returns {{ element: HTMLElement, refresh: () => Promise<void>, cleanup: () => void }}
 */
export function buildRepositoryRemotesSection(repo) {
    let disposed = false;
    let clones = [];
    let skippedStores = [];
    let loadError = null;
    let loaded = false;
    let updating = false;
    let testing = false;
    let resultsTable = null;

    const section = document.createElement('section');
    section.className = 'repository-remotes-section';

    const heading = document.createElement('h2');
    heading.className = 'section-title';
    heading.tabIndex = -1;
    heading.textContent = 'Clones & remotes';
    section.appendChild(heading);

    const statusEl = document.createElement('p');
    statusEl.className = 'text-muted remotes-status';
    statusEl.setAttribute('role', 'status');
    section.appendChild(statusEl);

    const alertEl = document.createElement('p');
    alertEl.className = 'text-error remotes-alert';
    alertEl.setAttribute('role', 'alert');
    section.appendChild(alertEl);

    const actionsRow = document.createElement('div');
    actionsRow.className = 'remotes-actions';

    const updateBtn = document.createElement('button');
    updateBtn.type = 'button';
    updateBtn.className = 'btn btn-primary btn-sm';
    updateBtn.textContent = 'Update clones';
    actionsRow.appendChild(updateBtn);

    const testBtn = document.createElement('button');
    testBtn.type = 'button';
    testBtn.className = 'btn btn-secondary btn-sm';
    testBtn.textContent = 'Test connection';
    actionsRow.appendChild(testBtn);

    const noteEl = document.createElement('span');
    noteEl.className = 'text-muted remotes-note';
    noteEl.id = `remotes-note-${repo.id}`;
    actionsRow.appendChild(noteEl);

    const copyHost = document.createElement('span');
    copyHost.className = 'remotes-copy';
    actionsRow.appendChild(copyHost);

    section.appendChild(actionsRow);

    const summaryEl = document.createElement('p');
    summaryEl.className = 'remotes-summary';
    section.appendChild(summaryEl);

    const skippedEl = document.createElement('p');
    skippedEl.className = 'text-muted remotes-skipped';
    section.appendChild(skippedEl);

    const listEl = document.createElement('div');
    listEl.className = 'scroll-region clone-list';
    listEl.tabIndex = 0;
    listEl.setAttribute('role', 'region');
    listEl.setAttribute('aria-label', 'Clones of this repository');
    section.appendChild(listEl);

    const resultsEl = document.createElement('div');
    resultsEl.className = 'remotes-results';
    section.appendChild(resultsEl);

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function announce(message) {
        if (disposed) return;
        statusEl.textContent = message;
    }

    function raiseAlert(message) {
        if (disposed) return;
        alertEl.textContent = message;
    }

    function differCount() {
        return clones.filter((c) => !c.matches).length;
    }

    function setDisabledState(btn, disabled) {
        if (disabled) btn.setAttribute('aria-disabled', 'true');
        else btn.removeAttribute('aria-disabled');
    }

    function renderState() {
        const differing = differCount();

        // "Update clones": aria-disabled when nothing differs (stays focusable).
        // While pending it is aria-disabled (not disabled) so focus survives.
        updateBtn.textContent = updating ? 'Updating clones…' : 'Update clones';
        const nothingToDo = !updating && loaded && !loadError && differing === 0;
        setDisabledState(updateBtn, nothingToDo || updating);
        if (nothingToDo) {
            updateBtn.setAttribute('aria-describedby', noteEl.id);
            noteEl.textContent = ALL_MATCH_NOTE;
        } else {
            updateBtn.removeAttribute('aria-describedby');
            noteEl.textContent = '';
        }

        testBtn.disabled = testing;
        testBtn.textContent = testing ? 'Testing…' : 'Test connection';
        if (testing) testBtn.setAttribute('aria-busy', 'true');
        else testBtn.removeAttribute('aria-busy');

        // Summary + skipped stores
        if (!loaded) {
            summaryEl.textContent = loadError ? '' : 'Loading clones…';
        } else if (loadError) {
            summaryEl.textContent = '';
        } else {
            const matching = clones.length - differing;
            summaryEl.textContent =
                `${clones.length} ${clones.length === 1 ? 'clone' : 'clones'} · ${matching} match · ${differing} differ`;
        }

        const skipped = skippedStores.length;
        skippedEl.textContent = skipped > 0
            ? `${skipped} ${skipped === 1 ? 'store' : 'stores'} unavailable — their clones aren't listed`
            : '';

        renderList();
    }

    function renderList() {
        clearElement(listEl);
        if (!loaded || loadError || clones.length === 0) {
            listEl.hidden = true;
            return;
        }
        listEl.hidden = false;

        const table = document.createElement('table');
        table.className = 'table clone-table';

        const thead = document.createElement('thead');
        const headRow = document.createElement('tr');
        ['Location', 'Origin URL', 'State'].forEach((text) => {
            const th = document.createElement('th');
            th.scope = 'col';
            th.textContent = text;
            headRow.appendChild(th);
        });
        thead.appendChild(headRow);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        clones.forEach((clone) => {
            const tr = document.createElement('tr');

            const loc = document.createElement('td');
            loc.textContent = formatCloneLocation(clone.target);
            tr.appendChild(loc);

            const url = document.createElement('td');
            url.className = 'url-text';
            url.textContent = clone.currentUrl || '(no origin)';
            tr.appendChild(url);

            const state = document.createElement('td');
            state.textContent = clone.matches ? 'Matches' : 'Differs';
            tr.appendChild(state);

            tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        listEl.appendChild(table);
    }

    // ------------------------------------------------------------------
    // Actions
    // ------------------------------------------------------------------

    async function refresh() {
        try {
            const data = await api.repositories.remotes(repo.id);
            if (disposed) return;
            clones = Array.isArray(data && data.clones) ? data.clones : [];
            skippedStores = Array.isArray(data && data.skippedStores) ? data.skippedStores : [];
            loadError = null;
        } catch (err) {
            if (disposed) return;
            loadError = (err && err.message) || 'Failed to load clones';
            raiseAlert(`Could not load clones: ${loadError}`);
        }
        loaded = true;
        renderState();
    }

    async function onUpdateClones() {
        if (updating || updateBtn.getAttribute('aria-disabled') === 'true') return;
        updating = true;
        alertEl.textContent = '';
        renderState();
        try {
            const data = await api.repositories.repoint(repo.id, {});
            if (disposed) return;
            const results = Array.isArray(data && data.clones) ? data.clones : [];
            if (data && Array.isArray(data.skippedStores)) skippedStores = data.skippedStores;

            clearElement(resultsEl);
            resultsTable = renderCloneResults({
                repositoryId: repo.id,
                results,
                container: resultsEl,
                announce,
                alert: raiseAlert,
            });

            announce(summariseCloneResults(results));
            const failed = results.filter((r) => r.outcome === 'failed').length;
            if (failed > 0) {
                raiseAlert(`${failed} ${failed === 1 ? 'clone' : 'clones'} could not be updated`);
            }
        } catch (err) {
            if (disposed) return;
            raiseAlert(`Update failed: ${(err && err.message) || 'request failed'}`);
        } finally {
            updating = false;
            if (!disposed) {
                renderState();
                await refresh();
            }
        }
    }

    async function onTestConnection() {
        if (testing) return;
        testing = true;
        alertEl.textContent = '';
        clearElement(copyHost);
        announce('Testing…');
        renderState();
        try {
            const result = await api.repositories.connectionTest({ repositoryId: repo.id });
            if (disposed) return;
            if (result.ok) {
                announce(result.message || 'Connection OK');
            } else {
                const parts = [result.category, result.hint || result.message].filter(Boolean);
                announce(`Connection failed — ${parts.join(': ')}`);
                const host = sshHostFromUrl(repo.url);
                if (host && result.category !== 'not-found') {
                    const copy = createCopyButton(`ssh -T git@${host}`, {
                        label: `Copy ssh -T git@${host}`,
                        onStatus: announce,
                    });
                    copyHost.appendChild(copy.element);
                }
            }
        } catch (err) {
            if (disposed) return;
            announce('');
            raiseAlert(`Connection test failed: ${(err && err.message) || 'request failed'}`);
        } finally {
            testing = false;
            if (!disposed) renderState();
        }
    }

    updateBtn.addEventListener('click', onUpdateClones);
    testBtn.addEventListener('click', onTestConnection);

    renderState();
    refresh();

    function cleanup() {
        disposed = true;
        updateBtn.removeEventListener('click', onUpdateClones);
        testBtn.removeEventListener('click', onTestConnection);
        resultsTable = null;
    }

    return { element: section, refresh, cleanup };
}
