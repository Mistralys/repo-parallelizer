/**
 * Store Trust Warning Component.
 *
 * Renders the fixed trust warning shown before a folder store is connected,
 * together with the "I trust this store" acknowledgement checkbox. The
 * connect dialog keeps its Connect button disabled until the box is ticked
 * (the server enforces the same acknowledgement independently).
 *
 * The GUI cannot import across the GUI/server boundary, so the notice texts
 * are duplicated from `src/models/store/store-trust.ts`; `store-trust-warning.test.mjs`
 * guards against drift by comparing them with that file.
 *
 * Usage:
 *   const warning = buildStoreTrustWarning({ onChange: (ok) => { connectBtn.disabled = !ok; } });
 *   body.appendChild(warning.element);
 */

/** Duplicated from `STORE_TRUST_WARNING` in `src/models/store/store-trust.ts`. */
export const STORE_TRUST_WARNING =
    'A project store can push instructions to AI agents, write executable files into your workspaces ' +
    'and name repositories to be cloned. Only connect stores you trust.';

/** Duplicated from `STORE_DISCONNECT_NOTICE` in `src/models/store/store-trust.ts`. */
export const STORE_DISCONNECT_NOTICE =
    'Disconnecting removes only the registration of this store. The store folder, its project files, ' +
    'workspace folders, generated files and your local notes, activity and repository aliases are left ' +
    'untouched. Its projects disappear from this machine until the folder is connected again.';

/**
 * @typedef {Object} StoreTrustWarning
 * @property {HTMLDivElement}  element        - The warning block (text plus checkbox).
 * @property {HTMLInputElement} checkbox      - The "I trust this store" checkbox.
 * @property {() => boolean}   isAcknowledged - Whether the box is currently ticked.
 */

/**
 * Build the trust warning block.
 *
 * @param {Object} [options]
 * @param {(acknowledged: boolean) => void} [options.onChange] - Called whenever the checkbox toggles.
 * @returns {StoreTrustWarning}
 */
export function buildStoreTrustWarning({ onChange } = {}) {
    const element = document.createElement('div');
    element.className = 'store-trust-warning';
    element.setAttribute('role', 'note');

    const text = document.createElement('p');
    text.className = 'store-trust-warning-text';
    text.textContent = STORE_TRUST_WARNING;
    element.appendChild(text);

    const label = document.createElement('label');
    label.className = 'store-trust-warning-ack';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'trustAcknowledged';
    label.appendChild(checkbox);
    label.appendChild(document.createTextNode(' I trust this store'));
    element.appendChild(label);

    checkbox.addEventListener('change', () => {
        if (typeof onChange === 'function') onChange(checkbox.checked);
    });

    return { element, checkbox, isAcknowledged: () => checkbox.checked };
}
