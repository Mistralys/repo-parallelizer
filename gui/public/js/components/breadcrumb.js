/**
 * Breadcrumb component — Repo Parallelizer GUI.
 *
 * One implementation of the WAI-ARIA breadcrumb pattern shared by every
 * detail view. It renders the full trail from the top level down to the
 * current page, so the user sees where they are and can jump several levels
 * up in one click.
 *
 * - Landmark: `<nav aria-label="Breadcrumb">` wrapping an ordered list.
 * - Ancestors are links (`a.breadcrumb-link`); the last item is plain text
 *   with `aria-current="page"` (`span.breadcrumb-current`).
 * - Separators are drawn by CSS (`li:not(:last-child)::after`), so they are neither in
 *   the DOM nor read by screen readers.
 * - When a router is supplied, link clicks call `router.navigate(href)`
 *   (modified clicks — Ctrl/Cmd/Shift/middle — keep the browser default so
 *   "open in new tab" still works). Without a router the plain `href` hash
 *   navigation applies.
 *
 * @module breadcrumb
 */

/**
 * @typedef {Object} BreadcrumbItem
 * @property {string} label  - Visible text.
 * @property {string} [href] - Hash target (e.g. `#/projects/foo`). Omit on the last item.
 */

/**
 * Build a breadcrumb trail.
 *
 * The last item is always rendered as the current page, even when it has an
 * `href`; every earlier item without an `href` is rendered as plain text.
 *
 * @param {BreadcrumbItem[]} items - Trail from the top level to the current page.
 * @param {{ navigate: function(string): void }|null} [router] - Optional router for in-app navigation.
 * @returns {HTMLElement} The `<nav class="breadcrumb">` element.
 */
export function buildBreadcrumb(items, router = null) {
    const nav = document.createElement('nav');
    nav.className = 'breadcrumb';
    nav.setAttribute('aria-label', 'Breadcrumb');

    const list = document.createElement('ol');
    list.className = 'breadcrumb-list';

    items.forEach((item, index) => {
        const li = document.createElement('li');
        li.className = 'breadcrumb-item';

        if (index === items.length - 1) {
            const current = document.createElement('span');
            current.className = 'breadcrumb-current';
            current.setAttribute('aria-current', 'page');
            current.textContent = item.label;
            li.appendChild(current);
        } else if (item.href) {
            const link = document.createElement('a');
            link.className = 'breadcrumb-link';
            link.href = item.href;
            link.textContent = item.label;
            if (router) {
                link.addEventListener('click', (e) => {
                    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    router.navigate(item.href);
                });
            }
            li.appendChild(link);
        } else {
            const text = document.createElement('span');
            text.textContent = item.label;
            li.appendChild(text);
        }

        list.appendChild(li);
    });

    nav.appendChild(list);
    return nav;
}
