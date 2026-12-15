/* What the address the page opened with asks to open, loaded by initial_load.js only when it has one of these keys (the start carries none of it). Each key is taken out of
 * the address once read, so a reload does not open it again. Never trusted: a key counts only when it is there once with exactly the value it may have.
 *   ?settings=updates   Settings at Updates (the update notice's link)
 *   ?share_file=<hex>   Share on that file (task #26566): a share that could not connect where it was (the app window, another address) sent the person to
 *                       http://127.0.0.1:<port>/?share_file=<hex>, where Dropbox can connect, so Connect is the one press left. */

import { importOnce } from './import_once.js';
import { START_SEARCH } from './initial_load.js';

/** The key's value when the opening address has it once and it passes ok, taken out of the address; else ''. */
function take(key, ok) {
    const p = new URLSearchParams(START_SEARCH), v = p.getAll(key); // the address the page opened with: the rest of it stays
    if (v.length !== 1 || !ok.test(v[0])) return '';
    p.delete(key);
    const rest = p.toString();
    try { history.replaceState(history.state, '', location.pathname + (rest ? '?' + rest : '') + location.hash); } catch { /* an address that cannot be rewritten stays */ }
    return v[0];
}

export function openUpdatesFromLink() {
    if (take('settings', /^updates$/)) window.showSettingsModal('updates');
}

/** Share on the file the address names, once the start has drawn its first screen (a route change closes the dialog). */
export function openShareFromLink() {
    Promise.resolve(window.__coralReady).then(() => {
        const hex = take('share_file', /^[0-9a-f]{64}$/);
        if (hex) importOnce('./dropbox_share.js').then(m => m.openShareDialog({ hex })).catch(() => {});
    });
}
