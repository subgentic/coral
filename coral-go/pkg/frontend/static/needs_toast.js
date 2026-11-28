/* One notice at a time for what a Needs you row's action did (#22175, the beta walk of task #22141): a Save for later and a Dismiss pressed one after the other stacked two toasts over the list.
 * The next one takes the place of the one before it (closed as its own × closes it, so the keyboard goes back where it was); notices of other pages are left alone. Lazy: loaded with the rows' actions. */
import { showToast } from './utils.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('needs_toast.css');

export function needsToast(message, isError = false, duration, opts = {}) {
    for (const t of document.querySelectorAll('#toast-host .toast[data-needs-you]')) { const x = t.querySelector('.toast-close'); if (x) x.click(); else t.remove(); }
    const toast = showToast(message, isError, duration, opts);
    if (toast && toast.dataset) toast.dataset.needsYou = '1';
    return toast;
}
