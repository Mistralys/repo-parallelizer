/**
 * Change Credential Wizard.
 *
 * A two-stage dialog that switches one or many repositories to a credential,
 * rewriting each registered URL and every local clone:
 *
 *   1. "Step 1 of 2: Choose a credential" — one radio group per host listing
 *      every configured credential with its type and resulting URL form.
 *   2. "Step 2 of 2: Review and apply" — editable proposed URLs from the
 *      server preview, one connection test of the first ready row, then Apply,
 *      which posts one `switchCredential` per applicable repository and shows
 *      per-repository progress and per-clone results.
 *
 * Accessibility contract:
 *  - The dialog title stays "Change credential"; each stage has its own visible
 *    heading (`tabindex="-1"`) that receives focus on a stage change.
 *  - The wizard owns one `role="status"` and one `role="alert"` region; rows
 *    carry no `aria-live`. Both regions are also handed to `renderCloneResults`.
 *  - While Apply runs the shell is busy (Escape and backdrop ignored), Close is
 *    `aria-disabled` with a visible explanation, and inputs, Back and Apply are
 *    disabled. There is no `beforeunload` guard: every call is idempotent.
 *
 * Usage:
 *   showCredentialSwitchWizard({
 *       repositoryIds: ['my-repo'],
 *       onClosed: ({ applied }) => { if (applied) refresh(); },
 *   });
 *
 * @module credential-switch-wizard
 */

import { createModalShell } from './modal-shell.js';
import { createCopyButton } from './copy-button.js';
import { renderCloneResults, summariseCloneResults } from './clone-results-table.js';
import { api } from '../api.js';
import { clearElement } from '../utils/dom.js';

const DIALOG_TITLE = 'Change credential';
const TITLE_ID = 'credential-switch-wizard-title';
const BLOCKED_STATUSES = new Set(['conflict', 'invalid']);

const STATUS_LABELS = {
    ready: 'Ready',
    unchanged: 'No change — refresh clones only',
    conflict: 'Conflict',
    invalid: 'Invalid',
};

const BLOCKED_REASONS = {
    conflict: 'Another repository already uses this URL.',
    invalid: 'The proposed URL is unsafe or cannot be built from the current URL.',
};

const URL_CHANGE_LABELS = {
    transport: 'transport',
    user: 'user',
    host: 'host',
    port: 'port',
    path: 'path',
};

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/**
 * Extract the host and transport of a remote URL (https, ssh:// or scp-like).
 *
 * @param {string} url
 * @returns {{ host: string, transport: 'HTTPS'|'SSH' } | null}
 */
export function describeRemote(url) {
    if (typeof url !== 'string') return null;
    const trimmed = url.trim();
    const scheme = /^([a-z][a-z0-9+.-]*):\/\/([^/]*)/i.exec(trimmed);
    if (scheme) {
        const authority = scheme[2].replace(/^[^@]*@/, '').replace(/:\d*$/, '');
        if (authority === '') return null;
        const proto = scheme[1].toLowerCase();
        return { host: authority, transport: proto === 'ssh' ? 'SSH' : 'HTTPS' };
    }
    const scp = /^(?:[^@/\s]+@)?([^:/\s]+):/.exec(trimmed);
    if (scp) return { host: scp[1], transport: 'SSH' };
    return null;
}

/**
 * Build a copy-pasteable `ssh -T` command, or null when any part is not strictly safe to paste
 * into a shell (host, user and port come from user-editable data, so they are whitelisted).
 *
 * @param {string} host
 * @param {string} user
 * @param {number|string} [port]
 * @returns {string | null}
 */
export function buildSshTestCommand(host, user, port) {
    if (typeof host !== 'string' || !/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:.]+\])$/.test(host)) return null;
    if (typeof user !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(user)) return null;
    let portPart = '';
    if (port !== undefined && port !== null && port !== '') {
        if (!/^\d{1,5}$/.test(String(port))) return null;
        const n = Number(port);
        if (n < 1 || n > 65535) return null;
        portPart = ` -p ${n}`;
    }
    return `ssh -T${portPart} ${user}@${host}`;
}

/**
 * The URL form a credential produces, e.g. `git@host:…` or `https://host/…`.
 *
 * @param {Object} credential
 * @returns {string}
 */
export function describeUrlForm(credential) {
    if (credential.kind === 'ssh') {
        const user = credential.sshUser || 'git';
        if (credential.sshPort) return `ssh://${user}@${credential.host}:${credential.sshPort}/…`;
        return `${user}@${credential.host}:…`;
    }
    return `https://${credential.host}/…`;
}

function typeText(credential) {
    return credential.kind === 'ssh' ? 'SSH' : 'Token';
}

function sameHost(a, b) {
    return String(a).toLowerCase() === String(b).toLowerCase();
}

/**
 * Summary line naming the source hosts and transports of a selection.
 *
 * @param {Array<{ currentUrl: string }>} rows
 * @returns {string}
 */
export function summariseSelection(rows) {
    const groups = new Map();
    rows.forEach((row) => {
        const info = describeRemote(row.currentUrl);
        const key = info ? `${info.host}|${info.transport}` : 'unknown|';
        const entry = groups.get(key) || { label: info ? info.host : 'unknown host', transport: info ? info.transport : '', count: 0 };
        entry.count += 1;
        groups.set(key, entry);
    });
    const hosts = new Set(Array.from(groups.values()).map((g) => g.label));
    const parts = Array.from(groups.values()).map((g) => `${g.label} (${g.count}${g.transport ? `, ${g.transport}` : ''})`);
    const repoWord = rows.length === 1 ? 'repository' : 'repositories';
    const hostWord = hosts.size === 1 ? 'host' : 'hosts';
    return `${rows.length} ${repoWord} on ${hosts.size} ${hostWord}: ${parts.join(', ')}`;
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(label, className = 'btn btn-secondary') {
    const btn = el('button', className, label);
    btn.type = 'button';
    return btn;
}

// ---------------------------------------------------------------------------
// showCredentialSwitchWizard
// ---------------------------------------------------------------------------

/**
 * Open the Change credential wizard.
 *
 * @param {Object} options
 * @param {string[]} options.repositoryIds - Repositories to switch (one or many).
 * @param {(result: { applied: boolean }) => void} [options.onClosed] - Called after the dialog closed and focus was restored.
 *   `applied` is true when at least one repository was switched.
 * @returns {{ shell: Object, ready: Promise<void> }} The modal shell and a promise settling once repositories and credentials loaded.
 */
export function showCredentialSwitchWizard({ repositoryIds, onClosed } = {}) {
    const ids = Array.isArray(repositoryIds) ? repositoryIds.slice() : [];

    // ---- state ---------------------------------------------------------
    let stage = 0; // 0 = loading, 1 = credential, 2 = review/apply
    let repos = [];
    let credentials = [];
    let selectedId = null;
    let preview = null;
    let rowStates = [];
    let applying = false;
    let finished = false;
    let appliedCount = 0;
    let testToken = 0;
    let closed = false;

    // ---- shell + live regions -------------------------------------------
    const shell = createModalShell({
        titleText: DIALOG_TITLE,
        ariaLabelledbyId: TITLE_ID,
        className: 'modal--wide',
        onCancel: () => close(),
    });

    const statusRegion = el('div', 'sr-only');
    statusRegion.setAttribute('role', 'status');
    statusRegion.setAttribute('aria-live', 'polite');

    const alertRegion = el('div', 'form-error');
    alertRegion.setAttribute('role', 'alert');

    const body = el('div', 'credential-wizard-body');
    shell.modal.appendChild(statusRegion);
    shell.modal.appendChild(alertRegion);
    shell.modal.appendChild(body);

    function announce(message) {
        statusRegion.textContent = message;
    }

    function raise(message) {
        alertRegion.textContent = message;
    }

    function clearAlert() {
        alertRegion.textContent = '';
    }

    function close() {
        if (closed) return;
        closed = true;
        testToken += 1;
        shell.close();
        if (typeof onClosed === 'function') onClosed({ applied: appliedCount > 0 });
    }

    function selectedCredential() {
        return credentials.find((c) => c.id === selectedId) || null;
    }

    function makeHeading(text) {
        const h = el('h3', 'credential-wizard-heading', text);
        h.tabIndex = -1;
        return h;
    }

    // ------------------------------------------------------------------
    // Loading
    // ------------------------------------------------------------------

    function renderLoading() {
        clearElement(body);
        body.appendChild(el('p', 'text-muted', 'Loading…'));
        const actions = el('div', 'modal-actions');
        actions.appendChild(closeButton());
        body.appendChild(actions);
    }

    function closeButton() {
        const btn = button('Close');
        btn.addEventListener('click', () => {
            if (btn.getAttribute('aria-disabled') === 'true') return;
            close();
        });
        return btn;
    }

    // ------------------------------------------------------------------
    // Stage 1
    // ------------------------------------------------------------------

    function hostChangeNote(credential) {
        const moving = [];
        repos.forEach((repo) => {
            const info = describeRemote(repo.url);
            if (info && !sameHost(info.host, credential.host) && !moving.includes(info.host)) moving.push(info.host);
        });
        if (moving.length === 0) return '';
        return `Repositories on ${moving.join(' and ')} will be moved to ${credential.host}`;
    }

    function renderStage1() {
        stage = 1;
        testToken += 1;
        clearElement(body);
        const heading = makeHeading('Step 1 of 2: Choose a credential');
        body.appendChild(heading);

        const intro = repos.length === 1
            ? `Choose how ${repos[0].name || repos[0].id} is reached.`
            : `Choose how the ${repos.length} selected repositories are reached.`;
        body.appendChild(el('p', null, intro));

        const actions = el('div', 'modal-actions');
        const next = button('Next', 'btn btn-primary');
        next.disabled = selectedId === null;

        if (credentials.length === 0) {
            body.appendChild(el('p', null, 'No credentials configured'));
            const p = el('p');
            const link = el('a', null, 'Open Settings (closes this dialog)');
            link.href = '#/settings';
            link.addEventListener('click', () => close());
            p.appendChild(link);
            body.appendChild(p);
            actions.appendChild(closeButton());
            body.appendChild(actions);
            heading.focus();
            announce('Step 1 of 2: Choose a credential');
            return;
        }

        const note = el('p', 'credential-wizard-host-note');
        const refreshNote = () => {
            const credential = selectedCredential();
            note.textContent = credential ? hostChangeNote(credential) : '';
        };

        const byHost = new Map();
        credentials.forEach((c) => {
            const list = byHost.get(c.host) || [];
            list.push(c);
            byHost.set(c.host, list);
        });

        byHost.forEach((list, host) => {
            const fieldset = el('fieldset', 'form-group credential-wizard-host');
            fieldset.appendChild(el('legend', null, host));
            list.forEach((c) => {
                const label = el('label', 'credential-wizard-option');
                const radio = document.createElement('input');
                radio.type = 'radio';
                radio.name = 'credential-switch-credential';
                radio.value = c.id;
                radio.checked = c.id === selectedId;
                radio.addEventListener('change', () => {
                    selectedId = c.id;
                    next.disabled = false;
                    refreshNote();
                });
                label.appendChild(radio);
                label.appendChild(document.createTextNode(` ${c.label} — ${typeText(c)} — `));
                label.appendChild(el('span', 'url-text', describeUrlForm(c)));
                fieldset.appendChild(label);
            });
            body.appendChild(fieldset);
        });

        refreshNote();
        body.appendChild(note);

        next.addEventListener('click', () => goToReview(next));
        actions.appendChild(closeButton());
        actions.appendChild(next);
        body.appendChild(actions);

        heading.focus();
        announce('Step 1 of 2: Choose a credential');
    }

    async function goToReview(nextBtn) {
        const credential = selectedCredential();
        if (!credential) return;
        clearAlert();
        nextBtn.disabled = true;
        nextBtn.textContent = 'Loading…';
        try {
            const result = await api.repositories.credentialSwitch.preview({
                repositoryIds: ids,
                credentialId: credential.id,
            });
            if (closed) return;
            preview = result;
            renderStage2();
        } catch (err) {
            if (closed) return;
            nextBtn.disabled = false;
            nextBtn.textContent = 'Next';
            raise(`Could not build the preview: ${(err && err.message) || 'Request failed'}`);
        }
    }

    // ------------------------------------------------------------------
    // Stage 2
    // ------------------------------------------------------------------

    function applicableStates() {
        return rowStates.filter((s) => !BLOCKED_STATUSES.has(s.row.status));
    }

    function applyLabel() {
        const applicable = applicableStates().length;
        const skipped = rowStates.length - applicable;
        const word = applicable === 1 ? 'repository' : 'repositories';
        return skipped > 0 ? `Apply to ${applicable} ${word} (${skipped} skipped)` : `Apply to ${applicable} ${word}`;
    }

    function describeChanges(row) {
        if (!row.urlChanges || row.urlChanges.length === 0) return 'No URL change';
        return `Changes: ${row.urlChanges.map((c) => URL_CHANGE_LABELS[c] || c).join(', ')}`;
    }

    function renderStage2() {
        stage = 2;
        testToken += 1;
        applying = false;
        finished = false;
        clearElement(body);
        const credential = selectedCredential();
        const heading = makeHeading('Step 2 of 2: Review and apply');
        body.appendChild(heading);

        body.appendChild(el('p', 'credential-wizard-summary', summariseSelection(preview.rows)));

        // ---- Test connection -------------------------------------------
        const testBar = el('div', 'remotes-actions');
        const testBtn = button('Test connection');
        const testResult = el('span', 'credential-wizard-test-result');
        testBar.appendChild(testBtn);
        testBar.appendChild(testResult);
        body.appendChild(testBar);

        // ---- Review table -------------------------------------------------
        const scroll = el('div', 'scroll-region');
        scroll.tabIndex = 0;
        scroll.setAttribute('role', 'region');
        scroll.setAttribute('aria-label', 'Credential switch review');
        const table = el('table', 'table clone-table credential-wizard-table');
        const thead = document.createElement('thead');
        const headRow = document.createElement('tr');
        ['Repository', 'Current URL', 'Proposed URL', 'Changes', 'Status'].forEach((t) => {
            const th = el('th', null, t);
            th.scope = 'col';
            headRow.appendChild(th);
        });
        thead.appendChild(headRow);
        table.appendChild(thead);
        const tbody = document.createElement('tbody');
        table.appendChild(tbody);
        scroll.appendChild(table);
        body.appendChild(scroll);

        rowStates = preview.rows.map((row, index) => {
            const blocked = BLOCKED_STATUSES.has(row.status);
            const label = row.name || row.repositoryId;
            const tr = document.createElement('tr');

            tr.appendChild(el('td', null, label));
            tr.appendChild(el('td', 'url-text', row.currentUrl));

            const urlCell = document.createElement('td');
            urlCell.className = 'url-text';
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'form-input url-text';
            input.value = row.proposedUrl || '';
            input.setAttribute('aria-label', `Proposed URL for ${label}`);
            urlCell.appendChild(input);
            tr.appendChild(urlCell);

            tr.appendChild(el('td', null, describeChanges(row)));

            const statusCell = document.createElement('td');
            statusCell.className = 'credential-wizard-status';
            const statusText = el('span', 'credential-wizard-status-text', STATUS_LABELS[row.status] || row.status);
            statusCell.appendChild(statusText);
            if (blocked) {
                input.disabled = true;
                const reasonId = `credential-wizard-reason-${index}`;
                const reason = el('span', 'text-muted', ` ${BLOCKED_REASONS[row.status] || ''}`);
                reason.id = reasonId;
                if (row.status === 'conflict' && row.conflictWith) {
                    reason.textContent = ` Another repository (${row.conflictWith}) already uses this URL.`;
                }
                statusCell.appendChild(reason);
                input.setAttribute('aria-describedby', reasonId);
            }
            const actionHolder = el('span', 'credential-wizard-row-actions');
            statusCell.appendChild(actionHolder);
            tr.appendChild(statusCell);
            tbody.appendChild(tr);

            const resultRow = document.createElement('tr');
            resultRow.hidden = true;
            const resultCell = document.createElement('td');
            resultCell.colSpan = 5;
            resultRow.appendChild(resultCell);
            tbody.appendChild(resultRow);

            input.addEventListener('input', () => { testToken += 1; clearTestResult(); });

            return {
                row, input, statusText, actionHolder, resultRow, resultCell, label,
                outcome: 'pending', cloneTable: null, message: '',
            };
        });

        // ---- Footer ------------------------------------------------------------
        const summaryHeading = makeHeading('');
        summaryHeading.hidden = true;
        body.appendChild(summaryHeading);

        const closeExplanation = el('p', 'text-muted');
        closeExplanation.hidden = true;
        body.appendChild(closeExplanation);

        const applyReason = el('p', 'text-muted');
        body.appendChild(applyReason);

        const actions = el('div', 'modal-actions');
        const closeBtn = closeButton();
        const backBtn = button('Back');
        const applyBtn = button(applyLabel(), 'btn btn-primary');
        actions.appendChild(closeBtn);
        actions.appendChild(backBtn);
        actions.appendChild(applyBtn);
        body.appendChild(actions);

        const noApplicable = applicableStates().length === 0;
        if (noApplicable) {
            applyBtn.setAttribute('aria-disabled', 'true');
            applyReason.textContent = 'All selected repositories are blocked';
        }

        // ---- Test connection behaviour ---------------------------------------------
        function clearTestResult() {
            clearElement(testResult);
            testBtn.disabled = false;
            testBtn.removeAttribute('aria-busy');
            testBtn.textContent = 'Test connection';
        }

        testBtn.addEventListener('click', async () => {
            const firstReady = rowStates.find((s) => s.row.status === 'ready');
            if (!firstReady) {
                clearElement(testResult);
                testResult.textContent = 'No ready repository to test.';
                announce('No ready repository to test.');
                return;
            }
            const url = firstReady.input.value.trim();
            testToken += 1;
            const token = testToken;
            clearElement(testResult);
            testBtn.disabled = true;
            testBtn.setAttribute('aria-busy', 'true');
            testBtn.textContent = 'Testing…';
            announce('Testing…');

            let message;
            let command = null;
            try {
                const outcome = await api.repositories.connectionTest({ url, credentialId: credential.id });
                if (token !== testToken || closed) return;
                if (outcome.ok) {
                    message = `Connection to ${url} succeeded.`;
                } else {
                    const detail = [outcome.category, outcome.hint || outcome.message].filter(Boolean).join(': ');
                    message = `Connection to ${url} failed${detail ? ` (${detail})` : ''}.`;
                    if (outcome.category === 'host-key-unknown' || outcome.category === 'permission-denied') {
                        const info = describeRemote(url);
                        if (info && info.transport === 'SSH') {
                            const user = credential.kind === 'ssh' ? (credential.sshUser || 'git') : 'git';
                            const port = credential.kind === 'ssh' ? credential.sshPort : undefined;
                            command = buildSshTestCommand(info.host, user, port);
                        }
                    }
                }
            } catch (err) {
                if (token !== testToken || closed) return;
                message = `Connection to ${url} could not be tested: ${(err && err.message) || 'Request failed'}`;
            }

            testBtn.disabled = false;
            testBtn.removeAttribute('aria-busy');
            testBtn.textContent = 'Test connection';
            testResult.textContent = message;
            if (command) {
                testResult.appendChild(document.createTextNode(' Run: '));
                testResult.appendChild(el('code', 'url-text', command));
                testResult.appendChild(document.createTextNode(' '));
                testResult.appendChild(createCopyButton(command, { label: 'Copy ssh -T command', onStatus: announce }).element);
            }
            announce(message);
        });

        backBtn.addEventListener('click', () => {
            if (applying || backBtn.disabled) return;
            clearAlert();
            renderStage1();
        });

        // ---- Apply loop ---------------------------------------------------------------
        function setRowStatus(state, text) {
            state.statusText.textContent = text;
        }

        function showCloneTable(state, clones) {
            state.resultRow.hidden = false;
            if (state.cloneTable) {
                state.cloneTable.update(clones);
                return;
            }
            state.cloneTable = renderCloneResults({
                repositoryId: state.row.repositoryId,
                results: clones,
                container: state.resultCell,
                announce,
                alert: raise,
            });
        }

        function hasFailedClone(state) {
            return Array.isArray(state.clones) && state.clones.some((c) => c.outcome === 'failed');
        }

        function refreshRetry(state) {
            clearElement(state.actionHolder);
            if (state.outcome !== 'failed') return;
            const retry = button('Retry', 'btn btn-secondary btn-sm');
            retry.setAttribute('aria-label', `Retry ${state.label}`);
            retry.addEventListener('click', () => retryRepository(state, retry));
            state.actionHolder.appendChild(retry);
        }

        async function runSwitch(state) {
            setRowStatus(state, 'Updating…');
            clearElement(state.actionHolder);
            try {
                const result = await api.repositories.switchCredential(state.row.repositoryId, {
                    credentialId: credential.id,
                    url: state.input.value.trim(),
                });
                state.clones = Array.isArray(result && result.clones) ? result.clones : [];
                state.switched = true;
                state.counted = state.counted || (appliedCount += 1, true);
                showCloneTable(state, state.clones);
                state.outcome = hasFailedClone(state) ? 'failed' : 'done';
                setRowStatus(state, `Done: ${summariseCloneResults(state.clones)}`);
            } catch (err) {
                state.outcome = 'failed';
                state.message = (err && err.message) || 'Request failed';
                setRowStatus(state, `Failed: ${state.message}`);
            }
            refreshRetry(state);
        }

        async function runRepoint(state) {
            setRowStatus(state, 'Updating…');
            clearElement(state.actionHolder);
            try {
                const result = await api.repositories.repoint(state.row.repositoryId);
                state.clones = Array.isArray(result && result.clones) ? result.clones : [];
                showCloneTable(state, state.clones);
                state.outcome = hasFailedClone(state) ? 'failed' : 'done';
                setRowStatus(state, `Done: ${summariseCloneResults(state.clones)}`);
            } catch (err) {
                state.outcome = 'failed';
                state.message = (err && err.message) || 'Request failed';
                setRowStatus(state, `Failed: ${state.message}`);
            }
            refreshRetry(state);
        }

        function summaryText() {
            const attempted = applicableStates();
            const done = attempted.filter((s) => s.outcome === 'done').length;
            const failed = attempted.filter((s) => s.outcome === 'failed').length;
            const skipped = rowStates.length - attempted.length;
            let text = `${attempted.length} ${attempted.length === 1 ? 'repository' : 'repositories'}: ${done} done, ${failed} failed`;
            if (skipped > 0) text += `, ${skipped} skipped`;
            return text;
        }

        async function retryRepository(state, retryBtn) {
            retryBtn.disabled = true;
            clearAlert();
            if (state.switched) await runRepoint(state);
            else await runSwitch(state);
            const text = summaryText();
            summaryHeading.textContent = text;
            if (state.outcome === 'failed') raise(`${state.label}: ${statusTextOf(state)}`);
            announce(text);
        }

        function statusTextOf(state) {
            return state.statusText.textContent;
        }

        function setLoopLocked(locked) {
            rowStates.forEach((s) => { if (!BLOCKED_STATUSES.has(s.row.status)) s.input.disabled = locked; });
            backBtn.disabled = locked;
            testBtn.disabled = locked;
            if (locked) {
                applyBtn.disabled = true;
                closeBtn.setAttribute('aria-disabled', 'true');
                closeExplanation.textContent = 'You can close this once all updates have finished';
                closeExplanation.hidden = false;
            } else {
                closeBtn.removeAttribute('aria-disabled');
                closeExplanation.hidden = true;
            }
        }

        applyBtn.addEventListener('click', async () => {
            if (applying || finished || applyBtn.getAttribute('aria-disabled') === 'true' || applyBtn.disabled) return;
            const targets = applicableStates();
            if (targets.length === 0) return;

            applying = true;
            clearAlert();
            testToken += 1;
            shell.setBusy(true);
            setLoopLocked(true);
            targets.forEach((s) => setRowStatus(s, 'Pending'));

            for (let i = 0; i < targets.length; i += 1) {
                announce(`Updating repository ${i + 1} of ${targets.length}…`);
                // eslint-disable-next-line no-await-in-loop
                await runSwitch(targets[i]);
            }

            shell.setBusy(false);
            applying = false;
            finished = true;
            setLoopLocked(false);
            backBtn.disabled = true;
            applyBtn.disabled = true;

            const text = summaryText();
            summaryHeading.textContent = text;
            summaryHeading.hidden = false;
            announce(text);
            const firstFailure = targets.find((s) => s.outcome === 'failed');
            if (firstFailure) raise(`${firstFailure.label}: ${statusTextOf(firstFailure)}`);
            summaryHeading.focus();
        });

        enterStageFocus(heading);
    }

    function enterStageFocus(heading) {
        heading.focus();
        announce('Step 2 of 2: Review and apply');
    }

    // ------------------------------------------------------------------
    // Boot
    // ------------------------------------------------------------------

    renderLoading();
    shell.mount();

    const ready = (async () => {
        try {
            const [loadedCredentials, loadedRepos] = await Promise.all([
                api.config.credentials.list(),
                Promise.all(ids.map((id) => api.repositories.get(id))),
            ]);
            if (closed) return;
            credentials = Array.isArray(loadedCredentials) ? loadedCredentials : [];
            repos = loadedRepos;
            renderStage1();
        } catch (err) {
            if (closed) return;
            raise(`Could not load the credentials: ${(err && err.message) || 'Request failed'}`);
        }
    })();

    return { shell, ready };
}
