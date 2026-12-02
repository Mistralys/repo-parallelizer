/**
 * Tabs component — Repo Parallelizer GUI.
 *
 * One implementation of the WAI-ARIA tabs pattern shared by the project,
 * workspace and settings views. It builds the tab strip and one panel per tab;
 * the caller fills the panels and appends the strip and the panels to its
 * container (strip first).
 *
 * - Roles and relations: `role="tablist"` / `tab` / `tabpanel`, `aria-controls`
 *   on each tab, `aria-labelledby` on each panel.
 * - Keyboard: roving tabindex (only the active tab is in the Tab order);
 *   ArrowLeft/ArrowRight move to the previous/next tab (wrapping), Home/End to
 *   the first/last. Arrow keys activate the tab they land on and move focus
 *   with it (automatic activation — switching is instant and side-effect free).
 * - Panels are hidden with CSS (`.tab-panel` without `.active`), never removed
 *   from the DOM, so a hidden panel keeps its state (typed text, timers).
 *
 * Class names (`tab-nav`, `tab-btn`, `tab-panel`, `active`) and the
 * `data-tab` attribute are the established styling/test hooks.
 *
 * @module tabs
 */

/**
 * @typedef {Object} TabDefinition
 * @property {string} id    - Stable tab identifier.
 * @property {string} label - Visible tab label.
 */

/**
 * @typedef {Object} TabsHandle
 * @property {HTMLElement} nav - The tab strip.
 * @property {Object<string, HTMLElement>} panels - Panel element per tab id.
 * @property {function(string): void} select - Activate a tab programmatically (no focus move, no `onSelect`).
 */

/**
 * Build a tab strip and its panels.
 *
 * @param {Object} options
 * @param {TabDefinition[]} options.tabs
 * @param {string} [options.activeId] - Initially active tab; defaults to the first tab.
 * @param {string} [options.idPrefix='tab'] - Element IDs are `{idPrefix}-panel-{id}` and `{idPrefix}-btn-{id}`.
 * @param {string} [options.ariaLabel] - Accessible name of the tab list.
 * @param {function(string): void} [options.onSelect] - Called with the tab id after a user-initiated switch.
 * @returns {TabsHandle}
 */
export function buildTabs({ tabs, activeId, idPrefix = 'tab', ariaLabel, onSelect }) {
    const initial = tabs.some((t) => t.id === activeId) ? activeId : tabs[0].id;

    const nav = document.createElement('nav');
    nav.className = 'tab-nav';
    nav.setAttribute('role', 'tablist');
    if (ariaLabel) nav.setAttribute('aria-label', ariaLabel);

    const buttons = {};
    const panels = {};

    for (const tab of tabs) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tab-btn';
        btn.id = `${idPrefix}-btn-${tab.id}`;
        btn.textContent = tab.label;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-controls', `${idPrefix}-panel-${tab.id}`);
        btn.dataset.tab = tab.id;
        nav.appendChild(btn);
        buttons[tab.id] = btn;

        const panel = document.createElement('div');
        panel.id = `${idPrefix}-panel-${tab.id}`;
        panel.className = 'tab-panel';
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', btn.id);
        panels[tab.id] = panel;
    }

    function select(tabId) {
        for (const tab of tabs) {
            const active = tab.id === tabId;
            buttons[tab.id].classList.toggle('active', active);
            buttons[tab.id].setAttribute('aria-selected', active ? 'true' : 'false');
            buttons[tab.id].tabIndex = active ? 0 : -1;
            panels[tab.id].classList.toggle('active', active);
        }
    }

    function activate(tabId, focus) {
        select(tabId);
        if (focus) buttons[tabId].focus();
        if (onSelect) onSelect(tabId);
    }

    select(initial);

    nav.addEventListener('click', (e) => {
        const btn = e.target.closest('.tab-btn');
        if (btn && nav.contains(btn)) activate(btn.dataset.tab, false);
    });

    nav.addEventListener('keydown', (e) => {
        const current = e.target.closest('.tab-btn');
        if (!current) return;
        const index = tabs.findIndex((t) => t.id === current.dataset.tab);
        let next = -1;
        if (e.key === 'ArrowRight') next = (index + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabs.length - 1;
        if (next === -1) return;
        e.preventDefault();
        activate(tabs[next].id, true);
    });

    return { nav, panels, select };
}
