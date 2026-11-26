/**
 * Fixed user-facing notices for connecting and disconnecting project stores.
 */

/** Shown before a folder store is connected; the user must confirm it. */
export const STORE_TRUST_WARNING =
    'A project store can push instructions to AI agents, write executable files into your workspaces ' +
    'and name repositories to be cloned. Only connect stores you trust.';

/** Shown before a store is disconnected. */
export const STORE_DISCONNECT_NOTICE =
    'Disconnecting removes only the registration of this store. The store folder, its project files, ' +
    'workspace folders, generated files and your local notes, activity and repository aliases are left ' +
    'untouched. Its projects disappear from this machine until the folder is connected again.';
