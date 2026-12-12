/* The one-time notice that files received from other teams and Corals are at 80% of their limit (#4441, Security's #4438 SHOULD 2). The server says when it is
 * due (GET /api/system/artifact-store, received.notice) and remembers the answer: once told, it is told again only for a different limit. This computer's own
 * dashboard only: through Coral Hub there is no store to read and the Operator is not there. */
import { showToast } from './utils.js';
import { isCloud } from './server_base.js';

let asking = false, retryTimer = null;
const cancelRetry = () => { clearTimeout(retryTimer); retryTimer = null; };
window.addEventListener('pagehide', cancelRetry);
document.addEventListener('coral:settings-closed', cancelRetry);

/** inSettings: called from the Settings dialog while it opens (its display is set after its requests answer, so the dialog cannot be told apart from
 *  the page by looking at it yet): the line under the limit field says it, no toast. */
export async function checkReceivedCap({ inSettings = false, received = null, attempt = 0, onReceived = null } = {}) {
    if (isCloud() || asking || document.body.classList.contains('popout-mode')) return;
    cancelRetry();
    asking = true;
    try {
        let rec = received;
        if (!rec) {
            const r = await fetch('/api/system/artifact-store');
            if (!r.ok) return;
            rec = (await r.json()).received;
            onReceived?.(rec);
        }
        // The initial count runs in the background. Retry only while it is unknown,
        // for at most 30 seconds; a ready count never creates an idle poller.
        if (rec?.unknown && !rec.notice && attempt < 30) {
            retryTimer = setTimeout(() => { retryTimer = null; checkReceivedCap({ inSettings, attempt: attempt + 1, onReceived }); }, 1000);
            return;
        }
        if (!rec || !rec.notice) return;
        // Remember first, so a second tab or a reload cannot show it again; then say it. With Settings open the status line under the limit field says it
        // (how full, what to do): a toast on top of the dialog it points to would cover the field, so there is none then.
        const ack = await fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ received_cap_notice_ack: String(rec.max_bytes) }) });
        if (!ack.ok) return;
        const modal = document.getElementById('settings-modal');
        if (inSettings || (modal && getComputedStyle(modal).display !== 'none')) return;
        const gib = n => `${(n / 1024 ** 3).toFixed(1)} GiB`;
        showToast(`Other teams’ files: ${rec.unknown ? 'at least ' : ''}${gib(rec.bytes)} of ${gib(rec.max_bytes)}. New files are refused above this limit. Raise it in Settings > Storage and cleanup.`, false, 15000);
    } catch { /* nothing to say */ } finally { asking = false; }
}
