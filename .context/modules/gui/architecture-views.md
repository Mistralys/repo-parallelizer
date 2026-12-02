# GUI - Architecture Views
_SOURCE: Page-level view functions_
# Page-level view functions
```
// Structure of documents
└── gui/
    └── public/
        └── js/
            └── views/
                └── branch-switch.js
                └── dashboard.js
                └── docs-git-tokens.js
                └── error-log.js
                └── notes-collected.js
                └── project-custom-files.js
                └── project-detail.js
                └── project-directives.js
                └── project-repository-roles.js
                └── project-storage-section.js
                └── repositories.js
                └── repository-detail.js
                └── repository-files-section.js
                └── repository-info-sync-section.js
                └── settings-storage.js
                └── settings.js
                └── workspace-detail.js
                └── workspace-directives.js

```
###  Path: `/gui/public/js/views/branch-switch.js`

```js
/**
 * Branch Switch Wizard — Repo Parallelizer GUI.
 *
 * A 3-step wizard that guides the user through selecting a target branch,
 * assigning per-repository branch overrides, executing the switch, and
 * displaying per-repo results.
 *
 * ## Steps
 *
 *   Step 1 — Choose Branch
 *     Fetches branch data via `api.branches.list()`. Displays a text input for
 *     typing a branch name and a `<datalist>` of pre-computed suggestions for
 *     quick-pick. "Next" validates input and advances to Step 2.
 *
 *   Step 2 — Assign Per-Repo Branches
 *     Table with one row per repository. Each row has a text input (pre-filled
 *     with the Step 1 branch) and a `<select>` dropdown. The Step 1 branch
 *     appears in a separate "Selected" `<optgroup>` at the top; choosing a
 *     dropdown option copies the value into the corresponding text input.
 *     "Back" returns to Step 1 preserving the branch name; "Confirm" submits.
 *
 *   Step 3 — Results
 *     Calls `api.branches.switch()` with the collected assignments. Displays a
 *     loading indicator during the API call, then shows a results table with
 *     per-repo outcome (success / conflict / error). Conflict rows show a
 *     prominent manual-resolution message. "Done" navigates back to the
 *     workspace detail view.
 *
 * ## Router integration
 *
 * `app.js` calls `setRouter(router)` before `router.start()`. The `_router`
 * variable is null-guarded at every navigation site so the view remains
 * functional in test contexts.
 *
 * @module branch-switch
 */

import { api }          from '../api.js';
import { showToast }    from '../components/toast.js';
import { clearElement } from '../utils/dom.js';
import { APP_NAME_SHORT } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Router reference — injected from app.js via setRouter()
// ---------------------------------------------------------------------------

/** @type {import('../router.js').Router|null} */
let _router = null;

/**
 * Inject the router instance so branch-switch can navigate on completion.
 * Called from app.js before the router starts.
 *
 * @param {import('../router.js').Router} router
 */
export function setRouter(router) {
    _router = router;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Step indices — kept as named constants for readability. */
const STEP_CHOOSE    = 1;
const STEP_ASSIGN    = 2;
const STEP_RESULTS   = 3;

const STEP_LABELS = [
    'Choose Branch',
    'Assign Per-Repo Branches',
    'Results',
];

// ---------------------------------------------------------------------------
// Loading helper
// ---------------------------------------------------------------------------

/**
 * Render a loading spinner into `el`.
 *
 * @param {HTMLElement} el
 * @param {string} [label]
 */
function showLoading(el, label = 'Loading…') {
    el.innerHTML = `
        <div class="loading-indicator" aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            <span>${label}</span>
        </div>
    `;
}

// ---------------------------------------------------------------------------
// Wizard step indicator
// ---------------------------------------------------------------------------

/**
 * Build (or rebuild) the wizard step indicator bar.
 *
 * @param {number} activeStep - 1-indexed current step number.
 * @returns {HTMLElement}
 */
function buildStepIndicator(activeStep) {
    const nav = document.createElement('nav');
    nav.className = 'wizard-steps';
    nav.setAttribute('aria-label', 'Wizard progress');

    STEP_LABELS.forEach((label, idx) => {
        const stepNum = idx + 1;

        const step = document.createElement('div');
        if (stepNum < activeStep) {
            step.className = 'wizard-step completed';
        } else if (stepNum === activeStep) {
            step.className = 'wizard-step active';
            step.setAttribute('aria-current', 'step');
        } else {
            step.className = 'wizard-step';
        }

        const numEl = document.createElement('span');
        numEl.className   = 'wizard-step-number';
        numEl.textContent = stepNum < activeStep ? '✓' : String(stepNum);
        numEl.setAttribute('aria-hidden', 'true');

        const labelEl = document.createElement('span');
        labelEl.className   = 'wizard-step-label';
        labelEl.textContent = label;

        step.appendChild(numEl);
        step.appendChild(labelEl);
        nav.appendChild(step);

        // Divider between steps (not after last)
        if (idx < STEP_LABELS.length - 1) {
            const divider = document.createElement('div');
            divider.className = 'wizard-step-divider';
            divider.setAttribute('aria-hidden', 'true');
            nav.appendChild(divider);
        }
    });

    return nav;
}

// ---------------------------------------------------------------------------
// Step 1 — Choose Branch
// ---------------------------------------------------------------------------

/**
 * Render Step 1 into `stepContent`.
 *
 * Fetches branch data from `api.branches.list()` and populates the suggestion
 * datalist. Calls `onNext(branchName, branchData)` when the user clicks "Next".
 *
 * @param {HTMLElement}  stepContent  - Container for this step's content.
 * @param {string}       projectId
 * @param {string}       wid
 * @param {string}       initialBranch - Previously entered branch name (for "Back" flows).
 * @param {function(string, Object): void} onNext - Callback receiving the chosen
 *   branch name and the full API response.
 */
function renderStep1(stepContent, projectId, wid, initialBranch, onNext) {
    showLoading(stepContent, 'Loading branches…');

    api.branches.list(projectId, wid).then((data) => {
        if (!stepContent.isConnected) return;

        clearElement(stepContent);

        const { suggestions = [], branches: branchMap = {} } = data || {};

        // ---- Description ----
        const desc = document.createElement('p');
        desc.className   = 'text-secondary mb-16';
        desc.textContent = 'Enter a branch name to switch to across all repositories, or choose from the suggestions below.';
        stepContent.appendChild(desc);

        // ---- Branch name input group ----
        const formGroup = document.createElement('div');
        formGroup.className = 'form-group';

        const label = document.createElement('label');
        label.setAttribute('for', 'branch-switch-name');
        label.textContent = 'Branch Name';
        formGroup.appendChild(label);

        // Input with datalist
        const inputWrapper = document.createElement('div');
        inputWrapper.className = 'form-inline';

        const input = document.createElement('input');
        input.type        = 'text';
        input.id          = 'branch-switch-name';
        input.name        = 'branchName';
        input.className   = 'form-input';
        input.placeholder = 'e.g. main or feature/my-feature';
        input.setAttribute('list', 'branch-suggestions');
        input.setAttribute('autocomplete', 'off');
        input.setAttribute('spellcheck', 'false');
        if (initialBranch) {
            input.value = initialBranch;
        }

        // Datalist for suggestions
        const datalist = document.createElement('datalist');
        datalist.id = 'branch-suggestions';
        suggestions.forEach((name) => {
            const option = document.createElement('option');
            option.value = name;
            datalist.appendChild(option);
        });

        inputWrapper.appendChild(input);
        inputWrapper.appendChild(datalist);
        formGroup.appendChild(inputWrapper);

        // Validation error message
        const errorEl = document.createElement('span');
        errorEl.className = 'form-error';
        errorEl.id        = 'branch-name-error';
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden    = true;
        formGroup.appendChild(errorEl);

        stepContent.appendChild(formGroup);

        // ---- Suggestions list (visible quick-picks) ----
        if (suggestions.length > 0) {
            const suggestSection = document.createElement('div');
            suggestSection.className = 'branch-suggestions-section mt-16';

            const suggestLabel = document.createElement('p');
            suggestLabel.className   = 'text-secondary text-sm mb-8';
            suggestLabel.textContent = 'Common branches across repositories:';
            suggestSection.appendChild(suggestLabel);

            const pillList = document.createElement('div');
            pillList.className = 'branch-suggestion-pills';

            suggestions.forEach((name) => {
                const pill = document.createElement('button');
                pill.type      = 'button';
                pill.className = 'btn btn-secondary btn-sm branch-pill';
                pill.textContent = name;
                pill.addEventListener('click', () => {
                    input.value = name;
                    errorEl.hidden = true;
                    input.classList.remove('error');
                    input.removeAttribute('aria-invalid');
                    input.focus();
                });
                pillList.appendChild(pill);
            });

            suggestSection.appendChild(pillList);
            stepContent.appendChild(suggestSection);
        }

        // Repo count hint
        const repoCount = Object.keys(branchMap).length;
        if (repoCount > 0) {
            const hint = document.createElement('p');
            hint.className   = 'text-muted text-xs mt-16';
            hint.textContent = `Branch data available for ${repoCount} repositor${repoCount === 1 ? 'y' : 'ies'}.`;
            stepContent.appendChild(hint);
        }

        // ---- Actions ----
        const actions = document.createElement('div');
        actions.className = 'form-actions mt-24';

        const nextBtn = document.createElement('button');
        nextBtn.type      = 'button';
        nextBtn.className = 'btn btn-primary';
        nextBtn.textContent = 'Next →';

        nextBtn.addEventListener('click', () => {
            const branchName = input.value.trim();

            // Validate
            if (!branchName) {
                errorEl.textContent = 'Please enter a branch name.';
                errorEl.hidden = false;
                input.classList.add('error');
                input.setAttribute('aria-invalid', 'true');
                input.focus();
                return;
            }

            errorEl.hidden = true;
            input.classList.remove('error');
            input.removeAttribute('aria-invalid');

            onNext(branchName, data);
        });

        actions.appendChild(nextBtn);
        stepContent.appendChild(actions);

        // Auto-focus the input (unless pre-filled from a back-navigation)
        if (!initialBranch) {
            input.focus();
        }

    }).catch((err) => {
        if (!stepContent.isConnected) return;
        clearElement(stepContent);

        const errEl = document.createElement('div');
        errEl.className = 'empty-state';

        const title = document.createElement('h3');
        title.textContent = 'Failed to load branches';
        errEl.appendChild(title);

        const msg = document.createElement('p');
        msg.className   = 'text-secondary mt-8';
        msg.textContent = err.message || 'An unexpected error occurred while fetching branch data.';
        errEl.appendChild(msg);

        const retryBtn = document.createElement('button');
        retryBtn.type      = 'button';
        retryBtn.className = 'btn btn-secondary mt-16';
        retryBtn.textContent = 'Retry';
        retryBtn.addEventListener('click', () => {
            renderStep1(stepContent, projectId, wid, initialBranch, onNext);
        });
        errEl.appendChild(retryBtn);

        stepContent.appendChild(errEl);
    });
}

// ---------------------------------------------------------------------------
// Step 2 — Assign Per-Repo Branches
// ---------------------------------------------------------------------------

/**
 * Build a single assignment table row.
 *
 * @param {string}   repoId      - Repository ID (used as the row key and input name).
 * @param {Array<{name: string, isCurrent: boolean, isRemote: boolean, upstream?: string}>} branchInfos
 *   List of branches known for this repository.
 * @param {string}   chosenBranch - The branch selected in Step 1.
 * @returns {HTMLTableRowElement}
 */
function buildAssignmentRow(repoId, branchInfos, chosenBranch) {
    const tr = document.createElement('tr');
    tr.dataset.repoId = repoId;

    // ---- Repository name cell ----
    const nameCell = document.createElement('td');
    nameCell.className = 'repo-name-cell';
    const nameSpan = document.createElement('span');
    nameSpan.className   = 'repo-name font-mono text-sm';
    nameSpan.textContent = repoId;
    nameCell.appendChild(nameSpan);
    tr.appendChild(nameCell);

    // ---- Branch input cell ----
    const inputCell = document.createElement('td');
    inputCell.className = 'branch-input-cell';

    const branchInput = document.createElement('input');
    branchInput.type      = 'text';
    branchInput.name      = `branch-${repoId}`;
    branchInput.className = 'form-input branch-assignment-input';
    branchInput.value     = chosenBranch;
    branchInput.setAttribute('data-repo-id', repoId);
    branchInput.setAttribute('spellcheck', 'false');
    branchInput.setAttribute('autocomplete', 'off');
    branchInput.setAttribute('aria-label', `Branch for ${repoId}`);

    inputCell.appendChild(branchInput);
    tr.appendChild(inputCell);

    // ---- Dropdown cell ----
    const selectCell = document.createElement('td');
    selectCell.className = 'branch-select-cell';

    const select = document.createElement('select');
    select.className = 'form-select branch-assignment-select';
    select.setAttribute('aria-label', `Select a branch for ${repoId}`);

    // "Selected" optgroup at the top — the Step 1 branch
    const selectedGroup = document.createElement('optgroup');
    selectedGroup.label = 'Selected';
    const selectedOpt = document.createElement('option');
    selectedOpt.value       = chosenBranch;
    selectedOpt.textContent = chosenBranch;
    selectedGroup.appendChild(selectedOpt);
    select.appendChild(selectedGroup);

    // Remaining branches from the API (excluding the chosen branch to avoid duplication)
    const otherBranches = (branchInfos || []).filter((bi) => bi.name !== chosenBranch);

    if (otherBranches.length > 0) {
        const localGroup  = document.createElement('optgroup');
        localGroup.label  = 'Available Branches';

        otherBranches.forEach((bi) => {
            const opt = document.createElement('option');
            opt.value       = bi.name;
            opt.textContent = bi.name;
            if (bi.isCurrent) {
                opt.textContent += ' (current)';
            }
            localGroup.appendChild(opt);
        });

        select.appendChild(localGroup);
    }

    // Selecting from the dropdown copies the value into the text input
    select.addEventListener('change', () => {
        if (select.value) {
            branchInput.value = select.value;
        }
    });

    selectCell.appendChild(select);
    tr.appendChild(selectCell);

    return tr;
}

/**
 * Render Step 2 into `stepContent`.
 *
 * @param {HTMLElement}  stepContent
 * @param {string}       chosenBranch  - Branch name from Step 1.
 * @param {Object}       branchData    - Full API response from `api.branches.list()`.
 * @param {function(): void}          onBack   - Callback for "Back" button.
 * @param {function(Record<string, string>): void} onConfirm - Callback with
 *   `{ repoId: branchName }` assignments.
 */
function renderStep2(stepContent, chosenBranch, branchData, onBack, onConfirm) {
    clearElement(stepContent);

    const { branches: branchMap = {} } = branchData || {};
    const repoIds = Object.keys(branchMap);

    // ---- Description ----
    const desc = document.createElement('p');
    desc.className   = 'text-secondary mb-16';
    desc.textContent = `Review and customise the target branch per repository. Each row is pre-filled with "${chosenBranch}". Use the dropdown to quickly select an existing branch, or type a custom name directly.`;
    stepContent.appendChild(desc);

    if (repoIds.length === 0) {
        const empty = document.createElement('p');
        empty.className   = 'empty-state-inline text-secondary';
        empty.textContent = 'No repository branch data returned by the API.';
        stepContent.appendChild(empty);
    } else {
        // ---- Assignment table ----
        const tableWrapper = document.createElement('div');
        tableWrapper.className = 'table-wrapper';

        const table = document.createElement('table');
        table.className = 'data-table branch-assignment-table';

        const thead = document.createElement('thead');
        const htr   = document.createElement('tr');
        ['Repository', 'Target Branch', 'Quick-pick'].forEach((col) => {
            const th = document.createElement('th');
            th.textContent = col;
            htr.appendChild(th);
        });
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        repoIds.forEach((repoId) => {
            const branchInfos = branchMap[repoId] || [];
            tbody.appendChild(buildAssignmentRow(repoId, branchInfos, chosenBranch));
        });
        table.appendChild(tbody);
        tableWrapper.appendChild(table);
        stepContent.appendChild(tableWrapper);
    }

    // ---- Actions ----
    const actions = document.createElement('div');
    actions.className = 'form-actions mt-24';

    const backBtn = document.createElement('button');
    backBtn.type      = 'button';
    backBtn.className = 'btn btn-secondary';
    backBtn.textContent = '← Back';
    backBtn.addEventListener('click', () => onBack());

    const confirmBtn = document.createElement('button');
    confirmBtn.type      = 'button';
    confirmBtn.className = 'btn btn-primary';
    confirmBtn.textContent = 'Confirm';
    confirmBtn.addEventListener('click', () => {
        // Collect per-repo branch assignments from all text inputs.
        // Intentional fallback: if a user clears a text input, `inp.value.trim()`
        // returns an empty string which would produce an invalid assignment. The
        // `|| chosenBranch` guard silently reverts that field to the Step 1 branch
        // rather than submitting an empty value. This is deliberate UX behaviour —
        // do not replace with a validation error without updating the README and QA tests.
        /** @type {Record<string, string>} */
        const assignments = {};

        const inputs = stepContent.querySelectorAll('input.branch-assignment-input');
        inputs.forEach((inp) => {
            const rid = inp.getAttribute('data-repo-id');
            if (rid) {
                assignments[rid] = inp.value.trim() || chosenBranch;
            }
        });

        onConfirm(assignments);
    });

    actions.appendChild(backBtn);
    actions.appendChild(confirmBtn);
    stepContent.appendChild(actions);
}

// ---------------------------------------------------------------------------
// Step 3 — Results
// ---------------------------------------------------------------------------

/**
 * Result row outcome category.
 *
 * @typedef {'success'|'conflict'|'error'} OutcomeType
 */

/**
 * Build a CSS class string for a result outcome cell.
 *
 * Precedence: `conflict` is checked first and overrides `success`. A row where
 * both `conflict` and `success` are `true` is treated as a conflict (red), not
 * a success. A row where both are `false` is an error (also red).
 *
 * @param {boolean} success
 * @param {boolean} conflict
 * @returns {string}
 */
function outcomeClass(success, conflict) {
    if (conflict) return 'text-danger';
    if (success)  return 'text-success';
    return 'text-danger';
}

/**
 * Build a human-readable outcome label.
 *
 * Precedence: `conflict` is checked first and overrides `success`. A row where
 * both `conflict` and `success` are `true` is labelled "Conflict", not "Success".
 * A row where both are `false` is labelled "Error".
 *
 * @param {boolean} success
 * @param {boolean} conflict
 * @returns {string}
 */
function outcomeLabel(success, conflict) {
    if (conflict) return 'Conflict';
    if (success)  return 'Success';
    return 'Error';
}

/**
 * Build the results `<tbody>` row for a single repository.
 *
 * @param {string} repoId
 * @param {{ success: boolean, conflict: boolean, error?: string }} result
 * @returns {HTMLTableRowElement}
 */
function buildResultRow(repoId, result) {
    const { success = false, conflict = false, error } = result || {};

    const tr = document.createElement('tr');

    // Repository name
    const nameCell = document.createElement('td');
    nameCell.className = 'repo-name-cell';
    const nameSpan = document.createElement('span');
    nameSpan.className   = 'repo-name font-mono text-sm';
    nameSpan.textContent = repoId;
    nameCell.appendChild(nameSpan);
    tr.appendChild(nameCell);

    // Outcome
    const outcomeCell = document.createElement('td');
    outcomeCell.className = `outcome-cell ${outcomeClass(success, conflict)}`;
    outcomeCell.textContent = outcomeLabel(success, conflict);
    tr.appendChild(outcomeCell);

    // Detail / message
    const detailCell = document.createElement('td');
    detailCell.className = 'detail-cell';

    if (conflict) {
        // Prominent conflict message
        const conflictMsg = document.createElement('span');
        conflictMsg.className   = 'conflict-message text-danger';
        conflictMsg.textContent = 'Merge conflicts detected. Please resolve conflicts manually in your editor.';
        detailCell.appendChild(conflictMsg);
    } else if (error) {
        const errSpan = document.createElement('span');
        errSpan.className   = 'error-message text-secondary text-sm';
        errSpan.textContent = error;
        detailCell.appendChild(errSpan);
    } else if (success) {
        detailCell.textContent = '—';
    }

    tr.appendChild(detailCell);

    return tr;
}

/**
 * Render the results table given the API response.
 *
 * @param {HTMLElement} stepContent
 * @param {string}      projectId
 * @param {string}      wid
 * @param {Record<string, { success: boolean, conflict: boolean, error?: string }>} results
 */
function renderResultsTable(stepContent, projectId, wid, results) {
    clearElement(stepContent);

    const repoIds = Object.keys(results || {});

    const hasConflicts = repoIds.some((id) => results[id] && results[id].conflict);
    const hasErrors    = repoIds.some((id) => results[id] && !results[id].success && !results[id].conflict);
    const allSuccess   = repoIds.length > 0 && repoIds.every((id) => results[id] && results[id].success && !results[id].conflict);

    // ---- Summary banner ----
    if (allSuccess) {
        const banner = document.createElement('div');
        banner.className = 'result-banner result-banner-success text-success mb-16';
        banner.textContent = 'All branches switched successfully.';
        stepContent.appendChild(banner);
    } else if (hasConflicts) {
        const banner = document.createElement('div');
        banner.className = 'result-banner result-banner-warning text-danger mb-16';
        banner.textContent = 'Some repositories have merge conflicts. Please resolve them manually.';
        stepContent.appendChild(banner);
    } else if (hasErrors) {
        const banner = document.createElement('div');
        banner.className = 'result-banner result-banner-error text-danger mb-16';
        banner.textContent = 'Some repositories encountered errors during the branch switch.';
        stepContent.appendChild(banner);
    }

    // ---- Results table ----
    if (repoIds.length === 0) {
        const empty = document.createElement('p');
        empty.className   = 'empty-state-inline text-secondary';
        empty.textContent = 'No results returned.';
        stepContent.appendChild(empty);
    } else {
        const tableWrapper = document.createElement('div');
        tableWrapper.className = 'table-wrapper';

        const table = document.createElement('table');
        table.className = 'data-table branch-results-table';

        const thead = document.createElement('thead');
        const htr   = document.createElement('tr');
        ['Repository', 'Outcome', 'Details'].forEach((col) => {
            const th = document.createElement('th');
            th.textContent = col;
            htr.appendChild(th);
        });
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        repoIds.forEach((repoId) => {
            tbody.appendChild(buildResultRow(repoId, results[repoId]));
        });
        table.appendChild(tbody);
        tableWrapper.appendChild(table);
        stepContent.appendChild(tableWrapper);
    }

    // ---- Done button ----
    const actions = document.createElement('div');
    actions.className = 'form-actions mt-24';

    const doneBtn = document.createElement('button');
    doneBtn.type      = 'button';
    doneBtn.className = 'btn btn-primary';
    doneBtn.textContent = 'Done';
    doneBtn.addEventListener('click', () => {
        const target = `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}`;
        if (_router) {
            _router.navigate(target);
        } else {
            location.hash = target;
        }
    });

    actions.appendChild(doneBtn);
    stepContent.appendChild(actions);
}

/**
 * Render Step 3 into `stepContent` — submits the assignments and then shows
 * the results table.
 *
 * @param {HTMLElement}              stepContent
 * @param {string}                   projectId
 * @param {string}                   wid
 * @param {Record<string, string>}   assignments  - Per-repo branch assignments.
 */
function renderStep3(stepContent, projectId, wid, assignments) {
    showLoading(stepContent, 'Switching branches… this may take a moment.');

    api.branches.switch(projectId, wid, assignments).then((response) => {
        if (!stepContent.isConnected) return;

        const results = (response && response.results) ? response.results : {};
        renderResultsTable(stepContent, projectId, wid, results);

    }).catch((err) => {
        if (!stepContent.isConnected) return;
        clearElement(stepContent);

        const errEl = document.createElement('div');
        errEl.className = 'empty-state';

        const title = document.createElement('h3');
        title.textContent = 'Branch switch failed';
        errEl.appendChild(title);

        const msg = document.createElement('p');
        msg.className   = 'text-secondary mt-8';
        msg.textContent = err.message || 'An unexpected error occurred during the branch switch.';
        errEl.appendChild(msg);

        showToast(err.message || 'Branch switch failed.', 'error');

        // Navigate back to workspace on fatal error
        const doneBtn = document.createElement('button');
        doneBtn.type      = 'button';
        doneBtn.className = 'btn btn-secondary mt-16';
        doneBtn.textContent = '← Back to Workspace';
        doneBtn.addEventListener('click', () => {
            const target = `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}`;
            if (_router) {
                _router.navigate(target);
            } else {
                location.hash = target;
            }
        });
        errEl.appendChild(doneBtn);

        stepContent.appendChild(errEl);
    });
}

// ---------------------------------------------------------------------------
// Wizard shell — builds page chrome and dispatches step renders
// ---------------------------------------------------------------------------

/**
 * Render the full wizard into `container`.
 *
 * Builds the page header (with breadcrumb), step indicator, and a `stepContent`
 * area. Step transitions re-render only `stepContent` and the step indicator.
 *
 * @param {HTMLElement} container
 * @param {string}      projectId
 * @param {string}      wid
 */
function renderWizard(container, projectId, wid) {
    clearElement(container);

    // ---- Page header with breadcrumb ----
    const header = document.createElement('div');
    header.className = 'page-header workspace-detail-header';

    const breadcrumb = document.createElement('nav');
    breadcrumb.className = 'breadcrumb';
    breadcrumb.setAttribute('aria-label', 'Breadcrumb');

    const projectLink = document.createElement('a');
    projectLink.href        = `#/projects/${encodeURIComponent(projectId)}`;
    projectLink.textContent = projectId;
    projectLink.className   = 'breadcrumb-link';
    if (_router) {
        projectLink.addEventListener('click', (e) => {
            e.preventDefault();
            _router.navigate(`#/projects/${encodeURIComponent(projectId)}`);
        });
    }

    const sep1 = document.createElement('span');
    sep1.className   = 'breadcrumb-sep';
    sep1.textContent = ' / ';
    sep1.setAttribute('aria-hidden', 'true');

    const wsLink = document.createElement('a');
    wsLink.href        = `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}`;
    wsLink.textContent = wid;
    wsLink.className   = 'breadcrumb-link';
    if (_router) {
        wsLink.addEventListener('click', (e) => {
            e.preventDefault();
            _router.navigate(`#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}`);
        });
    }

    const sep2 = document.createElement('span');
    sep2.className   = 'breadcrumb-sep';
    sep2.textContent = ' / ';
    sep2.setAttribute('aria-hidden', 'true');

    const currentPage = document.createElement('span');
    currentPage.className   = 'breadcrumb-current';
    currentPage.textContent = 'Switch Branches';
    currentPage.setAttribute('aria-current', 'page');

    breadcrumb.appendChild(projectLink);
    breadcrumb.appendChild(sep1);
    breadcrumb.appendChild(wsLink);
    breadcrumb.appendChild(sep2);
    breadcrumb.appendChild(currentPage);
    header.appendChild(breadcrumb);

    const titleEl = document.createElement('h1');
    titleEl.className   = 'workspace-detail-title';
    titleEl.textContent = 'Switch Branches';
    header.appendChild(titleEl);

    container.appendChild(header);

    // ---- Card wrapping the wizard ----
    const card = document.createElement('div');
    card.className = 'card branch-switch-wizard';

    // Step indicator (will be replaced on transitions)
    let stepIndicator = buildStepIndicator(STEP_CHOOSE);
    card.appendChild(stepIndicator);

    // Step content area
    const stepContent = document.createElement('div');
    stepContent.className = 'wizard-step-content';
    card.appendChild(stepContent);

    container.appendChild(card);

    // ---- State ----
    // These closure variables cache the Step 1 result so that navigating Back
    // from Step 2 restores the previous branch name and avoids a redundant
    // api.branches.list() call.
    let savedBranchName = '';
    let savedBranchData = null;

    // ---- Step navigation helpers ----

    function goToStep(stepNum) {
        // Replace step indicator
        const newIndicator = buildStepIndicator(stepNum);
        card.replaceChild(newIndicator, stepIndicator);
        stepIndicator = newIndicator;
    }

    // ---- Step 1 ----
    function showStep1(initialBranch = '') {
        goToStep(STEP_CHOOSE);
        renderStep1(
            stepContent,
            projectId,
            wid,
            initialBranch,
            (branchName, branchData) => {
                savedBranchName = branchName;
                savedBranchData = branchData;
                showStep2();
            },
        );
    }

    // ---- Step 2 ----
    function showStep2() {
        goToStep(STEP_ASSIGN);
        renderStep2(
            stepContent,
            savedBranchName,
            savedBranchData,
            () => showStep1(savedBranchName),   // Back → preserve branch name
            (assignments) => showStep3(assignments),
        );
    }

    // ---- Step 3 ----
    function showStep3(assignments) {
        goToStep(STEP_RESULTS);
        renderStep3(stepContent, projectId, wid, assignments);
    }

    // Start at Step 1
    showStep1(savedBranchName);
}

// ---------------------------------------------------------------------------
// Public view entry point
// ---------------------------------------------------------------------------

/**
 * Render the Branch Switch Wizard view.
 *
 * The router calls this function with the route parameters extracted from
 * `#/projects/:id/workspaces/:wid/branch-switch`.
 *
 * @param {HTMLElement} container - The `#app` DOM element provided by the router.
 * @param {{ id: string, wid: string }} params - Route parameters.
 */
export function renderBranchSwitch(container, params) {
    const projectId = params.id;
    const wid       = params.wid;

    document.title = 'Branch Switch - ' + APP_NAME_SHORT;
    renderWizard(container, projectId, wid);
}

```
###  Path: `/gui/public/js/views/dashboard.js`

```js
/**
 * Dashboard View — Repo Parallelizer GUI.
 *
 * Renders the application's landing page: a list of all projects (with repo
 * and workspace counts) and a "Create Project" quick-action form.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {Object}      _params   - Route params (none for this route).
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { createFormField, validateRequired } from '../components/form-helpers.js';
import { clearElement } from '../utils/dom.js';
import { APP_NAME_SHORT, DEFAULT_STORE_ID } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Debounce helper
// ---------------------------------------------------------------------------

/**
 * Return a debounced version of `fn` that delays invocation by `wait` ms.
 *
 * @template {(...args: unknown[]) => void} T
 * @param {T} fn
 * @param {number} wait - Delay in milliseconds.
 * @returns {T}
 */
function debounce(fn, wait) {
    let timer;
    return function (...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), wait);
    };
}

// ---------------------------------------------------------------------------
// Router instance — imported lazily to avoid circular-dependency issues.
// app.js sets this via setRouter() immediately after instantiation.
// ---------------------------------------------------------------------------

/** @type {import('../router.js').Router|null} */
let _router = null;

/**
 * Inject the router instance so the dashboard can call `router.navigate()`.
 * Called from app.js before the router starts.
 *
 * @param {import('../router.js').Router} router
 */
export function setRouter(router) {
    _router = router;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Build a single project card DOM element.
 *
 * @param {{ id?: string, Id?: string, Name?: string, name?: string,
 *           Description?: string, description?: string,
 *           Repositories?: Array }} project
 * @param {number} workspaceCount
 * @param {Object[]} [stores] - Store list; a store badge is shown only when
 *   more than one store exists.
 * @returns {HTMLElement}
 */
function buildProjectCard(project, workspaceCount, stores = []) {
    // The backend may use either capitalised or lowercase keys — normalise.
    const id          = project.Id          || project.id          || '';
    const name        = project.Name        || project.name        || id;
    const description = project.Description || project.description || '';
    const repoCount   = Array.isArray(project.Repositories)
        ? project.Repositories.length
        : (Array.isArray(project.repositories) ? project.repositories.length : 0);

    const card = document.createElement('div');
    card.className = 'card project-card';

    // Header row: name + navigate link
    const header = document.createElement('div');
    header.className = 'card-header';

    const titleLink = document.createElement('a');
    titleLink.className = 'project-card-title';
    titleLink.href = `#/projects/${encodeURIComponent(id)}`;
    titleLink.textContent = name;
    titleLink.addEventListener('click', (e) => {
        e.preventDefault();
        if (_router) {
            _router.navigate(`#/projects/${encodeURIComponent(id)}`);
        }
    });

    const projectId = document.createElement('span');
    projectId.className = 'project-card-id text-muted';
    projectId.textContent = id;

    header.appendChild(titleLink);
    header.appendChild(projectId);
    if (stores.length > 1) {
        const storeId = project.StoreId || project.storeId || DEFAULT_STORE_ID;
        const store = stores.find((s) => s.storeId === storeId);
        const badge = document.createElement('span');
        badge.className = 'project-store-badge';
        badge.dataset.storeId = storeId;
        badge.textContent = store?.name || storeId;
        header.appendChild(badge);
    }
    card.appendChild(header);

    // Optional description
    if (description) {
        const desc = document.createElement('p');
        desc.className = 'project-card-description text-secondary';
        desc.textContent = description;
        card.appendChild(desc);
    }

    // Stats row
    const stats = document.createElement('div');
    stats.className = 'project-card-stats';

    const repoStat = document.createElement('span');
    repoStat.className = 'stat-chip';
    repoStat.textContent = `${repoCount} ${repoCount === 1 ? 'repository' : 'repositories'}`;

    const wsStat = document.createElement('span');
    wsStat.className = 'stat-chip';
    wsStat.textContent = `${workspaceCount} ${workspaceCount === 1 ? 'workspace' : 'workspaces'}`;

    const separator = document.createElement('span');
    separator.className = 'stat-separator';
    separator.textContent = '·';

    stats.appendChild(repoStat);
    stats.appendChild(separator);
    stats.appendChild(wsStat);
    card.appendChild(stats);

    return card;
}

/**
 * Render a loading skeleton inside a container element.
 *
 * @param {HTMLElement} el
 */
function showLoading(el) {
    clearElement(el);
    const wrapper = document.createElement('div');
    wrapper.className = 'loading-indicator';
    wrapper.setAttribute('aria-live', 'polite');
    wrapper.setAttribute('aria-label', 'Loading projects\u2026');

    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.textContent = 'Loading projects\u2026';

    wrapper.appendChild(spinner);
    wrapper.appendChild(label);
    el.appendChild(wrapper);
}

// ---------------------------------------------------------------------------
// Filter / Sort toolbar
// ---------------------------------------------------------------------------

/**
 * Represents the current filter and sort state for the project list toolbar.
 *
 * This object flows between {@link renderDashboard}, {@link buildFilterToolbar},
 * {@link applyFiltersAndSort}, and {@link renderProjectGrid} — covering both
 * toolbar control rendering and the filter/sort logic applied to the project list.
 *
 * @typedef {Object} FilterState
 * @property {string} search - Free-text search query matched against project names
 *   and descriptions. Empty string means "no search filter applied".
 * @property {string} repoId - ID of the repository to filter by, or `''` to show
 *   projects from all repositories ("All repositories" option). Matches `repo.id`
 *   / `repo.Id` values returned by `api.repositories.list()`.
 * @property {'alpha'|'activity'} sort - Sort order for the project list.
 *   - `'alpha'`    — alphabetical by project name (A → Z). This is the default.
 *   - `'activity'` — most recently active project first (Last Activity order).
 *
 * @example
 * // Default state — no filter, alphabetical sort
 * const filterState = { search: '', repoId: '', sort: 'alpha' };
 *
 * @example
 * // Filter to a specific repo, sorted by last activity
 * const filterState = { search: 'api', repoId: 'backend-repo', sort: 'activity' };
 */

/**
 * Build the filter/sort toolbar for the project list.
 *
 * Fetches `api.repositories.list()` to populate the repository dropdown.
 * If the fetch fails the toolbar renders without the repository dropdown and
 * shows a toast error.
 *
 * @param {FilterState} initialState      - The current filter/sort values.
 * @param {function(FilterState): void} onFilterChange - Callback fired when any
 *   control value changes.
 * @returns {Promise<HTMLElement>}
 */
async function buildFilterToolbar(initialState, onFilterChange) {
    const bar = document.createElement('div');
    bar.className = 'project-filter-toolbar';

    // ---- Current state (mutated as controls change) ----
    const state = { ...initialState };

    // ---- Helper: notify caller ----
    const notify = () => onFilterChange({ ...state });

    // ---- Search label + input ----
    const searchLabel = document.createElement('label');
    searchLabel.className = 'filter-label';
    searchLabel.textContent = 'Search:';
    searchLabel.setAttribute('for', 'project-filter-search');

    const searchInput = document.createElement('input');
    searchInput.type        = 'search';
    searchInput.id          = 'project-filter-search';
    searchInput.className   = 'form-input project-filter-search';
    searchInput.placeholder = 'Search projects\u2026';
    searchInput.value       = state.search;
    searchInput.setAttribute('aria-label', 'Search projects');

    const debouncedSearch = debounce(() => {
        state.search = searchInput.value;
        notify();
    }, 250);
    searchInput.addEventListener('input', debouncedSearch);

    bar.appendChild(searchLabel);
    bar.appendChild(searchInput);

    // ---- Repository filter label + dropdown ----
    let repos = [];
    try {
        repos = await api.repositories.list();
    } catch (err) {
        showToast(err.message || 'Failed to load repositories for filter.', 'error');
    }

    const repoLabel = document.createElement('label');
    repoLabel.className = 'filter-label';
    repoLabel.textContent = 'Repository:';
    repoLabel.setAttribute('for', 'project-filter-repo');

    const repoSelect = document.createElement('select');
    repoSelect.id = 'project-filter-repo';
    repoSelect.className = 'form-select project-filter-repo';
    repoSelect.setAttribute('aria-label', 'Filter by repository');

    if (Array.isArray(repos) && repos.length > 0) {
        const allOpt = document.createElement('option');
        allOpt.value       = '';
        allOpt.textContent = 'All repositories';
        repoSelect.appendChild(allOpt);

        repos.forEach((repo) => {
            const opt = document.createElement('option');
            opt.value       = repo.id || repo.Id || '';
            opt.textContent = repo.name || repo.Name || opt.value;
            if (opt.value === state.repoId) opt.selected = true;
            repoSelect.appendChild(opt);
        });

        repoSelect.addEventListener('change', () => {
            state.repoId = repoSelect.value;
            notify();
        });
    } else {
        const noReposOpt = document.createElement('option');
        noReposOpt.textContent = 'No repositories';
        repoSelect.appendChild(noReposOpt);
        repoSelect.disabled = true;
    }

    bar.appendChild(repoLabel);
    bar.appendChild(repoSelect);

    // ---- Sort label + selector ----
    const sortLabel = document.createElement('label');
    sortLabel.className = 'filter-label';
    sortLabel.textContent = 'Sort:';
    sortLabel.setAttribute('for', 'project-filter-sort');

    const sortSelect = document.createElement('select');
    sortSelect.id = 'project-filter-sort';
    sortSelect.className = 'form-select project-filter-sort';
    sortSelect.setAttribute('aria-label', 'Sort projects');

    const sortOptions = [
        { value: 'alpha',    label: 'Alphabetical' },
        { value: 'activity', label: 'Last Activity' },
    ];

    sortOptions.forEach(({ value, label }) => {
        const opt = document.createElement('option');
        opt.value       = value;
        opt.textContent = label;
        if (value === state.sort) opt.selected = true;
        sortSelect.appendChild(opt);
    });

    sortSelect.addEventListener('change', () => {
        state.sort = sortSelect.value;
        notify();
    });

    bar.appendChild(sortLabel);
    bar.appendChild(sortSelect);

    return bar;
}

// ---------------------------------------------------------------------------
// Create Project form
// ---------------------------------------------------------------------------

/**
 * Build and return the "Create Project" inline form section.
 * When submitted successfully, `onSuccess` is called so the caller can
 * re-render the project list.
 *
 * @param {function(): void} onSuccess
 * @param {Object[]} [stores] - Store list; the store select appears only when
 *   at least one writable folder store is connected.
 * @returns {HTMLElement}
 */
function buildCreateProjectSection(onSuccess, stores = []) {
    const section = document.createElement('section');
    section.className = 'create-project-section';

    // Toggle button
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn btn-primary';
    toggleBtn.textContent = '+ Create Project';
    section.appendChild(toggleBtn);

    // Collapsible form wrapper (hidden by default)
    const formWrapper = document.createElement('div');
    formWrapper.className = 'create-project-form-wrapper';
    formWrapper.hidden = true;
    section.appendChild(formWrapper);

    // Form
    const form = document.createElement('form');
    form.className = 'create-project-form card';
    form.noValidate = true;

    const formTitle = document.createElement('h3');
    formTitle.className = 'form-section-title';
    formTitle.textContent = 'New Project';
    form.appendChild(formTitle);

    const nameField = createFormField('Name', 'text', 'name', {
        required: true,
        placeholder: 'e.g. my-project',
    });
    form.appendChild(nameField);

    const descField = createFormField('Description', 'textarea', 'description', {
        placeholder: 'Optional — short description of the project.',
        rows: 2,
    });
    form.appendChild(descField);

    // Store select — only when a writable folder store is connected.
    const folderStores = stores.filter((s) => s.kind !== 'default' && s.storeId !== DEFAULT_STORE_ID && s.status === 'ready');
    if (folderStores.length > 0) {
        form.appendChild(createFormField('Store', 'select', 'storeId', {
            choices: [
                { value: DEFAULT_STORE_ID, label: 'Default' },
                ...folderStores.map((s) => ({ value: s.storeId, label: `${s.name || s.storeId} (${s.storeId})` })),
            ],
            value: DEFAULT_STORE_ID,
        }));
    }

    // Action row
    const actions = document.createElement('div');
    actions.className = 'form-actions';

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'btn btn-primary';
    submitBtn.textContent = 'Create';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';

    actions.appendChild(submitBtn);
    actions.appendChild(cancelBtn);
    form.appendChild(actions);

    formWrapper.appendChild(form);

    // ---------------------------------------------------------------------------
    // Behaviour
    // ---------------------------------------------------------------------------

    // Toggle form visibility
    toggleBtn.addEventListener('click', () => {
        formWrapper.hidden = !formWrapper.hidden;
        if (!formWrapper.hidden) {
            const nameInput = form.querySelector('[name="name"]');
            if (nameInput) nameInput.focus();
        }
    });

    cancelBtn.addEventListener('click', () => {
        form.reset();
        formWrapper.hidden = true;
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        if (!validateRequired(form, ['name'])) return;

        const name        = form.querySelector('[name="name"]').value.trim();
        const description = form.querySelector('[name="description"]').value.trim();

        const storeInput = form.querySelector('[name="storeId"]');
        const storeId = storeInput && storeInput.value !== DEFAULT_STORE_ID ? storeInput.value : undefined;

        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating…';

        try {
            await api.projects.create({ name, description: description || undefined, storeId });
            showToast(`Project "${name}" created successfully.`, 'success');
            form.reset();
            formWrapper.hidden = true;
            onSuccess();
        } catch (err) {
            showToast(err.message || 'Failed to create project.', 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Create';
        }
    });

    return section;
}

// ---------------------------------------------------------------------------
// Project list — data cache
// ---------------------------------------------------------------------------

/**
 * Module-level cache of fully-enriched project detail objects.
 * Each entry is `{ fullProject, wsCount }` as returned by the API fetch.
 * Populated by `renderProjectList()` and consumed by `applyFiltersAndSort()`.
 *
 * @type {Array<{ fullProject: Object, wsCount: number }>}
 */
let _allProjects = [];

// ---------------------------------------------------------------------------
// Filter / sort logic
// ---------------------------------------------------------------------------

/**
 * Apply the current filter/sort state to `_allProjects` and return the
 * matching subset in the requested order.
 *
 * Filter rules (all applied together — AND semantics):
 *   - `search`  — case-insensitive substring match against name, ID, and
 *                 description. Empty string means no filter.
 *   - `repoId`  — project must contain a repository whose `id`/`Id` equals
 *                 `repoId`. Empty string means no filter.
 *
 * Sort rules:
 *   - `'alpha'`    — ascending by name (case-insensitive); tiebreaker: project
 *                    ID ascending.
 *   - `'activity'` — descending by `LastActivity` / `lastActivity`; entries
 *                    with `null`/`undefined` activity sort last; tiebreaker:
 *                    name ascending (case-insensitive).
 *
 * @param {FilterState} filterState
 * @returns {Array<{ fullProject: Object, wsCount: number }>}
 */
export function applyFiltersAndSort(filterState, allProjects) {
    const { search, repoId, sort } = filterState;
    const needle = search.trim().toLowerCase();

    let result = allProjects.filter(({ fullProject }) => {
        const id   = (fullProject.Id   || fullProject.id          || '').toLowerCase();
        const name = (fullProject.Name || fullProject.name        || '').toLowerCase();
        const desc = (fullProject.Description || fullProject.description || '').toLowerCase();

        // Search filter — substring match across name, ID, description.
        if (needle && !name.includes(needle) && !id.includes(needle) && !desc.includes(needle)) {
            return false;
        }

        // Repository filter — project must contain the selected repo.
        // Repositories is stored as string[] (repo IDs) on the server, but
        // guard against object entries for defensive compatibility.
        if (repoId) {
            const repos = Array.isArray(fullProject.Repositories)
                ? fullProject.Repositories
                : (Array.isArray(fullProject.repositories) ? fullProject.repositories : []);
            const hasRepo = repos.some((r) =>
                (typeof r === 'string' ? r : (r.id || r.Id || '')) === repoId,
            );
            if (!hasRepo) return false;
        }

        return true;
    });

    // Sort
    if (sort === 'activity') {
        result = result.slice().sort((a, b) => {
            const aTime = a.fullProject.LastActivity || a.fullProject.lastActivity || null;
            const bTime = b.fullProject.LastActivity || b.fullProject.lastActivity || null;

            // null/undefined sorts last
            if (aTime === null && bTime === null) {
                // tiebreaker: name ascending
                return (a.fullProject.Name || a.fullProject.name || '')
                    .toLowerCase()
                    .localeCompare((b.fullProject.Name || b.fullProject.name || '').toLowerCase());
            }
            if (aTime === null) return 1;
            if (bTime === null) return -1;

            // Descending by activity timestamp
            if (aTime > bTime) return -1;
            if (aTime < bTime) return 1;

            // tiebreaker: name ascending
            return (a.fullProject.Name || a.fullProject.name || '')
                .toLowerCase()
                .localeCompare((b.fullProject.Name || b.fullProject.name || '').toLowerCase());
        });
    } else {
        // 'alpha' — ascending by name (case-insensitive); tiebreaker: project ID ascending.
        // Uses localeCompare() for consistency with the activity-sort tiebreaker above.
        result = result.slice().sort((a, b) => {
            const aName = (a.fullProject.Name || a.fullProject.name || '').toLowerCase();
            const bName = (b.fullProject.Name || b.fullProject.name || '').toLowerCase();
            const nameCmp = aName.localeCompare(bName);
            if (nameCmp !== 0) return nameCmp;
            // tiebreaker: ID ascending
            const aId = (a.fullProject.Id || a.fullProject.id || '').toLowerCase();
            const bId = (b.fullProject.Id || b.fullProject.id || '').toLowerCase();
            return aId.localeCompare(bId);
        });
    }

    return result;
}

// ---------------------------------------------------------------------------
// Project grid renderer
// ---------------------------------------------------------------------------

/**
 * Render a (possibly empty) array of project detail objects into
 * `listContainer`.
 *
 * Shows "No projects match the current filters." when `filtered` is empty but
 * `hasAnyProjects` is `true` (i.e. filters excluded everything).
 * Shows the original "No projects yet." message when there are no projects at all.
 * Otherwise renders the project cards inside a `.project-grid` wrapper.
 *
 * @param {HTMLElement}                                  listContainer
 * @param {Array<{ fullProject: Object, wsCount: number }>} filtered
 * @param {boolean} hasAnyProjects - Whether the unfiltered project list is
 *   non-empty. Used to choose the correct empty-state message.
 * @param {Object[]} stores - The loaded store list (empty when it could not be
 *   loaded); drives the per-card store badge.
 */
function renderProjectGrid(listContainer, filtered, hasAnyProjects, stores) {
    clearElement(listContainer);

    if (filtered.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        if (!hasAnyProjects) {
            empty.textContent = 'No projects yet. Use the "Create Project" button to add one.';
        } else {
            empty.textContent = 'No projects match the current filters.';
        }
        listContainer.appendChild(empty);
        return;
    }

    const grid = document.createElement('div');
    grid.className = 'project-grid';

    filtered.forEach(({ fullProject, wsCount }) => {
        grid.appendChild(buildProjectCard(fullProject, wsCount, stores));
    });

    listContainer.appendChild(grid);
}

// ---------------------------------------------------------------------------
// Project list — fetch + render
// ---------------------------------------------------------------------------

/**
 * Fetch all project data from the API, update `_allProjects`, then apply
 * the current `filterState` and render the result into `listContainer`.
 *
 * Workspace counts are fetched in parallel for each project.  If a workspace
 * fetch fails the count is shown as "0 workspaces" rather than breaking the
 * whole list.
 *
 * @param {HTMLElement} listContainer - Element to render the list into.
 * @param {FilterState} filterState   - Current filter/sort state to apply
 *   after the data is loaded.
 * @param {Object[]} stores           - The loaded store list, passed on to the grid.
 */
async function renderProjectList(listContainer, filterState, stores) {
    showLoading(listContainer);

    let projects;
    try {
        projects = await api.projects.list();
    } catch (err) {
        clearElement(listContainer);
        const errMsg = document.createElement('div');
        errMsg.className = 'empty-state error-state';
        errMsg.textContent = `Failed to load projects: ${err.message}`;
        listContainer.appendChild(errMsg);
        showToast(err.message || 'Failed to load projects.', 'error');
        return;
    }

    if (!Array.isArray(projects) || projects.length === 0) {
        _allProjects = [];
        renderProjectGrid(listContainer, [], false, stores);
        return;
    }

    // Fetch full project data + workspace counts in parallel per project.
    const projectDetails = await Promise.all(
        projects.map(async (project) => {
            const id = project.Id || project.id || '';
            let fullProject = project;
            let wsCount = 0;
            try {
                const [full, workspaces] = await Promise.all([
                    api.projects.get(id),
                    api.workspaces.list(id),
                ]);
                fullProject = full;
                wsCount = Array.isArray(workspaces) ? workspaces.length : 0;
            } catch (_err) {
                // Degrade gracefully — show index data with 0 counts.
            }
            return { fullProject, wsCount };
        }),
    );

    _allProjects = projectDetails;

    const filtered = applyFiltersAndSort(filterState, _allProjects);
    renderProjectGrid(listContainer, filtered, _allProjects.length > 0, stores);
}

// ---------------------------------------------------------------------------
// Public export — view function
// ---------------------------------------------------------------------------

/**
 * Render the dashboard view.
 *
 * @param {HTMLElement} container - The `#app` root element.
 * @param {Object}      _params   - Route params (unused).
 */
export async function renderDashboard(container, _params) {
    document.title = 'Dashboard - ' + APP_NAME_SHORT;

    // -----------------------------------------------------------------------
    // Page header
    // -----------------------------------------------------------------------
    const header = document.createElement('div');
    header.className = 'page-header';

    const title = document.createElement('h1');
    title.textContent = 'Projects';
    header.appendChild(title);

    container.appendChild(header);

    // -----------------------------------------------------------------------
    // Project list section (declared early so onFilterChange can reference it)
    // -----------------------------------------------------------------------
    const listContainer = document.createElement('div');
    listContainer.className = 'project-list-container';

    // -----------------------------------------------------------------------
    // Filter / sort toolbar (inserted between header and project list)
    // -----------------------------------------------------------------------

    /** @type {FilterState} */
    const filterState = { search: '', repoId: '', sort: 'alpha' };

    /** Store list of this render; stays empty when `api.stores.list()` fails. @type {Object[]} */
    let stores = [];

    /**
     * Called whenever a toolbar control changes.  Applies the updated
     * filter/sort state to the cached project data without re-fetching.
     *
     * @param {FilterState} newState
     */
    const onFilterChange = (newState) => {
        Object.assign(filterState, newState);
        const filtered = applyFiltersAndSort(filterState, _allProjects);
        renderProjectGrid(listContainer, filtered, _allProjects.length > 0, stores);
    };

    const toolbar = await buildFilterToolbar(filterState, onFilterChange);
    container.appendChild(toolbar);

    // Insert list container after toolbar
    container.appendChild(listContainer);

    // -----------------------------------------------------------------------
    // Create Project section
    // -----------------------------------------------------------------------
    const loadedStores = await api.stores.list().catch(() => []);
    stores = Array.isArray(loadedStores) ? loadedStores : [];
    const createSection = buildCreateProjectSection(() => {
        // Re-fetch all project data from the API and re-apply the current
        // filter/sort state so newly created projects appear immediately.
        renderProjectList(listContainer, filterState, stores);
    }, stores);
    container.appendChild(createSection);

    // -----------------------------------------------------------------------
    // Initial load
    // -----------------------------------------------------------------------
    await renderProjectList(listContainer, filterState, stores);
}

```
###  Path: `/gui/public/js/views/docs-git-tokens.js`

```js
/**
 * Documentation View: Setting Up Git Tokens — Repo Parallelizer GUI.
 *
 * A static documentation page that explains how to create and configure
 * Personal Access Tokens (PATs) in Paralizer, including the specific steps
 * required for private repositories hosted in GitHub organizations that
 * enforce SAML Single Sign-On (SSO).
 *
 * All content is hard-coded static markup — no API calls are made and no
 * user data is rendered, so innerHTML is safe to use for the page skeleton.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {Object}      _params   - Route params (none for this route).
 */

import { APP_NAME_SHORT } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Section builders
// ---------------------------------------------------------------------------

/**
 * Build the page header with an `<h1>` and a back-link to Settings.
 *
 * @returns {HTMLElement}
 */
function buildPageHeader() {
    const header = document.createElement('div');
    header.className = 'docs-page-header';

    const backLink = document.createElement('a');
    backLink.href = '#/settings';
    backLink.className = 'docs-back-link';
    backLink.textContent = '← Back to Settings';
    header.appendChild(backLink);

    const h1 = document.createElement('h1');
    h1.textContent = 'Setting Up Git Tokens';
    header.appendChild(h1);

    const intro = document.createElement('p');
    intro.className = 'docs-intro';
    intro.textContent =
        'Paralizer uses Personal Access Tokens (PATs) to authenticate with private ' +
        'Git repositories over HTTPS. This page explains how to create the right kind ' +
        'of token, configure it in Paralizer, and troubleshoot the common errors that ' +
        'occur with organization-owned repositories.';
    header.appendChild(intro);

    return header;
}

/**
 * Build a `<section>` with an `<h2>` heading.
 *
 * @param {string} headingText
 * @returns {HTMLElement}
 */
function buildSection(headingText) {
    const section = document.createElement('section');
    section.className = 'docs-section';

    const h2 = document.createElement('h2');
    h2.textContent = headingText;
    section.appendChild(h2);

    return section;
}

/**
 * Append a paragraph to an element.
 *
 * @param {HTMLElement} parent
 * @param {string}      text
 * @returns {HTMLParagraphElement}
 */
function appendP(parent, text) {
    const p = document.createElement('p');
    p.textContent = text;
    parent.appendChild(p);
    return p;
}

/**
 * Build an ordered list from an array of strings.
 *
 * @param {string[]} items
 * @returns {HTMLOListElement}
 */
function buildOl(items) {
    const ol = document.createElement('ol');
    for (const item of items) {
        const li = document.createElement('li');
        li.textContent = item;
        ol.appendChild(li);
    }
    return ol;
}

/**
 * Build a notice box (info or warning).
 *
 * @param {'info'|'warning'} type
 * @param {string}           text
 * @returns {HTMLElement}
 */
function buildNotice(type, text) {
    const div = document.createElement('div');
    div.className = `docs-notice docs-notice--${type}`;

    const p = document.createElement('p');
    p.textContent = text;
    div.appendChild(p);

    return div;
}

// ---------------------------------------------------------------------------
// Section: Adding a credential in Paralizer
// ---------------------------------------------------------------------------

function buildAddingSection() {
    const section = buildSection('Adding a Credential in Paralizer');

    appendP(section,
        'Credentials are managed in Settings → Git Credentials. Each entry holds a ' +
        'Label (a human-readable name for your reference), the Host the token applies ' +
        'to (e.g. github.com), and the Token itself.'
    );

    appendP(section, 'To add a new credential:');
    section.appendChild(buildOl([
        'Open Settings from the top navigation bar.',
        'In the Git Credentials section, click "Add / Update Credential".',
        'Fill in a Label, the Host (e.g. github.com), and paste your token.',
        'Click "Add Credential". The token is stored masked — only the last 4 characters remain visible.',
    ]));

    appendP(section,
        'Once a credential is saved, it is available for assignment to any repository ' +
        'whose remote URL hostname matches the credential\'s host. You can assign a ' +
        'credential to a repository from the Repositories list or the Repository Detail page.'
    );

    return section;
}

// ---------------------------------------------------------------------------
// Section: Classic vs Fine-Grained PATs
// ---------------------------------------------------------------------------

function buildTokenTypesSection() {
    const section = buildSection('Token Types: Classic vs Fine-Grained');

    appendP(section,
        'GitHub offers two kinds of Personal Access Tokens. Both work with Paralizer, ' +
        'but they behave differently — especially for organization-owned repositories.'
    );

    // Classic PAT
    const h3Classic = document.createElement('h3');
    h3Classic.textContent = 'Classic PAT';
    section.appendChild(h3Classic);

    appendP(section,
        'Classic tokens apply broadly to all repositories your account can access. They ' +
        'require the repo scope to clone and push to private repositories. For ' +
        'organization repositories that enforce SAML SSO, Classic PATs require an ' +
        'additional one-time SSO authorization step after the token is created — see the ' +
        '"Organization Repositories & SSO" section below.'
    );

    // Fine-Grained PAT
    const h3Fine = document.createElement('h3');
    h3Fine.textContent = 'Fine-Grained PAT';
    section.appendChild(h3Fine);

    appendP(section,
        'Fine-grained tokens are scoped to a single resource owner — either your personal ' +
        'account or an organization. They do not require a separate SSO authorization step; ' +
        'org access is granted during the token creation wizard. They also require you to ' +
        'explicitly select which repositories the token may access.'
    );

    section.appendChild(buildNotice('warning',
        'A fine-grained token created under your personal account cannot access ' +
        'organization repositories, even if you are a member of the organization. The ' +
        'resource owner must be set to the organization during creation.'
    ));

    return section;
}

// ---------------------------------------------------------------------------
// Section: Organization repos & SSO
// ---------------------------------------------------------------------------

function buildOrgSection() {
    const section = buildSection('Organization Repositories & SSO');

    appendP(section,
        'If you see a 403 error ("Write access to repository not granted") when Paralizer ' +
        'tries to clone or fetch a private repository owned by a GitHub organization, one ' +
        'of the following is the cause.'
    );

    // Fine-grained misconfiguration
    const h3Fine = document.createElement('h3');
    h3Fine.textContent = 'Fine-Grained PAT: Wrong resource owner or no repositories selected';
    section.appendChild(h3Fine);

    appendP(section,
        'If you open the token in GitHub Settings and see "This token does not have ' +
        'access to any repositories", the token is unusable for any clone operation. ' +
        'There are two things to check:'
    );

    section.appendChild(buildOl([
        'Resource owner must be the organization (e.g. IONOS-CPH), not your personal account. ' +
            'This cannot be changed after creation — you must create a new token.',
        'Repository access must be explicitly selected. Choose "Only select repositories" ' +
            'and pick the repositories Paralizer needs, or choose "All repositories" for ' +
            'broader access.',
    ]));

    appendP(section, 'To create a correctly configured fine-grained token:');
    section.appendChild(buildOl([
        'Go to github.com/settings/tokens (Fine-grained tokens tab) → Generate new token.',
        'Under Resource owner, select your organization (not your personal account).',
        'Under Repository access, select the repositories to grant access to.',
        'Under Repository permissions → Contents, set Read and Write access.',
        'Generate the token, copy it, and paste it into the Paralizer credential form.',
    ]));

    section.appendChild(buildNotice('info',
        'Blocker: if your organization does not appear in the Resource owner dropdown, ' +
        'or the token enters a "pending approval" state, the organization has not enabled ' +
        'fine-grained PAT access. Ask an org admin to enable it under ' +
        'Organization Settings → Personal access tokens, or use a Classic PAT instead.'
    ));

    // Classic PAT SSO
    const h3Classic = document.createElement('h3');
    h3Classic.textContent = 'Classic PAT: SSO authorization required';
    section.appendChild(h3Classic);

    appendP(section,
        'Classic PATs require an additional SSO authorization step for each organization ' +
        'that enforces SAML SSO. The token must be authorized after it is created; ' +
        'creating it and granting the repo scope is not enough.'
    );

    appendP(section, 'To authorize a Classic PAT for SSO:');
    section.appendChild(buildOl([
        'Go to github.com/settings/tokens → Tokens (classic).',
        'Next to the token, click Configure SSO.',
        'Click Authorize next to the organization name.',
        'Complete the SSO browser redirect using your company identity provider login.',
    ]));

    section.appendChild(buildNotice('warning',
        'Important: if you regenerate or rotate the Classic PAT, you must repeat the SSO ' +
        'authorization step for the new token. The authorization is tied to the token ' +
        'value, not your account.'
    ));

    return section;
}

// ---------------------------------------------------------------------------
// Section: SSH as an alternative
// ---------------------------------------------------------------------------

function buildSshSection() {
    const section = buildSection('SSH as an Alternative to HTTPS Tokens');

    appendP(section,
        'Paralizer also supports SSH remote URLs (git@github.com:org/repo.git). SSH ' +
        'authentication is handled entirely by your system\'s SSH agent — no credential ' +
        'entry is needed in Paralizer and no token expiry to manage.'
    );

    appendP(section, 'To use SSH:');
    section.appendChild(buildOl([
        'Verify you have an SSH key pair: run ls ~/.ssh/id_*.pub in a terminal. ' +
            'If none exists, generate one with: ssh-keygen -t ed25519 -C "your@email.com"',
        'Add the public key to your GitHub account: github.com/settings/keys.',
        'If the repository belongs to an SSO-enforced organization, also authorize the SSH key: ' +
            'GitHub Settings → SSH keys → Configure SSO → Authorize next to the organization.',
        'In Paralizer, add or edit the repository and set the remote URL to the SSH form: ' +
            'git@github.com:ORG/REPO.git (not the https:// form).',
        'Leave the Credential field for that repository unset — Paralizer will pass the ' +
            'SSH URL through to git without injecting a token.',
    ]));

    appendP(section,
        'SSH key authorization for an SSO organization is a one-time step and persists ' +
        'until the key is revoked. This makes SSH lower-maintenance than rotating HTTPS ' +
        'tokens for organization repositories.'
    );

    return section;
}

// ---------------------------------------------------------------------------
// Main render function
// ---------------------------------------------------------------------------

/**
 * Render the "Setting Up Git Tokens" documentation page.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {Object}      _params   - Route params (none for this route).
 */
export function renderDocsGitTokens(container, _params) {
    document.title = 'Git Token Setup - ' + APP_NAME_SHORT;

    container.textContent = '';

    const page = document.createElement('div');
    page.className = 'docs-page';

    page.appendChild(buildPageHeader());
    page.appendChild(buildAddingSection());
    page.appendChild(buildTokenTypesSection());
    page.appendChild(buildOrgSection());
    page.appendChild(buildSshSection());

    container.appendChild(page);
}

```
###  Path: `/gui/public/js/views/error-log.js`

```js
/**
 * Error Log View — Repo Parallelizer GUI.
 *
 * Renders a paginated, filterable table of error log entries fetched from the
 * REST API:
 *   - Severity and source filter dropdowns re-fetch entries on change.
 *   - Clicking a row toggles an inline `<pre>` detail panel below it.
 *   - "Clear All" button prompts a confirmation dialog and clears all entries.
 *   - Timestamps display relative time (e.g. "3 min ago") with the full ISO
 *     timestamp in the `title` tooltip.
 *   - Severity is rendered as a coloured badge using `.severity-error`,
 *     `.severity-warning`, `.severity-audit`, or `.severity-info` CSS classes.
 *   - All dynamic text is set via `textContent` (never `innerHTML`) for XSS
 *     safety.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {Object}      _params   - Route params (none for this route).
 */

import { api }          from '../api.js';
import { showToast }    from '../components/toast.js';
import { showConfirm }  from '../components/confirm-dialog.js';
import { normaliseErrorEntry } from '../utils/normalise.js';
import { relativeTime } from '../utils/time.js';
import { refreshNavBadge } from '../components/nav-badge.js';
import { APP_NAME_SHORT } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Severity options — kept in one place so filters and dropdowns stay in sync.
// ---------------------------------------------------------------------------

const SEVERITY_OPTIONS = [
    { value: 'all',     label: 'All Severities' },
    { value: 'error',   label: 'Error'          },
    { value: 'warning', label: 'Warning'        },
    { value: 'audit',   label: 'Audit'          },
    { value: 'info',    label: 'Info'           },
];

// ---------------------------------------------------------------------------
// Context breadcrumb helper
// ---------------------------------------------------------------------------

/**
 * Build a compact breadcrumb string from project / workspace / repository fields.
 *
 * @param {{ project: string, workspace: string, repository: string }} entry
 * @returns {string}
 */
function buildContextBreadcrumb(entry) {
    return [entry.project, entry.workspace, entry.repository]
        .filter(Boolean)
        .join(' / ') || '—';
}

// ---------------------------------------------------------------------------
// Filter bar
// ---------------------------------------------------------------------------

/**
 * Build the filter bar containing the severity and source dropdowns plus the
 * "Clear All" button.
 *
 * @param {{ severity: string, source: string }} currentFilters
 * @param {Array<{ value: string, label: string }>} sourceOptions
 * @param {function({ severity: string, source: string }): void} onFilterChange
 * @param {function(): void} onClearAll
 * @returns {HTMLElement}
 */
function buildFilterBar(currentFilters, sourceOptions, onFilterChange, onClearAll) {
    const bar = document.createElement('div');
    bar.className = 'error-log-filter-bar';

    // ---- Severity dropdown ----
    const severityLabel = document.createElement('label');
    severityLabel.textContent = 'Severity:';
    severityLabel.setAttribute('for', 'error-log-severity-filter');
    severityLabel.className = 'filter-label';

    const severitySelect = document.createElement('select');
    severitySelect.id        = 'error-log-severity-filter';
    severitySelect.className = 'form-select';

    SEVERITY_OPTIONS.forEach(({ value, label }) => {
        const opt = document.createElement('option');
        opt.value       = value;
        opt.textContent = label;
        opt.selected    = value === currentFilters.severity;
        severitySelect.appendChild(opt);
    });

    // ---- Source dropdown ----
    const sourceLabel = document.createElement('label');
    sourceLabel.textContent = 'Source:';
    sourceLabel.setAttribute('for', 'error-log-source-filter');
    sourceLabel.className = 'filter-label';

    const sourceSelect = document.createElement('select');
    sourceSelect.id        = 'error-log-source-filter';
    sourceSelect.className = 'form-select';

    sourceOptions.forEach(({ value, label }) => {
        const opt = document.createElement('option');
        opt.value       = value;
        opt.textContent = label;
        opt.selected    = value === currentFilters.source;
        sourceSelect.appendChild(opt);
    });
    // ---- Clear All button ----
    const clearBtn = document.createElement('button');
    clearBtn.type      = 'button';
    clearBtn.className = 'btn btn-danger';
    clearBtn.textContent = 'Clear All';

    // ---- Event wiring ----
    function emitFilterChange() {
        onFilterChange({
            severity: severitySelect.value,
            source:   sourceSelect.value,
        });
    }

    severitySelect.addEventListener('change', emitFilterChange);
    sourceSelect.addEventListener('change', emitFilterChange);
    clearBtn.addEventListener('click', onClearAll);

    // ---- Assemble ----
    bar.appendChild(severityLabel);
    bar.appendChild(severitySelect);
    bar.appendChild(sourceLabel);
    bar.appendChild(sourceSelect);
    bar.appendChild(clearBtn);

    return bar;
}

// ---------------------------------------------------------------------------
// Table building
// ---------------------------------------------------------------------------

/**
 * Build the `<thead>` element for the error log table.
 *
 * @returns {HTMLTableSectionElement}
 */
function buildTableHead() {
    const thead = document.createElement('thead');
    const tr    = document.createElement('tr');

    ['Timestamp', 'Severity', 'Source', 'Context', 'Message'].forEach((label) => {
        const th = document.createElement('th');
        th.textContent = label;
        tr.appendChild(th);
    });

    thead.appendChild(tr);
    return thead;
}

/**
 * Build a severity badge `<span>` for the given severity string.
 *
 * @param {string} severity - 'error', 'warning', 'audit', 'info', or any other string.
 * @returns {HTMLSpanElement}
 */
function buildSeverityBadge(severity) {
    const badge = document.createElement('span');
    const normalised = severity ? severity.toLowerCase() : '';
    badge.className = normalised
        ? `severity-badge severity-${normalised}`
        : 'severity-badge';
    badge.textContent = severity || '—';
    return badge;
}

/**
 * Build a table row pair: the main data row and a hidden detail row below it.
 *
 * Clicking the main row toggles the visibility of the detail row.
 *
 * @param {Object} rawEntry - Raw entry object from the API response.
 * @returns {DocumentFragment} A fragment containing the data row and the
 *   (initially hidden) detail row.
 */
function buildEntryRows(rawEntry) {
    const entry = normaliseErrorEntry(rawEntry);
    const frag  = document.createDocumentFragment();

    // ---- Main data row ----
    const tr = document.createElement('tr');
    tr.className = 'error-log-entry-row';
    tr.setAttribute('role', 'button');
    tr.setAttribute('tabindex', '0');
    tr.setAttribute('aria-expanded', 'false');

    // Timestamp cell
    const tsCell = document.createElement('td');
    tsCell.className = 'error-log-ts-cell';
    const tsSpan = document.createElement('span');
    tsSpan.textContent = relativeTime(entry.timestamp);
    tsSpan.title       = entry.timestamp;
    tsCell.appendChild(tsSpan);
    tr.appendChild(tsCell);

    // Severity cell
    const severityCell = document.createElement('td');
    severityCell.className = 'error-log-severity-cell';
    severityCell.appendChild(buildSeverityBadge(entry.severity));
    tr.appendChild(severityCell);

    // Source cell
    const sourceCell = document.createElement('td');
    sourceCell.className = 'error-log-source-cell';
    sourceCell.textContent = entry.source || '—';
    tr.appendChild(sourceCell);

    // Context cell
    const contextCell = document.createElement('td');
    contextCell.className = 'error-log-context-cell text-muted';
    contextCell.textContent = buildContextBreadcrumb(entry);
    tr.appendChild(contextCell);

    // Message cell
    const msgCell = document.createElement('td');
    msgCell.className = 'error-log-message-cell';
    msgCell.textContent = entry.message || '—';
    tr.appendChild(msgCell);

    // ---- Detail row (hidden by default) ----
    const detailTr = document.createElement('tr');
    detailTr.className = 'error-log-detail-row';
    detailTr.hidden    = true;

    const detailTd = document.createElement('td');
    detailTd.colSpan = 5;

    const pre = document.createElement('pre');
    pre.className  = 'error-log-detail-pre';
    pre.textContent = entry.details || '(no details)';

    detailTd.appendChild(pre);
    detailTr.appendChild(detailTd);

    // ---- Toggle behaviour ----
    function toggleDetail() {
        const expanded = detailTr.hidden;
        detailTr.hidden = !expanded;
        tr.setAttribute('aria-expanded', String(expanded));
        tr.classList.toggle('is-expanded', expanded);
    }

    tr.addEventListener('click', toggleDetail);
    tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleDetail();
        }
    });

    frag.appendChild(tr);
    frag.appendChild(detailTr);
    return frag;
}

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

/**
 * Build an empty-state row spanning all columns.
 *
 * @returns {HTMLTableRowElement}
 */
function buildEmptyRow() {
    const tr = document.createElement('tr');
    tr.className = 'error-log-empty-row';

    const td = document.createElement('td');
    td.colSpan = 5;
    td.className = 'text-muted';
    td.textContent = 'No error log entries found.';

    tr.appendChild(td);
    return tr;
}

// ---------------------------------------------------------------------------
// Main render function
// ---------------------------------------------------------------------------

/**
 * Render the Error Log view into `container`.
 *
 * Called by the router whenever the user navigates to `#/error-log`.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {Object}      _params   - Route params (none for this route).
 */
export async function renderErrorLog(container, _params) {
    document.title = 'Error Log - ' + APP_NAME_SHORT;

    // ---- Active filter state ----
    const filters = {
        severity: 'all',
        source:   'all',
    };

    // Current source options (fetched from API; refreshed after clear).
    let sourceOptions = [{ value: 'all', label: 'All Sources' }];

    // ---- Scaffold ----
    container.textContent = '';

    const heading = document.createElement('h1');
    heading.textContent = 'Error Log';
    container.appendChild(heading);

    // Filter bar placeholder — re-created on each render.
    const filterBarSlot = document.createElement('div');
    filterBarSlot.className = 'error-log-filter-bar-slot';
    container.appendChild(filterBarSlot);

    // Summary line (e.g. "42 entries")
    const summary = document.createElement('p');
    summary.className = 'error-log-summary text-muted';
    container.appendChild(summary);

    // Table wrapper
    const tableWrapper = document.createElement('div');
    tableWrapper.className = 'table-responsive';
    container.appendChild(tableWrapper);

    const table = document.createElement('table');
    table.className = 'error-log-table';
    table.appendChild(buildTableHead());

    const tbody = document.createElement('tbody');
    table.appendChild(tbody);
    tableWrapper.appendChild(table);

    // ---- loadSources — fetches distinct source values and rebuilds filter bar ----
    async function loadSources() {
        try {
            const result = await api.errorLog.sources();
            const fetched = Array.isArray(result.sources) ? result.sources : [];
            sourceOptions = [
                { value: 'all', label: 'All Sources' },
                ...fetched.map((s) => ({ value: s, label: s })),
            ];
        } catch {
            // Non-fatal — keep the current sourceOptions (at minimum "All Sources").
        }
        rebuildFilterBar();
    }

    // ---- loadEntries — re-fetches and re-renders the tbody ----
    async function loadEntries() {
        tbody.textContent = '';
        summary.textContent = 'Loading…';

        /** @type {{ severity?: string, source?: string }} */
        const apiParams = {};
        if (filters.severity !== 'all') apiParams.severity = filters.severity;
        if (filters.source   !== 'all') apiParams.source   = filters.source;

        let result;
        try {
            result = await api.errorLog.list(apiParams);
        } catch (err) {
            summary.textContent = '';
            showToast(err.message || 'Failed to load error log.', 'error');
            return;
        }

        const entries = Array.isArray(result.entries) ? result.entries : [];
        const total   = typeof result.total === 'number' ? result.total : entries.length;

        summary.textContent = `${total} entr${total === 1 ? 'y' : 'ies'}`;

        if (entries.length === 0) {
            tbody.appendChild(buildEmptyRow());
            return;
        }

        entries.forEach((rawEntry) => {
            tbody.appendChild(buildEntryRows(rawEntry));
        });
    }

    // ---- onFilterChange ----
    function onFilterChange(newFilters) {
        filters.severity = newFilters.severity;
        filters.source   = newFilters.source;
        loadEntries();
    }

    // ---- onClearAll ----
    async function onClearAll() {
        try {
            await showConfirm(
                'Clear Error Log',
                'Delete all error log entries? This action cannot be undone.',
            );
        } catch {
            // User cancelled — do nothing.
            return;
        }

        try {
            await api.errorLog.clear();
            showToast('Error log cleared.', 'success');
            // Reset filters, refresh sources (log is now empty), and reload.
            filters.severity = 'all';
            filters.source   = 'all';
            await loadSources();
            loadEntries();
            refreshNavBadge();
        } catch (err) {
            showToast(err.message || 'Failed to clear error log.', 'error');
        }
    }

    // ---- rebuildFilterBar — replaces the filter bar DOM node ----
    function rebuildFilterBar() {
        filterBarSlot.textContent = '';
        filterBarSlot.appendChild(buildFilterBar(filters, sourceOptions, onFilterChange, onClearAll));
    }

    // ---- Initial render ----
    await loadSources();
    await loadEntries();
}

```
###  Path: `/gui/public/js/views/notes-collected.js`

```js
/**
 * Notes Collected View — Repo Parallelizer GUI.
 *
 * Two-panel layout:
 *   - Left sidebar: all workspaces grouped by project (collapsible groups).
 *     Workspaces with existing notes are visually distinguished with a
 *     `.has-notes` class on the sidebar item.
 *   - Right main panel: editable note cards for workspaces with non-empty notes.
 *     On initial load only non-empty note cards are rendered.
 *     Clicking a sidebar item for a workspace with a card scrolls to it.
 *     Clicking a sidebar item for a workspace without a card creates a new
 *     empty card and focuses the textarea.
 *     Each card auto-saves after 1000 ms of inactivity (debounce).
 *     Saving an empty note removes the card and clears the sidebar indicator.
 *
 * Data flow:
 *   1. `api.notes.list()` fetches the raw PascalCase `GET /api/notes` response.
 *   2. `normaliseNotesResponse()` converts it to a camelCase
 *      `{ projects: [{ projectId, projectName, workspaces: [{ workspaceId, notes }] }] }`
 *      structure used throughout the view.
 *   3. A `notesMap` (`Map<"${projectId}|${workspaceId}", string>`) mirrors the
 *      current note text in memory, keeping sidebar indicators and newly-created
 *      cards in sync with saves without re-fetching from the server.
 *
 * All dynamic text is set via `textContent` (never `innerHTML`) for XSS safety.
 *
 * @param {HTMLElement} container - The `#app` DOM element provided by the router.
 * @param {Object}      _params   - Route params (none for this route).
 */

import { api }                    from '../api.js';
import { showToast }              from '../components/toast.js';
import { normaliseNotesResponse } from '../utils/normalise.js';
import { APP_NAME_SHORT }         from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Internal DOM helpers
// ---------------------------------------------------------------------------

/**
 * Find a note card in the main panel by project + workspace ID using dataset
 * attributes (avoids CSS-escaping concerns with arbitrary ID strings).
 *
 * @param {HTMLElement} mainPanel
 * @param {string}      projectId
 * @param {string}      workspaceId
 * @returns {HTMLElement|null}
 */
function findCard(mainPanel, projectId, workspaceId) {
    for (const card of mainPanel.querySelectorAll('.notes-card')) {
        if (card.dataset.projectId === projectId && card.dataset.workspaceId === workspaceId) {
            return card;
        }
    }
    return null;
}

/**
 * Find a sidebar list item by project + workspace ID.
 *
 * @param {HTMLElement} sidebar
 * @param {string}      projectId
 * @param {string}      workspaceId
 * @returns {HTMLElement|null}
 */
function findSidebarItem(sidebar, projectId, workspaceId) {
    for (const item of sidebar.querySelectorAll('.notes-sidebar-item')) {
        if (item.dataset.projectId === projectId && item.dataset.workspaceId === workspaceId) {
            return item;
        }
    }
    return null;
}

// ---------------------------------------------------------------------------
// Empty-state management
// ---------------------------------------------------------------------------

/**
 * Show or hide the "no notes" empty-state message based on whether the main
 * panel contains any note cards.
 *
 * @param {HTMLElement} mainPanel
 */
function refreshEmptyState(mainPanel) {
    const existing = mainPanel.querySelector('.notes-empty-state');
    const hasCards = mainPanel.querySelector('.notes-card') !== null;
    if (hasCards && existing) {
        existing.remove();
    } else if (!hasCards && !existing) {
        const p = document.createElement('p');
        p.className = 'notes-empty-state';
        p.textContent = 'No workspace notes yet. Click a workspace in the sidebar to add one.';
        mainPanel.appendChild(p);
    }
}

// ---------------------------------------------------------------------------
// Sidebar builder
// ---------------------------------------------------------------------------

/**
 * Build the left sidebar listing all workspaces grouped by project.
 *
 * Each project is rendered as a `<details>` element (open by default) so
 * groups are collapsible. Sidebar items with existing notes carry the
 * `.has-notes` modifier class.
 *
 * @param {Array<{ projectId: string, projectName: string,
 *   workspaces: Array<{ workspaceId: string, notes: string }> }>} projects
 * @param {function(string, string): void} onItemClick
 *   Called with (projectId, workspaceId) when a sidebar button is clicked.
 * @returns {HTMLElement}
 */
function buildSidebar(projects, onItemClick) {
    const aside = document.createElement('aside');
    aside.className = 'notes-sidebar';

    const heading = document.createElement('h2');
    heading.className = 'notes-sidebar-heading';
    heading.textContent = 'Workspaces';
    aside.appendChild(heading);

    for (const project of projects) {
        const details = document.createElement('details');
        details.className = 'notes-sidebar-group';
        details.open = true;

        const summary = document.createElement('summary');
        summary.className = 'notes-sidebar-group-title';
        summary.textContent = project.projectName || project.projectId;
        details.appendChild(summary);

        const ul = document.createElement('ul');
        ul.className = 'notes-sidebar-list';

        for (const ws of project.workspaces) {
            const li = document.createElement('li');
            li.className = 'notes-sidebar-item';
            li.dataset.projectId   = project.projectId;
            li.dataset.workspaceId = ws.workspaceId;
            if (ws.notes) {
                li.classList.add('has-notes');
            }

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'notes-sidebar-btn';
            btn.textContent = ws.workspaceId;
            btn.addEventListener('click', () => onItemClick(project.projectId, ws.workspaceId));

            li.appendChild(btn);
            ul.appendChild(li);
        }

        details.appendChild(ul);
        aside.appendChild(details);
    }

    return aside;
}

// ---------------------------------------------------------------------------
// Note card builder
// ---------------------------------------------------------------------------

/**
 * Build a single editable note card for a workspace.
 *
 * The card header contains a clickable link to the workspace detail view.
 * The textarea fires a 1000 ms debounced save on `input` events.
 * A status span (aria-live="polite") shows Saving… / Saved / Save failed.
 *
 * @param {string}   projectId
 * @param {string}   projectName
 * @param {string}   workspaceId
 * @param {string}   initialNotes
 * @param {function(string, string, string): Promise<void>} onSave
 *   Called with (projectId, workspaceId, notes). Rejects on save failure.
 * @param {function(): void} onEmpty
 *   Called (after a successful save) when the note text is empty.
 * @returns {HTMLElement}
 */
function buildNoteCard(projectId, projectName, workspaceId, initialNotes, onSave, onEmpty) {
    const article = document.createElement('article');
    article.className = 'notes-card';
    article.dataset.projectId   = projectId;
    article.dataset.workspaceId = workspaceId;

    // ---- Card header ----
    const header = document.createElement('header');
    header.className = 'notes-card-header';

    const link = document.createElement('a');
    link.href = `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(workspaceId)}`;
    link.className = 'notes-card-ws-link';
    // textContent used intentionally: projectName/workspaceId come from the
    // server response and must not be treated as markup.
    link.textContent = `${projectName || projectId} \u203a ${workspaceId}`;
    header.appendChild(link);

    const statusEl = document.createElement('span');
    statusEl.className = 'notes-card-status';
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.hidden = true;
    header.appendChild(statusEl);

    article.appendChild(header);

    // ---- Textarea ----
    const textarea = document.createElement('textarea');
    textarea.className = 'notes-card-textarea';
    textarea.value = initialNotes;
    textarea.rows = 6;
    article.appendChild(textarea);

    // ---- Debounced auto-save ----
    let debounceTimer = null;

    textarea.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
            statusEl.textContent = 'Saving\u2026';
            statusEl.hidden = false;
            try {
                await onSave(projectId, workspaceId, textarea.value);
                if (textarea.value === '') {
                    onEmpty();
                    return;
                }
                statusEl.textContent = 'Saved';
                setTimeout(() => { statusEl.hidden = true; }, 3000);
            } catch {
                statusEl.textContent = 'Save failed.';
            }
        }, 1000);
    });

    return article;
}

// ---------------------------------------------------------------------------
// Public view entry point
// ---------------------------------------------------------------------------

/**
 * Render the Notes Collected view.
 *
 * Fetches all workspace notes via `api.notes.list()`, normalises the response,
 * then builds a two-panel layout: sidebar on the left, scrollable main panel
 * on the right.
 *
 * @param {HTMLElement} container - The `#app` DOM element provided by the router.
 * @param {Object}      _params   - Route params (none for this route).
 */
export async function renderNotesCollected(container, _params) {
    document.title = 'Notes - ' + APP_NAME_SHORT;

    // Show loading state immediately.
    const loadingEl = document.createElement('p');
    loadingEl.className = 'notes-loading';
    loadingEl.textContent = 'Loading notes\u2026';
    container.appendChild(loadingEl);

    let rawResponse;
    /** @type {{ notesColumns?: number, notesCardHeight?: number }} */
    let displaySettings;
    try {
        [rawResponse, displaySettings] = await Promise.all([
            api.notes.list(),
            api.config.notesDisplay.get().catch(() => ({})),
        ]);
    } catch (err) {
        container.removeChild(loadingEl);
        showToast(`Failed to load notes: ${err.message}`, 'error');
        const errEl = document.createElement('p');
        errEl.className = 'notes-error';
        errEl.textContent = 'Could not load workspace notes. Please try again.';
        container.appendChild(errEl);
        return;
    }

    container.removeChild(loadingEl);

    const { projects } = normaliseNotesResponse(rawResponse);

    // ---- In-memory notes map — keeps local state in sync with saves ----
    /** @type {Map<string, string>} Key: `${projectId}|${workspaceId}` */
    const notesMap = new Map();
    for (const project of projects) {
        for (const ws of project.workspaces) {
            notesMap.set(`${project.projectId}|${ws.workspaceId}`, ws.notes);
        }
    }

    // ---- Layout container ----
    const layout = document.createElement('div');
    layout.className = 'notes-view';

    // ---- Main panel ----
    const mainPanel = document.createElement('div');
    mainPanel.className = 'notes-main';

    // Apply display settings from API (gracefully degrade if fetch failed).
    if (displaySettings.notesColumns) {
        mainPanel.style.gridTemplateColumns = `repeat(${displaySettings.notesColumns}, 1fr)`;
    }
    if (displaySettings.notesCardHeight) {
        // notesCardHeight is always an integer (pixels) per the NotesDisplayConfig typedef
        // (see api.js — @property {number} notesCardHeight, range 120–800), so appending
        // 'px' unconditionally is safe. If the API contract changes to include units, remove the suffix.
        mainPanel.style.setProperty('--notes-card-height', `${displaySettings.notesCardHeight}px`);
    }

    // Forward-declare sidebar so handlers can reference it after assignment.
    /** @type {HTMLElement} */
    let sidebar; // assigned below after handlers are defined

    // ---- Shared save handler ----
    async function handleSave(projectId, workspaceId, notes) {
        await api.workspaces.update(projectId, workspaceId, { notes });
        notesMap.set(`${projectId}|${workspaceId}`, notes);
        // Update sidebar indicator for non-empty saves.
        if (notes) {
            findSidebarItem(sidebar, projectId, workspaceId)?.classList.add('has-notes');
        }
    }

    // ---- Handler: note saved as empty → remove card + clear sidebar indicator ----
    function handleCardEmpty(projectId, workspaceId) {
        const card = findCard(mainPanel, projectId, workspaceId);
        if (card) card.remove();

        findSidebarItem(sidebar, projectId, workspaceId)?.classList.remove('has-notes');
        notesMap.set(`${projectId}|${workspaceId}`, '');
        refreshEmptyState(mainPanel);
    }

    // ---- Sidebar click handler ----
    function handleSidebarClick(projectId, workspaceId) {
        const existingCard = findCard(mainPanel, projectId, workspaceId);
        if (existingCard) {
            // Card already exists — scroll to it and focus.
            existingCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
            existingCard.querySelector('.notes-card-textarea')?.focus();
            return;
        }

        // No card yet — create a new empty one.
        const project = projects.find((p) => p.projectId === projectId);
        const projectName   = project ? project.projectName : projectId;
        const currentNotes  = notesMap.get(`${projectId}|${workspaceId}`) ?? '';

        const card = buildNoteCard(
            projectId,
            projectName,
            workspaceId,
            currentNotes,
            handleSave,
            () => handleCardEmpty(projectId, workspaceId),
        );

        mainPanel.appendChild(card);
        refreshEmptyState(mainPanel);
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        card.querySelector('.notes-card-textarea')?.focus();
    }

    // ---- Build sidebar (uses handleSidebarClick defined above) ----
    sidebar = buildSidebar(projects, handleSidebarClick);
    layout.appendChild(sidebar);

    // ---- Populate main panel with cards for non-empty notes ----
    for (const project of projects) {
        for (const ws of project.workspaces) {
            if (ws.notes) {
                const card = buildNoteCard(
                    project.projectId,
                    project.projectName,
                    ws.workspaceId,
                    ws.notes,
                    handleSave,
                    () => handleCardEmpty(project.projectId, ws.workspaceId),
                );
                mainPanel.appendChild(card);
            }
        }
    }

    refreshEmptyState(mainPanel);
    layout.appendChild(mainPanel);
    container.appendChild(layout);
}

```
###  Path: `/gui/public/js/views/project-custom-files.js`

```js
/**
 * Project Custom Files tab — Repo Parallelizer GUI.
 *
 * CRUD for the files a project copies into every workspace. Rendered inside
 * the "Custom Files" tab panel of `project-detail.js`.
 *
 *   - List: label, workspace-relative path, "listed in AGENTS.md" state,
 *     Edit / Delete per row.
 *   - Editor form (add + edit share one form): label, directory, file name,
 *     description, plain-text content (monospace textarea, no highlighting),
 *     and a "List in AGENTS.md" switch (default off).
 *
 * The server is authoritative for validation (path containment, collisions,
 * size); the form only does cheap required-field/format checks and shows the
 * server's message inline when a save is rejected.
 *
 * ## Keyboard
 *
 * Inside the content textarea, Tab inserts a tab character (scripts and
 * Makefiles need them). To avoid a keyboard trap, pressing Escape first makes
 * the next Tab/Shift+Tab move focus as normal; the hint under the field says so.
 *
 * @module project-custom-files
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { buildFileDefinitionTable, buildFileDefinitionEditor } from '../components/file-definition-editor.js';

/** Extensions that the server marks executable (mirror of `isExecutableFile`). */
const EXECUTABLE_EXTENSIONS = ['.sh', '.bash', '.zsh', '.ksh', '.command'];

/**
 * Normalise a custom file object from the backend (PascalCase or camelCase).
 *
 * @param {Object} f
 * @returns {{ id: string, directory: string, fileName: string, label: string, description: string, content: string, listInAgents: boolean }}
 */
export function normaliseCustomFile(f) {
    return {
        id:           f.Id           || f.id           || '',
        directory:    f.Directory    ?? f.directory    ?? '',
        fileName:     f.FileName     ?? f.fileName     ?? '',
        label:        f.Label        ?? f.label        ?? '',
        description:  f.Description  ?? f.description  ?? '',
        content:      f.Content      ?? f.content      ?? '',
        listInAgents: (f.ListInAgents ?? f.listInAgents) === true,
    };
}

/**
 * Join a directory and file name into the workspace-relative display path.
 *
 * @param {string} directory
 * @param {string} fileName
 * @returns {string}
 */
export function formatCustomFilePath(directory, fileName) {
    const dir = (directory || '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    const name = (fileName || '').trim();
    return dir === '' || dir === '.' ? name : `${dir}/${name}`;
}

/**
 * Client-side mirror of the server's executable heuristic, used only for the
 * live hint in the form. The server decides what is actually written.
 *
 * @param {string} fileName
 * @param {string} content
 * @returns {boolean}
 */
export function isExecutableHint(fileName, content) {
    const lower = (fileName || '').trim().toLowerCase();
    return EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext)) || (content || '').startsWith('#!');
}

/**
 * Build the Custom Files section.
 *
 * @param {string} projectId
 * @param {Array<Object>} rawFiles - `project.CustomFiles` from the API (may be undefined).
 * @param {function(): Promise<void>} onRefresh - Re-renders the whole project view.
 * @returns {HTMLElement}
 */
export function buildCustomFilesSection(projectId, rawFiles, onRefresh) {
    const files = Array.isArray(rawFiles) ? rawFiles.map(normaliseCustomFile) : [];

    const section = document.createElement('section');
    section.className = 'project-custom-files-section';

    const intro = document.createElement('p');
    intro.className = 'text-secondary custom-files-intro';
    intro.textContent =
        'Files listed here are copied into every workspace of this project and kept in sync. ' +
        'Edits made to a copy inside a workspace are overwritten on the next sync, and deleting ' +
        'an entry (or changing its path or name) removes the old copies from all workspaces.';
    section.appendChild(intro);

    const editorSlot = document.createElement('div');
    editorSlot.className = 'custom-file-editor-slot';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-secondary btn-sm';
    addBtn.textContent = '+ Add Custom File';

    /** Opens the editor for `file` (or a blank one) and hides the add button. */
    function openEditor(file) {
        editorSlot.replaceChildren(
            buildEditorForm(projectId, file, {
                onSaved: onRefresh,
                onClose: () => {
                    editorSlot.replaceChildren();
                    addBtn.hidden = false;
                    addBtn.focus();
                },
            }),
        );
        addBtn.hidden = true;
        const first = editorSlot.querySelector('input, textarea');
        if (first) first.focus();
    }

    addBtn.addEventListener('click', () => openEditor(null));

    if (files.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'empty-state-inline text-secondary';
        empty.textContent = 'No custom files yet.';
        section.appendChild(empty);
    } else {
        section.appendChild(buildFileTable(projectId, files, openEditor, onRefresh));
    }

    const toolbar = document.createElement('div');
    toolbar.className = 'custom-files-toolbar';
    toolbar.appendChild(addBtn);
    section.appendChild(toolbar);
    section.appendChild(editorSlot);

    return section;
}

/**
 * @param {string} projectId
 * @param {ReturnType<typeof normaliseCustomFile>[]} files
 * @param {function(Object): void} openEditor
 * @param {function(): Promise<void>} onRefresh
 * @returns {HTMLElement} A scroll wrapper containing the table.
 */
function buildFileTable(projectId, files, openEditor, onRefresh) {
    return buildFileDefinitionTable({
        files,
        caption: 'Custom files of this project',
        pathColumnHeader: 'Path in workspace',
        formatPath: (file) => formatCustomFilePath(file.directory, file.fileName),
        statusColumn: {
            header: 'In AGENTS.md',
            render: (file) => (file.listInAgents ? 'Listed' : '—'),
            ariaLabel: (file) => (file.listInAgents ? '' : 'Not listed'),
        },
        onEdit: openEditor,
        onDelete: async (file) => {
            // Lets a cancel/Escape rejection from showConfirm propagate unchanged — the
            // table's own catch just re-enables the Delete button, with no toast, matching
            // the pre-extraction behaviour of never disabling it for a cancelled confirm.
            await showConfirm(
                'Delete Custom File',
                `Delete "${file.label}" (${formatCustomFilePath(file.directory, file.fileName)})? ` +
                'The copies in all workspaces of this project are removed from disk. ' +
                'This cannot be undone.',
            );
            try {
                await api.projects.customFiles.remove(projectId, file.id);
            } catch (err) {
                showToast(err.message || 'Failed to delete custom file.', 'error');
                throw err;
            }
            showToast(`Custom file "${file.label}" deleted.`, 'success');
            await onRefresh();
        },
    });
}

/**
 * Build the add/edit form.
 *
 * @param {string} projectId
 * @param {ReturnType<typeof normaliseCustomFile>|null} file - `null` for a new file.
 * @param {{ onSaved: function(): Promise<void>, onClose: function(): void }} cb
 * @returns {HTMLElement}
 */
function buildEditorForm(projectId, file, cb) {
    const isEdit = file !== null;

    return buildFileDefinitionEditor({
        file,
        pathPrefixLabel: '<workspace>/',
        computeExecutableHint: isExecutableHint,
        formatPathPreview: formatCustomFilePath,
        onSave: async (payload) => {
            if (isEdit) {
                await api.projects.customFiles.update(projectId, file.id, payload);
            } else {
                await api.projects.customFiles.create(projectId, payload);
            }
            showToast(`Custom file "${payload.label}" ${isEdit ? 'saved' : 'created'}.`, 'success');
            await cb.onSaved();
        },
        onClose: cb.onClose,
    });
}

```
###  Path: `/gui/public/js/views/project-detail.js`

```js
/**
 * Project Detail View — Repo Parallelizer GUI.
 *
 * Renders the full detail page for a single project:
 *   - Project metadata (ID, name/description with inline description edit).
 *   - Repositories section: list with per-repo Remove (deletes the repo's cloned
 *     folders from disk across this project's workspaces; the global repository
 *     record is retained), plus "Add Repository" picker.
 *   - Custom Files tab (see `project-custom-files.js`): per-project files copied into
 *     every workspace, with an add/edit form and delete.
 *   - Directives tab (see `project-directives.js`): project-wide agent directives
 *     rendered into every workspace's generated AGENTS.md.
 *   - Workspaces section: list with links, per-workspace Delete (STABLE disabled),
 *     and "Add Workspace" form.
 *   - Rename Project action (changes project ID).
 *   - Delete Project action.
 *
 * ## Data fetching
 *
 * On render, `GET /api/projects/:id`, `GET /api/projects/:id/workspaces`, and
 * `GET /api/repositories` are issued in parallel via `Promise.all`. A loading
 * spinner is shown until all three resolve.
 *
 * ## Refresh strategy (full-refresh-on-mutation)
 *
 * After any successful mutation (add/remove repository, add/delete workspace),
 * the view re-renders itself completely by calling `renderProjectDetail`
 * recursively via the internal `refresh()` helper. This triggers three new
 * parallel API calls and rebuilds the full DOM from scratch.
 *
 * Trade-off: simplicity and guaranteed consistency over efficiency. For the
 * current usage scale this is the right default. A targeted section re-render
 * (e.g. refreshing only the repository list) is a deferred optimisation —
 * it would save two redundant requests per mutation but adds stateful diffing
 * complexity.
 *
 * ## Router injection
 *
 * This module exports `setRouter(router)` so that `renderProjectDetail` can
 * call `router.navigate()` on rename and delete without creating a circular
 * import with `app.js`. `app.js` calls `setProjectDetailRouter(router)` (the
 * aliased import) before `router.start()`. The `_router` variable is
 * null-guarded in all three navigation sites so the view remains functional
 * in test contexts where no router is injected.
 *
 * @module project-detail
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { createFormField, validateRequired, WORKSPACE_ID_PATTERN } from '../components/form-helpers.js';
import { normaliseProject, normaliseRepo, normaliseWorkspace } from '../utils/normalise.js';
import { STABLE_WS_ID, APP_NAME_SHORT } from '../utils/constants.js';
import { buildCredentialBadge } from '../utils/dom.js';
import { buildCustomFilesSection } from './project-custom-files.js';
import { buildProjectDirectivesSection } from './project-directives.js';
import { buildRepositoryRoleCell } from './project-repository-roles.js';
import { buildProjectStorageSection } from './project-storage-section.js';

// ---------------------------------------------------------------------------
// Router reference — injected from app.js via setRouter()
// app.js calls setRouter(router) before router.start() to avoid circular deps.
// ---------------------------------------------------------------------------

/** @type {import('../router.js').Router|null} */
let _router = null;

/**
 * Last active tab, remembered per project so the full re-render that follows
 * a mutation (e.g. saving a custom file) does not bounce the user back to
 * the first tab.
 * @type {{ projectId: string, tabId: string }|null}
 */
let _activeTab = null;

/**
 * Inject the router instance so project-detail can navigate on rename/delete.
 * Called from app.js before the router starts.
 *
 * @param {import('../router.js').Router} router
 */
export function setRouter(router) {
    _router = router;
}

// ---------------------------------------------------------------------------
// Normalisation helpers — imported from utils/normalise.js
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Loading helper
// ---------------------------------------------------------------------------

/**
 * Render a loading spinner into `el`.
 *
 * @param {HTMLElement} el
 * @param {string} [label]
 */
function showLoading(el, label = 'Loading…') {
    el.innerHTML = `
        <div class="loading-indicator" aria-live="polite">
            <span class="spinner" aria-hidden="true"></span>
            <span>${label}</span>
        </div>
    `;
}

// ---------------------------------------------------------------------------
// Section builders
// ---------------------------------------------------------------------------

/**
 * Build the project metadata header section.
 * Description is editable inline: clicking the edit icon shows a textarea;
 * Save calls `api.projects.update()`.
 *
 * @param {{ id: string, name: string, description: string }} project
 * @returns {HTMLElement}
 */
function buildMetaSection(project) {
    const section = document.createElement('section');
    section.className = 'project-meta-section';

    // Top row: name + ID + edit icon
    const topRow = document.createElement('div');
    topRow.className = 'project-meta-top-row';

    const nameEl = document.createElement('h1');
    nameEl.className = 'project-meta-name';
    nameEl.textContent = project.name || project.id;

    const idLabel = document.createElement('span');
    idLabel.className = 'project-meta-id text-muted';
    idLabel.textContent = project.id;

    const editIconBtn = document.createElement('button');
    editIconBtn.type      = 'button';
    editIconBtn.className = 'btn-icon project-meta-edit-icon';
    editIconBtn.title     = 'Edit project description';
    editIconBtn.setAttribute('aria-label', 'Edit project description');
    editIconBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 1.5l3 3L5 14H2v-3L11.5 1.5z"/></svg>';

    topRow.appendChild(nameEl);
    topRow.appendChild(idLabel);
    topRow.appendChild(editIconBtn);
    section.appendChild(topRow);

    // Description — read-mode
    const descRow = document.createElement('div');
    descRow.className = 'project-meta-desc-row';

    const descDisplay = document.createElement('p');
    descDisplay.className = 'project-meta-description text-secondary';
    descDisplay.textContent = project.description || 'No description.';

    descRow.appendChild(descDisplay);
    section.appendChild(descRow);

    // Description — edit-mode (hidden initially)
    const editRow = document.createElement('div');
    editRow.className = 'project-meta-edit-row';
    editRow.hidden = true;

    const descTextarea = document.createElement('textarea');
    descTextarea.className = 'form-textarea';
    descTextarea.rows  = 2;
    descTextarea.value = project.description;
    descTextarea.setAttribute('aria-label', 'Project description');
    editRow.appendChild(descTextarea);

    const editActions = document.createElement('div');
    editActions.className = 'form-actions';

    const saveDescBtn = document.createElement('button');
    saveDescBtn.type      = 'button';
    saveDescBtn.className = 'btn btn-primary btn-sm';
    saveDescBtn.textContent = 'Save';

    const cancelDescBtn = document.createElement('button');
    cancelDescBtn.type      = 'button';
    cancelDescBtn.className = 'btn btn-secondary btn-sm';
    cancelDescBtn.textContent = 'Cancel';

    editActions.appendChild(saveDescBtn);
    editActions.appendChild(cancelDescBtn);
    editRow.appendChild(editActions);
    section.appendChild(editRow);

    // ---- Behaviour ----

    editIconBtn.addEventListener('click', () => {
        descRow.hidden   = true;
        editRow.hidden   = false;
        descTextarea.value = project.description;
        descTextarea.focus();
    });

    cancelDescBtn.addEventListener('click', () => {
        descRow.hidden = false;
        editRow.hidden = true;
    });

    saveDescBtn.addEventListener('click', async () => {
        const newDesc = descTextarea.value.trim();
        saveDescBtn.disabled = true;
        saveDescBtn.textContent = 'Saving…';

        try {
            await api.projects.update(project.id, { description: newDesc });
            project.description = newDesc;
            descDisplay.textContent = newDesc || 'No description.';
            showToast('Description updated.', 'success');
            editRow.hidden = true;
            descRow.hidden = false;
        } catch (err) {
            showToast(err.message || 'Failed to update description.', 'error');
        } finally {
            saveDescBtn.disabled = false;
            saveDescBtn.textContent = 'Save';
        }
    });

    return section;
}

/**
 * Build the Repositories section for a project.
 *
 * Lists repos currently in the project (cross-referenced with global repo list
 * for name/URL). Provides a Remove button per repo — which permanently deletes
 * the repository's cloned folders from disk in every workspace of this project
 * while retaining the global repository record — and an "Add Repository"
 * picker that excludes already-added repos.
 *
 * @param {string}   projectId       - Current project ID.
 * @param {string[]} projectRepoIds  - Repo IDs currently in the project.
 * @param {Array<{ id: string, name: string, url: string }>} allRepos
 *   Full global repository list.
 * @param {function(): Promise<void>} onRefresh - Re-renders the entire view.
 * @param {Record<string, string>} [repositoryRoles] - Role text per repo ID.
 * @returns {HTMLElement}
 */
function buildRepositoriesSection(projectId, projectRepoIds, allRepos, onRefresh, repositoryRoles = {}) {
    const section = document.createElement('section');
    section.className = 'project-repos-section';

    // Build a map for quick lookup: repoId → { id, name, url }
    const repoMap = new Map(allRepos.map((r) => [r.id, r]));

    // ---- Repo table ----
    if (projectRepoIds.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'empty-state-inline text-secondary';
        empty.textContent = 'No repositories in this project yet.';
        section.appendChild(empty);
    } else {
        const table = document.createElement('table');
        table.className = 'data-table repos-table';

        const thead = document.createElement('thead');
        const htr   = document.createElement('tr');
        ['Name', 'ID', 'Credential', 'Role / relations', 'Actions'].forEach((label) => {
            const th = document.createElement('th');
            th.textContent = label;
            htr.appendChild(th);
        });
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');

        projectRepoIds.forEach((repoId) => {
            const repo = repoMap.get(repoId);
            const tr = document.createElement('tr');

            // Name cell
            const nameCell = document.createElement('td');
            nameCell.textContent = repo ? (repo.name || repo.id) : repoId;
            tr.appendChild(nameCell);

            // ID cell
            const idCell = document.createElement('td');
            idCell.className = 'text-muted font-mono';
            idCell.textContent = repoId;
            tr.appendChild(idCell);

            // Credential status cell
            const credCell = document.createElement('td');
            credCell.className = 'repo-credential-cell';
            credCell.appendChild(buildCredentialBadge(repo && repo.credentialId));
            tr.appendChild(credCell);

            // Role / relations cell (inline click-to-edit)
            tr.appendChild(buildRepositoryRoleCell(projectId, repoId, repositoryRoles[repoId]));

            // Actions cell
            const actCell = document.createElement('td');
            actCell.className = 'actions';

            const removeBtn = document.createElement('button');
            removeBtn.type      = 'button';
            removeBtn.className = 'btn btn-danger btn-sm';
            removeBtn.textContent = 'Remove';

            removeBtn.addEventListener('click', async () => {
                const label = repo ? (repo.name || repo.id) : repoId;
                try {
                    await showConfirm(
                        'Remove Repository',
                        `Remove "${label}" from this project? The repository's cloned folders in every workspace of this project will be permanently deleted from disk. The global repository record itself is retained and can be re-added later.`,
                    );
                } catch {
                    return;
                }

                removeBtn.disabled = true;
                removeBtn.textContent = 'Removing…';

                try {
                    await api.projects.removeRepository(projectId, repoId);
                    showToast(`Repository "${label}" removed from project.`, 'success');
                    await onRefresh();
                } catch (err) {
                    showToast(err.message || 'Failed to remove repository.', 'error');
                    removeBtn.disabled = false;
                    removeBtn.textContent = 'Remove';
                }
            });

            actCell.appendChild(removeBtn);
            tr.appendChild(actCell);
            tbody.appendChild(tr);
        });

        table.appendChild(tbody);
        section.appendChild(table);
    }

    // ---- Add Repository picker ----
    const availableRepos = allRepos.filter((r) => !projectRepoIds.includes(r.id));

    if (availableRepos.length > 0) {
        const addRow = document.createElement('div');
        addRow.className = 'add-repo-picker-row';

        const selectEl = document.createElement('select');
        selectEl.className = 'form-select repo-picker-select';

        const defaultOpt = document.createElement('option');
        defaultOpt.value       = '';
        defaultOpt.textContent = '— Select a repository to add —';
        selectEl.appendChild(defaultOpt);

        availableRepos.forEach((r) => {
            const opt = document.createElement('option');
            opt.value       = r.id;
            opt.textContent = r.name ? `${r.name} (${r.id})` : r.id;
            selectEl.appendChild(opt);
        });

        const addBtn = document.createElement('button');
        addBtn.type      = 'button';
        addBtn.className = 'btn btn-primary btn-sm';
        addBtn.textContent = 'Add';

        addRow.appendChild(selectEl);
        addRow.appendChild(addBtn);
        section.appendChild(addRow);

        addBtn.addEventListener('click', async () => {
            const selectedId = selectEl.value;
            if (!selectedId) {
                showToast('Please select a repository to add.', 'error');
                return;
            }

            addBtn.disabled = true;
            addBtn.textContent = 'Adding…';

            try {
                await api.projects.addRepository(projectId, selectedId);
                const label = repoMap.get(selectedId);
                showToast(
                    `Repository "${label ? (label.name || label.id) : selectedId}" added to project.`,
                    'success',
                );
                await onRefresh();
            } catch (err) {
                showToast(err.message || 'Failed to add repository.', 'error');
                addBtn.disabled = false;
                addBtn.textContent = 'Add';
            }
        });
    } else if (allRepos.length > 0) {
        const allAdded = document.createElement('p');
        allAdded.className = 'empty-state-inline text-secondary';
        allAdded.textContent = 'All registered repositories are already in this project.';
        section.appendChild(allAdded);
    }

    return section;
}

/**
 * Build the Workspaces section for a project.
 *
 * Lists workspaces with ID, description, creation date, current branches,
 * a link to the workspace detail view, and a Delete button (disabled for STABLE).
 * Includes an "Add Workspace" form.
 *
 * @param {string}   projectId  - Current project ID.
 * @param {Array<{ id: string, description: string, createdAt: string, initialized: boolean }>} workspaces
 * @param {Record<string, Record<string, Object>|null>} wsStatusMap - Keyed by workspace ID; values are status maps (repoId → GitStatusInfo) or null.
 * @param {Record<string, { healthy: boolean, issues: Array<{ type: string, severity: string, message: string, fixAction: string, repositoryId?: string }> }|null>} wsHealthMap - Keyed by workspace ID; null when health fetch failed or workspace is uninitialized.
 * @param {function(): Promise<void>} onRefresh - Re-renders the entire view.
 * @returns {HTMLElement}
 */
function buildWorkspacesSection(projectId, workspaces, wsStatusMap, wsHealthMap, onRefresh) {
    const section = document.createElement('section');
    section.className = 'project-workspaces-section';

    // ---- Workspace list ----
    if (workspaces.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'empty-state-inline text-secondary';
        empty.textContent = 'No workspaces yet.';
        section.appendChild(empty);
    } else {
        const table = document.createElement('table');
        table.className = 'data-table workspaces-table';

        const thead = document.createElement('thead');
        const htr   = document.createElement('tr');
        ['ID', 'Description', 'Created', 'Branches', 'Health', 'Actions'].forEach((label) => {
            const th = document.createElement('th');
            th.textContent = label;
            htr.appendChild(th);
        });
        thead.appendChild(htr);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');

        workspaces.forEach((ws) => {
            const tr = document.createElement('tr');
            tr.dataset.workspaceId = ws.id;

            // ID + link cell
            const idCell = document.createElement('td');
            const wsLink = document.createElement('a');
            wsLink.href      = `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(ws.id)}`;
            wsLink.textContent = ws.id;
            wsLink.className = 'workspace-link';
            if (_router) {
                wsLink.addEventListener('click', (e) => {
                    e.preventDefault();
                    _router.navigate(
                        `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(ws.id)}`,
                    );
                });
            }
            idCell.appendChild(wsLink);
            tr.appendChild(idCell);

            // Description cell
            const descCell = document.createElement('td');
            descCell.textContent = ws.description || '—';
            tr.appendChild(descCell);

            // Created-at cell
            const createdCell = document.createElement('td');
            createdCell.className = 'text-muted';
            if (ws.createdAt) {
                try {
                    createdCell.textContent = new Date(ws.createdAt).toLocaleDateString();
                } catch {
                    createdCell.textContent = ws.createdAt;
                }
            } else {
                createdCell.textContent = '—';
            }
            tr.appendChild(createdCell);

            // Branches cell — aggregated current branches across all repos in this workspace
            const branchesCell = document.createElement('td');
            branchesCell.className = 'workspace-branches-cell font-mono text-muted';
            const repoStatuses = wsStatusMap[ws.id];
            if (repoStatuses && typeof repoStatuses === 'object') {
                const branches = Object.values(repoStatuses)
                    .map((s) => s && s.currentBranch)
                    .filter(Boolean);
                const unique = [...new Set(branches)];
                branchesCell.textContent = unique.length > 0 ? unique.join(', ') : '—';
            } else {
                branchesCell.textContent = '—';
            }
            tr.appendChild(branchesCell);

            // Health cell — badge shown only for initialized workspaces with issues.
            // Uninitialized workspaces and healthy workspaces render an empty cell.
            const healthCell = document.createElement('td');
            healthCell.className = 'workspace-health-cell';
            if (ws.initialized) {
                const healthReport = wsHealthMap[ws.id];
                if (
                    healthReport &&
                    !healthReport.healthy &&
                    Array.isArray(healthReport.issues) &&
                    healthReport.issues.length > 0
                ) {
                    const badge = document.createElement('span');
                    badge.className = 'health-badge';

                    const icon = document.createElement('span');
                    icon.setAttribute('aria-hidden', 'true');
                    icon.textContent = '\u26a0';
                    badge.appendChild(icon);

                    const label = document.createElement('span');
                    const n = healthReport.issues.length;
                    label.textContent = `${n} ${n === 1 ? 'issue' : 'issues'}`;
                    badge.appendChild(label);

                    healthCell.appendChild(badge);
                }
            }
            tr.appendChild(healthCell);

            // Actions cell
            const actCell = document.createElement('td');
            actCell.className = 'workspace-actions-cell';

            const isStable = ws.id === STABLE_WS_ID;

            if (!isStable) {
                const deleteBtn = document.createElement('button');
                deleteBtn.type      = 'button';
                deleteBtn.className = 'btn btn-danger btn-sm';
                deleteBtn.textContent = 'Delete';

                deleteBtn.addEventListener('click', async () => {
                    try {
                        await showConfirm(
                            'Delete Workspace',
                            `Delete workspace "${ws.id}"? All cloned repositories in this workspace will be permanently removed. This action cannot be undone.`,
                        );
                    } catch {
                        return;
                    }

                    deleteBtn.disabled    = true;
                    deleteBtn.textContent = 'Deleting…';

                    try {
                        await api.workspaces.delete(projectId, ws.id);
                        showToast(`Workspace "${ws.id}" deleted.`, 'success');
                        await onRefresh();
                    } catch (err) {
                        showToast(err.message || 'Failed to delete workspace.', 'error');
                        deleteBtn.disabled    = false;
                        deleteBtn.textContent = 'Delete';
                    }
                });

                actCell.appendChild(deleteBtn);
            }
            tr.appendChild(actCell);

            tbody.appendChild(tr);
        });

        table.appendChild(tbody);
        section.appendChild(table);
    }

    // ---- Add Workspace form ----
    const addSection = buildAddWorkspaceForm(projectId, onRefresh);
    section.appendChild(addSection);

    return section;
}

/**
 * Build the "Add Workspace" collapsible form.
 *
 * Workspace ID must match /^[A-Z]{2,10}$/ (2-10 uppercase letters).
 *
 * @param {string}   projectId
 * @param {function(): Promise<void>} onSuccess
 * @returns {HTMLElement}
 */
function buildAddWorkspaceForm(projectId, onSuccess) {
    const wrapper = document.createElement('div');
    wrapper.className = 'add-workspace-wrapper';

    const toggleBtn = document.createElement('button');
    toggleBtn.type      = 'button';
    toggleBtn.className = 'btn btn-secondary btn-sm';
    toggleBtn.textContent = '+ Add Workspace';
    wrapper.appendChild(toggleBtn);

    const formWrapper = document.createElement('div');
    formWrapper.className = 'add-workspace-form-wrapper';
    formWrapper.hidden = true;
    wrapper.appendChild(formWrapper);

    const form = document.createElement('form');
    form.className = 'add-workspace-form card';
    form.noValidate = true;

    const formTitle = document.createElement('h4');
    formTitle.className = 'form-section-title';
    formTitle.textContent = 'New Workspace';
    form.appendChild(formTitle);

    const wsIdField = createFormField('Workspace ID', 'text', 'workspaceId', {
        required: true,
        placeholder: 'e.g. DEV or FEATURE',
        hint: 'Must be 2–10 uppercase letters (A-Z only).',
    });
    form.appendChild(wsIdField);

    const descField = createFormField('Description', 'textarea', 'description', {
        placeholder: 'Optional — short description.',
        rows: 2,
    });
    form.appendChild(descField);

    // Inline validation error area for workspaceId format
    const wsIdInput = wsIdField.querySelector('[name="workspaceId"]');
    const wsIdErrorEl = wsIdField.querySelector('.field-error');

    const actions = document.createElement('div');
    actions.className = 'form-actions';

    const submitBtn = document.createElement('button');
    submitBtn.type      = 'submit';
    submitBtn.className = 'btn btn-primary btn-sm';
    submitBtn.textContent = 'Create';

    const cancelBtn = document.createElement('button');
    cancelBtn.type      = 'button';
    cancelBtn.className = 'btn btn-secondary btn-sm';
    cancelBtn.textContent = 'Cancel';

    actions.appendChild(submitBtn);
    actions.appendChild(cancelBtn);
    form.appendChild(actions);
    formWrapper.appendChild(form);

    // ---- Behaviour ----

    toggleBtn.addEventListener('click', () => {
        formWrapper.hidden = !formWrapper.hidden;
        if (!formWrapper.hidden && wsIdInput) wsIdInput.focus();
    });

    cancelBtn.addEventListener('click', () => {
        form.reset();
        formWrapper.hidden = true;
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        if (!validateRequired(form, ['workspaceId'])) return;

        const workspaceId = wsIdInput ? wsIdInput.value.trim() : '';

        // Validate format: 2-10 uppercase A-Z only
        if (!WORKSPACE_ID_PATTERN.test(workspaceId)) {
            if (wsIdErrorEl) {
                wsIdErrorEl.textContent = 'Must be 2–10 uppercase letters (A-Z only).';
                wsIdErrorEl.hidden = false;
            }
            if (wsIdInput) {
                wsIdInput.classList.add('error');
                wsIdInput.setAttribute('aria-invalid', 'true');
                wsIdInput.focus();
            }
            return;
        }

        const description = form.querySelector('[name="description"]').value.trim();

        submitBtn.disabled = true;
        submitBtn.textContent = 'Creating…';

        try {
            await api.workspaces.create(projectId, {
                workspaceId,
                description: description || undefined,
            });
            showToast(`Workspace "${workspaceId}" created.`, 'success');
            form.reset();
            formWrapper.hidden = true;
            await onSuccess();
        } catch (err) {
            showToast(err.message || 'Failed to create workspace.', 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Create';
        }
    });

    return wrapper;
}

/**
 * Build the "Rename Project" action section.
 *
 * Shows a text input for the new ID plus a confirmation dialog explaining
 * the consequences (filesystem rename).  On success, navigates to the new URL.
 *
 * @param {{ id: string, name: string }} project
 * @returns {HTMLElement}
 */
function buildRenameSection(project) {
    const section = document.createElement('section');
    section.className = 'project-rename-section card danger-zone-section';

    const heading = document.createElement('h3');
    heading.className = 'section-title danger-title';
    heading.textContent = 'Rename Project';
    section.appendChild(heading);

    const desc = document.createElement('p');
    desc.className = 'text-secondary';
    desc.textContent =
        'Changing the project ID renames the underlying directory on the filesystem and updates all references. ' +
        'Existing workspace links will stop working until updated.';
    section.appendChild(desc);

    const row = document.createElement('div');
    row.className = 'rename-row';

    const newIdInput = document.createElement('input');
    newIdInput.type        = 'text';
    newIdInput.className   = 'form-input rename-input';
    newIdInput.placeholder = 'New project ID';
    newIdInput.setAttribute('aria-label', 'New project ID');
    row.appendChild(newIdInput);

    const renameBtn = document.createElement('button');
    renameBtn.type      = 'button';
    renameBtn.className = 'btn btn-warning';
    renameBtn.textContent = 'Rename…';
    row.appendChild(renameBtn);

    section.appendChild(row);

    renameBtn.addEventListener('click', async () => {
        const newId = newIdInput.value.trim();
        if (!newId) {
            newIdInput.focus();
            showToast('Please enter a new project ID.', 'error');
            return;
        }

        if (newId === project.id) {
            showToast('The new ID is the same as the current ID.', 'error');
            return;
        }

        try {
            await showConfirm(
                'Rename Project',
                `Rename project "${project.id}" to "${newId}"? ` +
                `This renames the directory on disk and changes the URL. ` +
                `All existing workspace links will use the new project ID.`,
            );
        } catch {
            return;
        }

        renameBtn.disabled = true;
        renameBtn.textContent = 'Renaming…';

        try {
            await api.projects.rename(project.id, newId);
            showToast(`Project renamed to "${newId}".`, 'success');
            if (_router) {
                _router.navigate(`#/projects/${encodeURIComponent(newId)}`);
            }
        } catch (err) {
            showToast(err.message || 'Failed to rename project.', 'error');
            renameBtn.disabled = false;
            renameBtn.textContent = 'Rename…';
        }
    });

    return section;
}

/**
 * Build the "Delete Project" action section.
 *
 * Shows a strong warning and confirmation dialog before deletion.
 * On success, navigates back to the dashboard (#/).
 *
 * @param {{ id: string, name: string, storeId?: string }} project
 * @param {{ storeId: string, name?: string }|undefined} [store] - The project's
 *   store when it is in the store list (the ID is used when it is not).
 * @returns {HTMLElement}
 */
function buildDeleteSection(project, store) {
    const section = document.createElement('section');
    section.className = 'project-delete-section card danger-zone-section';

    const heading = document.createElement('h3');
    heading.className = 'section-title danger-title';
    heading.textContent = 'Delete Project';
    section.appendChild(heading);

    const desc = document.createElement('p');
    desc.className = 'text-secondary';
    desc.textContent =
        'Permanently deletes this project and all its workspaces from the filesystem. ' +
        'This action cannot be undone.';
    section.appendChild(desc);

    const deleteBtn = document.createElement('button');
    deleteBtn.type      = 'button';
    deleteBtn.className = 'btn btn-danger';
    deleteBtn.textContent = 'Delete Project…';
    section.appendChild(deleteBtn);

    deleteBtn.addEventListener('click', async () => {
        const storeSentence = project.storeId && project.storeId !== 'default'
            ? ` It is also removed from store "${store?.name || project.storeId}" (${project.storeId}), which others may share.`
            : '';
        try {
            await showConfirm(
                'Delete Project',
                `Permanently delete project "${project.name || project.id}"? ` +
                `All workspaces and cloned repositories will be removed from disk. ` +
                `This action cannot be undone.` + storeSentence,
            );
        } catch {
            return;
        }

        deleteBtn.disabled = true;
        deleteBtn.textContent = 'Deleting…';

        try {
            await api.projects.delete(project.id);
            showToast(`Project "${project.name || project.id}" deleted.`, 'success');
            if (_router) {
                _router.navigate('#/');
            }
        } catch (err) {
            showToast(err.message || 'Failed to delete project.', 'error');
            deleteBtn.disabled = false;
            deleteBtn.textContent = 'Delete Project…';
        }
    });

    return section;
}

// ---------------------------------------------------------------------------
// Public export — view function
// ---------------------------------------------------------------------------

/**
 * Render the Project Detail view.
 *
 * @param {HTMLElement} container - The `#app` root element.
 * @param {Object}      params    - Route params — expects `params.id`.
 */
export async function renderProjectDetail(container, params) {
    const projectId = decodeURIComponent(params.id || '');

    // -----------------------------------------------------------------------
    // Show loading state while fetching data
    // -----------------------------------------------------------------------
    showLoading(container, 'Loading project…');

    // -----------------------------------------------------------------------
    // Data fetching — all three in parallel
    // -----------------------------------------------------------------------
    let project, workspaces, allRepos, stores;
    try {
        [project, workspaces, allRepos, stores] = await Promise.all([
            api.projects.get(projectId),
            api.workspaces.list(projectId),
            api.repositories.list(),
            api.stores.list().catch(() => []),
        ]);
    } catch (err) {
        container.innerHTML = '';
        const errMsg = document.createElement('div');
        errMsg.className = 'empty-state error-state';
        errMsg.textContent = `Failed to load project: ${err.message}`;
        container.appendChild(errMsg);
        showToast(err.message || 'Failed to load project.', 'error');
        return;
    }

    const normProject    = normaliseProject(project);
    document.title = `${normProject.name || projectId} - ${APP_NAME_SHORT}`;
    const normWorkspaces = Array.isArray(workspaces)
        ? workspaces.map(normaliseWorkspace)
        : [];
    const normAllRepos   = Array.isArray(allRepos)
        ? allRepos.map(normaliseRepo)
        : [];

    // -----------------------------------------------------------------------
    // Fetch workspace statuses for the branches column (best-effort)
    // -----------------------------------------------------------------------
    /** @type {Record<string, Record<string, Object>|null>} */
    const wsStatusMap = {};
    /** @type {Record<string, { healthy: boolean, issues: Array }|null>} */
    const wsHealthMap = {};
    const initializedWs = normWorkspaces.filter((ws) => ws.initialized);
    if (initializedWs.length > 0) {
        const [statusResults, healthResults] = await Promise.all([
            Promise.allSettled(
                initializedWs.map((ws) => api.status.get(projectId, ws.id)),
            ),
            Promise.allSettled(
                initializedWs.map((ws) => api.workspaces.health(projectId, ws.id)),
            ),
        ]);
        initializedWs.forEach((ws, i) => {
            wsStatusMap[ws.id] = statusResults[i].status === 'fulfilled'
                ? statusResults[i].value
                : null;
            wsHealthMap[ws.id] = healthResults[i].status === 'fulfilled'
                ? healthResults[i].value
                : null;
        });
    }

    // -----------------------------------------------------------------------
    // Re-render helper — re-fetches all data and re-renders the view
    // -----------------------------------------------------------------------
    async function refresh() {
        container.innerHTML = '';
        await renderProjectDetail(container, params);
    }

    // -----------------------------------------------------------------------
    // Clear loading state; build the real UI
    // -----------------------------------------------------------------------
    container.innerHTML = '';

    // ---- Page header (back link only — name is in the meta section) ----
    const backLink = document.createElement('a');
    backLink.href      = '#/';
    backLink.className = 'back-link text-muted';
    backLink.textContent = '← Projects';
    if (_router) {
        backLink.addEventListener('click', (e) => {
            e.preventDefault();
            _router.navigate('#/');
        });
    }
    container.appendChild(backLink);

    // ---- Metadata section ----
    container.appendChild(buildMetaSection(normProject));

    // ---- Storage section (hidden when only the default store exists) ----
    const storeList = Array.isArray(stores) ? stores : [];
    const storageSection = buildProjectStorageSection({
        project: normProject,
        stores: storeList,
        onMoved: refresh,
    });
    if (storageSection) container.appendChild(storageSection);

    // ---- Tab navigation ----
    const tabNav = document.createElement('nav');
    tabNav.className = 'tab-nav';
    tabNav.setAttribute('role', 'tablist');

    const tabs = [
        { id: 'workspaces', label: 'Workspaces' },
        { id: 'repositories', label: 'Repositories' },
        { id: 'custom-files', label: 'Custom Files' },
        { id: 'directives', label: 'Directives' },
        { id: 'danger', label: 'Danger Zone' },
    ];

    const panels = {};

    const restoredTab = _activeTab && _activeTab.projectId === projectId
        ? tabs.findIndex((t) => t.id === _activeTab.tabId)
        : -1;
    const activeIndex = restoredTab === -1 ? 0 : restoredTab;

    tabs.forEach((tab, index) => {
        const isActive = index === activeIndex;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tab-btn' + (isActive ? ' active' : '');
        btn.textContent = tab.label;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        btn.setAttribute('aria-controls', `tab-panel-${tab.id}`);
        btn.dataset.tab = tab.id;
        tabNav.appendChild(btn);

        const panel = document.createElement('div');
        panel.id = `tab-panel-${tab.id}`;
        panel.className = 'tab-panel' + (isActive ? ' active' : '');
        panel.setAttribute('role', 'tabpanel');
        panels[tab.id] = panel;
    });

    tabNav.addEventListener('click', (e) => {
        const btn = e.target.closest('.tab-btn');
        if (!btn) return;
        const tabId = btn.dataset.tab;
        _activeTab = { projectId, tabId };

        tabNav.querySelectorAll('.tab-btn').forEach((b) => {
            b.classList.remove('active');
            b.setAttribute('aria-selected', 'false');
        });
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');

        Object.values(panels).forEach((p) => p.classList.remove('active'));
        panels[tabId].classList.add('active');
    });

    container.appendChild(tabNav);

    // ---- Repositories panel ----
    panels.repositories.appendChild(
        buildRepositoriesSection(
            normProject.id,
            normProject.repositories,
            normAllRepos,
            refresh,
            normProject.repositoryRoles,
        ),
    );
    container.appendChild(panels.repositories);

    // ---- Custom Files panel ----
    panels['custom-files'].appendChild(
        buildCustomFilesSection(normProject.id, normProject.customFiles, refresh),
    );
    container.appendChild(panels['custom-files']);

    // ---- Directives panel ----
    panels.directives.appendChild(buildProjectDirectivesSection(normProject.id));
    container.appendChild(panels.directives);

    // ---- Workspaces panel ----
    panels.workspaces.appendChild(
        buildWorkspacesSection(normProject.id, normWorkspaces, wsStatusMap, wsHealthMap, refresh),
    );
    container.appendChild(panels.workspaces);

    // ---- Danger zone panel ----
    const dangerZone = document.createElement('div');
    dangerZone.className = 'danger-zone';

    dangerZone.appendChild(buildRenameSection(normProject));
    dangerZone.appendChild(buildDeleteSection(
        normProject,
        storeList.find((s) => s.storeId === normProject.storeId),
    ));

    panels.danger.appendChild(dangerZone);
    container.appendChild(panels.danger);
}

```
###  Path: `/gui/public/js/views/project-directives.js`

```js
/**
 * Project Directives tab — Repo Parallelizer GUI.
 *
 * Project-wide agent directives: owner-defined single-paragraph rules that
 * paralizer renders into the generated AGENTS.md of every workspace of the
 * project. Rendered inside the "Directives" tab panel of `project-detail.js`.
 *
 * The list is fetched on its own (`api.projects.directives.list`) rather than
 * from the project payload, and the shared `directive-list-editor.js`
 * component re-reads it after each mutation, so this tab never forces a full
 * project-view re-render.
 *
 * @module project-directives
 */

import { api } from '../api.js';
import { buildDirectiveListEditor } from '../components/directive-list-editor.js';

/** Mirror of the server's `DIRECTIVE_MAX_LENGTH` (counter limit only; the server validates). */
export const DIRECTIVE_MAX_LENGTH = 1000;

/** Mirror of the server's `DIRECTIVES_MAX_COUNT`. */
export const DIRECTIVES_MAX_COUNT = 50;

/**
 * Build the Directives section for a project.
 *
 * @param {string} projectId
 * @returns {HTMLElement} The section; its list is filled in once loaded.
 */
export function buildProjectDirectivesSection(projectId) {
    const section = document.createElement('section');
    section.className = 'project-directives-section';

    const intro = document.createElement('p');
    intro.className = 'text-secondary directives-intro';
    intro.textContent =
        'Directives are rules written into the generated AGENTS.md of every workspace of this ' +
        'project, so agents entering a workspace follow them. Changes are re-rendered into all ' +
        'workspaces automatically. Workspace-specific directives are managed per workspace.';
    section.appendChild(intro);

    const body = document.createElement('div');
    body.className = 'directives-body';
    body.textContent = 'Loading directives…';
    section.appendChild(body);

    const reload = () => api.projects.directives.list(projectId);

    reload().then(
        (directives) => {
            body.replaceChildren(buildDirectiveListEditor({
                directives,
                maxLength: DIRECTIVE_MAX_LENGTH,
                maxCount: DIRECTIVES_MAX_COUNT,
                scopeLabel: 'project',
                onCreate: (text) => api.projects.directives.create(projectId, text),
                onUpdate: (id, text) => api.projects.directives.update(projectId, id, text),
                onDelete: (id) => api.projects.directives.remove(projectId, id),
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

```
###  Path: `/gui/public/js/views/project-repository-roles.js`

```js
/**
 * Repository role cell — inline click-to-edit "Role / relations" cell of the
 * project's repository table.
 *
 * Clicking the cell swaps the text for an input. The role is saved on blur or
 * Enter and cleared by saving empty text; Escape cancels the edit. The server
 * normalises the text (single paragraph, length-limited), so the value it
 * returns is what the cell displays afterwards.
 *
 * @module views/project-repository-roles
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';

/** Mirrors REPOSITORY_ROLE_MAX_LENGTH on the server. */
export const REPOSITORY_ROLE_MAX_LENGTH = 500;

/** Placeholder shown while a repository has no role. */
export const ROLE_PLACEHOLDER = 'Add role…';

/**
 * Build the role table cell for one repository.
 *
 * @param {string} projectId
 * @param {string} repoId
 * @param {string} [initialRole] - Stored role text; empty or missing for none.
 * @returns {HTMLTableCellElement}
 */
export function buildRepositoryRoleCell(projectId, repoId, initialRole) {
    const cell = document.createElement('td');
    cell.className = 'repo-role-cell';

    let role = typeof initialRole === 'string' ? initialRole : '';

    function renderDisplay() {
        cell.innerHTML = '';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'repo-role-display' + (role === '' ? ' repo-role-display--empty' : '');
        btn.textContent = role === '' ? ROLE_PLACEHOLDER : role;
        btn.title = 'Click to edit the role / relations of this repository';
        btn.addEventListener('click', renderEditor);
        cell.appendChild(btn);
    }

    function renderEditor() {
        cell.innerHTML = '';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'repo-role-input';
        input.value = role;
        input.maxLength = REPOSITORY_ROLE_MAX_LENGTH;
        input.placeholder = 'e.g. Backend API; consumed by web-app';
        input.setAttribute('aria-label', `Role / relations of ${repoId}`);

        let settled = false;

        async function save() {
            if (settled) return;
            settled = true;
            const text = input.value.trim();

            if (text === role) {
                renderDisplay();
                return;
            }

            input.disabled = true;
            try {
                const res = await api.projects.setRepositoryRole(projectId, repoId, text);
                role = res && typeof res.role === 'string' ? res.role : text;
                renderDisplay();
            } catch (err) {
                showToast(err.message || 'Failed to save the repository role.', 'error');
                settled = false;
                input.disabled = false;
                input.focus();
            }
        }

        input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault();
                save();
            } else if (ev.key === 'Escape') {
                ev.preventDefault();
                settled = true;
                renderDisplay();
            }
        });
        input.addEventListener('blur', save);

        cell.appendChild(input);
        input.focus();
    }

    renderDisplay();
    return cell;
}

```
###  Path: `/gui/public/js/views/project-storage-section.js`

```js
/**
 * Project "Storage" section — shows which project store holds the project and
 * lets the user move it to another writable store.
 *
 * Thin mount: it performs no fetch of its own. The caller (the project view)
 * passes the store list, so a failing `api.stores.list()` never affects this
 * section — an empty list simply hides it.
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { DEFAULT_STORE_ID } from '../utils/constants.js';

/**
 * @param {Object} store
 * @returns {boolean} Whether the store is the built-in default.
 */
function isDefaultStore(store) {
    return store.kind === 'default' || store.storeId === DEFAULT_STORE_ID;
}

/**
 * Build the Storage section, or `null` when only the default store exists.
 *
 * @param {{
 *   project: { id: string, storeId?: string },
 *   stores: Object[],
 *   onMoved?: () => (void|Promise<void>),
 * }} options
 * @returns {HTMLElement|null}
 */
export function buildProjectStorageSection({ project, stores, onMoved }) {
    const storeList = Array.isArray(stores) ? stores : [];
    if (!storeList.some((s) => !isDefaultStore(s))) return null;

    const currentId = project.storeId || DEFAULT_STORE_ID;
    const current   = storeList.find((s) => s.storeId === currentId);

    const section = document.createElement('section');
    section.className = 'project-storage-section card';

    const heading = document.createElement('h3');
    heading.className = 'section-title';
    heading.textContent = 'Storage';
    section.appendChild(heading);

    const currentLine = document.createElement('p');
    currentLine.className = 'project-storage-current';
    currentLine.textContent = current
        ? `Stored in "${current.name || current.storeId}" (${current.storeId}).`
        : `Stored in store "${currentId}".`;
    section.appendChild(currentLine);

    const targets = storeList.filter((s) => s.storeId !== currentId && s.status === 'ready');

    if (targets.length > 0) {
        const row = document.createElement('div');
        row.className = 'project-storage-move';

        const select = document.createElement('select');
        select.className = 'form-select project-storage-select';
        select.setAttribute('aria-label', 'Move project to store');
        targets.forEach((s) => {
            const opt = document.createElement('option');
            opt.value = s.storeId;
            opt.textContent = `${s.name || s.storeId} (${s.storeId})`;
            select.appendChild(opt);
        });
        row.appendChild(select);

        const moveBtn = document.createElement('button');
        moveBtn.type = 'button';
        moveBtn.className = 'btn btn-secondary project-storage-move-btn';
        moveBtn.textContent = 'Move';
        moveBtn.addEventListener('click', async () => {
            moveBtn.disabled = true;
            try {
                await api.projects.moveToStore(project.id, select.value);
                showToast('Project moved.', 'success');
                if (onMoved) await onMoved();
            } catch (err) {
                showToast(err.message || 'Failed to move project.', 'error');
                moveBtn.disabled = false;
            }
        });
        row.appendChild(moveBtn);
        section.appendChild(row);
    }

    const link = document.createElement('a');
    link.className = 'project-storage-link';
    link.href = '#/settings/storage';
    link.textContent = 'Manage stores in Settings > Storage';
    section.appendChild(link);

    return section;
}

```
###  Path: `/gui/public/js/views/repositories.js`

```js
/**
 * Repositories View — Repo Parallelizer GUI.
 *
 * Renders a full CRUD management page for all registered repositories:
 *   - Table listing all repositories (ID, Name, URL, Description, Credential).
 *   - "+ Add Repository" button opening the create/edit modal in create mode.
 *   - Edit button per row opening the same modal in edit mode.
 *   - Delete per row with a confirmation dialog.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {Object}      _params   - Route params (none for this route).
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { showRepositoryModal } from '../components/repository-modal.js';
import { normaliseRepo } from '../utils/normalise.js';
import { clearElement, buildCredentialBadge } from '../utils/dom.js';
import { APP_NAME_SHORT } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Table rendering
// ---------------------------------------------------------------------------

/**
 * Build the `<thead>` element for the repository table.
 *
 * @returns {HTMLElement}
 */
function buildTableHead() {
    const thead = document.createElement('thead');
    const tr    = document.createElement('tr');

    ['ID', 'Name', 'URL', 'Description', 'Credential', 'Sync', 'Actions'].forEach((label) => {
        const th = document.createElement('th');
        th.textContent = label;
        tr.appendChild(th);
    });

    thead.appendChild(tr);
    return thead;
}

// ---------------------------------------------------------------------------
// Description truncation
// ---------------------------------------------------------------------------

/** Maximum number of characters shown inline in the Description column before truncating. */
const DESCRIPTION_TRUNCATE_LENGTH = 60;

/**
 * Truncate `text` to `DESCRIPTION_TRUNCATE_LENGTH` characters, appending an
 * ellipsis when truncated. The full, untruncated text is expected to be set
 * separately as a `title` attribute so it remains available on hover.
 *
 * @param {string} text
 * @returns {string}
 */
function truncateDescription(text) {
    if (text.length <= DESCRIPTION_TRUNCATE_LENGTH) return text;
    return `${text.slice(0, DESCRIPTION_TRUNCATE_LENGTH).trimEnd()}…`;
}

/**
 * Build the "Sync" column badge for a repository row, reflecting whether
 * workspace info sync is enabled. Sourced entirely from the already-
 * normalised `repo.infoSync?.enabled` field (see `utils/normalise.js`), so
 * rendering the list never issues a per-row `info-sync` status request.
 *
 * State is never conveyed by colour alone: the badge carries the visible
 * text "On"/"Off" in addition to its `aria-label`.
 *
 * @param {boolean} enabled
 * @returns {HTMLSpanElement}
 */
function buildSyncBadge(enabled) {
    const span = document.createElement('span');
    if (enabled) {
        span.className   = 'sync-badge sync-badge--on';
        span.textContent = 'On';
        span.setAttribute('aria-label', 'Workspace info sync enabled');
    } else {
        span.className   = 'sync-badge sync-badge--off';
        span.textContent = 'Off';
        span.setAttribute('aria-label', 'Workspace info sync off');
    }
    return span;
}

/**
 * Build a single `<tr>` for one repository.
 *
 * The row starts in read mode.  The Name cell renders as a clickable `<a>`
 * link navigating to `#/repositories/:id`.  Clicking Edit opens the
 * create/edit modal in edit mode, pre-filled with the row's current data.
 * Clicking Delete shows a confirmation dialog and calls the API on confirm.
 *
 * @param {{ id: string, name: string, url: string, description: string }} repo
 * @param {function(): void} onChanged - Callback to refresh the table after a change (edit save or delete).
 * @returns {HTMLTableRowElement}
 */
function buildRepoRow(repo, onChanged) {
    const tr = document.createElement('tr');
    tr.dataset.repoId = repo.id;

    // ---- ID cell (read-only) ----
    const idCell = document.createElement('td');
    idCell.className = 'repo-id-cell text-muted';
    idCell.textContent = repo.id;
    tr.appendChild(idCell);

    // ---- Name cell ----
    const nameCell = document.createElement('td');
    nameCell.className = 'repo-name-cell';

    const nameLink = document.createElement('a');
    nameLink.className = 'repo-name-display repo-name-link';
    nameLink.href      = `#/repositories/${encodeURIComponent(repo.id)}`;
    nameLink.textContent = repo.name || '—';
    nameCell.appendChild(nameLink);

    tr.appendChild(nameCell);

    // ---- URL cell (read-only) ----
    const urlCell = document.createElement('td');
    urlCell.className = 'repo-url-cell';
    const urlLink = document.createElement('a');
    urlLink.href      = repo.url;
    urlLink.textContent = repo.url;
    urlLink.target    = '_blank';
    urlLink.rel       = 'noopener noreferrer';
    urlLink.className = 'repo-url-link';
    urlCell.appendChild(urlLink);
    tr.appendChild(urlCell);

    // ---- Description cell (truncated, full text on hover) ----
    const descriptionCell = document.createElement('td');
    descriptionCell.className = 'repo-description-cell';
    if (repo.description) {
        descriptionCell.textContent = truncateDescription(repo.description);
        descriptionCell.title = repo.description;
    } else {
        descriptionCell.textContent = '—';
    }
    tr.appendChild(descriptionCell);

    // ---- Credential status cell ----
    const credentialCell = document.createElement('td');
    credentialCell.className = 'repo-credential-cell';
    credentialCell.appendChild(buildCredentialBadge(repo.credentialId));
    tr.appendChild(credentialCell);

    // ---- Sync status cell ----
    const syncCell = document.createElement('td');
    syncCell.className = 'repo-sync-cell';
    syncCell.appendChild(buildSyncBadge(Boolean(repo.infoSync?.enabled)));
    tr.appendChild(syncCell);

    // ---- Actions cell ----
    const actionsCell = document.createElement('td');
    actionsCell.className = 'repo-actions-cell';

    const editBtn = document.createElement('button');
    editBtn.type      = 'button';
    editBtn.className = 'btn btn-secondary btn-sm';
    editBtn.textContent = 'Edit';

    const deleteBtn = document.createElement('button');
    deleteBtn.type      = 'button';
    deleteBtn.className = 'btn btn-danger btn-sm';
    deleteBtn.textContent = 'Delete';

    actionsCell.appendChild(editBtn);
    actionsCell.appendChild(deleteBtn);
    tr.appendChild(actionsCell);

    // -------------------------------------------------------------------------
    // Behaviour
    // -------------------------------------------------------------------------

    // Edit via modal
    editBtn.addEventListener('click', async () => {
        try {
            await showRepositoryModal({ mode: 'edit', repo });
        } catch {
            // User cancelled — do nothing.
            return;
        }
        onChanged();
    });

    // Delete with confirmation
    deleteBtn.addEventListener('click', async () => {
        try {
            await showConfirm(
                'Delete Repository',
                `Delete "${repo.name || repo.id}"? This repository will be removed from all projects. This action cannot be undone.`,
            );
        } catch {
            // User cancelled — do nothing.
            return;
        }

        deleteBtn.disabled = true;
        deleteBtn.textContent = 'Deleting…';

        try {
            await api.repositories.delete(repo.id);
            showToast(`Repository "${repo.name || repo.id}" deleted.`, 'success');
            onChanged();
        } catch (err) {
            showToast(err.message || 'Failed to delete repository.', 'error');
            deleteBtn.disabled = false;
            deleteBtn.textContent = 'Delete';
        }
    });

    return tr;
}

// ---------------------------------------------------------------------------
// Repository list rendering
// ---------------------------------------------------------------------------

/**
 * Render a loading indicator into `tableContainer`.
 *
 * @param {HTMLElement} tableContainer
 */
function showLoading(tableContainer) {
    tableContainer.innerHTML = `
        <div class="loading-indicator" aria-live="polite" aria-label="Loading repositories…">
            <span class="spinner" aria-hidden="true"></span>
            <span>Loading repositories…</span>
        </div>
    `;
}

/**
 * Fetch all repositories and render them into `tableContainer`.
 * On success renders a `<table>`; on failure shows an error state.
 *
 * @param {HTMLElement} tableContainer - Element to render the table into.
 */
async function renderRepoTable(tableContainer) {
    showLoading(tableContainer);

    let repos;
    try {
        repos = await api.repositories.list();
    } catch (err) {
        clearElement(tableContainer);
        const errMsg = document.createElement('div');
        errMsg.className = 'empty-state error-state';
        errMsg.textContent = `Failed to load repositories: ${err.message}`;
        tableContainer.appendChild(errMsg);
        showToast(err.message || 'Failed to load repositories.', 'error');
        return;
    }

    clearElement(tableContainer);

    if (!Array.isArray(repos) || repos.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = 'No repositories registered. Use the "Add Repository" button to add one.';
        tableContainer.appendChild(empty);
        return;
    }

    const table = document.createElement('table');
    table.className = 'data-table repositories-table';
    table.appendChild(buildTableHead());

    const tbody = document.createElement('tbody');
    repos.forEach((raw) => {
        const repo = normaliseRepo(raw);
        tbody.appendChild(buildRepoRow(repo, () => renderRepoTable(tableContainer)));
    });

    table.appendChild(tbody);
    tableContainer.appendChild(table);
}

// ---------------------------------------------------------------------------
// Add Repository button
// ---------------------------------------------------------------------------

/**
 * Build the "+ Add Repository" button, opening the create/edit modal in
 * create mode. On success, `onSuccess` is called so the caller can
 * re-render the table.
 *
 * @param {function(): void} onSuccess
 * @returns {HTMLElement}
 */
function buildAddRepoButton(onSuccess) {
    const addBtn = document.createElement('button');
    addBtn.type      = 'button';
    addBtn.className = 'btn btn-primary';
    addBtn.textContent = '+ Add Repository';

    addBtn.addEventListener('click', async () => {
        try {
            await showRepositoryModal({ mode: 'create' });
        } catch {
            // User cancelled — do nothing.
            return;
        }
        onSuccess();
    });

    return addBtn;
}

// ---------------------------------------------------------------------------
// Public export — view function
// ---------------------------------------------------------------------------

/**
 * Render the Repositories view.
 *
 * @param {HTMLElement} container - The `#app` root element.
 * @param {Object}      _params   - Route params (unused).
 */
export async function renderRepositories(container, _params) {
    document.title = 'Repositories - ' + APP_NAME_SHORT;

    // -----------------------------------------------------------------------
    // Page header
    // -----------------------------------------------------------------------
    const header = document.createElement('div');
    header.className = 'page-header';

    const title = document.createElement('h1');
    title.textContent = 'Repositories';
    header.appendChild(title);

    container.appendChild(header);

    // -----------------------------------------------------------------------
    // Table container
    // -----------------------------------------------------------------------
    const tableContainer = document.createElement('div');
    tableContainer.className = 'repositories-table-container';
    container.appendChild(tableContainer);

    // -----------------------------------------------------------------------
    // Add Repository button
    // -----------------------------------------------------------------------
    const addBtn = buildAddRepoButton(() => {
        renderRepoTable(tableContainer);
    });
    container.appendChild(addBtn);

    // -----------------------------------------------------------------------
    // Initial load
    // -----------------------------------------------------------------------
    await renderRepoTable(tableContainer);
}

```
###  Path: `/gui/public/js/views/repository-detail.js`

```js
/**
 * Repository Detail View — Repo Parallelizer GUI.
 *
 * Renders the Repository Overview page at `#/repositories/:id`, showing a
 * table of every workspace across every project that contains the given
 * repository. Each row displays contextual Project and Workspace columns
 * alongside the shared Branch, Status, and Actions cells.
 *
 * ## Data loading flow
 *
 * 1. `api.repositories.get(id)`  — fetch repository metadata (name, URL).
 * 2. `api.projects.list()`       — fetch all projects.
 * 3. Per project: `api.projects.get(pid)` — filter to those containing repoId.
 * 4. Per matching project: `api.workspaces.list(pid)` — list workspaces.
 * 5. Per workspace: `api.status.get(pid, wid)` — extract the single repo's status.
 * 6. `api.config.webserverUrl.get()` — fetch webserver URL once.
 * 7. `api.repositories.infoSync.status(id)` — fetched once here (separately
 *    from the info-sync section's own internal load) purely to decide
 *    whether the Files section (Milestone 2) starts read-only. A failed
 *    fetch is treated the same as "disabled", the safer default.
 *
 * Steps 2–5 use `Promise.allSettled` so individual project/workspace fetch
 * failures do not abort the entire load. Failed fetches are silently skipped;
 * when at least one fetch failed but others succeeded a warning toast is shown.
 *
 * ## Router injection
 *
 * Exports `setRouter(router)` so that `app.js` can inject the router for
 * programmatic navigation. The `_router` variable is null-guarded everywhere.
 *
 * ## No polling
 *
 * This view does not auto-poll (refreshing all workspaces across all projects
 * on a timer would be too expensive). A manual "Refresh" button force-fetches
 * all status data and updates rows in-place.
 *
 * @module repository-detail
 */

import { api }               from '../api.js';
import { showToast }         from '../components/toast.js';
import { buildRepoStatusCells, updateRepoStatusCells } from '../components/repo-status-cells.js';
import { normaliseRepo, normaliseProject, normaliseWorkspace } from '../utils/normalise.js';
import { STABLE_WS_ID, APP_NAME_SHORT } from '../utils/constants.js';
import { clearElement } from '../utils/dom.js';
import { buildRepositoryInfoSyncSection } from './repository-info-sync-section.js';
import { buildRepositoryFilesSection } from './repository-files-section.js';

// ---------------------------------------------------------------------------
// Router reference — injected from app.js via setRouter()
// ---------------------------------------------------------------------------

/** @type {import('../router.js').Router|null} */
let _router = null;

/**
 * Inject the router instance so repository-detail can navigate programmatically.
 * Called from `app.js` before the router starts.
 *
 * @param {import('../router.js').Router} router
 */
export function setRouter(router) {
    _router = router;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Credential section builder
// ---------------------------------------------------------------------------

/**
 * Build the "Credential" section for the repository detail view.
 *
 * Fetches `GET /api/repositories/:id/credential-options`, renders a `<select>`
 * dropdown with a "None" option plus each matching credential shown as
 * `label (host)`. The sole `auto=true` match (when present) is labeled with a
 * "(recommended match)" suffix, but is never pre-selected on its own — only a
 * stored `CredentialId` pre-selects an option, so a repository with no stored
 * credential keeps showing "None", consistent with the repositories list's
 * "No credential configured" badge. Changing the selection calls
 * `PUT /api/repositories/:id/credential`.
 *
 * @param {string}      repoId       - Repository ID.
 * @param {string|undefined} storedCredentialId - Currently stored credential ID (from normaliseRepo).
 * @returns {HTMLElement} The section element (async content rendered after the promise resolves).
 */
function buildCredentialSection(repoId, storedCredentialId) {
    const section = document.createElement('section');
    section.className = 'repository-credential-section';

    const heading = document.createElement('h2');
    heading.className   = 'section-title';
    heading.tabIndex    = -1;
    heading.textContent = 'Credential';
    section.appendChild(heading);

    // Show a brief loading indicator while options are fetched.
    const loadingEl = document.createElement('span');
    loadingEl.className   = 'text-muted';
    loadingEl.textContent = 'Loading credentials…';
    section.appendChild(loadingEl);

    // Asynchronously populate the section once options are available.
    api.repositories.credentialOptions(repoId)
        .then((options) => {
            section.removeChild(loadingEl);

            const controlRow = document.createElement('div');
            controlRow.className = 'credential-control-row';

            const select = document.createElement('select');
            select.className = 'form-select credential-select';
            select.setAttribute('aria-label', 'Credential for this repository');

            // "None" option — always first.
            const noneOpt = document.createElement('option');
            noneOpt.value       = '';
            noneOpt.textContent = 'None';
            select.appendChild(noneOpt);

            // Add credential options — the sole auto-match (if any) is labeled,
            // not pre-selected; see the doc comment above for the rationale.
            if (Array.isArray(options)) {
                options.forEach((opt) => {
                    const el = document.createElement('option');
                    el.value = opt.credentialId || '';
                    const baseLabel = opt.label ? `${opt.label} (${opt.host})` : opt.host || opt.credentialId;
                    el.textContent = opt.auto ? `${baseLabel} (recommended match)` : baseLabel;
                    select.appendChild(el);
                });
            }

            // Only a stored credentialId pre-selects an option; otherwise "None" stands.
            if (storedCredentialId) {
                select.value = storedCredentialId;
            }

            controlRow.appendChild(select);

            const statusEl = document.createElement('span');
            statusEl.className = 'credential-save-status text-muted';
            controlRow.appendChild(statusEl);

            section.appendChild(controlRow);

            // Persist selection on change.
            select.addEventListener('change', async () => {
                const selectedCredentialId = select.value;
                statusEl.textContent = 'Saving…';
                statusEl.className   = 'credential-save-status text-muted';
                try {
                    await api.repositories.updateCredential(repoId, selectedCredentialId);
                    statusEl.textContent = 'Saved.';
                    statusEl.className   = 'credential-save-status text-success';
                    // Clear "Saved." after 2 seconds.
                    setTimeout(() => { statusEl.textContent = ''; }, 2000);
                } catch (err) {
                    statusEl.textContent = `Error: ${err.message || 'Failed to save.'}`;
                    statusEl.className   = 'credential-save-status text-error';
                    showToast(err.message || 'Failed to update credential.', 'error');
                }
            });
        })
        .catch(() => {
            section.removeChild(loadingEl);
            const errEl = document.createElement('span');
            errEl.className   = 'text-error';
            errEl.textContent = 'Failed to load credential options.';
            section.appendChild(errEl);
        });

    return section;
}

// ---------------------------------------------------------------------------
// Loading helper
// ---------------------------------------------------------------------------

/**
 * Render a loading spinner into `el`.
 *
 * @param {HTMLElement} el
 * @param {string} [label]
 */
function showLoading(el, label = 'Loading…') {
    clearElement(el);
    const wrapper = document.createElement('div');
    wrapper.className = 'loading-indicator';
    wrapper.setAttribute('aria-live', 'polite');

    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    wrapper.appendChild(spinner);

    const labelEl = document.createElement('span');
    labelEl.textContent = label;
    wrapper.appendChild(labelEl);

    el.appendChild(wrapper);
}

// ---------------------------------------------------------------------------
// Row descriptor type
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} WorkspaceRowDescriptor
 * @property {string}      pid           - Project ID.
 * @property {string}      projectName   - Human-readable project name.
 * @property {string}      wid           - Workspace ID.
 * @property {boolean}     isStable      - Whether this is the STABLE workspace.
 * @property {boolean}     initialized   - Whether the workspace has been set up.
 * @property {Object|null} statusInfo    - Git status for this repo in this workspace.
 */

// ---------------------------------------------------------------------------
// Data loading helpers
// ---------------------------------------------------------------------------

/**
 * Fetch all workspaces for matching projects and collect status data for the
 * given repository. Uses `Promise.allSettled` at each fan-out level so that
 * individual fetch failures do not abort the entire load.
 *
 * @param {string}   repoId       - The repository ID to look for.
 * @param {Object[]} allProjects  - Raw project list from `api.projects.list()`.
 * @returns {Promise<{ rows: WorkspaceRowDescriptor[], anyFailed: boolean }>}
 */
async function loadWorkspaceRows(repoId, allProjects) {
    let anyFailed = false;

    // Step 1: Fetch full project data for all projects in parallel.
    const projectResults = await Promise.allSettled(
        allProjects.map((p) => {
            const pid = p.Id || p.id || '';
            return api.projects.get(pid).then((full) => ({ pid, full }));
        }),
    );

    // Step 2: Filter projects that contain this repo.
    const matchingProjects = [];
    for (const result of projectResults) {
        if (result.status === 'rejected') {
            anyFailed = true;
            continue;
        }
        const { pid, full } = result.value;
        const project = normaliseProject(full);
        const contains = project.repositories.some((r) => {
            const rid = (typeof r === 'string') ? r : (r.Id || r.id || r.RepositoryId || r.repositoryId || '');
            return rid === repoId;
        });
        if (contains) {
            matchingProjects.push({ pid, project });
        }
    }

    // Step 3: Fetch workspaces for each matching project in parallel.
    const workspaceResults = await Promise.allSettled(
        matchingProjects.map(({ pid }) =>
            api.workspaces.list(pid).then((wsList) => ({ pid, wsList })),
        ),
    );

    // Step 4: Fetch status per workspace in parallel.
    const statusFetchTasks = [];
    for (const result of workspaceResults) {
        if (result.status === 'rejected') {
            anyFailed = true;
            continue;
        }
        const { pid, wsList } = result.value;
        const projectName = matchingProjects.find((mp) => mp.pid === pid)?.project.name || pid;

        for (const rawWs of (wsList || [])) {
            const ws = normaliseWorkspace(rawWs);
            const wid = ws.id;
            if (!wid) continue;

            statusFetchTasks.push(
                api.status.get(pid, wid)
                    .then((statusMap) => ({
                        pid,
                        projectName,
                        wid,
                        isStable:    wid === STABLE_WS_ID,
                        initialized: ws.initialized,
                        statusInfo:  (statusMap && statusMap[repoId]) ? statusMap[repoId] : null,
                    }))
                    .catch(() => {
                        // Status fetch failed — include the row but without status data.
                        return {
                            pid,
                            projectName,
                            wid,
                            isStable:    wid === STABLE_WS_ID,
                            initialized: ws.initialized,
                            statusInfo:  null,
                        };
                    }),
            );
        }
    }

    const statusResults = await Promise.allSettled(statusFetchTasks);

    const rows = [];
    for (const result of statusResults) {
        if (result.status === 'rejected') {
            anyFailed = true;
            continue;
        }
        rows.push(result.value);
    }

    return { rows, anyFailed };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

/**
 * Format a Date as a human-readable relative string.
 * e.g. "just now", "3 minutes ago", "2 hours ago", "1 day ago".
 *
 * @param {Date} date
 * @returns {string}
 */
function formatRelativeTime(date) {
    const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days === 1 ? '' : 's'} ago`;
}

// ---------------------------------------------------------------------------
// DOM builders
// ---------------------------------------------------------------------------

/**
 * Build the page header section.
 *
 * Contains:
 *   - A back link to `#/repositories`.
 *   - The repository name as the page title.
 *   - Repository ID and URL (URL as an external `<a>`).
 *   - A "Refresh" button (wired by the caller after construction).
 *
 * @param {{ id: string, name: string, url: string, description: string }} repo
 * @returns {{ header: HTMLElement, refreshBtn: HTMLButtonElement }}
 */
function buildHeader(repo) {
    const header = document.createElement('div');
    header.className = 'repository-detail-header';

    // Back link
    const backNav = document.createElement('nav');
    backNav.className = 'breadcrumb back-link text-muted';
    backNav.setAttribute('aria-label', 'Breadcrumb');

    const backLink = document.createElement('a');
    backLink.href      = '#/repositories';
    backLink.className = 'breadcrumb-link';
    backLink.textContent = '← Repositories';
    if (_router) {
        backLink.addEventListener('click', (e) => {
            e.preventDefault();
            _router.navigate('#/repositories');
        });
    }
    backNav.appendChild(backLink);
    header.appendChild(backNav);

    // Title row
    const titleRow = document.createElement('div');
    titleRow.className = 'repository-meta-top-row';

    const titleEl = document.createElement('h1');
    titleEl.className   = 'project-meta-name';
    titleEl.textContent = repo.name || repo.id;
    titleRow.appendChild(titleEl);

    // ID hint (only when name differs from id)
    if (repo.name && repo.name !== repo.id) {
        const idHint = document.createElement('span');
        idHint.className   = 'project-meta-id text-muted';
        idHint.textContent = repo.id;
        titleRow.appendChild(idHint);
    }

    header.appendChild(titleRow);

    // Description (shown only when present)
    if (repo.description) {
        const descEl = document.createElement('p');
        descEl.className   = 'project-meta-description text-secondary';
        descEl.textContent = repo.description;
        header.appendChild(descEl);
    }

    // URL row
    if (repo.url) {
        const urlRow = document.createElement('div');
        urlRow.className = 'repository-url-row';

        const urlLabel = document.createElement('span');
        urlLabel.className   = 'text-muted';
        urlLabel.textContent = 'URL: ';

        const urlLink = document.createElement('a');
        urlLink.href      = repo.url;
        urlLink.textContent = repo.url;
        urlLink.target    = '_blank';
        urlLink.rel       = 'noopener noreferrer';
        urlLink.className = 'repo-url-link';

        urlRow.appendChild(urlLabel);
        urlRow.appendChild(urlLink);
        header.appendChild(urlRow);
    }

    // Refresh button + last-refreshed label
    const refreshBtn = document.createElement('button');
    refreshBtn.type      = 'button';
    refreshBtn.className = 'btn btn-primary';
    refreshBtn.textContent = 'Refresh';
    refreshBtn.title = 'Re-fetch status for all workspaces containing this repository.';

    const lastRefreshedEl = document.createElement('span');
    lastRefreshedEl.className = 'repository-last-refreshed text-muted';

    const actionsRow = document.createElement('div');
    actionsRow.className = 'repository-detail-actions';
    actionsRow.style.marginTop = '1rem';
    actionsRow.style.marginBottom = '1rem';
    actionsRow.appendChild(refreshBtn);
    actionsRow.appendChild(lastRefreshedEl);
    header.appendChild(actionsRow);

    return { header, refreshBtn, lastRefreshedEl };
}

/**
 * Build a single `<tr>` for one workspace row.
 *
 * @param {WorkspaceRowDescriptor} rowDesc
 * @param {string}      repoId       - Repository ID (for `buildRepoStatusCells`).
 * @param {string}      repoName     - Human-readable repository name.
 * @param {string|null} webserverUrl - Webserver base URL for the Browse button.
 * @param {function(HTMLElement, string, string): void} onBranchCellClick
 * @returns {HTMLTableRowElement}
 */
function buildWorkspaceRow(rowDesc, repoId, repoName, webserverUrl, onBranchCellClick) {
    const { pid, projectName, wid, isStable, initialized, statusInfo } = rowDesc;

    const tr = document.createElement('tr');
    tr.dataset.repoId = repoId;
    tr.dataset.pid    = pid;
    tr.dataset.wid    = wid;

    // Project cell — link to #/projects/:pid
    const projectCell = document.createElement('td');
    projectCell.className = 'repo-detail-project-cell';

    const projectLink = document.createElement('a');
    projectLink.href      = `#/projects/${encodeURIComponent(pid)}`;
    projectLink.textContent = projectName || pid;
    projectLink.className = 'project-link';
    if (_router) {
        projectLink.addEventListener('click', (e) => {
            e.preventDefault();
            _router.navigate(`#/projects/${encodeURIComponent(pid)}`);
        });
    }
    projectCell.appendChild(projectLink);
    tr.appendChild(projectCell);

    // Workspace cell — link to #/projects/:pid/workspaces/:wid
    const wsCell = document.createElement('td');
    wsCell.className = 'repo-detail-workspace-cell';

    const wsLink = document.createElement('a');
    wsLink.href      = `#/projects/${encodeURIComponent(pid)}/workspaces/${encodeURIComponent(wid)}`;
    wsLink.textContent = wid;
    wsLink.className = 'workspace-link';
    if (_router) {
        wsLink.addEventListener('click', (e) => {
            e.preventDefault();
            _router.navigate(`#/projects/${encodeURIComponent(pid)}/workspaces/${encodeURIComponent(wid)}`);
        });
    }
    wsCell.appendChild(wsLink);

    // Uninitialized badge
    if (!initialized) {
        const badge = document.createElement('span');
        badge.className   = 'badge badge-muted ws-not-initialized-badge';
        badge.textContent = 'not initialized';
        wsCell.appendChild(badge);
    }

    tr.appendChild(wsCell);

    // Branch, Status, Actions cells — delegated to shared component.
    // For uninitialized workspaces, render empty placeholder cells.
    if (!initialized) {
        ['repo-branch-cell', 'repo-badge-cell', 'repo-actions-cell'].forEach((cls) => {
            const td = document.createElement('td');
            td.className = cls;
            tr.appendChild(td);
        });
    } else {
        const { branchCell, badgeCell, actionsCell } = buildRepoStatusCells({
            repoId,
            repoName,
            statusInfo,
            projectId:      pid,
            wid,
            isStable,
            onBranchCellClick: isStable ? undefined : onBranchCellClick,
            webserverUrl,
            onError: (msg) => showToast(msg, 'error'),
        });
        tr.appendChild(branchCell);
        tr.appendChild(badgeCell);
        tr.appendChild(actionsCell);
    }

    return tr;
}

/**
 * Build the status table section from a list of workspace rows.
 *
 * @param {WorkspaceRowDescriptor[]} rows
 * @param {string}      repoId
 * @param {string}      repoName
 * @param {string|null} webserverUrl
 * @param {function(HTMLElement, string, string): void} onBranchCellClick
 * @returns {{ section: HTMLElement, tbody: HTMLTableSectionElement|null }}
 */
function buildStatusSection(rows, repoId, repoName, webserverUrl, onBranchCellClick) {
    const section = document.createElement('section');
    section.className = 'repository-detail-status-section';

    if (rows.length === 0) {
        const empty = document.createElement('p');
        empty.className   = 'empty-state-inline text-secondary';
        empty.textContent = 'No projects contain this repository.';
        section.appendChild(empty);
        return { section, tbody: null };
    }

    const table = document.createElement('table');
    table.className = 'data-table repository-detail-table';

    const thead = document.createElement('thead');
    const htr   = document.createElement('tr');
    ['Project', 'Workspace', 'Branch', 'Status', 'Actions'].forEach((label) => {
        const th = document.createElement('th');
        th.textContent = label;
        htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    rows.forEach((rowDesc) => {
        tbody.appendChild(buildWorkspaceRow(rowDesc, repoId, repoName, webserverUrl, onBranchCellClick));
    });

    table.appendChild(tbody);
    section.appendChild(table);

    return { section, tbody };
}

/**
 * Update existing rows in-place after a refresh.
 *
 * Locates each `<tr>` by `data-pid` + `data-wid` and calls
 * `updateRepoStatusCells` on initialized workspace rows.
 *
 * @param {HTMLTableSectionElement}      tbody
 * @param {string}                       repoId       - The repository ID being viewed.
 * @param {WorkspaceRowDescriptor[]}     freshRows
 * @param {function(HTMLElement, string, string): void} onBranchCellClick
 */
function updateStatusTable(tbody, repoId, freshRows, onBranchCellClick) {
    for (const rowDesc of freshRows) {
        const { pid, wid, isStable, initialized, statusInfo } = rowDesc;
        const tr = tbody.querySelector(`tr[data-pid="${CSS.escape(pid)}"][data-wid="${CSS.escape(wid)}"]`);
        if (!tr) continue;
        if (!initialized) continue;
        updateRepoStatusCells(tr, repoId, statusInfo, isStable, isStable ? undefined : onBranchCellClick);
    }
}

// ---------------------------------------------------------------------------
// Public view entry point
// ---------------------------------------------------------------------------

/**
 * Render the Repository Detail view.
 *
 * Fetches repository metadata, all projects, workspaces, and Git status in
 * parallel. Then renders the header, the Credential section, the Workspace
 * info sync section, the Files section (Milestone 2), and the status table.
 * The Refresh button re-fetches all status data and updates existing rows
 * in-place.
 *
 * @param {HTMLElement}     container - The `#app` DOM element provided by the router.
 * @param {{ id: string }}  params    - Route parameters.
 * @returns {function(): void} Cleanup function — tears down the info-sync
 *   and files sections (cancels their in-flight work flags). The router
 *   stores and calls this before rendering the next view.
 */
export function renderRepositoryDetail(container, params) {
    const repoId = params.id;

    // Cleanup for the info-sync and files sections, populated once they
    // mount. Returned synchronously below so the router can call it even if
    // the view is navigated away from before the initial data fetch resolves.
    let infoSyncCleanup = null;
    let filesSectionCleanup = null;

    // Show loading state immediately.
    showLoading(container, 'Loading repository overview…');

    // Fetch repository metadata, all projects, webserver URL, and the
    // repository's info-sync status (for the Files section's initial
    // read-only decision — see the "Data loading flow" doc comment above)
    // in parallel.
    Promise.all([
        api.repositories.get(repoId),
        api.projects.list(),
        api.config.webserverUrl.get().catch(() => null),
        api.repositories.infoSync.status(repoId).catch(() => null),
    ]).then(async ([rawRepo, allProjects, webserverUrlConfig, infoSyncStatus]) => {
        if (!container.isConnected) return;

        // Mutated in place (not reassigned) by applyRepositoryUpdate() below,
        // so every closure that reads repo.name / repo.description continues
        // to see the latest values without needing to be rebuilt itself.
        const repo = normaliseRepo(rawRepo);
        document.title = `${repo.name || repoId} - ${APP_NAME_SHORT}`;

        // Resolve webserver URL (null when not configured or fetch failed).
        const webserverUrl = (
            webserverUrlConfig &&
            typeof webserverUrlConfig.webserverUrl === 'string' &&
            webserverUrlConfig.webserverUrl !== ''
        )
            ? webserverUrlConfig.webserverUrl
            : null;

        // Load workspace rows (fan-out across projects and workspaces).
        const { rows, anyFailed } = await loadWorkspaceRows(repoId, allProjects || []);

        if (!container.isConnected) return;

        // Wire branch-click handler — dynamically imports the branch quick-switch
        // component to avoid loading it when all workspaces are STABLE.
        /**
         * Handle a click on a branch-switch trigger cell.
         *
         * Reads `tr.dataset.pid` and `tr.dataset.wid` from the nearest ancestor `<tr>`
         * to determine which project and workspace the clicked branch cell belongs to.
         * These attributes are guaranteed to be set on every row built by
         * `buildWorkspaceRow()`, so the lookup is always safe for initialized rows.
         *
         * @param {HTMLElement} anchorEl      - The branch trigger element that was clicked.
         * @param {string}      clickedRepoId - The repository ID for this row.
         * @param {string}      currentBranch - The currently checked-out branch name.
         */
        function onBranchCellClick(anchorEl, clickedRepoId, currentBranch) {
            // Find the row context to extract pid and wid.
            const tr = anchorEl.closest('tr');
            const pid = tr ? tr.dataset.pid : '';
            const wid = tr ? tr.dataset.wid : '';
            import('../components/branch-quick-switch.js')
                .then(({ showBranchQuickSwitch }) =>
                    showBranchQuickSwitch({ anchorEl, projectId: pid, wid, repoId: clickedRepoId, currentBranch }),
                )
                .then((result) => {
                    if (result.switched) doRefresh();
                })
                .catch(() => { showToast('Failed to load branch switcher.', 'error'); });
        }

        // Keep a local copy of rows so the refresh handler can re-use row metadata.
        let currentRows = rows;

        // Build DOM.
        clearElement(container);

        let { header, refreshBtn, lastRefreshedEl } = buildHeader(repo);
        let { section: statusSection, tbody } = buildStatusSection(
            currentRows, repoId, repo.name || repoId, webserverUrl, onBranchCellClick,
        );

        // Refresh handler — re-discovers projects/workspaces and updates the table.
        // Uses force-refresh for status on existing rows; newly discovered rows are
        // added to the table and removed rows are dropped. Protected by a mutex.
        let refreshInProgress = false;

        async function doRefresh() {
            if (refreshInProgress) return;
            refreshInProgress   = true;
            refreshBtn.disabled = true;
            refreshBtn.textContent = 'Refreshing…';

            try {
                // Re-discover the full project/workspace set so that workspaces added
                // since the initial load become visible without a page reload.
                const freshProjects = await api.projects.list().catch(() => null);
                if (!container.isConnected) return;

                const { rows: discoveredRows, anyFailed } = await loadWorkspaceRows(
                    repoId, freshProjects || [],
                );
                if (!container.isConnected) return;

                // Force-refresh status for existing initialized rows.
                const existingKeySet = new Set(currentRows.map((r) => `${r.pid}::${r.wid}`));
                const statusRefreshTasks = discoveredRows
                    .filter((r) => r.initialized && existingKeySet.has(`${r.pid}::${r.wid}`))
                    .map((r) =>
                        api.status.refresh(r.pid, r.wid)
                            .then((statusMap) => ({
                                ...r,
                                statusInfo: (statusMap && statusMap[repoId]) ? statusMap[repoId] : null,
                            }))
                            .catch(() => ({ ...r })),
                    );

                const refreshed = await Promise.allSettled(statusRefreshTasks);
                if (!container.isConnected) return;

                // Merge refreshed statuses into the discovered row set.
                const refreshedMap = new Map();
                for (const res of refreshed) {
                    if (res.status === 'fulfilled') {
                        const r = res.value;
                        refreshedMap.set(`${r.pid}::${r.wid}`, r);
                    }
                }
                const finalRows = discoveredRows.map((r) => {
                    const key = `${r.pid}::${r.wid}`;
                    return refreshedMap.has(key) ? refreshedMap.get(key) : r;
                });

                if (!tbody && finalRows.length > 0) {
                    // Table did not exist before (was empty); rebuild the section.
                    const { section: newSection, tbody: newTbody } = buildStatusSection(
                        finalRows, repoId, repo.name || repoId, webserverUrl, onBranchCellClick,
                    );
                    container.replaceChild(newSection, statusSection);
                    statusSection = newSection;
                    tbody = newTbody;
                } else if (tbody) {
                    const newKeySet = new Set(finalRows.map((r) => `${r.pid}::${r.wid}`));

                    // Remove rows that no longer exist.
                    for (const r of currentRows) {
                        const key = `${r.pid}::${r.wid}`;
                        if (!newKeySet.has(key)) {
                            const tr = tbody.querySelector(`tr[data-pid="${CSS.escape(r.pid)}"][data-wid="${CSS.escape(r.wid)}"]`);
                            if (tr) tr.remove();
                        }
                    }

                    // Append newly discovered rows.
                    for (const r of finalRows) {
                        const key = `${r.pid}::${r.wid}`;
                        if (!existingKeySet.has(key)) {
                            tbody.appendChild(buildWorkspaceRow(
                                r, repoId, repo.name || repoId, webserverUrl, onBranchCellClick,
                            ));
                        }
                    }

                    // Update status for rows present in both old and new sets.
                    updateStatusTable(
                        tbody, repoId,
                        finalRows.filter((r) => existingKeySet.has(`${r.pid}::${r.wid}`)),
                        onBranchCellClick,
                    );
                }

                currentRows = finalRows;

                if (anyFailed && finalRows.length > 0) {
                    showToast('Some workspace data could not be loaded. Results may be incomplete.', 'warning');
                }

                // Persist the refresh timestamp to the server and update the label.
                const updated = await api.repositories.touchRefreshTimestamp(repoId).catch(() => null);
                if (!container.isConnected) return;
                const ts = updated && updated.LastRefreshedAt ? new Date(updated.LastRefreshedAt) : new Date();
                lastRefreshedEl.textContent = `Last refreshed: ${formatRelativeTime(ts)}`;
            } finally {
                refreshInProgress      = false;
                refreshBtn.disabled    = false;
                refreshBtn.textContent = 'Refresh';
            }
        }

        /** Wires the Refresh button and sets the "Last refreshed" label on the current `header`. */
        function bindHeader() {
            refreshBtn.addEventListener('click', doRefresh);
            lastRefreshedEl.textContent = repo.LastRefreshedAt
                ? `Last refreshed: ${formatRelativeTime(new Date(repo.LastRefreshedAt))}`
                : 'Last refreshed: Never';
        }
        bindHeader();

        const credentialSection = buildCredentialSection(repoId, repo.credentialId);

        /**
         * Applies an updated repository (currently only reachable from a
         * successful info-sync import, which can change Name/Description) to
         * the already-rendered header, without a full navigation.
         *
         * `repo` itself is mutated in place rather than reassigned, so every
         * other closure that reads `repo.name` / `repo.description` (the
         * workspace table's row builders, `doRefresh`) keeps seeing current
         * values without needing to be rebuilt.
         *
         * @param {Object} updatedRepo - Raw repository response (PascalCase).
         */
        function applyRepositoryUpdate(updatedRepo) {
            Object.assign(repo, normaliseRepo(updatedRepo));
            document.title = `${repo.name || repoId} - ${APP_NAME_SHORT}`;

            const rebuilt = buildHeader(repo);
            container.replaceChild(rebuilt.header, header);
            header = rebuilt.header;
            refreshBtn = rebuilt.refreshBtn;
            lastRefreshedEl = rebuilt.lastRefreshedEl;
            bindHeader();
        }

        /**
         * Scrolls to and focuses the Credential section's heading — the
         * `configure-credential` fix action in the info-sync section's health
         * alert (plan step 16(d)).
         */
        function onConfigureCredential() {
            const heading = credentialSection.querySelector('.section-title');
            if (!heading) return;
            // Not implemented by jsdom (the test environment); real browsers
            // always provide it.
            if (typeof heading.scrollIntoView === 'function') {
                heading.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            heading.focus();
        }

        let infoSyncSection = buildRepositoryInfoSyncSection(repo, {
            onRepositoryChanged: applyRepositoryUpdate,
            onConfigureCredential,
        });
        infoSyncCleanup = infoSyncSection.cleanup;

        /**
         * Rebuilds the info-sync section from scratch — its own internal
         * `load()` re-fetches status as a side effect of construction — so
         * that the Files section's `onChanged` callback can "ask the info
         * sync section to refresh its status" (plan step 8) without this WP
         * needing to add a public refresh method to that M1-owned module.
         */
        function refreshInfoSyncSection() {
            if (!container.isConnected) return;
            const previous = infoSyncSection;
            infoSyncSection = buildRepositoryInfoSyncSection(repo, {
                onRepositoryChanged: applyRepositoryUpdate,
                onConfigureCredential,
            });
            infoSyncCleanup = infoSyncSection.cleanup;
            container.replaceChild(infoSyncSection.element, previous.element);
            previous.cleanup();
        }

        const filesSection = buildRepositoryFilesSection(repo, infoSyncStatus, {
            onChanged: refreshInfoSyncSection,
        });
        filesSectionCleanup = filesSection.cleanup;

        container.appendChild(header);
        container.appendChild(credentialSection);
        container.appendChild(infoSyncSection.element);
        container.appendChild(filesSection.element);
        container.appendChild(statusSection);

        // Show a warning toast if some fetches failed (partial data).
        if (anyFailed && rows.length > 0) {
            showToast('Some workspace data could not be loaded. Results may be incomplete.', 'warning');
        }
    }).catch((err) => {
        if (!container.isConnected) return;
        clearElement(container);

        if (err.status === 404) {
            const notFoundEl = document.createElement('div');
            notFoundEl.className = 'empty-state';

            const msgEl = document.createElement('p');
            msgEl.className   = 'empty-state-inline text-secondary';
            msgEl.textContent = `Repository '${repoId}' was not found. It may have been deleted.`;
            notFoundEl.appendChild(msgEl);

            const backLink = document.createElement('a');
            backLink.href      = '#/repositories';
            backLink.className = 'btn btn-secondary';
            backLink.textContent = '← Back to Repositories';
            if (_router) {
                backLink.addEventListener('click', (e) => {
                    e.preventDefault();
                    _router.navigate('#/repositories');
                });
            }
            notFoundEl.appendChild(backLink);

            container.appendChild(notFoundEl);
        } else {
            const errorEl = document.createElement('p');
            errorEl.className   = 'empty-state-inline text-secondary';
            errorEl.textContent = err.message || 'Failed to load repository overview.';
            container.appendChild(errorEl);
        }
    });

    // Returned synchronously (the data load above is async) so the router
    // can call it regardless of whether the info-sync section ever mounted.
    return () => {
        if (infoSyncCleanup) infoSyncCleanup();
        if (filesSectionCleanup) filesSectionCleanup();
    };
}

```
###  Path: `/gui/public/js/views/repository-files-section.js`

```js
/**
 * Repository Files Section — Repo Parallelizer GUI (Milestone 2).
 *
 * Renders the "Files" section on the repository detail page: small
 * per-repository files (mainly wrapper scripts) that Paralizer writes into
 * the repository's managed main folder (`.workspace/files/`) while info sync
 * is enabled, and that reach workspace clones only through git — Commit &
 * Push from the managed clone, then a pull in each workspace. Paralizer
 * never copies these files directly into workspaces.
 *
 * The section wraps the shared table/editor extracted in
 * `components/file-definition-editor.js` (WP-013) the same way
 * `views/project-custom-files.js` does, with its own section shell: intro
 * text, busy/error state, delete confirmation through
 * `components/confirm-dialog.js`'s `showConfirm()`, and a read-only state
 * (list visible, no mutation controls actionable) while info sync is
 * disabled for the repository — files only ever reach git through the
 * managed clone, so mutating them makes no sense without it.
 *
 * `formatCustomFilePath()` and `isExecutableHint()` are reused from
 * `views/project-custom-files.js` rather than duplicated — both are pure,
 * scope-neutral helpers (no project binding), matching this plan's
 * "promote shared logic once a second consumer arrives" rationale.
 *
 * @module views/repository-files-section
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { buildFileDefinitionTable, buildFileDefinitionEditor } from '../components/file-definition-editor.js';
import { formatCustomFilePath, isExecutableHint } from './project-custom-files.js';
import { clearElement } from '../utils/dom.js';

/** Text shown while info sync is disabled — no mutation control is actionable. */
const ENABLE_HINT = 'Enable workspace info sync above to add, edit, or delete repository files.';

/** Shared title attribute for every disabled mutation control while sync is off. */
const DISABLED_REASON = 'Enable workspace info sync above to manage repository files.';

/**
 * Normalise a repository file object from the backend (PascalCase or
 * camelCase) into the shape `file-definition-editor.js` expects.
 *
 * Mirrors `normaliseCustomFile()` in `project-custom-files.js`, widened with
 * the explicit `executable` flag repository files carry (Decision 7 of the
 * Milestone 2 plan — project custom files have no such field, only the
 * client-side heuristic hint).
 *
 * @param {Object} f
 * @returns {{ id: string, directory: string, fileName: string, label: string, description: string, content: string, listInAgents: boolean, executable: boolean }}
 */
export function normaliseRepositoryFile(f) {
    return {
        id:           f.Id           || f.id           || '',
        directory:    f.Directory    ?? f.directory    ?? '',
        fileName:     f.FileName     ?? f.fileName     ?? '',
        label:        f.Label        ?? f.label        ?? '',
        description:  f.Description  ?? f.description  ?? '',
        content:      f.Content      ?? f.content      ?? '',
        listInAgents: (f.ListInAgents ?? f.listInAgents) === true,
        executable:   (f.Executable   ?? f.executable)   === true,
    };
}

/**
 * Format the `sh`-invocation hint for an executable repository file, or an
 * em dash for one that is not — rendered as the table's "Run with" column.
 *
 * @param {ReturnType<typeof normaliseRepositoryFile>} file
 * @returns {string}
 */
function formatRunHint(file) {
    if (!file.executable) return '—';
    return `sh .workspace/files/${formatCustomFilePath(file.directory, file.fileName)}`;
}

/**
 * Wire a newly-created (non-edit) editor form so its Executable checkbox
 * tracks the heuristic default live as the file name/content change, until
 * the user manually toggles it — after which the manual choice sticks and
 * the heuristic no longer overrides it.
 *
 * Deliberately implemented here rather than in `file-definition-editor.js`:
 * that shared module is owned by WP-013 and this plan's "no observable
 * behaviour change" requirement keeps the project view's form (which never
 * passes `showExecutable`) untouched. Reaching into the returned form's own
 * inputs from the caller keeps the auto-check behaviour local to the one
 * consumer that wants it.
 *
 * @param {HTMLFormElement} form
 */
function wireExecutableAutoCheck(form) {
    const executableInput = form.querySelector('[name="executable"]');
    if (!executableInput) return;

    const fileNameInput = form.querySelector('[name="fileName"]');
    const contentInput = form.querySelector('[name="content"]');

    let userToggled = false;
    executableInput.addEventListener('change', () => { userToggled = true; });

    const syncFromHeuristic = () => {
        if (userToggled) return;
        executableInput.checked = isExecutableHint(fileNameInput.value, contentInput.value);
    };
    fileNameInput.addEventListener('input', syncFromHeuristic);
    contentInput.addEventListener('input', syncFromHeuristic);
}

/**
 * Build the "Files" section for the repository detail page.
 *
 * @param {{ id: string, name?: string }} repo - Normalised repository (from `normaliseRepo()`).
 * @param {{ enabled: boolean }|null} status - The repository's info-sync status
 *   (only `enabled` is read) at mount time — used to decide whether the
 *   section starts read-only. `null` (e.g. the caller's own status fetch
 *   failed) is treated the same as disabled, the safer default.
 * @param {Object} [options]
 * @param {function(): void} [options.onChanged] - Called after every
 *   successful add/update/delete so the caller can ask the info-sync
 *   section to refresh its own status (pending changes, Commit & Push
 *   availability). Not called for a failed mutation or a cancelled delete
 *   confirmation.
 * @returns {{ element: HTMLElement, cleanup: function(): void }}
 */
export function buildRepositoryFilesSection(repo, status, options = {}) {
    const { onChanged } = options;
    const repoId = repo.id;

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------
    let destroyed = false;
    const enabled = !!(status && status.enabled);
    /** @type {Array<ReturnType<typeof normaliseRepositoryFile>>|null} `null` until the first load resolves. */
    let files = null;
    /** Message shown instead of the list when the initial load fails. */
    let loadError = null;

    // ------------------------------------------------------------------
    // Skeleton
    // ------------------------------------------------------------------
    const section = document.createElement('section');
    section.className = 'repository-files-section';

    const heading = document.createElement('h2');
    heading.className = 'section-title';
    heading.tabIndex = -1;
    heading.textContent = 'Files';
    section.appendChild(heading);

    const intro = document.createElement('p');
    intro.className = 'text-secondary repository-files-intro';
    intro.textContent =
        'Files are written to the repository\'s .workspace/files/ folder and reach workspaces ' +
        'only after Commit & Push and a pull. Paralizer never copies them into workspaces.';
    section.appendChild(intro);

    const bodyEl = document.createElement('div');
    bodyEl.className = 'repository-files-body';
    section.appendChild(bodyEl);

    // Toolbar + editor slot are built once and reused across renders (like
    // project-custom-files.js), so the open editor is not torn down by an
    // unrelated re-render triggered elsewhere.
    const editorSlot = document.createElement('div');
    editorSlot.className = 'custom-file-editor-slot';

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-secondary btn-sm';
    addBtn.textContent = '+ Add File';
    if (!enabled) {
        addBtn.disabled = true;
        addBtn.title = DISABLED_REASON;
    }
    addBtn.addEventListener('click', () => openEditor(null));

    // ------------------------------------------------------------------
    // Rendering
    // ------------------------------------------------------------------

    function renderBody() {
        if (destroyed) return;
        clearElement(bodyEl);

        if (loadError) {
            renderLoadError();
            return;
        }
        if (files === null) {
            renderLoadingPlaceholder();
            return;
        }
        renderLoaded();
    }

    function renderLoadingPlaceholder() {
        section.setAttribute('aria-busy', 'true');
        const p = document.createElement('p');
        p.className = 'text-muted';
        p.setAttribute('role', 'status');
        p.setAttribute('aria-live', 'polite');
        p.textContent = 'Loading repository files…';
        bodyEl.appendChild(p);
    }

    function renderLoadError() {
        section.removeAttribute('aria-busy');
        const wrap = document.createElement('div');
        wrap.className = 'info-sync-load-error';

        const msg = document.createElement('p');
        msg.className = 'text-error';
        msg.setAttribute('role', 'alert');
        msg.textContent = loadError;
        wrap.appendChild(msg);

        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'btn btn-secondary btn-sm';
        retryBtn.textContent = 'Retry';
        retryBtn.addEventListener('click', () => { loadFiles(); });
        wrap.appendChild(retryBtn);

        bodyEl.appendChild(wrap);
    }

    function renderLoaded() {
        section.removeAttribute('aria-busy');

        if (!enabled) {
            const hint = document.createElement('p');
            hint.className = 'hint repository-files-enable-hint';
            hint.textContent = ENABLE_HINT;
            bodyEl.appendChild(hint);
        }

        if (files.length === 0) {
            // Not `.empty-state-inline` (generic, used elsewhere on this same
            // page by the workspace status table's own empty state) — a
            // distinct class keeps the two states independently queryable.
            const empty = document.createElement('p');
            empty.className = 'repository-files-empty text-secondary';
            empty.textContent = 'No repository files yet.';
            bodyEl.appendChild(empty);
        } else {
            bodyEl.appendChild(buildTable());
        }

        const toolbar = document.createElement('div');
        toolbar.className = 'custom-files-toolbar';
        toolbar.appendChild(addBtn);
        bodyEl.appendChild(toolbar);
        bodyEl.appendChild(editorSlot);
    }

    // ------------------------------------------------------------------
    // Table
    // ------------------------------------------------------------------

    function buildTable() {
        const wrap = buildFileDefinitionTable({
            files,
            caption: 'Files of this repository',
            formatPath: (file) => formatCustomFilePath(file.directory, file.fileName),
            statusColumn: {
                header: 'Run with',
                render: formatRunHint,
                ariaLabel: (file) => (file.executable ? '' : 'Not executable'),
            },
            onEdit: (file) => openEditor(file),
            onDelete: (file) => handleDelete(file),
        });

        if (!enabled) {
            // Read-only: the list stays visible, but no row action is
            // actionable (plan: "with sync disabled, the list is read-only
            // with an enable hint").
            wrap.querySelectorAll('button').forEach((btn) => {
                btn.disabled = true;
                btn.title = DISABLED_REASON;
            });
        }

        return wrap;
    }

    // ------------------------------------------------------------------
    // Editor
    // ------------------------------------------------------------------

    /**
     * Opens the editor for `file` (or a blank one for `null`) and hides the
     * Add button while it is open. A no-op while sync is disabled — the
     * caller-side controls that reach this are already disabled, but the
     * guard keeps the function safe to call unconditionally.
     *
     * @param {ReturnType<typeof normaliseRepositoryFile>|null} file
     */
    function openEditor(file) {
        if (!enabled) return;
        const form = buildEditorForm(file);
        editorSlot.replaceChildren(form);
        addBtn.hidden = true;
        const first = editorSlot.querySelector('input, textarea');
        if (first) first.focus();
    }

    function closeEditor() {
        editorSlot.replaceChildren();
        addBtn.hidden = false;
        addBtn.focus();
    }

    /**
     * @param {ReturnType<typeof normaliseRepositoryFile>|null} file - `null` for a new file.
     * @returns {HTMLFormElement}
     */
    function buildEditorForm(file) {
        const isEdit = file !== null;

        const form = buildFileDefinitionEditor({
            file,
            showExecutable: true,
            pathPrefixLabel: '.workspace/files/',
            computeExecutableHint: isExecutableHint,
            formatPathPreview: formatCustomFilePath,
            onSave: async (payload) => {
                if (isEdit) {
                    await api.repositories.files.update(repoId, file.id, payload);
                } else {
                    await api.repositories.files.create(repoId, payload);
                }
                showToast(`Repository file "${payload.label}" ${isEdit ? 'saved' : 'created'}.`, 'success');
                closeEditor();
                await afterChange();
            },
            onClose: closeEditor,
        });

        // Only a brand-new file's Executable checkbox auto-tracks the
        // heuristic — an existing file keeps showing (and defaults to) its
        // saved, explicit flag untouched.
        if (!isEdit) wireExecutableAutoCheck(form);

        return form;
    }

    /**
     * Table row Delete handler — confirms, then deletes. Lets a cancelled
     * confirmation's rejection propagate unchanged so the shared table's own
     * catch re-enables the Delete button without a toast (matching
     * `project-custom-files.js`'s established pattern).
     *
     * @param {ReturnType<typeof normaliseRepositoryFile>} file
     */
    async function handleDelete(file) {
        await showConfirm(
            'Delete Repository File',
            `Delete "${file.label}" (${formatCustomFilePath(file.directory, file.fileName)})? ` +
            'It is removed from the managed clone on the next sync, and from the repository itself ' +
            'once committed and pushed. This cannot be undone.',
        );
        try {
            await api.repositories.files.remove(repoId, file.id);
        } catch (err) {
            showToast(err.message || 'Failed to delete repository file.', 'error');
            throw err;
        }
        showToast(`Repository file "${file.label}" deleted.`, 'success');
        await afterChange();
    }

    /**
     * Re-fetches this section's own file list, then asks the caller to
     * refresh the info-sync section's status (plan: "after a save, the
     * section asks the info sync section to refresh its status, so pending
     * changes and the Commit & Push button update").
     */
    async function afterChange() {
        await loadFiles();
        if (!destroyed && typeof onChanged === 'function') onChanged();
    }

    // ------------------------------------------------------------------
    // Initial load
    // ------------------------------------------------------------------

    async function loadFiles() {
        loadError = null;
        files = null;
        renderBody();

        try {
            const raw = await api.repositories.files.list(repoId);
            if (destroyed) return;
            files = Array.isArray(raw) ? raw.map(normaliseRepositoryFile) : [];
            renderBody();
        } catch (err) {
            if (destroyed) return;
            loadError = err.message || 'Failed to load repository files.';
            renderBody();
        }
    }

    loadFiles();

    // ------------------------------------------------------------------
    // Public API
    // ------------------------------------------------------------------

    function cleanup() {
        destroyed = true;
    }

    return { element: section, cleanup };
}

```
###  Path: `/gui/public/js/views/repository-info-sync-section.js`

```js
/**
 * Repository Info-Sync Section — Repo Parallelizer GUI.
 *
 * Renders the "Workspace info sync" section on the repository detail page:
 * the enable/disable toggle (does not save until Save is pressed), a status
 * block, the pending-files list, a health alert with fix actions, and the
 * Refresh / Import… / Commit & Push buttons.
 *
 * This module owns the full interaction and accessibility contract described
 * in the plan's step 16 "GUI Interaction & Accessibility Spec":
 *   a) toggle/save behaviour (no implicit save, busy state, failure revert);
 *   b) the button-enablement matrix per state, plus a global "any request in
 *      flight" override;
 *   c) loading/error/success feedback via `toast.js` and a single
 *      `role="status"`/`aria-live="polite"` region for the state block;
 *   d) the `conflict` auto-open-once-per-page-visit rule and focus
 *      management after every modal closes;
 *   e) post-action refresh (import notifies the caller; Save/Refresh/
 *      Commit & Push only re-fetch this section's own status);
 *   f) the accessibility floor for the new controls (native elements, no
 *      colour-only state, fieldset/legend grouping is left to the modals
 *      themselves — see `repository-info-import-modal.js`).
 *
 * The whole section is rebuilt on every state change rather than patched
 * in place (the state space is small and the DOM is cheap to recreate).
 * `safeRender()` is the one entry point every handler uses for that
 * rebuild: it additionally restores focus to the section heading when the
 * element that held focus before the rebuild no longer exists afterwards —
 * this is what satisfies the "focus moves to the section heading when the
 * opener was replaced" rule in step 16(d) without needing a special case for
 * every action that can destroy the currently-focused control.
 *
 * @module views/repository-info-sync-section
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { buildHealthAlert } from '../components/health-alert.js';
import { showRepositoryInfoImportModal } from '../components/repository-info-import-modal.js';
import { showInfoCommitDialog } from '../components/info-commit-dialog.js';
import { clearElement } from '../utils/dom.js';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** State labels (plan step 16). */
const STATE_LABELS = {
    'in-sync':                 'Up to date',
    'write-required':          'Will be written on next sync',
    'incoming':                'Import available',
    'conflict':                'Conflict',
    'disabled':                'Off',
    'main-folder-unavailable': 'Main folder unavailable',
    'invalid-file':            'Invalid info file',
    'id-mismatch':             'Id mismatch',
    'unsupported-schema':      'Unsupported file version',
};

/**
 * Repository IDs whose `conflict` state has already auto-opened the import
 * modal during this page visit. Deliberately module-level (not per-render,
 * not per-instance) so a re-render — after `onRepositoryChanged`, Refresh,
 * Save, Commit & Push, or navigating away and back without a page reload —
 * never reopens the modal a second time for the same repository, and a
 * cancelled auto-open does not reopen either (plan step 16(d)).
 *
 * @type {Set<string>}
 */
const autoOpenedConflicts = new Set();

// ---------------------------------------------------------------------------
// Button-enablement matrix (plan step 16(b))
// ---------------------------------------------------------------------------

/**
 * Base enablement entry per state, before the "a request is in flight"
 * override is applied. `hidden` buttons are never shown regardless of busy
 * state; everything else becomes disabled while busy (see
 * `computeButtonMatrix`).
 */
const BASE_BUTTON_MATRIX = {
    'disabled': {
        refresh: { hidden: true },
        import:  { hidden: true },
        commit:  { hidden: true },
    },
    'main-folder-unavailable': {
        refresh: { hidden: true },
        import:  { disabled: true, reason: 'The main folder is unavailable — recreate it first.' },
        commit:  { disabled: true, reason: 'The main folder is unavailable — recreate it first.' },
    },
    'in-sync': {
        refresh: {},
        import:  { disabled: true, reason: 'No import available.' },
        commit:  { disabled: true, reason: 'Nothing to commit.' },
    },
    'write-required': {
        refresh: {},
        import:  { disabled: true, reason: 'No import available.' },
        commit:  {},
    },
    'incoming': {
        refresh: {},
        import:  { primary: true },
        commit:  { disabled: true, reason: 'Resolve the import first.' },
    },
    'conflict': {
        refresh: {},
        import:  { primary: true },
        commit:  { disabled: true, reason: 'Resolve the import first.' },
    },
    'invalid-file': {
        refresh: {},
        import:  { disabled: true, reason: 'No import available.' },
        commit:  { disabled: true, reason: 'Resolve the info file issue first.' },
    },
    'id-mismatch': {
        refresh: {},
        import:  { disabled: true, reason: 'No import available.' },
        commit:  { disabled: true, reason: 'Resolve the info file issue first.' },
    },
    'unsupported-schema': {
        refresh: {},
        import:  { disabled: true, reason: 'No import available.' },
        commit:  { disabled: true, reason: 'Resolve the info file issue first.' },
    },
};

/** Text used for every button's disabled reason while a request is in flight. */
const BUSY_REASON = 'A request for this section is already in progress.';

/**
 * Resolve the per-button `{ hidden?, disabled?, primary?, reason? }` state
 * for the current status and busy flag.
 *
 * `in-sync` with pending changes behaves like `write-required` (Commit &
 * Push becomes available) even though the evaluator only reports
 * `write-required` when a *new* local write is pending — an already-written
 * file with uncommitted changes in the managed clone is still `in-sync` from
 * the hash's point of view.
 *
 * @param {Object} status - `InfoSyncStatus`.
 * @param {boolean} busy - Whether a request for this section is in flight.
 * @returns {{ refresh: Object, import: Object, commit: Object }}
 */
function computeButtonMatrix(status, busy) {
    const hasPending = Array.isArray(status.pendingChanges) && status.pendingChanges.length > 0;
    const effectiveState = (status.state === 'in-sync' && hasPending) ? 'write-required' : status.state;
    const base = BASE_BUTTON_MATRIX[effectiveState] || BASE_BUTTON_MATRIX['invalid-file'];

    const result = {};
    for (const key of ['refresh', 'import', 'commit']) {
        const entry = { ...base[key] };
        if (!entry.hidden && busy) {
            entry.disabled = true;
            entry.reason = BUSY_REASON;
        }
        result[key] = entry;
    }
    return result;
}

// ---------------------------------------------------------------------------
// Small DOM helpers
// ---------------------------------------------------------------------------

/**
 * Build a button plus its paired visually-hidden reason span, used for every
 * action-row/fix-action button that can be disabled with an explanation
 * (plan step 16(b): "title plus visually-hidden text tied via
 * aria-describedby").
 *
 * @param {string} id - Unique `id` for the button; the reason span uses `${id}-reason`.
 * @param {string} label
 * @returns {{ wrap: HTMLElement, btn: HTMLButtonElement, reasonEl: HTMLElement }}
 */
function buildReasonedButton(id, label) {
    const wrap = document.createElement('span');
    wrap.className = 'info-sync-action';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = id;
    btn.className = 'btn btn-secondary';
    btn.textContent = label;

    const reasonEl = document.createElement('span');
    reasonEl.className = 'sr-only';
    reasonEl.id = `${id}-reason`;
    reasonEl.hidden = true;

    wrap.appendChild(btn);
    wrap.appendChild(reasonEl);

    return { wrap, btn, reasonEl };
}

/**
 * Apply a resolved matrix entry (`{ hidden?, disabled?, primary?, reason? }`)
 * to a button built by {@link buildReasonedButton}.
 *
 * @param {{ btn: HTMLButtonElement, reasonEl: HTMLElement }} button
 * @param {{ hidden?: boolean, disabled?: boolean, primary?: boolean, reason?: string }} entry
 */
function applyButtonState({ btn, reasonEl }, entry) {
    btn.hidden = !!entry.hidden;
    btn.disabled = !!entry.disabled;
    btn.classList.toggle('btn-primary', !!entry.primary);
    btn.classList.toggle('btn-secondary', !entry.primary);

    if (entry.disabled && entry.reason) {
        btn.title = entry.reason;
        btn.setAttribute('aria-describedby', reasonEl.id);
        reasonEl.textContent = entry.reason;
        reasonEl.hidden = false;
    } else {
        btn.removeAttribute('title');
        btn.removeAttribute('aria-describedby');
        reasonEl.textContent = '';
        reasonEl.hidden = true;
    }
}

/**
 * Format an ISO timestamp for the status block. Falls back to the raw
 * string when it does not parse (defensive — the server always sends ISO
 * 8601 when present).
 *
 * @param {string} iso
 * @returns {string}
 */
function formatTimestamp(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

// ---------------------------------------------------------------------------
// buildRepositoryInfoSyncSection
// ---------------------------------------------------------------------------

/**
 * Build the "Workspace info sync" section for the repository detail page.
 *
 * @param {{ id: string, name?: string }} repo - Normalised repository (from `normaliseRepo()`).
 * @param {Object} [options]
 * @param {function(Object): void} [options.onRepositoryChanged] - Called with
 *   the freshly fetched repository object after a successful import (the
 *   only action that can change `Name`/`Description`). Not called after
 *   Save, Refresh, Commit & Push or a health-alert fix action — those only
 *   re-fetch this section's own status (plan step 16(e)).
 * @param {function(): void} [options.onConfigureCredential] - Invoked by the
 *   `configure-credential` fix action; the caller scrolls to and focuses the
 *   Credential section of the same page.
 * @returns {{ element: HTMLElement, cleanup: function(): void }}
 */
export function buildRepositoryInfoSyncSection(repo, options = {}) {
    const { onRepositoryChanged, onConfigureCredential } = options;
    const repoId = repo.id;
    const repoName = repo.name || repoId;

    // ------------------------------------------------------------------
    // State
    // ------------------------------------------------------------------
    let destroyed = false;
    /** @type {Object|null} Latest `InfoSyncStatus`, `null` until the first load resolves. */
    let status = null;
    /** @type {boolean|null} Pending (unsaved) toggle value; `null` before the first load. */
    let pendingEnabled = null;
    /** Whether a request specific to this section (not a modal's own request) is in flight. */
    let busy = false;
    /** Which busy operation is running, for toggle/Save busy labels — `'enabling' | 'disabling' | null`. */
    let busyKind = null;
    /** Whether a modal opened by this section (import or commit) is currently open. */
    let modalOpen = false;
    /** Inline `role="alert"` message shown for Save/Refresh/recreate-main-folder failures. */
    let inlineError = null;
    /** Message shown instead of the whole section body when the initial load fails. */
    let loadError = null;

    // ------------------------------------------------------------------
    // Skeleton
    // ------------------------------------------------------------------
    const section = document.createElement('section');
    section.className = 'repository-info-sync-section';

    const heading = document.createElement('h2');
    heading.className = 'section-title';
    heading.tabIndex = -1;
    heading.textContent = 'Workspace info sync';
    section.appendChild(heading);

    const bodyEl = document.createElement('div');
    bodyEl.className = 'repository-info-sync-body';
    section.appendChild(bodyEl);

    // ------------------------------------------------------------------
    // Rendering
    // ------------------------------------------------------------------

    /**
     * Re-render `bodyEl` from the current state, then restore focus to the
     * section heading when the previously-focused control no longer exists
     * afterwards (plan step 16(d): "focus moves to the section heading when
     * the opener was replaced").
     */
    function safeRender() {
        if (destroyed) return;
        const hadFocusInSection = section.contains(document.activeElement);
        renderBody();
        if (hadFocusInSection && !section.contains(document.activeElement)) {
            heading.focus();
        }
    }

    function renderBody() {
        clearElement(bodyEl);

        if (loadError) {
            renderLoadError();
            return;
        }
        if (!status) {
            renderLoadingPlaceholder();
            return;
        }
        renderLoaded();
    }

    function renderLoadingPlaceholder() {
        section.setAttribute('aria-busy', 'true');
        const p = document.createElement('p');
        p.className = 'text-muted';
        p.setAttribute('role', 'status');
        p.setAttribute('aria-live', 'polite');
        p.textContent = 'Loading sync status…';
        bodyEl.appendChild(p);
    }

    function renderLoadError() {
        section.removeAttribute('aria-busy');
        const wrap = document.createElement('div');
        wrap.className = 'info-sync-load-error';

        const msg = document.createElement('p');
        msg.className = 'text-error';
        msg.setAttribute('role', 'alert');
        msg.textContent = loadError;
        wrap.appendChild(msg);

        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'btn btn-secondary btn-sm';
        retryBtn.textContent = 'Retry';
        retryBtn.addEventListener('click', () => {
            loadError = null;
            load();
        });
        wrap.appendChild(retryBtn);

        bodyEl.appendChild(wrap);
    }

    function renderLoaded() {
        if (busy) {
            section.setAttribute('aria-busy', 'true');
        } else {
            section.removeAttribute('aria-busy');
        }

        if (inlineError) {
            const err = document.createElement('p');
            err.className = 'form-error';
            err.setAttribute('role', 'alert');
            err.textContent = inlineError;
            bodyEl.appendChild(err);
        }

        bodyEl.appendChild(buildToggleRow());
        bodyEl.appendChild(buildStatusBlock());

        if (status.pendingChanges && status.pendingChanges.length > 0) {
            bodyEl.appendChild(buildPendingFilesList());
        }

        const healthEl = buildHealthAlert(status.health, {
            title: 'Workspace info sync issues',
            actions: buildHealthActions(),
        });
        if (healthEl) bodyEl.appendChild(healthEl);

        bodyEl.appendChild(buildActionRow());
    }

    // ------------------------------------------------------------------
    // Toggle + Save row (plan step 16(a))
    // ------------------------------------------------------------------

    function buildToggleRow() {
        const row = document.createElement('div');
        row.className = 'info-sync-toggle-row';

        const label = document.createElement('label');
        label.className = 'switch-label';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.setAttribute('role', 'switch');
        checkbox.id = `info-sync-toggle-${repoId}`;
        checkbox.checked = !!pendingEnabled;
        checkbox.disabled = busy;
        checkbox.setAttribute('aria-describedby', `info-sync-help-${repoId}`);
        checkbox.addEventListener('change', () => {
            pendingEnabled = checkbox.checked;
            inlineError = null;
            safeRender();
        });
        label.appendChild(checkbox);

        const text = document.createElement('span');
        text.textContent = 'Sync workspace info';
        label.appendChild(text);

        row.appendChild(label);

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'btn btn-primary btn-sm';
        const dirty = pendingEnabled !== status.enabled;
        saveBtn.disabled = busy || !dirty;
        saveBtn.textContent = (busy && busyKind === 'enabling')
            ? 'Cloning repository…'
            : (busy && busyKind === 'disabling')
                ? 'Removing clone…'
                : 'Save';
        saveBtn.addEventListener('click', () => { handleSave(); });
        row.appendChild(saveBtn);

        const help = document.createElement('p');
        help.className = 'hint';
        help.id = `info-sync-help-${repoId}`;
        help.textContent =
            'Enabling creates a Paralizer-managed clone of this repository and writes ' +
            '.workspace/info.json in it with the name, description (and URL, for information), ' +
            'keeping the file in sync afterwards and recreating it if it is ever deleted. ' +
            'If the repository already carries workspace info that differs from this data, ' +
            'it is offered for import. Committing those changes is a separate step (Commit & Push). ' +
            'Credentials are never written to the file.';
        row.appendChild(help);

        if (busy && (busyKind === 'enabling' || busyKind === 'disabling')) {
            const note = document.createElement('p');
            note.className = 'hint';
            note.textContent = 'This can take a while — cloning the repository runs in the background.';
            row.appendChild(note);
        }

        return row;
    }

    // ------------------------------------------------------------------
    // Status block (plan step 18: state pill, main folder path, branch,
    // ahead/behind, last synced — a single live region).
    // ------------------------------------------------------------------

    function buildStatusBlock() {
        const dl = document.createElement('dl');
        dl.className = 'info-sync-status-block';
        dl.setAttribute('role', 'status');
        dl.setAttribute('aria-live', 'polite');

        function addRow(labelText, valueOrNode) {
            const dt = document.createElement('dt');
            dt.textContent = labelText;
            const dd = document.createElement('dd');
            if (valueOrNode instanceof HTMLElement) {
                dd.appendChild(valueOrNode);
            } else {
                dd.textContent = valueOrNode;
            }
            dl.appendChild(dt);
            dl.appendChild(dd);
        }

        const pill = document.createElement('span');
        pill.className = `status-pill info-sync-state info-sync-state--${status.state}`;
        pill.textContent = STATE_LABELS[status.state] || status.state;
        addRow('State', pill);

        const pathEl = document.createElement('span');
        pathEl.className = 'font-mono info-sync-main-folder-path';
        pathEl.textContent = status.mainFolder ? status.mainFolder.path : '—';
        addRow('Main folder', pathEl);

        if (status.mainFolder && status.mainFolder.isGitRepository) {
            addRow('Branch', status.mainFolder.currentBranch || '—');
            addRow('Ahead / behind', `${status.mainFolder.ahead} / ${status.mainFolder.behind}`);
        }

        addRow('Last synced', status.lastSyncedAt ? formatTimestamp(status.lastSyncedAt) : 'Never');

        return dl;
    }

    function buildPendingFilesList() {
        const wrap = document.createElement('div');
        wrap.className = 'info-sync-pending-files';

        const label = document.createElement('p');
        label.className = 'hint';
        label.textContent = 'Pending changes:';
        wrap.appendChild(label);

        const ul = document.createElement('ul');
        status.pendingChanges.forEach((path) => {
            const li = document.createElement('li');
            li.textContent = path;
            ul.appendChild(li);
        });
        wrap.appendChild(ul);

        return wrap;
    }

    // ------------------------------------------------------------------
    // Health alert — fix-action registry (plan step 8's issue types)
    // ------------------------------------------------------------------

    function buildHealthActions() {
        return {
            'recreate-main-folder': {
                label: 'Recreate main folder',
                loadingLabel: 'Recreating…',
                onClick: () => doRecreateMainFolder(),
            },
            'refresh': {
                label: 'Refresh',
                loadingLabel: 'Refreshing…',
                onClick: () => doRefresh(),
            },
            'commit-push': {
                label: 'Commit & Push',
                onClick: () => doCommitPush(),
            },
            'import': {
                label: 'Import…',
                onClick: () => doImport(),
            },
            'configure-credential': {
                label: 'Configure',
                onClick: () => doConfigureCredential(),
            },
        };
    }

    // ------------------------------------------------------------------
    // Action row (Refresh / Import… / Commit & Push)
    // ------------------------------------------------------------------

    function buildActionRow() {
        const row = document.createElement('div');
        row.className = 'info-sync-action-row';

        const matrix = computeButtonMatrix(status, busy);

        const refreshBtn = buildReasonedButton(`info-sync-refresh-${repoId}`, 'Refresh');
        applyButtonState(refreshBtn, matrix.refresh);
        refreshBtn.btn.addEventListener('click', () => doRefresh());

        const importBtn = buildReasonedButton(`info-sync-import-${repoId}`, 'Import…');
        applyButtonState(importBtn, matrix.import);
        importBtn.btn.addEventListener('click', () => doImport());

        const commitBtn = buildReasonedButton(`info-sync-commit-${repoId}`, 'Commit & Push');
        applyButtonState(commitBtn, matrix.commit);
        commitBtn.btn.addEventListener('click', () => doCommitPush());

        [refreshBtn, importBtn, commitBtn].forEach((b) => row.appendChild(b.wrap));

        return row;
    }

    // ------------------------------------------------------------------
    // Actions
    // ------------------------------------------------------------------

    /** Re-fetches status without throwing; keeps the previous status on failure. */
    async function reloadStatusSilently() {
        try {
            status = await api.repositories.infoSync.status(repoId);
        } catch {
            // Keep the previous status — any caller that needs to surface this
            // failure has already shown its own error.
        }
    }

    /**
     * Opens the confirmation for a destructive action that would discard
     * pending changes. Resolves `true` when the user confirmed, `false`
     * when they cancelled.
     *
     * @param {string} title
     * @param {string} verb - e.g. "Disabling sync" / "Recreating the main folder".
     * @returns {Promise<boolean>}
     */
    async function confirmDiscard(title, verb) {
        try {
            await showConfirm(
                title,
                `${verb} will discard the pending changes in the managed clone: ` +
                `${status.pendingChanges.join(', ')}. Continue?`,
            );
            return true;
        } catch {
            return false;
        }
    }

    async function handleSave() {
        if (busy) return;
        const nextEnabled = pendingEnabled;
        let discard = false;

        if (!nextEnabled && status.pendingChanges && status.pendingChanges.length > 0) {
            const confirmed = await confirmDiscard('Disable workspace info sync', 'Disabling sync');
            if (!confirmed) return;
            discard = true;
        }

        busy = true;
        busyKind = nextEnabled ? 'enabling' : 'disabling';
        inlineError = null;
        safeRender();

        try {
            const input = discard ? { enabled: nextEnabled, discardPendingChanges: true } : { enabled: nextEnabled };
            status = await api.repositories.infoSync.saveSettings(repoId, input);
            pendingEnabled = status.enabled;
            busy = false;
            busyKind = null;
            showToast(nextEnabled ? 'Sync enabled' : 'Sync disabled', 'success');
            if (nextEnabled) notifyFilterFallback(status, 'clone');
            safeRender();
            maybeAutoOpenConflict();
        } catch (err) {
            busy = false;
            busyKind = null;
            // "Failed enable attempts leave no half-state in the UI ... the
            // status is re-fetched after any failure" (plan step 16(a)).
            await reloadStatusSilently();
            pendingEnabled = status ? status.enabled : nextEnabled;
            inlineError = err.message || 'Failed to save sync settings.';
            safeRender();
        }
    }

    async function doRefresh() {
        if (busy) return;
        busy = true;
        busyKind = 'refresh';
        inlineError = null;
        safeRender();

        const before = status;
        try {
            status = await api.repositories.infoSync.refresh(repoId);
            busy = false;
            busyKind = null;
            showToast(describeRefreshOutcome(before, status), 'success');
            notifyFilterFallback(status, 'fetch');
            safeRender();
            maybeAutoOpenConflict();
        } catch (err) {
            busy = false;
            busyKind = null;
            inlineError = err.message || 'Failed to refresh sync status.';
            safeRender();
        }
    }

    /**
     * Picks one of the three refresh toasts from the plan (step 16(c)) based
     * on the before/after status. `RepositoryInfoSyncStatus` carries no
     * explicit "did we fast-forward" flag, so this is a best-effort read of
     * the available fields, not a literal mirror of server-side bookkeeping.
     *
     * @param {Object|null} before
     * @param {Object} after
     * @returns {string}
     */
    function describeRefreshOutcome(before, after) {
        if (after.state === 'incoming') return 'Incoming changes found — import available.';
        const wasBehind = !!(before && before.mainFolder && before.mainFolder.behind > 0);
        const nowBehind = !!(after.mainFolder && after.mainFolder.behind > 0);
        if (wasBehind && !nowBehind) return 'Fetched and fast-forwarded.';
        return 'Already up to date.';
    }

    async function doRecreateMainFolder() {
        if (busy) return;
        let discard = false;

        if (status.pendingChanges && status.pendingChanges.length > 0) {
            const confirmed = await confirmDiscard('Recreate main folder', 'Recreating the main folder');
            if (!confirmed) return;
            discard = true;
        }

        busy = true;
        busyKind = 'recreate';
        inlineError = null;
        safeRender();

        try {
            status = await api.repositories.infoSync.recreateMainFolder(repoId, discard || undefined);
            busy = false;
            busyKind = null;
            showToast('Main folder recreated.', 'success');
            notifyFilterFallback(status, 'clone');
            safeRender();
            maybeAutoOpenConflict();
        } catch (err) {
            busy = false;
            busyKind = null;
            inlineError = err.message || 'Failed to recreate the main folder.';
            safeRender();
        }
    }

    async function doImport() {
        if (busy || modalOpen) return;
        busy = true;
        busyKind = 'import';
        inlineError = null;
        safeRender();

        let preview;
        try {
            preview = await api.repositories.infoSync.importPreview(repoId);
        } catch (err) {
            busy = false;
            busyKind = null;
            inlineError = err.message || 'Failed to load the import preview.';
            safeRender();
            return;
        }

        busy = false;
        busyKind = null;
        modalOpen = true;
        safeRender();

        const { applied } = await showRepositoryInfoImportModal({ repoId, repoName, preview });
        if (destroyed) return;
        modalOpen = false;

        if (applied) {
            showToast('Import applied.', 'success');

            // Import is the only action that can change Name/Description, so
            // it is the only one that notifies the caller (step 16(e)).
            try {
                const updatedRepo = await api.repositories.get(repoId);
                if (!destroyed && typeof onRepositoryChanged === 'function') {
                    onRepositoryChanged(updatedRepo);
                }
            } catch {
                // Best-effort — the header/table refresh is secondary to this
                // section's own status, which is re-fetched below regardless.
            }

            await reloadStatusSilently();
        }

        if (destroyed) return;
        safeRender();
    }

    /**
     * Shows the shared partial-clone-filtering fallback notice when `result`
     * reports it, replacing what would otherwise be a fourth inline copy of
     * the same toast (Enable, Refresh, Recreate, and Commit & Push each call
     * this after their own success toast, rather than duplicating the text
     * and condition locally).
     *
     * @param {{ filterFallback?: boolean }|null|undefined} result
     * @param {'clone'|'fetch'} transfer - which git operation the fallback applied to.
     */
    function notifyFilterFallback(result, transfer) {
        if (result && result.filterFallback) {
            showToast(`The remote does not support partial-clone filtering — a full ${transfer} was used.`, 'info');
        }
    }

    /**
     * Builds the success toast text for a Commit & Push outcome.
     *
     * Names the pushed commit when both a `commitSha` and the main folder's
     * `defaultBranch` are known (`Pushed {sha7} to {branch}.`); falls back to
     * the generic `Committed and pushed.` otherwise — e.g. an older server
     * response shape, or a repository whose main folder was recreated
     * between the dialog opening and the commit landing.
     *
     * @param {{ commitSha?: string }} result - `CommitPushResult` from `commitPush()`.
     * @returns {string}
     */
    function describeCommitOutcome(result) {
        const branch = status.mainFolder ? status.mainFolder.defaultBranch : undefined;
        if (result && result.commitSha && branch) {
            return `Pushed ${result.commitSha.slice(0, 7)} to ${branch}.`;
        }
        return 'Committed and pushed.';
    }

    async function doCommitPush() {
        if (busy || modalOpen) return;
        modalOpen = true;
        safeRender();

        // The dialog performs the commit itself (see info-commit-dialog.js);
        // it already surfaces its own errors inline in its modal, so errors
        // from Commit & Push never reach this section's inline alert.
        const outcome = await showInfoCommitDialog({
            repoId,
            pendingFiles: status.pendingChanges,
            defaultMessage: status.defaultCommitMessage,
        });
        if (destroyed) return;
        modalOpen = false;

        if (outcome !== null) {
            showToast(describeCommitOutcome(outcome.result), 'success');
            notifyFilterFallback(outcome.result, 'fetch');
            await reloadStatusSilently();
        }

        if (destroyed) return;
        safeRender();
        maybeAutoOpenConflict();
    }

    function doConfigureCredential() {
        if (typeof onConfigureCredential === 'function') onConfigureCredential();
    }

    /**
     * Auto-opens the import modal for a `conflict` state, at most once per
     * repository per page visit (plan step 16(d)).
     *
     * There is no human "opener" for an auto-open, so the section heading
     * is focused first — this gives `modal-shell.js`'s own focus-restoration
     * a sane target to return to once the modal closes (Cancel or Apply),
     * instead of leaving focus on `<body>`.
     */
    function maybeAutoOpenConflict() {
        if (destroyed || !status || status.state !== 'conflict') return;
        if (modalOpen || busy) return;
        if (autoOpenedConflicts.has(repoId)) return;
        autoOpenedConflicts.add(repoId);
        heading.focus();
        doImport();
    }

    // ------------------------------------------------------------------
    // Initial load
    // ------------------------------------------------------------------

    async function load() {
        loadError = null;
        status = null;
        safeRender();

        try {
            status = await api.repositories.infoSync.status(repoId);
            if (destroyed) return;
            pendingEnabled = status.enabled;
            safeRender();
            maybeAutoOpenConflict();
        } catch (err) {
            if (destroyed) return;
            loadError = err.message || 'Failed to load sync status.';
            safeRender();
        }
    }

    load();

    // ------------------------------------------------------------------
    // Public API
    // ------------------------------------------------------------------

    function cleanup() {
        destroyed = true;
    }

    return { element: section, cleanup };
}

```
###  Path: `/gui/public/js/views/settings-storage.js`

```js
/**
 * Settings > Storage tab — Repo Parallelizer GUI.
 *
 * Manages project stores: lists the built-in default store (read-only row)
 * and the registered folder stores, surfaces conflicts, problems and
 * "content changed since review" banners, and offers the per-store actions
 * Edit, Refresh, Materialize, Regenerate, Aliases and Disconnect plus the
 * Create and Connect store flows.
 *
 * Exports `buildStorageTab()`, which returns `{ element, cleanup }`. `cleanup`
 * sets a `destroyed` flag checked by every async continuation, so a response
 * arriving after the user navigated away never touches a detached tree.
 *
 * The tab owns no Save footer: every action is applied immediately through
 * `api.stores`.
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { showStoreFormDialog } from '../components/store-form-dialog.js';
import { showStoreConnectDialog } from '../components/store-connect-dialog.js';
import { showStoreMaterializeDialog } from '../components/store-materialize-dialog.js';
import { STORE_DISCONNECT_NOTICE } from '../components/store-trust-warning.js';
import { normaliseRepo } from '../utils/normalise.js';
import { clearElement } from '../utils/dom.js';
import { DEFAULT_STORE_ID } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// Small DOM helpers
// ---------------------------------------------------------------------------

/**
 * @param {string} text
 * @param {string} className
 * @param {() => (void|Promise<void>)} onClick
 * @returns {HTMLButtonElement}
 */
function buildButton(text, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = text;
    btn.addEventListener('click', onClick);
    return btn;
}

/**
 * @param {string} text
 * @returns {HTMLTableCellElement}
 */
function buildCell(text) {
    const td = document.createElement('td');
    td.textContent = text;
    return td;
}

/**
 * @param {string} status - A `StoreStatusCode`.
 * @returns {HTMLSpanElement}
 */
function buildStatusBadge(status) {
    const span = document.createElement('span');
    span.className = `store-status-badge store-status-badge--${status}`;
    span.textContent = status;
    return span;
}

// ---------------------------------------------------------------------------
// Alias panel
// ---------------------------------------------------------------------------

/**
 * Build the alias editor of one store: a table of aliases (change/remove,
 * dangling flagged) and an add form.
 *
 * @param {string} storeId
 * @param {{ onChanged: () => void, isDestroyed: () => boolean }} hooks
 * @returns {{ element: HTMLElement, load: () => Promise<void> }}
 */
export function buildAliasPanel(storeId, { onChanged, isDestroyed }) {
    const element = document.createElement('div');
    element.className = 'store-alias-panel';

    const tableHost = document.createElement('div');
    element.appendChild(tableHost);

    const errorEl = document.createElement('p');
    errorEl.className = 'error-message';
    errorEl.setAttribute('role', 'alert');
    errorEl.hidden = true;
    element.appendChild(errorEl);

    let localRepos = [];

    /** Typed values of the add form; they survive `render()` and clear after a successful add. */
    let draftSource = '';
    let draftTarget = '';

    function showError(message) {
        errorEl.textContent = message;
        errorEl.hidden = !message;
    }

    /** Build a `<select>` of local repositories; keeps an unknown (dangling) value selectable. */
    function buildRepoSelect(selected, label) {
        const select = document.createElement('select');
        select.className = 'form-select';
        select.setAttribute('aria-label', label);
        const ids = localRepos.map((r) => r.id);
        const options = selected && !ids.includes(selected) ? [selected, ...ids] : ids;
        options.forEach((id) => {
            const opt = document.createElement('option');
            opt.value = id;
            opt.textContent = id;
            select.appendChild(opt);
        });
        if (selected) select.value = selected;
        return select;
    }

    async function mutate(fn, failureMessage) {
        showError('');
        try {
            await fn();
        } catch (err) {
            if (!isDestroyed()) showError(err.message || failureMessage);
            return;
        }
        if (isDestroyed()) return;
        await load();
        onChanged();
    }

    /** Add-form submit: clears the draft only once the server accepted the alias. */
    async function addAlias(source, target) {
        showError('');
        try {
            await api.stores.aliases.set(storeId, source, target);
        } catch (err) {
            if (!isDestroyed()) showError(err.message || 'Failed to add the alias.');
            return;
        }
        if (isDestroyed()) return;
        draftSource = '';
        draftTarget = '';
        await load();
        onChanged();
    }

    function render(aliases) {
        clearElement(tableHost);

        if (aliases.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'empty-state';
            empty.textContent = 'No repository aliases.';
            tableHost.appendChild(empty);
        } else {
            const table = document.createElement('table');
            table.className = 'store-alias-table';
            const thead = document.createElement('thead');
            const hr = document.createElement('tr');
            ['Store repository ID', 'Local repository', 'Actions'].forEach((t) => {
                const th = document.createElement('th');
                th.textContent = t;
                hr.appendChild(th);
            });
            thead.appendChild(hr);
            table.appendChild(thead);

            const tbody = document.createElement('tbody');
            aliases.forEach((alias) => {
                const tr = document.createElement('tr');
                tr.dataset.storeRepositoryId = alias.storeRepositoryId;
                if (alias.dangling) tr.classList.add('store-alias-row--dangling');

                tr.appendChild(buildCell(alias.storeRepositoryId));

                const targetTd = document.createElement('td');
                const select = buildRepoSelect(alias.localRepositoryId, `Local repository for ${alias.storeRepositoryId}`);
                targetTd.appendChild(select);
                if (alias.dangling) {
                    const flag = document.createElement('span');
                    flag.className = 'store-status-badge store-status-badge--dangling';
                    flag.textContent = 'dangling';
                    flag.title = 'The target repository is no longer registered.';
                    targetTd.appendChild(flag);
                }
                tr.appendChild(targetTd);

                const actionsTd = document.createElement('td');
                actionsTd.appendChild(buildButton('Change', 'btn btn-secondary btn-sm alias-change-btn', () =>
                    mutate(
                        () => api.stores.aliases.set(storeId, alias.storeRepositoryId, select.value),
                        'Failed to change the alias.',
                    )));
                actionsTd.appendChild(buildButton('Remove', 'btn btn-danger btn-sm alias-remove-btn', () =>
                    mutate(
                        () => api.stores.aliases.remove(storeId, alias.storeRepositoryId),
                        'Failed to remove the alias.',
                    )));
                tr.appendChild(actionsTd);
                tbody.appendChild(tr);
            });
            table.appendChild(tbody);
            tableHost.appendChild(table);
        }

        // ---- Add form ----
        const form = document.createElement('form');
        form.className = 'store-alias-add form-inline';
        form.noValidate = true;

        const sourceInput = document.createElement('input');
        sourceInput.type = 'text';
        sourceInput.name = 'storeRepositoryId';
        sourceInput.className = 'form-input';
        sourceInput.placeholder = 'store repository ID';
        sourceInput.setAttribute('aria-label', 'Store repository ID');

        sourceInput.value = draftSource;
        sourceInput.addEventListener('input', () => { draftSource = sourceInput.value; });

        const targetSelect = buildRepoSelect(draftTarget, 'Local repository');
        targetSelect.name = 'localId';
        targetSelect.addEventListener('change', () => { draftTarget = targetSelect.value; });

        const addBtn = document.createElement('button');
        addBtn.type = 'submit';
        addBtn.className = 'btn btn-primary btn-sm';
        addBtn.textContent = 'Add alias';

        form.appendChild(sourceInput);
        form.appendChild(targetSelect);
        form.appendChild(addBtn);
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const source = sourceInput.value.trim();
            if (!source || !targetSelect.value) {
                showError('Enter a store repository ID and choose a local repository.');
                return;
            }
            addAlias(source, targetSelect.value);
        });
        tableHost.appendChild(form);
    }

    async function load() {
        try {
            const [aliases, repos] = await Promise.all([
                api.stores.aliases.list(storeId),
                api.repositories.list(),
            ]);
            if (isDestroyed()) return;
            localRepos = (Array.isArray(repos) ? repos : []).map(normaliseRepo);
            render(Array.isArray(aliases) ? aliases : []);
        } catch (err) {
            if (isDestroyed()) return;
            clearElement(tableHost);
            showError(err.message || 'Failed to load the aliases.');
        }
    }

    return { element, load };
}

// ---------------------------------------------------------------------------
// Storage tab
// ---------------------------------------------------------------------------

/**
 * Build the Storage tab content.
 *
 * @returns {{ element: HTMLElement, cleanup: () => void }}
 */
export function buildStorageTab() {
    let destroyed = false;
    const isDestroyed = () => destroyed;

    /** Store IDs whose alias panel is expanded; survives reloads. */
    const openAliasPanels = new Set();

    const element = document.createElement('section');
    element.className = 'settings-section storage-tab';

    const heading = document.createElement('h2');
    heading.textContent = 'Project Stores';
    element.appendChild(heading);

    const intro = document.createElement('p');
    intro.className = 'text-muted';
    intro.textContent =
        'A store holds shareable project definitions. The built-in default store always exists; ' +
        'connect folder stores to share projects through version control.';
    element.appendChild(intro);

    const toolbar = document.createElement('div');
    toolbar.className = 'storage-toolbar';
    element.appendChild(toolbar);

    const bannersHost = document.createElement('div');
    bannersHost.className = 'store-banners';
    element.appendChild(bannersHost);

    const tableHost = document.createElement('div');
    tableHost.className = 'storage-table-container';
    element.appendChild(tableHost);

    const problemsHost = document.createElement('div');
    problemsHost.className = 'store-problems';
    element.appendChild(problemsHost);

    // ---- Shared action plumbing ----

    /** Run `fn`, toast failures, and reload the list afterwards. */
    async function runAction(btn, fn, successMessage) {
        btn.disabled = true;
        try {
            await fn();
            if (successMessage && !destroyed) showToast(successMessage, 'success');
        } catch (err) {
            if (err && err.message === 'User cancelled') {
                btn.disabled = false;
                return;
            }
            if (!destroyed) showToast(err.message || 'The action failed.', 'error');
        }
        if (destroyed) return;
        await load();
    }

    function asDialogStore(store) {
        return { id: store.storeId, name: store.name, description: store.description };
    }

    // ---- Toolbar ----
    toolbar.appendChild(buildButton('Create store', 'btn btn-primary storage-create-btn', async () => {
        try {
            await showStoreFormDialog({ mode: 'create' });
        } catch {
            return; // cancelled
        }
        if (!destroyed) await load();
    }));
    toolbar.appendChild(buildButton('Connect store', 'btn btn-secondary storage-connect-btn', async () => {
        try {
            await showStoreConnectDialog();
        } catch {
            return; // cancelled
        }
        if (!destroyed) await load();
    }));

    // ---- Rendering ----

    function renderBanners(stores) {
        clearElement(bannersHost);
        stores.filter((s) => s.contentChangedSinceReview).forEach((store) => {
            const banner = document.createElement('div');
            banner.className = 'store-banner store-banner--changed';
            banner.setAttribute('role', 'status');
            banner.dataset.storeId = store.storeId;

            const text = document.createElement('span');
            text.textContent =
                `The content of store "${store.name}" changed since you last reviewed it. ` +
                'Check what changed (directives and executable files in particular) before relying on it.';
            banner.appendChild(text);

            const ackBtn = buildButton('Mark reviewed', 'btn btn-secondary btn-sm store-acknowledge-btn', () =>
                runAction(ackBtn, () => api.stores.acknowledge(store.storeId), 'Store marked as reviewed.'));
            banner.appendChild(ackBtn);
            bannersHost.appendChild(banner);
        });
    }

    function buildStoreRow(store) {
        const isDefault = store.kind === 'default' || store.storeId === DEFAULT_STORE_ID;
        const tr = document.createElement('tr');
        tr.dataset.storeId = store.storeId;
        if (isDefault) tr.classList.add('store-row--default');

        tr.appendChild(buildCell(store.storeId));
        tr.appendChild(buildCell(store.name || ''));
        tr.appendChild(buildCell(store.description || ''));
        const pathTd = buildCell(store.rootPath || '');
        pathTd.className = 'store-path-cell';
        tr.appendChild(pathTd);

        const statusTd = document.createElement('td');
        statusTd.appendChild(buildStatusBadge(store.status));
        tr.appendChild(statusTd);

        const actionsTd = document.createElement('td');
        actionsTd.className = 'store-actions-cell';
        if (isDefault) {
            const note = document.createElement('span');
            note.className = 'text-muted';
            note.textContent = 'Built-in';
            actionsTd.appendChild(note);
        } else {
            const add = (text, cls, handler) => {
                const btn = buildButton(text, `btn btn-sm ${cls}`, () => handler(btn));
                actionsTd.appendChild(btn);
            };
            add('Edit', 'btn-secondary store-edit-btn', async (btn) => {
                btn.disabled = true;
                try {
                    await showStoreFormDialog({ mode: 'edit', store: asDialogStore(store) });
                } catch {
                    btn.disabled = false;
                    return;
                }
                if (!destroyed) await load();
            });
            add('Refresh', 'btn-secondary store-refresh-btn', (btn) =>
                runAction(btn, () => api.stores.refresh(store.storeId), 'Store refreshed.'));
            add('Materialize', 'btn-secondary store-materialize-btn', (btn) =>
                runAction(btn, () => showStoreMaterializeDialog({ store: asDialogStore(store) })));
            add('Regenerate', 'btn-secondary store-regenerate-btn', (btn) =>
                runAction(btn, async () => {
                    const result = await api.stores.regenerate(store.storeId);
                    const failed = (result.projects || []).reduce((n, p) => n + p.failed.length, 0);
                    if (failed > 0) {
                        showToast('Regeneration finished with failures; see the error log.', 'error');
                    }
                }, 'Workspace files regenerated.'));
            add('Aliases', 'btn-secondary store-aliases-btn', () => toggleAliases(store.storeId));
            add('Disconnect', 'btn-danger store-disconnect-btn', (btn) =>
                runAction(btn, async () => {
                    await showConfirm('Disconnect store', STORE_DISCONNECT_NOTICE);
                    await api.stores.disconnect(store.storeId);
                }, `Store "${store.name}" disconnected.`));
        }
        tr.appendChild(actionsTd);
        return tr;
    }

    function buildAliasRow(store) {
        const tr = document.createElement('tr');
        tr.className = 'store-alias-row';
        tr.dataset.storeId = store.storeId;
        const td = document.createElement('td');
        td.colSpan = 6;
        const panel = buildAliasPanel(store.storeId, { onChanged: refreshSilently, isDestroyed });
        td.appendChild(panel.element);
        tr.appendChild(td);
        panel.load();
        return tr;
    }

    function toggleAliases(storeId) {
        if (openAliasPanels.has(storeId)) openAliasPanels.delete(storeId);
        else openAliasPanels.add(storeId);
        if (lastStores) renderTable(lastStores);
    }

    let lastStores = null;

    function renderTable(stores) {
        clearElement(tableHost);

        const table = document.createElement('table');
        table.className = 'storage-table';
        const thead = document.createElement('thead');
        const hr = document.createElement('tr');
        ['Id', 'Name', 'Description', 'Path', 'Status', 'Actions'].forEach((t) => {
            const th = document.createElement('th');
            th.textContent = t;
            hr.appendChild(th);
        });
        thead.appendChild(hr);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        stores.forEach((store) => {
            tbody.appendChild(buildStoreRow(store));
            if (openAliasPanels.has(store.storeId)) tbody.appendChild(buildAliasRow(store));
        });
        table.appendChild(tbody);
        tableHost.appendChild(table);
    }

    function renderProblems(stores) {
        clearElement(problemsHost);
        const items = [];
        stores.forEach((store) => {
            if (store.conflicts > 0) {
                items.push(`${store.name}: ${store.conflicts} project ID(s) in conflict with another store.`);
            }
            if (store.danglingAliases > 0) {
                items.push(`${store.name}: ${store.danglingAliases} repository alias(es) point to repositories that are no longer registered.`);
            }
            (store.problems || []).forEach((p) => {
                items.push(`${store.name}: ${p.projectId ? `[${p.projectId}] ` : ''}${p.message}`);
            });
            if (store.localStateQuarantinePath) {
                items.push(`${store.name}: a corrupt local-state file was set aside at ${store.localStateQuarantinePath}.`);
            }
        });
        if (items.length === 0) return;

        const title = document.createElement('h3');
        title.textContent = 'Conflicts and problems';
        problemsHost.appendChild(title);
        const ul = document.createElement('ul');
        ul.className = 'store-problem-list';
        items.forEach((text) => {
            const li = document.createElement('li');
            li.textContent = text;
            ul.appendChild(li);
        });
        problemsHost.appendChild(ul);
    }

    function render(stores) {
        lastStores = stores;
        renderBanners(stores);
        renderTable(stores);
        renderProblems(stores);
    }

    /** Reload the list without disturbing open alias panels' own rendering. */
    async function refreshSilently() {
        try {
            const stores = await api.stores.list();
            if (destroyed) return;
            lastStores = Array.isArray(stores) ? stores : [];
            renderBanners(lastStores);
            renderProblems(lastStores);
        } catch {
            // Non-fatal: the banners and problems list stay as they were.
        }
    }

    async function load() {
        try {
            const stores = await api.stores.list();
            if (destroyed) return;
            render(Array.isArray(stores) ? stores : []);
        } catch (err) {
            if (destroyed) return;
            clearElement(tableHost);
            const errorEl = document.createElement('p');
            errorEl.className = 'error-message';
            errorEl.setAttribute('role', 'alert');
            errorEl.textContent = err.message || 'Failed to load the stores.';
            tableHost.appendChild(errorEl);
        }
    }

    const loading = document.createElement('p');
    loading.className = 'text-muted';
    loading.textContent = 'Loading…';
    tableHost.appendChild(loading);
    load();

    return {
        element,
        cleanup() {
            destroyed = true;
        },
    };
}

```
###  Path: `/gui/public/js/views/settings.js`

```js
/**
 * Settings View — Repo Parallelizer GUI.
 *
 * Renders a tab shell with two tabs, reachable by deep link:
 *   - **General** (`#/settings`, default) — the four settings sections below
 *     plus the shared Save footer.
 *   - **Storage** (`#/settings/storage`) — project store management, see
 *     `settings-storage.js`. Built lazily on first activation; it has no Save footer.
 *
 * The General tab renders four settings sections:
 *   1. **Git Credentials** — table of labeled per-host PATs (Label, Host, Token, Actions) with add/inline-edit/delete controls.
 *   2. **Repositories Refresh Delay** — number input for `gitPollingIntervalSeconds`
 *      with client-side validation (min 10) and save/feedback.
 *   3. **Webserver URL** — text input for the base URL of the local webserver
 *      that serves the workspace repositories, enabling the "Browse" button in
 *      the workspace-detail view.
 *   4. **Notes Display** — number inputs for card height (px) and column count
 *      with client-side range validation and save/feedback.
 *
 * The only side-effect is the Storage tab's in-flight requests; the view returns
 * a cleanup function that stops them from touching a detached DOM tree.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {Object}      _params   - Route params (`tab` on `#/settings/:tab`).
 */

import { api } from '../api.js';
import { showToast } from '../components/toast.js';
import { showConfirm } from '../components/confirm-dialog.js';
import { APP_NAME_SHORT } from '../utils/constants.js';
import { createFormField, validateRequired } from '../components/form-helpers.js';
import { clearElement } from '../utils/dom.js';
import { buildStorageTab } from './settings-storage.js';

// ---------------------------------------------------------------------------
// Table rendering
// ---------------------------------------------------------------------------

/**
 * Build the `<thead>` for the credentials table.
 *
 * @returns {HTMLElement}
 */
function buildTableHead() {
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');

    ['Label', 'Host', 'Token', 'Actions'].forEach((label) => {
        const th = document.createElement('th');
        th.textContent = label;
        tr.appendChild(th);
    });

    thead.appendChild(tr);
    return thead;
}

/**
 * Build a single `<tr>` for one credential entry.
 *
 * The row starts in read mode. Clicking "Edit" switches the Label cell to an
 * `<input>` and reveals a Token `<input type="password">`. Host is always
 * read-only. Clicking "Save" calls PUT /api/config/credentials with the
 * credential id and updated fields.
 *
 * @param {{ id: string, label: string, host: string, maskedToken: string }} cred
 * @param {function(): void} onDeleted  - Callback invoked after a successful
 *   credential deletion. Triggers a full re-render of the credentials table by
 *   calling `renderCredentialsTable()` internally. Not called on error or when
 *   the user cancels the confirmation dialog.
 * @returns {HTMLTableRowElement}
 */
function buildCredentialRow(cred, onDeleted) {
    const tr = document.createElement('tr');
    tr.dataset.credId = cred.id;

    // ---- Label cell (editable) ----
    const labelCell = document.createElement('td');
    labelCell.className = 'cred-label-cell';

    const labelDisplay = document.createElement('span');
    labelDisplay.className = 'cred-label-display';
    labelDisplay.textContent = cred.label;
    labelCell.appendChild(labelDisplay);

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'form-input cred-label-input';
    labelInput.value = cred.label;
    labelInput.hidden = true;
    labelInput.setAttribute('aria-label', `Label for credential ${cred.id}`);
    labelCell.appendChild(labelInput);

    tr.appendChild(labelCell);

    // ---- Host cell (always read-only) ----
    const hostCell = document.createElement('td');
    hostCell.className = 'cred-host-cell';
    hostCell.textContent = cred.host;
    tr.appendChild(hostCell);

    // ---- Token cell ----
    const tokenCell = document.createElement('td');
    tokenCell.className = 'cred-token-cell text-muted';

    const maskedTokenDisplay = document.createElement('span');
    maskedTokenDisplay.className = 'cred-token-display';
    maskedTokenDisplay.textContent = cred.maskedToken;
    tokenCell.appendChild(maskedTokenDisplay);

    const tokenInput = document.createElement('input');
    tokenInput.type = 'password';
    tokenInput.className = 'form-input cred-token-input';
    tokenInput.placeholder = 'New token (leave blank to keep current)';
    tokenInput.hidden = true;
    tokenInput.setAttribute('aria-label', `Token for credential ${cred.id}`);
    tokenCell.appendChild(tokenInput);

    tr.appendChild(tokenCell);

    // ---- Actions cell ----
    const actionsCell = document.createElement('td');
    actionsCell.className = 'cred-actions-cell';

    // Read-mode buttons
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'btn btn-secondary btn-sm';
    editBtn.textContent = 'Edit';

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn btn-danger btn-sm';
    deleteBtn.textContent = 'Delete';

    // Edit-mode buttons (hidden initially)
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-primary btn-sm';
    saveBtn.textContent = 'Save';
    saveBtn.hidden = true;

    const cancelEditBtn = document.createElement('button');
    cancelEditBtn.type = 'button';
    cancelEditBtn.className = 'btn btn-secondary btn-sm';
    cancelEditBtn.textContent = 'Cancel';
    cancelEditBtn.hidden = true;

    actionsCell.appendChild(editBtn);
    actionsCell.appendChild(deleteBtn);
    actionsCell.appendChild(saveBtn);
    actionsCell.appendChild(cancelEditBtn);
    tr.appendChild(actionsCell);

    // ---- Inline edit behaviour ----

    // Enter edit mode
    editBtn.addEventListener('click', () => {
        labelDisplay.hidden = true;
        labelInput.hidden = false;
        labelInput.value = cred.label;
        labelInput.focus();
        labelInput.select();

        maskedTokenDisplay.hidden = true;
        tokenInput.hidden = false;
        tokenInput.value = '';

        editBtn.hidden = true;
        deleteBtn.hidden = true;
        saveBtn.hidden = false;
        cancelEditBtn.hidden = false;
    });

    // Cancel edit mode
    cancelEditBtn.addEventListener('click', () => {
        labelInput.hidden = true;
        labelDisplay.hidden = false;

        tokenInput.hidden = true;
        maskedTokenDisplay.hidden = false;

        editBtn.hidden = false;
        deleteBtn.hidden = false;
        saveBtn.hidden = true;
        cancelEditBtn.hidden = true;
    });

    // Save inline edit
    saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';

        const updatedLabel = labelInput.value.trim();
        const updatedToken = tokenInput.value.trim();

        const updateData = { label: updatedLabel };
        if (updatedToken) {
            updateData.token = updatedToken;
        }

        try {
            await api.config.credentials.update(cred.id, updateData);
            cred.label = updatedLabel;
            labelDisplay.textContent = updatedLabel;
            showToast(`Credential "${updatedLabel}" updated.`, 'success');

            // Return to read mode
            labelInput.hidden = true;
            labelDisplay.hidden = false;
            tokenInput.hidden = true;
            maskedTokenDisplay.hidden = false;
            editBtn.hidden = false;
            deleteBtn.hidden = false;
            saveBtn.hidden = true;
            cancelEditBtn.hidden = true;
        } catch (err) {
            showToast(err.message || 'Failed to update credential.', 'error');
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save';
        }
    });

    // Allow Enter/Escape in label input
    labelInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveBtn.click();
        } else if (e.key === 'Escape') {
            cancelEditBtn.click();
        }
    });

    // ---- Delete behaviour ----

    deleteBtn.addEventListener('click', async () => {
        // Fetch repositories to check for references to this credential.
        let repos = [];
        try {
            repos = await api.repositories.list();
        } catch {
            // Non-fatal — proceed without count; show generic warning.
        }

        const referencingRepos = Array.isArray(repos)
            ? repos.filter((r) => (r.credentialId || r.CredentialId) === cred.id)
            : [];

        let confirmMessage;
        if (referencingRepos.length > 0) {
            const n = referencingRepos.length;
            const noun = n === 1 ? 'repository' : 'repositories';
            confirmMessage = `Remove credential '${cred.label}'? ${n} ${noun} currently use this credential and will lose their credential association.`;
        } else {
            confirmMessage = `Remove credential '${cred.label}' for host '${cred.host}'? This action cannot be undone.`;
        }

        try {
            await showConfirm('Remove Credential', confirmMessage);
        } catch {
            // User cancelled — do nothing.
            return;
        }

        deleteBtn.disabled = true;
        deleteBtn.textContent = 'Deleting…';

        try {
            await api.config.credentials.remove(cred.id);
            showToast(`Credential "${cred.label}" deleted.`, 'success');
            onDeleted();
        } catch (err) {
            showToast(err.message || 'Failed to delete credential.', 'error');
            deleteBtn.disabled = false;
            deleteBtn.textContent = 'Delete';
        }
    });

    return tr;
}

// ---------------------------------------------------------------------------
// Credentials table rendering
// ---------------------------------------------------------------------------

/**
 * Render a loading indicator into `tableContainer`.
 *
 * @param {HTMLElement} tableContainer
 */
function showLoading(tableContainer) {
    tableContainer.innerHTML = `
        <div class="loading-indicator" aria-live="polite" aria-label="Loading credentials…">
            <span class="spinner" aria-hidden="true"></span>
            <span>Loading credentials…</span>
        </div>
    `;
}

/**
 * Fetch all credentials and render them into `tableContainer`.
 *
 * @param {HTMLElement} tableContainer
 */
async function renderCredentialsTable(tableContainer) {
    showLoading(tableContainer);

    let credentials;
    try {
        credentials = await api.config.credentials.list();
    } catch (err) {
        clearElement(tableContainer);
        const errorP = document.createElement('p');
        errorP.className = 'error-message';
        errorP.setAttribute('role', 'alert');
        errorP.textContent = `Failed to load credentials: ${err.message || 'Unknown error'}`;
        tableContainer.appendChild(errorP);
        return;
    }

    const credList = Array.isArray(credentials) ? credentials : [];

    if (credList.length === 0) {
        tableContainer.innerHTML = `
            <p class="empty-state">No credentials configured. Use the form below to add one.</p>
        `;
        return;
    }

    const table = document.createElement('table');
    table.className = 'credentials-table';
    table.setAttribute('role', 'table');
    table.setAttribute('aria-label', 'Git credentials');

    table.appendChild(buildTableHead());

    const tbody = document.createElement('tbody');

    for (const cred of credList) {
        tbody.appendChild(buildCredentialRow(cred, () => {
            renderCredentialsTable(tableContainer);
        }));
    }

    table.appendChild(tbody);
    clearElement(tableContainer);
    tableContainer.appendChild(table);
}

// ---------------------------------------------------------------------------
// Add credential form
// ---------------------------------------------------------------------------

/**
 * Build the "Add Credential" section with a toggle button and inline form.
 *
 * @param {HTMLElement} tableContainer - Used to trigger a refresh after a successful save.
 * @returns {HTMLElement} The wrapper element containing the toggle button and form.
 */
function buildAddCredentialForm(tableContainer) {
    const section = document.createElement('div');
    section.className = 'add-credential-section';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn btn-primary';
    toggleBtn.textContent = 'Add / Update Credential';

    const formWrapper = document.createElement('div');
    formWrapper.className = 'form-wrapper';
    formWrapper.hidden = true;

    const form = document.createElement('form');
    form.noValidate = true;

    form.appendChild(createFormField('Label', 'text', 'label', {
        placeholder: 'e.g. My GitHub Token',
        required: true,
    }));

    form.appendChild(createFormField('Host', 'text', 'host', {
        placeholder: 'e.g. github.com',
        required: true,
    }));

    form.appendChild(createFormField('Token', 'password', 'token', {
        placeholder: 'Personal access token',
        required: true,
    }));

    const actions = document.createElement('div');
    actions.className = 'form-actions';

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'btn btn-primary';
    submitBtn.textContent = 'Add Credential';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';

    actions.appendChild(submitBtn);
    actions.appendChild(cancelBtn);
    form.appendChild(actions);
    formWrapper.appendChild(form);

    section.appendChild(toggleBtn);
    section.appendChild(formWrapper);

    // ---- Behaviour ----

    toggleBtn.addEventListener('click', () => {
        formWrapper.hidden = !formWrapper.hidden;
        if (!formWrapper.hidden) {
            const labelInput = form.querySelector('[name="label"]');
            if (labelInput) labelInput.focus();
        }
    });

    cancelBtn.addEventListener('click', () => {
        form.reset();
        formWrapper.hidden = true;
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();

        if (!validateRequired(form, ['label', 'host', 'token'])) return;

        const label = form.querySelector('[name="label"]').value.trim();
        const host  = form.querySelector('[name="host"]').value.trim();
        const token = form.querySelector('[name="token"]').value.trim();

        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving…';

        try {
            await api.config.credentials.add({ label, host, token });
            showToast(`Credential "${label}" added.`, 'success');
            form.reset();
            formWrapper.hidden = true;
            renderCredentialsTable(tableContainer);
        } catch (err) {
            showToast(err.message || 'Failed to add credential.', 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Add Credential';
        }
    });

    return section;
}

// ---------------------------------------------------------------------------
// Credentials section factory
// ---------------------------------------------------------------------------

/**
 * Build the "Git Credentials" settings section.
 *
 * Renders the section heading, description, credentials table (columns:
 * Label, Host, Token, Actions), the "Add / Update Credential" form, and
 * per-row inline edit / delete controls. Kicks off the initial table load.
 *
 * Unlike other `build*Section()` factories, this one does **not** expose a
 * `save()` function. Credentials are saved immediately when the inline form is
 * submitted — they do not participate in the shared "Save Settings" footer
 * button workflow. This is intentional: PATs are sensitive and should be
 * committed on their own, not batched with other settings.
 *
 * Side-effect on mount: `renderCredentialsTable()` is called synchronously
 * inside this factory to initiate the initial async table load. Callers do
 * not need to trigger the first render separately.
 *
 * @returns {{ element: HTMLElement }} The section element, ready to be mounted
 *   in the DOM. **Side-effect:** `renderCredentialsTable()` is called
 *   synchronously as part of this factory to initiate the initial async table
 *   load — callers do not need to trigger the first render separately.
 */
function buildCredentialsSection() {
    const credSection = document.createElement('section');
    credSection.className = 'settings-section';

    const credHeadingRow = document.createElement('div');
    credHeadingRow.className = 'settings-section-heading-row';

    const credHeading = document.createElement('h2');
    credHeading.textContent = 'Git Credentials';
    credHeadingRow.appendChild(credHeading);

    const helpLink = document.createElement('a');
    helpLink.href = '#/docs/git-tokens';
    helpLink.className = 'settings-help-link';
    helpLink.textContent = 'How to set up tokens →';
    helpLink.setAttribute('aria-label', 'How to set up Git tokens — documentation');
    credHeadingRow.appendChild(helpLink);

    credSection.appendChild(credHeadingRow);

    const credDescription = document.createElement('p');
    credDescription.textContent =
        'Manage per-host personal access tokens used for authenticating with private repositories. Tokens are stored masked — only the last 4 characters are visible.';
    credSection.appendChild(credDescription);

    const tableContainer = document.createElement('div');
    tableContainer.className = 'credentials-table-container';
    credSection.appendChild(tableContainer);

    credSection.appendChild(buildAddCredentialForm(tableContainer));

    // Initial data load
    renderCredentialsTable(tableContainer);

    return { element: credSection };
}

// ---------------------------------------------------------------------------
// Repositories Refresh Delay section
// ---------------------------------------------------------------------------

/**
 * Build the "Repositories Refresh Delay" section.
 *
 * Fetches the current server-side `gitPollingIntervalSeconds` value on mount,
 * populates a number input, and exposes a `save()` function for the shared
 * settings footer button.
 *
 * @returns {{ element: HTMLElement, save: () => Promise<boolean> }}
 */
function buildRefreshDelaySection() {
    const section = document.createElement('section');
    section.className = 'settings-section refresh-delay-section';

    const heading = document.createElement('h2');
    heading.textContent = 'Repositories Refresh Delay';
    section.appendChild(heading);

    const description = document.createElement('p');
    description.textContent =
        'How often (in seconds) the server polls remote repositories for new commits. ' +
        'Changes take effect immediately — the current polling cycle is restarted with the new interval. ' +
        'Minimum value is 10 seconds.';
    section.appendChild(description);

    // ---- Input row ----
    const inputRow = document.createElement('div');
    inputRow.className = 'refresh-delay-input-row';

    const label = document.createElement('label');
    label.htmlFor = 'refresh-delay-input';
    label.textContent = 'Interval';
    label.className = 'refresh-delay-label';

    const input = document.createElement('input');
    input.type = 'number';
    input.id = 'refresh-delay-input';
    input.name = 'refreshDelay';
    input.className = 'form-input refresh-delay-input';
    input.min = '10';
    // Maximum matches server-side MAX_POLLING_INTERVAL_SECONDS in src/config/config.constants.ts
    input.max = '86400';
    input.step = '1';
    input.placeholder = '30';
    input.setAttribute('aria-label', 'Polling interval in seconds');

    const unitLabel = document.createElement('span');
    unitLabel.className = 'refresh-delay-unit';
    unitLabel.textContent = 'seconds';

    inputRow.appendChild(label);
    inputRow.appendChild(input);
    inputRow.appendChild(unitLabel);
    section.appendChild(inputRow);

    // ---- Inline error message ----
    const errorMsg = document.createElement('p');
    errorMsg.className = 'error-message';
    errorMsg.setAttribute('role', 'alert');
    errorMsg.hidden = true;
    section.appendChild(errorMsg);

    // ---- Populate current value on mount ----
    (async () => {
        try {
            const cfg = await api.config.polling.get();
            if (cfg && typeof cfg.gitPollingIntervalSeconds === 'number') {
                input.value = String(cfg.gitPollingIntervalSeconds);
            }
        } catch {
            // Non-fatal — leave the placeholder in place.
        }
    })();

    // ---- Save function (called by the shared footer button) ----
    async function save() {
        const raw   = input.value.trim();
        const value = Number(raw);

        if (!raw || !Number.isFinite(value) || !Number.isInteger(value) || value < 10) {
            errorMsg.textContent = 'Please enter a whole number of 10 or more.';
            errorMsg.hidden = false;
            input.focus();
            return false;
        }

        if (value > 86400) {
            errorMsg.textContent = 'Please enter a value of 86400 or less (24 hours maximum).';
            errorMsg.hidden = false;
            input.focus();
            return false;
        }

        errorMsg.hidden = true;

        try {
            await api.config.polling.set(value);
            return true;
        } catch (err) {
            showToast(err.message || 'Failed to save refresh delay.', 'error');
            return false;
        }
    }

    return { element: section, save };
}

// ---------------------------------------------------------------------------
// Webserver URL section
// ---------------------------------------------------------------------------

/**
 * Build the "Webserver URL" section.
 *
 * Fetches the current server-side `webserverUrl` value on mount, populates a
 * text input, and exposes a `save()` function for the shared settings footer
 * button.
 *
 * @returns {{ element: HTMLElement, save: () => Promise<boolean> }}
 */
function buildWebserverUrlSection() {
    const section = document.createElement('section');
    section.className = 'settings-section webserver-url-section';

    const heading = document.createElement('h2');
    heading.textContent = 'Webserver URL';
    section.appendChild(heading);

    const description = document.createElement('p');
    description.textContent =
        'Base URL of the local webserver serving your workspace repositories. ' +
        'When set, a "Browse" button appears in the workspace-detail view for each ' +
        'repository. The URL should point to the root of your projects folder ' +
        '(e.g. http://localhost:8080). Leave empty to hide the Browse button.';
    section.appendChild(description);

    // ---- Input row ----
    const inputRow = document.createElement('div');
    inputRow.className = 'webserver-url-input-row';

    const label = document.createElement('label');
    label.htmlFor = 'webserver-url-input';
    label.textContent = 'URL';
    label.className = 'webserver-url-label';

    const input = document.createElement('input');
    input.type = 'url';
    input.id = 'webserver-url-input';
    input.name = 'webserverUrl';
    input.className = 'form-input webserver-url-input';
    input.placeholder = 'http://localhost:8080';
    input.setAttribute('aria-label', 'Webserver base URL');

    inputRow.appendChild(label);
    inputRow.appendChild(input);
    section.appendChild(inputRow);

    // ---- Inline error message ----
    const errorMsg = document.createElement('p');
    errorMsg.className = 'error-message';
    errorMsg.setAttribute('role', 'alert');
    errorMsg.hidden = true;
    section.appendChild(errorMsg);

    // ---- Populate current value on mount ----
    (async () => {
        try {
            const cfg = await api.config.webserverUrl.get();
            if (cfg && typeof cfg.webserverUrl === 'string') {
                input.value = cfg.webserverUrl;
            }
        } catch {
            // Non-fatal — leave the placeholder in place.
        }
    })();

    // ---- Save function (called by the shared footer button) ----
    async function save() {
        errorMsg.hidden = true;

        try {
            await api.config.webserverUrl.set(input.value.trim());
            return true;
        } catch (err) {
            showToast(err.message || 'Failed to save webserver URL.', 'error');
            return false;
        }
    }

    return { element: section, save };
}

// ---------------------------------------------------------------------------
// Notes Display section
// ---------------------------------------------------------------------------

/**
 * Build the "Notes Display" section.
 *
 * Fetches the current `notesCardHeight` and `notesColumns` values from
 * GET /api/config/notes-display on mount, populates number inputs, and
 * exposes a `save()` function for the shared settings footer button.
 *
 * Card height range : 120–800 px (step 10, default 220).
 * Columns range     : 1–6 (step 1, default 2).
 *
 * @returns {{ element: HTMLElement, save: () => Promise<boolean> }}
 */
function buildNotesDisplaySection() {
    const section = document.createElement('section');
    section.className = 'settings-section notes-display-section';

    const heading = document.createElement('h2');
    heading.textContent = 'Notes Display';
    section.appendChild(heading);

    const description = document.createElement('p');
    description.textContent =
        'Control how notes are presented in the Notes view. ' +
        'Card Height sets the pixel height of each note card; ' +
        'Columns sets how many cards appear side-by-side in the grid.';
    section.appendChild(description);

    // ---- Card Height input row ----
    const cardHeightRow = document.createElement('div');
    cardHeightRow.className = 'notes-display-input-row';

    const cardHeightLabel = document.createElement('label');
    cardHeightLabel.htmlFor = 'notes-card-height-input';
    cardHeightLabel.textContent = 'Card Height';
    cardHeightLabel.className = 'notes-display-label';

    const cardHeightInput = document.createElement('input');
    cardHeightInput.type = 'number';
    cardHeightInput.id = 'notes-card-height-input';
    cardHeightInput.name = 'notesCardHeight';
    cardHeightInput.className = 'form-input notes-display-input';
    cardHeightInput.min = '120';
    cardHeightInput.max = '800';
    cardHeightInput.step = '10';
    cardHeightInput.placeholder = '220';
    cardHeightInput.setAttribute('aria-label', 'Note card height in pixels');

    const cardHeightUnit = document.createElement('span');
    cardHeightUnit.className = 'notes-display-unit';
    cardHeightUnit.textContent = 'px';

    cardHeightRow.appendChild(cardHeightLabel);
    cardHeightRow.appendChild(cardHeightInput);
    cardHeightRow.appendChild(cardHeightUnit);
    section.appendChild(cardHeightRow);

    // ---- Card Height inline error ----
    const cardHeightError = document.createElement('p');
    cardHeightError.className = 'error-message';
    cardHeightError.setAttribute('role', 'alert');
    cardHeightError.hidden = true;
    section.appendChild(cardHeightError);

    // ---- Columns input row ----
    const columnsRow = document.createElement('div');
    columnsRow.className = 'notes-display-input-row';

    const columnsLabel = document.createElement('label');
    columnsLabel.htmlFor = 'notes-columns-input';
    columnsLabel.textContent = 'Columns';
    columnsLabel.className = 'notes-display-label';

    const columnsInput = document.createElement('input');
    columnsInput.type = 'number';
    columnsInput.id = 'notes-columns-input';
    columnsInput.name = 'notesColumns';
    columnsInput.className = 'form-input notes-display-input';
    columnsInput.min = '1';
    columnsInput.max = '6';
    columnsInput.step = '1';
    columnsInput.placeholder = '2';
    columnsInput.setAttribute('aria-label', 'Number of columns in the notes grid');

    columnsRow.appendChild(columnsLabel);
    columnsRow.appendChild(columnsInput);
    section.appendChild(columnsRow);

    // ---- Columns inline error ----
    const columnsError = document.createElement('p');
    columnsError.className = 'error-message';
    columnsError.setAttribute('role', 'alert');
    columnsError.hidden = true;
    section.appendChild(columnsError);

    // ---- Populate current values on mount ----
    (async () => {
        try {
            const cfg = await api.config.notesDisplay.get();
            if (cfg && typeof cfg.notesCardHeight === 'number') {
                cardHeightInput.value = String(cfg.notesCardHeight);
            }
            if (cfg && typeof cfg.notesColumns === 'number') {
                columnsInput.value = String(cfg.notesColumns);
            }
        } catch {
            // Non-fatal — leave the placeholders in place.
        }
    })();

    // ---- Save function (called by the shared footer button) ----
    async function save() {
        let valid = true;

        // Validate card height
        const rawHeight  = cardHeightInput.value.trim();
        const heightVal  = Number(rawHeight);

        if (!rawHeight || !Number.isFinite(heightVal) || !Number.isInteger(heightVal) ||
            heightVal < 120 || heightVal > 800) {
            cardHeightError.textContent = 'Please enter a whole number between 120 and 800.';
            cardHeightError.hidden = false;
            valid = false;
        } else {
            cardHeightError.hidden = true;
        }

        // Validate columns
        const rawColumns = columnsInput.value.trim();
        const columnsVal = Number(rawColumns);

        if (!rawColumns || !Number.isFinite(columnsVal) || !Number.isInteger(columnsVal) ||
            columnsVal < 1 || columnsVal > 6) {
            columnsError.textContent = 'Please enter a whole number between 1 and 6.';
            columnsError.hidden = false;
            valid = false;
        } else {
            columnsError.hidden = true;
        }

        if (!valid) {
            // Focus the first invalid field
            if (!cardHeightError.hidden) {
                cardHeightInput.focus();
            } else {
                columnsInput.focus();
            }
            return false;
        }

        try {
            await api.config.notesDisplay.set({
                notesCardHeight: heightVal,
                notesColumns: columnsVal,
            });
            return true;
        } catch (err) {
            showToast(err.message || 'Failed to save notes display settings.', 'error');
            return false;
        }
    }

    return { element: section, save };
}

// ---------------------------------------------------------------------------
// Tab shell
// ---------------------------------------------------------------------------

/** Settings tabs; `hash` is the deep link each tab owns. */
const SETTINGS_TABS = [
    { id: 'general', label: 'General', hash: '#/settings' },
    { id: 'storage', label: 'Storage', hash: '#/settings/storage' },
];

// ---------------------------------------------------------------------------
// View entry point
// ---------------------------------------------------------------------------

/**
 * Build the General tab content: the four settings sections and the shared
 * Save footer. The DOM is exactly what the view rendered before tabs existed.
 *
 * @param {HTMLElement} panel - The General tab panel to fill.
 */
function buildGeneralPanel(panel) {
    // Credentials section
    const credentials = buildCredentialsSection();
    panel.appendChild(credentials.element);

    // ---- Remaining sections ----
    const refreshDelay = buildRefreshDelaySection();
    panel.appendChild(refreshDelay.element);

    const webserverUrl = buildWebserverUrlSection();
    panel.appendChild(webserverUrl.element);

    const notesDisplay = buildNotesDisplaySection();
    panel.appendChild(notesDisplay.element);

    // ---- Form footer ----
    const footer = document.createElement('footer');
    footer.className = 'settings-footer';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-primary';
    saveBtn.textContent = 'Save Settings';
    footer.appendChild(saveBtn);
    panel.appendChild(footer);

    saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';

        try {
            const results = await Promise.all([
                refreshDelay.save(),
                webserverUrl.save(),
                notesDisplay.save(),
            ]);

            if (results.every(Boolean)) {
                showToast('Settings saved.', 'success');
            }
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save Settings';
        }
    });
}

/**
 * Render the Settings view into `container`.
 *
 * @param {HTMLElement} container - The `#app` root element supplied by the router.
 * @param {{ tab?: string }} [params] - Route params; `tab` selects the initial tab
 *   (`general` or `storage`, anything else falls back to `general`).
 * @returns {function(): void} Cleanup function for the Storage tab.
 */
export function renderSettings(container, params) {
    document.title = 'Settings - ' + APP_NAME_SHORT;
    clearElement(container);

    // Page heading
    const heading = document.createElement('h1');
    heading.textContent = 'Settings';
    container.appendChild(heading);

    const requestedTab = params && typeof params.tab === 'string' ? params.tab : 'general';
    const initialTab = SETTINGS_TABS.some((t) => t.id === requestedTab) ? requestedTab : 'general';

    // ---- Tab navigation ----
    const tabNav = document.createElement('nav');
    tabNav.className = 'tab-nav';
    tabNav.setAttribute('role', 'tablist');

    const panels = {};
    SETTINGS_TABS.forEach((tab) => {
        const isActive = tab.id === initialTab;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tab-btn' + (isActive ? ' active' : '');
        btn.textContent = tab.label;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        btn.setAttribute('aria-controls', `settings-tab-panel-${tab.id}`);
        btn.dataset.tab = tab.id;
        tabNav.appendChild(btn);

        const panel = document.createElement('div');
        panel.id = `settings-tab-panel-${tab.id}`;
        panel.className = 'tab-panel' + (isActive ? ' active' : '');
        panel.setAttribute('role', 'tabpanel');
        panels[tab.id] = panel;
    });
    container.appendChild(tabNav);

    // ---- General panel (always built) ----
    buildGeneralPanel(panels.general);
    container.appendChild(panels.general);

    // ---- Storage panel (built on first activation) ----
    container.appendChild(panels.storage);
    let storageTab = null;

    function ensureStorageTab() {
        if (storageTab) return;
        storageTab = buildStorageTab();
        panels.storage.appendChild(storageTab.element);
    }

    function activate(tabId) {
        tabNav.querySelectorAll('.tab-btn').forEach((b) => {
            const active = b.dataset.tab === tabId;
            b.classList.toggle('active', active);
            b.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        Object.entries(panels).forEach(([id, p]) => p.classList.toggle('active', id === tabId));
        if (tabId === 'storage') ensureStorageTab();
    }

    tabNav.addEventListener('click', (e) => {
        const btn = e.target.closest('.tab-btn');
        if (!btn) return;
        const tab = SETTINGS_TABS.find((t) => t.id === btn.dataset.tab);
        if (!tab) return;
        activate(tab.id);
        // replaceState neither fires hashchange nor re-renders the view.
        history.replaceState(null, '', tab.hash);
    });

    if (initialTab === 'storage') ensureStorageTab();

    return () => {
        if (storageTab) storageTab.cleanup();
    };
}

```
###  Path: `/gui/public/js/views/workspace-detail.js`

```js
/**
 * Workspace Detail View — Repo Parallelizer GUI.
 *
 * Renders the full detail page for a single workspace inside a project:
 *   - Workspace header: ID, description, breadcrumb link back to the project.
 *   - Repository status table: one row per repository, showing current branch,
 *     a color-coded Git status badge, an error/loading indicator for repos
 *     with no status data yet, and an Actions column containing an "Open"
 *     button that opens the repository in GitHub Desktop via
 *     `api.workspaces.launch.githubDesktop(projectId, wid, repoId)`.
 *   - Live polling: status badges refresh in-place via a 1-second countdown
 *     interval that triggers a poll every 10 seconds. A visible countdown
 *     label and a "Refresh Now" button provide user control. The interval
 *     is cleared via the cleanup function returned from
 *     `renderWorkspaceDetail`, which the router calls before navigating
 *     away.
 *   - Actions: "Open in VS Code" button (shown only when workspace is
 *     initialised, dynamically added after a successful Setup — calls
 *     `api.workspaces.launch.vscode`), "Switch Branches" navigation button,
 *     "Rename Workspace" (disabled for STABLE), "Delete Workspace" (disabled
 *     for STABLE).
 *
 * ## Credential-error display
 *
 * When a repository's clone fails because no credential is configured for its
 * host, the setup orchestrators emit an error message containing the sentinel
 * text defined by `CREDENTIAL_MISSING_SENTINEL` ("requires a credential for
 * host"). The view detects this via `applySetupResultCredentialErrors()` and
 * replaces the generic "No data" badge in the status table with an amber
 * "Missing Credential" badge (`.status-badge-credential`) that links directly
 * to `#/repositories/:id` so the user can assign a credential without leaving
 * the workflow.
 *
 * Key helpers in this subsystem:
 *   - `CREDENTIAL_MISSING_SENTINEL` — the exact string matched against error
 *     messages. Defined in `gui/public/js/utils/constants.js`; imported here.
 *     Must stay in sync with the orchestrator error templates.
 *   - `buildMissingCredentialBadge(repoId)` — renders the amber `<a>` badge
 *     (`.status-badge-credential`) and wires SPA navigation via `_router`
 *     (with `href` as a fallback). **Distinct from `buildCredentialBadge()`
 *     in `utils/dom.js`:** this badge is an `<a>` element that signals a
 *     *clone failure* in the workspace status table and links to the
 *     repository settings page; `buildCredentialBadge()` is a `<span>` that
 *     shows the *assignment status* of a credential in the repository list
 *     (`.credential-badge--set` / `.credential-badge--none`). The two badges
 *     serve different views and must not be conflated.
 *   - `applySetupResultCredentialErrors(setupResult)` — called after every
 *     setup invocation (Setup button, Retry Setup, health alert) to add or
 *     remove repos from the in-memory `credentialErrorRepoIds` Set and update
 *     their badge cell in the DOM immediately.
 *   - `applyStatusMapUpdate()` — clears the credential-error flag when a repo
 *     transitions from no-data to having live status data (i.e. after a
 *     successful re-clone following credential assignment).
 *
 * **Known limitation:** `credentialErrorRepoIds` is an in-memory Set populated
 * only by explicit `setup()` calls during the current page session. If the page
 * is reloaded after a prior credential-missing failure, the badge will not
 * appear until the next Setup run because the error state is not persisted in
 * the workspace health report or the status map. Surfacing this on page load
 * would require a new API endpoint or server-side persistence — out of scope
 * for the current implementation.
 *
 * ## Router integration
 *
 * The view uses the same router-injection pattern as `project-detail.js`:
 * `app.js` calls `setRouter(router)` before `router.start()`. The `_router`
 * variable is null-guarded at every navigation site so the view remains
 * functional in test contexts.
 *
 * ## Cleanup contract
 *
 * `renderWorkspaceDetail` returns a cleanup function. The router's `_render`
 * method already stores and calls any function returned by a view. No changes
 * to `router.js` are needed.
 *
 * @module workspace-detail
 */

import { api }               from '../api.js';
import { showToast }         from '../components/toast.js';
import { showConfirm }       from '../components/confirm-dialog.js';
import { buildRepoStatusCells, makeBranchTrigger, updateRepoStatusCells } from '../components/repo-status-cells.js';
import { buildHealthAlert } from '../components/health-alert.js';
import { createFormField, validateRequired, WORKSPACE_ID_PATTERN } from '../components/form-helpers.js';
import { normaliseProject, normaliseWorkspace } from '../utils/normalise.js';
import { STABLE_WS_ID, APP_NAME_SHORT, CREDENTIAL_MISSING_SENTINEL } from '../utils/constants.js';
import { clearElement } from '../utils/dom.js';
import { buildWorkspaceDirectivesSection } from './workspace-directives.js';

// ---------------------------------------------------------------------------
// Router reference — injected from app.js via setRouter()
// ---------------------------------------------------------------------------

/** @type {import('../router.js').Router|null} */
let _router = null;

/**
 * Inject the router instance so workspace-detail can navigate on rename/delete.
 * Called from app.js before the router starts.
 *
 * @param {import('../router.js').Router} router
 */
export function setRouter(router) {
    _router = router;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default polling interval in milliseconds (fallback when config fetch fails). */
const DEFAULT_POLL_INTERVAL_MS = 10_000;

// ---------------------------------------------------------------------------
// Normalisation helpers — imported from utils/normalise.js
// extractRepoId and extractRepoName remain local (workspace-detail only).
// ---------------------------------------------------------------------------

/**
 * Extract a repository's ID from either a plain string or an object.
 * The backend may return Repositories as an array of strings, an array of
 * objects with `Id`/`id`, or an array of objects with `repositoryId`.
 *
 * @param {string|Object} repo
 * @returns {string}
 */
function extractRepoId(repo) {
    if (typeof repo === 'string') return repo;
    return repo.Id || repo.id || repo.RepositoryId || repo.repositoryId || '';
}

/**
 * Extract a human-readable repository name from a repository entry.
 * Falls back to the ID when no name is available.
 *
 * @param {string|Object} repo
 * @returns {string}
 */
function extractRepoName(repo) {
    if (typeof repo === 'string') return repo;
    return repo.Name || repo.name || extractRepoId(repo);
}

// ---------------------------------------------------------------------------
// Loading helper
// ---------------------------------------------------------------------------

/**
 * Render a loading spinner into `el`.
 *
 * @param {HTMLElement} el
 * @param {string} [label]
 */
function showLoading(el, label = 'Loading…') {
    clearElement(el);
    const wrapper = document.createElement('div');
    wrapper.className = 'loading-indicator';
    wrapper.setAttribute('aria-live', 'polite');

    const spinner = document.createElement('span');
    spinner.className = 'spinner';
    spinner.setAttribute('aria-hidden', 'true');
    wrapper.appendChild(spinner);

    const labelEl = document.createElement('span');
    labelEl.textContent = label;
    wrapper.appendChild(labelEl);

    el.appendChild(wrapper);
}

// ---------------------------------------------------------------------------
// Credential-missing badge helper
// ---------------------------------------------------------------------------

/**
 * Build a "Missing Credential" badge element for a repository row.
 *
 * Rendered in the Status (badge) cell when a clone failed because no credential
 * was associated with the repository.  The badge links to the repository detail
 * view (`#/repositories/:id`) where the user can assign a credential.
 *
 * @param {string} repoId - Repository ID used to build the link target.
 * @returns {HTMLElement} A wrapper `<div>` containing the badge `<a>` element.
 */
function buildMissingCredentialBadge(repoId) {
    const wrapper = document.createElement('div');
    wrapper.className = 'status-badge-wrapper';

    const badge = document.createElement('a');
    badge.className = 'status-badge status-badge-credential';
    badge.href      = `#/repositories/${encodeURIComponent(repoId)}`;
    badge.title     = 'This repository has no credential assigned. Click to open repository settings.';
    badge.setAttribute('aria-label', `Missing credential for ${repoId} — click to configure`);

    // Wire SPA navigation when a router is available so the hash-change is
    // handled by the router rather than a full page reload.
    if (_router) {
        badge.addEventListener('click', (e) => {
            e.preventDefault();
            _router.navigate(`#/repositories/${encodeURIComponent(repoId)}`);
        });
    }

    const dot = document.createElement('span');
    dot.className = 'status-badge-dot';
    dot.setAttribute('aria-hidden', 'true');

    badge.appendChild(dot);
    badge.appendChild(document.createTextNode('Missing Credential'));

    wrapper.appendChild(badge);
    return wrapper;
}

// ---------------------------------------------------------------------------
// Setup helper
// ---------------------------------------------------------------------------

/**
 * Run workspace setup and show appropriate toast notification.
 *
 * When one or more clone failures are caused by missing credentials (detected
 * via {@link CREDENTIAL_MISSING_SENTINEL}), the toast message specifically
 * mentions the credential issue so the user knows where to go to fix it.
 * Non-credential failures continue to show the generic "Failed to clone" message.
 *
 * @param {string} projectId
 * @param {string} workspaceId
 * @param {string} successMessage - Toast message shown when all repos succeed.
 * @returns {Promise<Object>} The setup result from the API.
 * @throws {Error} Re-throws API errors for the caller to handle.
 */
async function runSetup(projectId, workspaceId, successMessage) {
    const result = await api.workspaces.setup(projectId, workspaceId);
    const failures = (result && result.results || []).filter((r) => !r.success);
    if (failures.length > 0) {
        const credentialFailures = failures.filter(
            (f) => typeof f.error === 'string' && f.error.includes(CREDENTIAL_MISSING_SENTINEL),
        );
        const otherFailures = failures.filter(
            (f) => !(typeof f.error === 'string' && f.error.includes(CREDENTIAL_MISSING_SENTINEL)),
        );

        if (credentialFailures.length > 0 && otherFailures.length === 0) {
            // All failures are credential-related.
            const names = credentialFailures.map((f) => f.repositoryId).join(', ');
            showToast(
                `Setup complete with credential errors. Missing credentials for: ${names}. ` +
                'Select a credential in each repository\'s settings.',
                'warning',
                10000,
            );
        } else if (credentialFailures.length > 0) {
            // Mixed: some credential failures, some generic failures.
            const credNames  = credentialFailures.map((f) => f.repositoryId).join(', ');
            const otherNames = otherFailures.map((f) => f.repositoryId).join(', ');
            showToast(
                `Setup complete with errors. Missing credentials for: ${credNames}. ` +
                `Failed to clone: ${otherNames}.`,
                'warning',
                10000,
            );
        } else {
            // No credential failures — generic message.
            const names = otherFailures.map((f) => f.repositoryId).join(', ');
            showToast(`Setup complete with errors. Failed to clone: ${names}`, 'warning', 8000);
        }
    } else {
        showToast(successMessage, 'success');
    }
    return result;
}

// ---------------------------------------------------------------------------
// Status table helpers
// ---------------------------------------------------------------------------

/**
 * Build the status `<tbody>` row for a single repository.
 *
 * Constructs only the name `<td>` locally; delegates the branch, badge, and
 * actions cells to {@link buildRepoStatusCells} in `repo-status-cells.js`.
 * That shared component sets `data-repo-id` on the badge wrapper so that
 * {@link updateRepoStatusCells} can locate and replace badge contents in-place
 * without touching the rest of the row.
 *
 * When `statusInfo` is `null` and `credentialErrorRepoIds` contains `repoId`,
 * the generic "No data" badge is replaced with a "Missing Credential" badge
 * that links to the repository detail view.
 *
 * @param {Object} opts
 * @param {string} opts.repoId      - Unique repository identifier (e.g. `"my-repo"`).
 * @param {string} opts.repoName    - Human-readable display name; falls back to
 *                                    `repoId` when no name is available.
 * @param {Object|null} opts.statusInfo - GitStatusInfo object from the API, or
 *                                    `null` when status data is not yet available.
 * @param {string} opts.projectId   - ID of the parent project.
 * @param {string} opts.wid         - ID of the parent workspace.
 * @param {boolean} [opts.isStable] - When `true`, the branch cell is rendered as
 *                                    plain text (no clickable trigger).
 * @param {function(HTMLElement, string, string): void} [opts.onBranchCellClick]
 *                                  - Callback invoked with `(anchorEl, repoId,
 *                                    currentBranch)` when the branch cell trigger is
 *                                    clicked. Only wired when `!isStable`.
 * @param {string|null} [opts.webserverUrl] - Base URL of the local webserver. When
 *                                    truthy, a "Browse" button is prepended before
 *                                    the "Git GUI" button.
 * @param {Set<string>} [opts.credentialErrorRepoIds] - Set of repository IDs whose
 *                                    last clone attempt failed due to a missing
 *                                    credential.  When `statusInfo` is `null` and the
 *                                    repo is in this set, a "Missing Credential" badge
 *                                    with a link to the repository detail view is
 *                                    shown instead of the generic "No data" badge.
 * @returns {HTMLTableRowElement}
 */
function buildRepoStatusRow({ repoId, repoName, statusInfo, projectId, wid, isStable, onBranchCellClick, webserverUrl, credentialErrorRepoIds }) {
    const tr = document.createElement('tr');
    tr.dataset.repoId   = repoId;
    tr.dataset.repoName = repoName;

    // Repository name / ID
    const nameCell = document.createElement('td');
    nameCell.className = 'repo-name-cell';
    const nameEl = document.createElement('span');
    nameEl.className = 'repo-name';
    nameEl.textContent = repoName;
    if (repoName !== repoId) {
        const idHint = document.createElement('span');
        idHint.className = 'text-muted repo-id-hint';
        idHint.textContent = ` (${repoId})`;
        nameEl.appendChild(idHint);
    }
    nameCell.appendChild(nameEl);
    tr.appendChild(nameCell);

    // Branch, badge, and actions cells — delegated to shared component.
    const { branchCell, badgeCell, actionsCell } = buildRepoStatusCells({
        repoId,
        repoName,
        statusInfo,
        projectId,
        wid,
        isStable,
        onBranchCellClick,
        webserverUrl,
        onError: (msg) => showToast(msg, 'error'),
    });
    tr.appendChild(branchCell);

    // Replace the generic "No data" badge with a "Missing Credential" badge
    // when the repo has no status data because its clone failed due to a
    // missing credential.
    if (!statusInfo && credentialErrorRepoIds && credentialErrorRepoIds.has(repoId)) {
        const badgeWrapper = badgeCell.querySelector(`div[data-repo-id]`);
        if (badgeWrapper) {
            clearElement(badgeWrapper);
            badgeWrapper.appendChild(buildMissingCredentialBadge(repoId));
        }
    }

    tr.appendChild(badgeCell);
    tr.appendChild(actionsCell);

    return tr;
}

// ---------------------------------------------------------------------------
// Section builders
// ---------------------------------------------------------------------------

/**
 * Build the rename workspace inline form and wire up its event handlers.
 *
 * @param {string} projectId
 * @param {{ id: string }} workspace
 * @param {HTMLButtonElement} renameBtn - The "Rename" button that toggles form visibility.
 * @returns {HTMLElement}
 */
function buildRenameForm(projectId, workspace, renameBtn) {
    const wrapper = document.createElement('div');
    wrapper.className = 'rename-workspace-form-wrapper card';
    wrapper.hidden = true;

    const formTitle = document.createElement('h4');
    formTitle.className   = 'form-section-title';
    formTitle.textContent = 'Rename Workspace';
    wrapper.appendChild(formTitle);

    const newIdField = createFormField('New Workspace ID', 'text', 'newWorkspaceId', {
        required:    true,
        placeholder: 'e.g. DEV or FEATURE',
        hint:        'Must be 2–10 uppercase letters (A-Z only).',
    });
    wrapper.appendChild(newIdField);

    const newIdInput   = newIdField.querySelector('[name="newWorkspaceId"]');
    const newIdErrorEl = newIdField.querySelector('.field-error');

    const formActions = document.createElement('div');
    formActions.className = 'form-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type      = 'button';
    saveBtn.className = 'btn btn-primary btn-sm';
    saveBtn.textContent = 'Save';

    const cancelFormBtn = document.createElement('button');
    cancelFormBtn.type      = 'button';
    cancelFormBtn.className = 'btn btn-secondary btn-sm';
    cancelFormBtn.textContent = 'Cancel';

    formActions.appendChild(saveBtn);
    formActions.appendChild(cancelFormBtn);
    wrapper.appendChild(formActions);

    // Behaviour
    renameBtn.addEventListener('click', () => {
        wrapper.hidden = false;
        if (newIdInput) newIdInput.focus();
    });

    cancelFormBtn.addEventListener('click', () => {
        wrapper.hidden = true;
        if (newIdInput) newIdInput.value = '';
        if (newIdErrorEl) newIdErrorEl.hidden = true;
    });

    saveBtn.addEventListener('click', async () => {
        if (newIdErrorEl) newIdErrorEl.hidden = true;
        if (newIdInput) {
            newIdInput.classList.remove('error');
            newIdInput.removeAttribute('aria-invalid');
        }

        if (!validateRequired(wrapper, ['newWorkspaceId'])) return;

        const newId = newIdInput ? newIdInput.value.trim() : '';

        if (!WORKSPACE_ID_PATTERN.test(newId)) {
            if (newIdErrorEl) {
                newIdErrorEl.textContent = 'Must be 2–10 uppercase letters (A-Z only).';
                newIdErrorEl.hidden      = false;
            }
            if (newIdInput) {
                newIdInput.classList.add('error');
                newIdInput.setAttribute('aria-invalid', 'true');
                newIdInput.focus();
            }
            return;
        }

        try {
            await showConfirm(
                'Rename Workspace',
                `Rename workspace "${workspace.id}" to "${newId}"? The page will navigate to the new workspace URL.`,
            );
        } catch {
            return;
        }

        saveBtn.disabled    = true;
        saveBtn.textContent = 'Saving…';

        try {
            await api.workspaces.rename(projectId, workspace.id, newId);
            showToast(`Workspace renamed to "${newId}".`, 'success');
            const target = `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(newId)}`;
            if (_router) {
                _router.navigate(target);
            } else {
                location.hash = target;
            }
        } catch (err) {
            showToast(err.message || 'Failed to rename workspace.', 'error');
            saveBtn.disabled    = false;
            saveBtn.textContent = 'Save';
        }
    });

    return wrapper;
}

/**
 * Build the "Open in VS Code" button and wire its click handler.
 *
 * The button calls `api.workspaces.launch.vscode` and shows a success or error
 * toast based on the API response. It is only rendered when the workspace is
 * initialised (`workspace.initialized === true`).
 *
 * @param {string} projectId
 * @param {string} workspaceId
 * @returns {HTMLButtonElement}
 */
function buildOpenVscodeButton(projectId, workspaceId) {
    const btn = document.createElement('button');
    btn.type      = 'button';
    btn.className = 'btn btn-secondary btn-sm';
    btn.textContent = 'Open in VS Code';
    btn.title = 'Open this workspace folder in Visual Studio Code.';

    btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Opening…';

        try {
            await api.workspaces.launch.vscode(projectId, workspaceId);
            showToast('VS Code launched for this workspace.', 'success');
        } catch (err) {
            showToast(err.message || 'Failed to open VS Code.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Open in VS Code';
        }
    });

    return btn;
}

/**
 * Build the "Open in Terminal" button and wire its click handler.
 *
 * The button calls `api.workspaces.launch.terminal` and shows a success or
 * error toast based on the API response. It is only rendered when the
 * workspace is initialised (`workspace.initialized === true`).
 *
 * @param {string} projectId
 * @param {string} workspaceId
 * @returns {HTMLButtonElement}
 */
function buildOpenTerminalButton(projectId, workspaceId) {
    const btn = document.createElement('button');
    btn.type      = 'button';
    btn.className = 'btn btn-secondary btn-sm';
    btn.textContent = 'Open in Terminal';
    btn.title = 'Open this workspace folder in a terminal window.';

    btn.addEventListener('click', async () => {
        btn.disabled = true;
        btn.textContent = 'Opening…';

        try {
            await api.workspaces.launch.terminal(projectId, workspaceId);
            showToast('Terminal launched for this workspace.', 'success');
        } catch (err) {
            showToast(err.message || 'Failed to open terminal.', 'error');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Open in Terminal';
        }
    });

    return btn;
}

/**
 * Build the workspace header section — compact layout with breadcrumb,
 * workspace name, and a meta card for description + management actions.
 *
 * @param {string} projectId
 * @param {{ id: string, description: string, initialized: boolean, folderPath: string }} workspace
 * @param {boolean} isStable
 * @param {function(Object): void} [onSetupSuccess] - Called after a successful workspace setup, *after*
 *   the DOM mutation is complete (setupBtn removed from mgmtRow, vscodeBtn and terminalBtn inserted
 *   before renameBtn, and `workspace.initialized` set to `true`). Receives the raw setup result from the API.
 *   Intended to trigger a status refresh and apply credential error tracking in the caller.
 * @returns {HTMLElement}
 */
function buildHeaderSection(projectId, workspace, isStable, onSetupSuccess) {
    const wrapper = document.createElement('div');
    wrapper.className = 'workspace-detail-header';

    // Breadcrumb
    const breadcrumb = document.createElement('nav');
    breadcrumb.className = 'breadcrumb back-link text-muted';
    breadcrumb.setAttribute('aria-label', 'Breadcrumb');

    const projectLink = document.createElement('a');
    projectLink.href      = `#/projects/${encodeURIComponent(projectId)}`;
    projectLink.textContent = `← ${projectId}`;
    projectLink.className = 'breadcrumb-link';
    if (_router) {
        projectLink.addEventListener('click', (e) => {
            e.preventDefault();
            _router.navigate(`#/projects/${encodeURIComponent(projectId)}`);
        });
    }
    breadcrumb.appendChild(projectLink);
    wrapper.appendChild(breadcrumb);

    // Title row: workspace ID
    const titleRow = document.createElement('div');
    titleRow.className = 'workspace-meta-top-row';

    const titleEl = document.createElement('h1');
    titleEl.className   = 'project-meta-name';
    titleEl.textContent = workspace.id;
    titleRow.appendChild(titleEl);

    // Description (inline, muted)
    if (workspace.description) {
        const descEl = document.createElement('span');
        descEl.className   = 'project-meta-id text-muted';
        descEl.textContent = workspace.description;
        titleRow.appendChild(descEl);
    }

    wrapper.appendChild(titleRow);

    // Folder path row (shown when path is available)
    if (workspace.folderPath) {
        const pathRow = document.createElement('div');
        pathRow.className = 'workspace-folder-path-row';

        const pathLabel = document.createElement('span');
        pathLabel.className = 'text-muted';
        pathLabel.textContent = 'Path: ';

        const pathValue = document.createElement('code');
        pathValue.className = 'workspace-folder-path font-mono';
        pathValue.textContent = workspace.folderPath;

        pathRow.appendChild(pathLabel);
        pathRow.appendChild(pathValue);
        wrapper.appendChild(pathRow);
    }

    // Management row: rename, delete, setup
    const mgmtRow = document.createElement('div');
    mgmtRow.className = 'workspace-mgmt-row';

    // Rename button — declared early so the setupBtn click handler can reference
    // it without a forward reference. Appended to mgmtRow after conditional buttons
    // (Setup / VS Code / Terminal) so the visual order is:
    // [Setup | VS Code | Terminal] → Rename → Delete.
    const renameBtn = document.createElement('button');
    renameBtn.type      = 'button';
    renameBtn.className = 'btn btn-secondary btn-sm';
    renameBtn.textContent = 'Rename';

    if (isStable) {
        renameBtn.disabled = true;
        renameBtn.title    = 'The STABLE workspace cannot be renamed.';
    }

    // Setup button (if not initialized)
    if (!workspace.initialized) {
        const setupBtn = document.createElement('button');
        setupBtn.type      = 'button';
        setupBtn.className = 'btn btn-primary btn-sm';
        setupBtn.textContent = 'Setup Workspace';
        setupBtn.title = 'Initialize workspace on disk (create folder, clone repos).';

        setupBtn.addEventListener('click', async () => {
            setupBtn.disabled = true;
            setupBtn.textContent = 'Setting up…';

            try {
                const result = await runSetup(projectId, workspace.id,
                    `Workspace "${workspace.id}" set up successfully.`);

                // Update DOM in-place — remove setup button, insert "Open in VS Code",
                // update state flag, and notify caller.
                setupBtn.remove();
                workspace.initialized = true;
                const vscodeBtn = buildOpenVscodeButton(projectId, workspace.id);
                mgmtRow.insertBefore(vscodeBtn, renameBtn);
                const terminalBtn = buildOpenTerminalButton(projectId, workspace.id);
                mgmtRow.insertBefore(terminalBtn, renameBtn);
                if (onSetupSuccess) onSetupSuccess(result);
            } catch (err) {
                showToast(err.message || 'Failed to set up workspace.', 'error');
                setupBtn.disabled = false;
                setupBtn.textContent = 'Setup Workspace';
            }
        });
        mgmtRow.appendChild(setupBtn);
    }

    // "Open in VS Code" / "Open in Terminal" buttons — shown only when the workspace is initialized
    if (workspace.initialized) {
        mgmtRow.appendChild(buildOpenVscodeButton(projectId, workspace.id));
        mgmtRow.appendChild(buildOpenTerminalButton(projectId, workspace.id));
    }

    mgmtRow.appendChild(renameBtn);

    // Delete button (disabled for STABLE)
    const deleteBtn = document.createElement('button');
    deleteBtn.type      = 'button';
    deleteBtn.className = 'btn btn-danger btn-sm';
    deleteBtn.textContent = 'Delete';

    if (isStable) {
        deleteBtn.disabled = true;
        deleteBtn.title    = 'The STABLE workspace cannot be deleted.';
    }
    mgmtRow.appendChild(deleteBtn);

    wrapper.appendChild(mgmtRow);

    // Rename inline form + delete handler (non-STABLE only)
    if (!isStable) {
        wrapper.appendChild(buildRenameForm(projectId, workspace, renameBtn));

        deleteBtn.addEventListener('click', async () => {
            try {
                await showConfirm(
                    'Delete Workspace',
                    `Delete workspace "${workspace.id}"? All cloned repositories in this workspace will be permanently removed. This action cannot be undone.`,
                );
            } catch {
                return;
            }

            deleteBtn.disabled    = true;
            deleteBtn.textContent = 'Deleting…';

            try {
                await api.workspaces.delete(projectId, workspace.id);
                showToast(`Workspace "${workspace.id}" deleted.`, 'success');
                if (_router) {
                    _router.navigate(`#/projects/${encodeURIComponent(projectId)}`);
                } else {
                    location.hash = `#/projects/${encodeURIComponent(projectId)}`;
                }
            } catch (err) {
                showToast(err.message || 'Failed to delete workspace.', 'error');
                deleteBtn.disabled    = false;
                deleteBtn.textContent = 'Delete';
            }
        });
    }

    return wrapper;
}

/**
 * Build the repository status table section.
 *
 * @param {Array<{ repoId: string, repoName: string }>} repos
 * @param {Record<string, Object|null>} statusMap
 * @param {string} projectId - Project ID, threaded to each row's "Open" button.
 * @param {string} wid - Workspace ID, threaded to each row's "Open" button.
 * @param {boolean} [isStable] - When `true`, branch cells render as plain text.
 * @param {function(HTMLElement, string, string): void} [onBranchCellClick]
 *   Callback forwarded to each `buildRepoStatusRow()` call.
 * @param {string|null} [webserverUrl] - Base URL for the Browse button. When
 *   truthy, each row gains a "Browse" button before the "Git GUI" button.
 * @param {Set<string>} [credentialErrorRepoIds] - Set of repository IDs whose
 *   clone failed due to a missing credential. Forwarded to each row builder.
 * @returns {{ section: HTMLElement, tbody: HTMLTableSectionElement }}
 */
function buildStatusTableSection(repos, statusMap, projectId, wid, isStable, onBranchCellClick, webserverUrl, credentialErrorRepoIds) {
    const section = document.createElement('section');
    section.className = 'workspace-status-section';

    if (repos.length === 0) {
        const empty = document.createElement('p');
        empty.className   = 'empty-state-inline text-secondary';
        empty.textContent = 'No repositories in this project.';
        section.appendChild(empty);
        return { section, tbody: null };
    }

    const table = document.createElement('table');
    table.className = 'data-table workspace-status-table';

    const thead = document.createElement('thead');
    const htr   = document.createElement('tr');
    ['Repository', 'Branch', 'Status', 'Actions'].forEach((label) => {
        const th = document.createElement('th');
        th.textContent = label;
        htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');

    repos.forEach(({ repoId, repoName }) => {
        const statusInfo = statusMap[repoId] ?? null;
        tbody.appendChild(buildRepoStatusRow({ repoId, repoName, statusInfo, projectId, wid, isStable, onBranchCellClick, webserverUrl, credentialErrorRepoIds }));
    });

    table.appendChild(tbody);
    section.appendChild(table);

    return { section, tbody };
}

/**
 * Build the Switch Branches button.
 *
 * @param {string} projectId
 * @param {string} wid        - Workspace ID.
 * @returns {HTMLElement}
 */
function buildSwitchBranchesButton(projectId, wid) {
    const switchBtn = document.createElement('button');
    switchBtn.type      = 'button';
    switchBtn.className = 'btn btn-primary';
    switchBtn.textContent = 'Switch Branches';
    switchBtn.addEventListener('click', () => {
        const target = `#/projects/${encodeURIComponent(projectId)}/workspaces/${encodeURIComponent(wid)}/branch-switch`;
        if (_router) {
            _router.navigate(target);
        } else {
            location.hash = target;
        }
    });
    return switchBtn;
}

/**
 * Build the refresh toolbar row with progress bar and "Refresh Now" button.
 *
 * @returns {HTMLElement}
 */
function buildRefreshToolbar() {
    const toolbar = document.createElement('div');
    toolbar.className = 'workspace-refresh-toolbar';

    const btn = document.createElement('button');
    btn.type      = 'button';
    btn.className = 'btn btn-secondary btn-sm refresh-now-btn';
    btn.textContent = 'Refresh Now';
    toolbar.appendChild(btn);

    const track = document.createElement('div');
    track.className = 'refresh-progress-track';
    const bar = document.createElement('div');
    bar.className = 'refresh-progress-bar';
    track.appendChild(bar);
    toolbar.appendChild(track);

    return toolbar;
}

// ---------------------------------------------------------------------------
// Health alert section
// ---------------------------------------------------------------------------

/**
 * Build a health alert section element from a workspace health report.
 * Returns `null` when the workspace is healthy (no issues to display).
 *
 * Thin wrapper around the shared {@link buildHealthAlert} component: maps
 * this view's three known fix actions onto the component's action registry.
 * Fix-action buttons are wired via the `callbacks` argument so the
 * caller can inject async handlers that match the surrounding view's
 * closure state (project/workspace IDs, toast helper, etc.).
 *
 * **When to use a callback vs. direct navigation:**
 * Use a callback (i.e., add a property to `callbacks`) when the fix action
 * must coordinate with the parent view's async state — for example, it needs
 * access to IDs held in the view's closure, triggers a loading indicator, or
 * awaits a network request. Use direct navigation (e.g., `window.location.hash`)
 * when the action is self-contained and requires no view-level coordination.
 * The `configure-credential` entry is an example of the latter: it navigates
 * directly to `#/repositories` without involving `callbacks` at all.
 *
 * @param {{ healthy: boolean, issues: Array<{ type: string, severity: string, message: string, fixAction: string, repositoryId?: string }> }|null} healthReport
 * @param {{ onRegenerate: function(): Promise<void>, onSetup: function(): Promise<void> }} callbacks
 *   Async handlers for fix actions that require parent-view coordination.
 *   Self-contained fix actions (e.g. `configure-credential`) bypass this
 *   object and handle navigation directly.
 * @returns {HTMLElement|null}
 */
function buildHealthAlertSection(healthReport, callbacks) {
    return buildHealthAlert(healthReport, {
        actions: {
            'regenerate-workspace-file': {
                label: 'Regenerate Files',
                loadingLabel: 'Regenerating\u2026',
                onClick: () => callbacks.onRegenerate(),
            },
            'setup-workspace': {
                label: 'Fix Setup',
                loadingLabel: 'Setting up\u2026',
                onClick: () => callbacks.onSetup(),
            },
            'configure-credential': {
                label: 'Configure',
                onClick: () => { window.location.hash = '#/repositories'; },
            },
        },
    });
}

// ---------------------------------------------------------------------------
// Debounced text-field section builder
// ---------------------------------------------------------------------------

/**
 * Build a debounced-textarea field section with auto-save and a status
 * indicator. Shared by the Notes and Description sections \u2014 both are plain
 * string fields on the same workspace resource, saved through the same
 * `api.workspaces.update()` call.
 *
 * DOM structure and class names are generated from `idSuffix` as
 * `workspace-{idSuffix}-section` / `-label` / `-textarea` / `-status`, and
 * the textarea's `id` is `workspace-{idSuffix}-textarea`. Passing `'notes'`
 * reproduces the original `buildNotesSection()` output byte-for-byte.
 *
 * @param {string} label - Visible label text for the field (e.g. `'Notes'`).
 * @param {string} idSuffix - Kebab-case suffix used to derive element IDs and
 *   class names (e.g. `'notes'`, `'description'`).
 * @param {string} initialValue - Pre-populated value from the workspace.
 * @param {function(string): Promise<void>} onSave - Called with the current
 *   textarea value after the 1000 ms debounce; should persist the field.
 * @returns {HTMLElement}
 */
function buildTextFieldSection(label, idSuffix, initialValue, onSave) {
    const section = document.createElement('section');
    section.className = `workspace-${idSuffix}-section`;

    const labelEl = document.createElement('label');
    labelEl.htmlFor = `workspace-${idSuffix}-textarea`;
    labelEl.className = `workspace-${idSuffix}-label`;
    labelEl.textContent = label;
    section.appendChild(labelEl);

    const textarea = document.createElement('textarea');
    textarea.id = `workspace-${idSuffix}-textarea`;
    textarea.className = `workspace-${idSuffix}-textarea`;
    textarea.value = initialValue;
    section.appendChild(textarea);

    const statusEl = document.createElement('span');
    statusEl.className = `workspace-${idSuffix}-status`;
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.hidden = true;
    section.appendChild(statusEl);

    let debounceTimer = null;

    textarea.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
            statusEl.textContent = 'Saving\u2026';
            statusEl.hidden = false;
            try {
                await onSave(textarea.value);
                statusEl.textContent = 'Saved';
                setTimeout(() => { statusEl.hidden = true; }, 3000);
            } catch {
                statusEl.textContent = 'Save failed.';
            }
        }, 1000);
    });

    return section;
}

/**
 * Build the Notes textarea section with debounced auto-save and status indicator.
 *
 * @param {string} initialNotes - Pre-populated notes value from the workspace.
 * @param {function(string): Promise<void>} onSave - Called with the current
 *   textarea value after the 1000 ms debounce; should persist the notes.
 * @returns {HTMLElement}
 */
function buildNotesSection(initialNotes, onSave) {
    return buildTextFieldSection('Notes', 'notes', initialNotes, onSave);
}

// ---------------------------------------------------------------------------
// Public view entry point
// ---------------------------------------------------------------------------

/**
 * Render the workspace detail view.
 *
 * Fetches workspace metadata, project (for the repositories list), polling
 * configuration, and initial Git status in parallel. Then starts a polling
 * interval that updates badges in-place using the server-configured interval
 * (falls back to {@link DEFAULT_POLL_INTERVAL_MS} if the config fetch fails).
 *
 * @param {HTMLElement} container - The `#app` DOM element provided by the router.
 * @param {{ id: string, wid: string }} params - Route parameters.
 * @returns {function(): void} Cleanup function — clears the polling interval.
 *   The router stores and calls this before rendering the next view.
 */
export function renderWorkspaceDetail(container, params) {
    const projectId = params.id;
    const wid       = params.wid;

    let countdownInterval = null;

    // Return the cleanup function immediately so the router can register it
    // even if the async bootstrap hasn't resolved yet.
    const cleanup = () => {
        if (countdownInterval !== null) {
            clearInterval(countdownInterval);
            countdownInterval = null;
        }
    };

    // Show loading state immediately.
    showLoading(container, 'Loading workspace…');

    // Kick off parallel data fetch.
    Promise.all([
        api.workspaces.get(projectId, wid),
        api.projects.get(projectId),
        api.status.refresh(projectId, wid).catch(() => null),
        api.config.polling.get().catch(() => null),
        api.workspaces.health(projectId, wid).catch(() => null),
        api.config.webserverUrl.get().catch(() => null),
    ]).then((results) => {
        const [rawWorkspace, rawProject, statusMap, pollingConfig, healthReport, webserverUrlConfig] = results;
        // Guard: if the container was cleared by navigation before we resolved,
        // do nothing and let the cleanup function handle the interval.
        if (!container.isConnected) return;

        const workspace = normaliseWorkspace(rawWorkspace);
        const project   = normaliseProject(rawProject);
        document.title = `${project.name || projectId} ${wid} - ${APP_NAME_SHORT}`;

        // Build repo list: [{ repoId, repoName }, …]
        const repos = project.repositories.map((r) => ({
            repoId:   extractRepoId(r),
            repoName: extractRepoName(r),
        })).filter((r) => r.repoId !== '');

        // Render the view.
        clearElement(container);

        const isStable = wid === STABLE_WS_ID;

        // Resolve the effective poll interval from server config, with fallback.
        const pollIntervalMs = (
            pollingConfig &&
            typeof pollingConfig.gitPollingIntervalSeconds === 'number' &&
            Number.isFinite(pollingConfig.gitPollingIntervalSeconds) &&
            pollingConfig.gitPollingIntervalSeconds > 0
        )
            ? pollingConfig.gitPollingIntervalSeconds * 1000
            : DEFAULT_POLL_INTERVAL_MS;

        // Resolve webserver URL (null when not configured or fetch failed).
        const webserverUrl = (
            webserverUrlConfig &&
            typeof webserverUrlConfig.webserverUrl === 'string' &&
            webserverUrlConfig.webserverUrl !== ''
        )
            ? webserverUrlConfig.webserverUrl
            : null;

        // Set of repository IDs whose last clone attempt failed due to a missing
        // credential.  Populated from the health report on initial load (persists
        // across page reloads) and updated on every setup invocation.  Cleared
        // per-repo when that repo starts reporting live status data (indicating a
        // successful re-clone after credential assignment).
        const credentialErrorRepoIds = new Set();

        // Populate from the initial health report so the badge persists across
        // page reloads without requiring a new Setup run.
        if (healthReport && Array.isArray(healthReport.issues)) {
            for (const issue of healthReport.issues) {
                if (issue.type === 'credential-missing' && issue.repositoryId) {
                    credentialErrorRepoIds.add(issue.repositoryId);
                }
            }
        }

        // Build status table first to obtain tbody reference for helpers.
        const { section: statusSection, tbody } = buildStatusTableSection(repos, statusMap || {}, projectId, wid, isStable, onBranchCellClick, webserverUrl, credentialErrorRepoIds);

        // -------------------------------------------------------------------
        // Refresh helpers (referenced by toolbar, polling, and setup)
        // -------------------------------------------------------------------

        let remainingSeconds = pollIntervalMs / 1000;
        let refreshInProgress = false;

        // Retry row reference — kept so polling can update/hide it.
        let retryRow = null;
        let retryHint = null;

        // Toolbar elements — built now, wired after helpers are defined.
        const toolbar = buildRefreshToolbar();
        const progressBar = toolbar.querySelector('.refresh-progress-bar');
        const refreshNowBtn = toolbar.querySelector('.refresh-now-btn');

        // Health section container — always in DOM between header and toolbar;
        // empty when the workspace is healthy.
        const healthContainerEl = document.createElement('div');

        // Latest health report — kept in sync by renderHealthSection so that
        // updateMissingReposRow can exclude repos already covered by health alerts.
        let currentHealthReport = healthReport;

        /**
         * Re-evaluate missing repos after a status update and hide/update
         * the retry row accordingly.
         *
         * Repos flagged by a `repository-not-cloned` health alert (fixAction:
         * `setup-workspace`) are excluded from the missing-repos count here
         * because the health alert already surfaces a fix button for them.
         * This row is therefore reserved for the transient polling-lag case
         * where `.git/` is present but status data has not arrived yet.
         */
        function updateMissingReposRow(freshStatusMap) {
            const notClonedIds = new Set(
                (currentHealthReport && Array.isArray(currentHealthReport.issues)
                    ? currentHealthReport.issues : [])
                    .filter((i) => i.fixAction === 'setup-workspace' && i.repositoryId)
                    .map((i) => i.repositoryId),
            );
            const currentMissing = repos.filter(
                (r) => !freshStatusMap[r.repoId] && !notClonedIds.has(r.repoId),
            );
            if (currentMissing.length === 0) {
                if (retryRow) {
                    retryRow.remove();
                    retryRow = null;
                    retryHint = null;
                }
            } else if (retryHint) {
                retryHint.textContent = `${currentMissing.length} ${currentMissing.length === 1 ? 'repository has' : 'repositories have'} no data \u2014 clone may have failed.`;
            }
        }

        /**
         * Rebuild the health alert container from the given health report.
         * Updates `currentHealthReport` first so subsequent
         * `updateMissingReposRow` calls reflect the latest health state.
         *
         * @param {{ healthy: boolean, issues: Array }|null} report
         */
        function renderHealthSection(report) {
            currentHealthReport = report;
            clearElement(healthContainerEl);
            const el = buildHealthAlertSection(report, {
                onRegenerate: async () => {
                    try {
                        await api.workspaces.regenerateFile(projectId, wid);
                        showToast('Workspace file regenerated.', 'success');
                        await fetchAndRenderHealth();
                    } catch (err) {
                        showToast(err.message || 'Failed to regenerate workspace file.', 'error');
                    }
                },
                onSetup: async () => {
                    try {
                        const result = await runSetup(projectId, wid, 'Workspace setup complete.');
                        applySetupResultCredentialErrors(result);
                        doRefresh();
                        await fetchAndRenderHealth();
                    } catch (err) {
                        showToast(err.message || 'Failed to set up workspace.', 'error');
                    }
                },
            });
            if (el) {
                healthContainerEl.appendChild(el);
            }
        }

        /**
         * Fetch the latest health report from the API and re-render the
         * health alert section in-place. Silently ignores network errors.
         */
        async function fetchAndRenderHealth() {
            try {
                const fresh = await api.workspaces.health(projectId, wid);
                if (container.isConnected) {
                    renderHealthSection(fresh);
                }
            } catch {
                // Silently ignore health fetch errors — stale UI remains.
            }
        }

        /**
         * Apply a fresh status map to the status table rows.
         *
         * For each repo in `freshStatusMap`:
         *  - Updates branch and badge cells via `updateRepoStatusCells`.
         *  - When a repo that previously had a credential error now has status
         *    data (i.e. it was successfully re-cloned), removes it from
         *    `credentialErrorRepoIds` so the generic status badge is used from
         *    that point on.
         *
         * For repos in `credentialErrorRepoIds` that are still absent from
         * `freshStatusMap` the credential badge is left in place (it was already
         * rendered correctly by `buildRepoStatusRow`).
         *
         * @param {Record<string, Object|null>} freshStatusMap
         */
        function applyStatusMapUpdate(freshStatusMap) {
            for (const [repoId, statusInfo] of Object.entries(freshStatusMap)) {
                const row = tbody ? tbody.querySelector(`tr[data-repo-id="${CSS.escape(repoId)}"]`) : null;
                if (!row) continue;

                // If this repo had a credential error but now has status data,
                // clear the error flag so the next badge update uses the regular badge.
                if (statusInfo && credentialErrorRepoIds.has(repoId)) {
                    credentialErrorRepoIds.delete(repoId);
                }

                updateRepoStatusCells(row, repoId, statusInfo, isStable, onBranchCellClick);
            }
        }

        /**
         * Automatic poll — uses cached status endpoint.
         */
        async function doPoll() {
            if (refreshInProgress) return;
            refreshInProgress = true;
            try {
                const [fresh, freshHealth] = await Promise.all([
                    api.status.get(projectId, wid),
                    api.workspaces.health(projectId, wid).catch(() => null),
                ]);
                if (container.isConnected) {
                    renderHealthSection(freshHealth);
                    if (fresh) {
                        applyStatusMapUpdate(fresh);
                        updateMissingReposRow(fresh);
                    }
                }
            } catch {
                // Silently ignore polling errors — stale badges remain.
            } finally {
                refreshInProgress = false;
                remainingSeconds = pollIntervalMs / 1000;
                progressBar.classList.remove('refreshing');
                progressBar.style.width = '0%';
            }
        }

        /**
         * Manual force-refresh — calls the live git-fetch endpoint.
         */
        async function doRefresh() {
            if (refreshInProgress) return;
            refreshInProgress = true;
            refreshNowBtn.disabled = true;
            progressBar.classList.add('refreshing');
            try {
                const [fresh, freshHealth] = await Promise.all([
                    api.status.refresh(projectId, wid),
                    api.workspaces.health(projectId, wid).catch(() => null),
                ]);
                if (container.isConnected) {
                    renderHealthSection(freshHealth);
                    if (fresh) {
                        applyStatusMapUpdate(fresh);
                        updateMissingReposRow(fresh);
                    }
                }
            } catch {
                // Silently ignore — stale badges remain.
            } finally {
                refreshInProgress = false;
                refreshNowBtn.disabled = false;
                remainingSeconds = pollIntervalMs / 1000;
                progressBar.classList.remove('refreshing');
                progressBar.style.width = '0%';
            }
        }

        /**
         * Start the 1-second countdown interval.
         */
        function startCountdown() {
            if (countdownInterval) return;
            countdownInterval = setInterval(() => {
                if (!container.isConnected) {
                    cleanup();
                    return;
                }
                remainingSeconds--;
                if (remainingSeconds <= 0) {
                    progressBar.classList.add('refreshing');
                    doPoll();
                } else {
                    const totalSeconds = pollIntervalMs / 1000;
                    const pct = ((totalSeconds - remainingSeconds) / totalSeconds) * 100;
                    progressBar.style.width = `${pct}%`;
                }
            }, 1000);
        }

        refreshNowBtn.addEventListener('click', doRefresh);

        /**
         * Handle a click on a branch cell trigger in the status table.
         *
         * Dynamically imports the branch-quick-switch component (avoiding
         * loading it in STABLE workspaces or on initial page load), shows the
         * popover anchored below `anchorEl`, then triggers a status refresh on
         * a successful switch.
         *
         * @param {HTMLElement} anchorEl      - The clicked trigger button.
         * @param {string}      repoId        - Repository ID to switch.
         * @param {string}      currentBranch - Currently checked-out branch name.
         */
        function onBranchCellClick(anchorEl, repoId, currentBranch) {
            import('../components/branch-quick-switch.js')
                .then(({ showBranchQuickSwitch }) =>
                    showBranchQuickSwitch({ anchorEl, projectId, wid, repoId, currentBranch }),
                )
                .then((result) => { if (result.switched) doRefresh(); })
                .catch(() => { showToast('Failed to load branch switcher.', 'error'); });
        }

        /**
         * Populate `credentialErrorRepoIds` from a setup API result.
         *
         * Any repository result that was unsuccessful and whose error message
         * contains the credential-missing sentinel text is added to the set.
         * Repos that succeeded (or failed for other reasons) are removed from
         * the set so their badges revert to the standard state on the next poll.
         *
         * @param {Object|null} setupResult - The value returned by `runSetup()`.
         */
        function applySetupResultCredentialErrors(setupResult) {
            const results = setupResult && Array.isArray(setupResult.results)
                ? setupResult.results
                : [];

            for (const r of results) {
                if (
                    !r.success &&
                    typeof r.error === 'string' &&
                    r.error.includes(CREDENTIAL_MISSING_SENTINEL)
                ) {
                    credentialErrorRepoIds.add(r.repositoryId);

                    // Update the badge cell in-place for this repo so the
                    // "Missing Credential" badge appears immediately (without
                    // waiting for the next poll cycle).
                    if (tbody) {
                        const row = tbody.querySelector(`tr[data-repo-id="${CSS.escape(r.repositoryId)}"]`);
                        if (row) {
                            const badgeWrapper = row.querySelector(`div[data-repo-id="${CSS.escape(r.repositoryId)}"]`);
                            if (badgeWrapper) {
                                clearElement(badgeWrapper);
                                badgeWrapper.appendChild(buildMissingCredentialBadge(r.repositoryId));
                            }
                        }
                    }
                } else {
                    // Success or non-credential failure — clear any prior
                    // credential-error flag for this repo.
                    credentialErrorRepoIds.delete(r.repositoryId);
                }
            }
        }

        // Setup success callback — hides setup button, triggers refresh.
        // Receives the raw setup result so credential errors can be tracked.
        const onSetupSuccess = (result) => {
            applySetupResultCredentialErrors(result);
            doRefresh();
            if (!countdownInterval && tbody && repos.length > 0) {
                startCountdown();
            }
        };

        // -------------------------------------------------------------------
        // Assemble DOM
        // -------------------------------------------------------------------

        container.appendChild(buildHeaderSection(projectId, workspace, isStable, onSetupSuccess));

        // Health alert section — sits between the header and the refresh toolbar.
        // Populated by renderHealthSection(); empty div when workspace is healthy.
        container.appendChild(healthContainerEl);
        renderHealthSection(healthReport);

        // Refresh toolbar (between header and status table)
        if (repos.length > 0) {
            container.appendChild(toolbar);
        }

        container.appendChild(statusSection);

        // Show "Retry Setup" when the workspace is initialized but some repos
        // have no status data AND are not already covered by a health alert.
        // Health alerts handle the missing-.git/ case (fixAction: setup-workspace);
        // this block targets the transient polling-lag case where .git/ is present
        // but the background status sweep hasn't returned data yet.
        const safeStatusMap = statusMap || {};
        const notClonedRepoIds = new Set(
            (healthReport && Array.isArray(healthReport.issues) ? healthReport.issues : [])
                .filter((i) => i.fixAction === 'setup-workspace' && i.repositoryId)
                .map((i) => i.repositoryId),
        );
        const missingRepos = repos.filter(
            (r) => !safeStatusMap[r.repoId] && !notClonedRepoIds.has(r.repoId),
        );
        if (workspace.initialized && missingRepos.length > 0) {
            retryRow = document.createElement('div');
            retryRow.className = 'workspace-mgmt-row';

            retryHint = document.createElement('span');
            retryHint.className = 'text-secondary text-sm';
            retryHint.textContent = `${missingRepos.length} ${missingRepos.length === 1 ? 'repository has' : 'repositories have'} no data \u2014 clone may have failed.`;
            retryRow.appendChild(retryHint);

            const retryBtn = document.createElement('button');
            retryBtn.type      = 'button';
            retryBtn.className = 'btn btn-secondary btn-sm';
            retryBtn.textContent = 'Retry Setup';
            retryBtn.title = 'Re-run workspace setup to clone missing repositories.';

            retryBtn.addEventListener('click', async () => {
                retryBtn.disabled = true;
                retryBtn.textContent = 'Setting up\u2026';

                try {
                    const result = await runSetup(projectId, workspace.id,
                        'All repositories cloned successfully.');

                    // Track credential errors from this setup run, then trigger
                    // an immediate refresh to update the status table.
                    applySetupResultCredentialErrors(result);
                    doRefresh();
                } catch (err) {
                    showToast(err.message || 'Failed to set up workspace.', 'error');
                    retryBtn.disabled = false;
                    retryBtn.textContent = 'Retry Setup';
                }
            });

            retryRow.appendChild(retryBtn);
            container.appendChild(retryRow);
        }

        if (!isStable) {
            container.appendChild(buildSwitchBranchesButton(projectId, wid));
        }

        // Description section — always shown below the status table, above Notes.
        container.appendChild(buildTextFieldSection('Description', 'description', workspace.description, async (description) => {
            await api.workspaces.update(projectId, wid, { description });
            workspace.description = description;
        }));

        // Notes section — always shown below the status table.
        container.appendChild(buildNotesSection(workspace.notes, async (notes) => {
            await api.workspaces.update(projectId, wid, { notes });
        }));

        // Workspace directives — rules rendered into this workspace's AGENTS.md.
        container.appendChild(buildWorkspaceDirectivesSection(projectId, wid));

        // Start polling countdown when there are repos to update.
        if (tbody && repos.length > 0) {
            startCountdown();
        }
    }).catch((err) => {
        if (!container.isConnected) return;
        clearElement(container);
        const errEl = document.createElement('div');
        errEl.className = 'empty-state';

        const errTitle = document.createElement('h2');
        errTitle.textContent = 'Failed to load workspace';
        errEl.appendChild(errTitle);

        const errMsg = document.createElement('p');
        errMsg.className   = 'text-secondary';
        errMsg.textContent = err.message || 'An unexpected error occurred.';
        errEl.appendChild(errMsg);

        const backLink = document.createElement('a');
        backLink.href      = `#/projects/${encodeURIComponent(projectId)}`;
        backLink.className = 'btn btn-secondary';
        backLink.textContent = '← Back to Project';
        if (_router) {
            backLink.addEventListener('click', (e) => {
                e.preventDefault();
                _router.navigate(`#/projects/${encodeURIComponent(projectId)}`);
            });
        }
        errEl.appendChild(backLink);

        container.appendChild(errEl);
    });

    // Return cleanup so the router can call it on navigation away.
    return cleanup;
}

```
###  Path: `/gui/public/js/views/workspace-directives.js`

```js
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
 * @module workspace-directives
 */

import { api } from '../api.js';
import { buildDirectiveListEditor } from '../components/directive-list-editor.js';
import { DIRECTIVE_MAX_LENGTH, DIRECTIVES_MAX_COUNT } from './project-directives.js';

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

```
---
**File Statistics**
- **Size**: 385.64 KB
- **Lines**: 10309
File: `modules/gui/architecture-views.md`
