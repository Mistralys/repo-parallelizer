/**
 * Copy Button Component.
 *
 * Builds a small "Copy" button for a piece of text (e.g. `ssh -T git@host`).
 * Uses `navigator.clipboard.writeText()` when available and reports the
 * outcome in a status element. Without a clipboard API (or when the write is
 * rejected) the text is selected in a read-only field and the user is told
 * which keyboard shortcut to press.
 *
 * The status element is a plain text node holder; it deliberately carries no
 * `aria-live` so the owning view can route announcements through its single
 * status region. Callers that want an announcement pass `onStatus`.
 *
 * @module copy-button
 */

/** Message shown after a successful clipboard write. */
export const COPIED_TEXT = 'Copied';

/** Message shown when the clipboard API is unavailable. */
export const COPY_HINT_TEXT = 'Press Ctrl+C / Cmd+C to copy';

/**
 * @typedef {Object} CopyButtonOptions
 * @property {string} [label]    - Accessible name of the button (default "Copy").
 * @property {(message: string) => void} [onStatus] - Called with each status message.
 */

/**
 * @typedef {Object} CopyButton
 * @property {HTMLSpanElement} element - Wrapper holding the button, the fallback field and the status element.
 * @property {HTMLButtonElement} button
 * @property {HTMLElement} status - Status element; text is "" until a copy is attempted.
 */

/**
 * Create a copy button for `text`.
 *
 * @param {string} text
 * @param {CopyButtonOptions} [options]
 * @returns {CopyButton}
 */
export function createCopyButton(text, { label = 'Copy', onStatus } = {}) {
    const element = document.createElement('span');
    element.className = 'copy-button';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary btn-sm';
    button.textContent = 'Copy';
    button.setAttribute('aria-label', label);
    element.appendChild(button);

    const status = document.createElement('span');
    status.className = 'copy-button-status text-muted';
    element.appendChild(status);

    let fallbackField = null;

    function report(message) {
        status.textContent = message;
        if (typeof onStatus === 'function') onStatus(message);
    }

    function showFallback() {
        if (!fallbackField) {
            fallbackField = document.createElement('input');
            fallbackField.type = 'text';
            fallbackField.readOnly = true;
            fallbackField.className = 'form-input copy-button-field url-text';
            fallbackField.setAttribute('aria-label', `${label} (text to copy)`);
            fallbackField.value = text;
            element.insertBefore(fallbackField, status);
        }
        fallbackField.focus();
        fallbackField.select();
        report(COPY_HINT_TEXT);
    }

    button.addEventListener('click', async () => {
        const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
        if (!clipboard || typeof clipboard.writeText !== 'function') {
            showFallback();
            return;
        }
        try {
            await clipboard.writeText(text);
            report(COPIED_TEXT);
        } catch {
            showFallback();
        }
    });

    return { element, button, status };
}
