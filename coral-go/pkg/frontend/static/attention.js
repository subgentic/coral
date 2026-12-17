/* What the page does when an agent needs the person or finishes a reply while this tab is in the background (#10068, desktop pass #10063):
 * a count in the tab title ("(2) Coral"), the opt-in desktop alert (desktop_notify.js, which decides which kinds and whether there is a sound), and
 * nothing at all while the tab is visible (the page's own toasts and rows cover that). The count is cleared when the person comes back.
 * It carries a number, never a name or text. */
import { notifyAttention } from './desktop_notify.js';
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { sessionServer } from './server_base.js';
import { withTeam } from './team_names.js';
import { browserLocal } from './safe_storage.js';

export const KIND_NEEDS_INPUT = 'needs_input';
export const KIND_REPLY = 'finished';

const PREFIX = /^\(\d{1,3}\+?\) /;
const LONG_WAIT_MS = 5 * 60 * 1000;
let waitedLong = false, longTimer = 0; // the oldest thing waiting has waited 5 minutes: the title carries the count even while the tab is on screen (#15297)
let count = 0, total = 0; // count: what arrived while the tab was hidden; total: what is waiting for the person now (the Inbox's number), kept up to date by the page

function paint() {
    if (typeof document === 'undefined') return;
    const bare = document.title.replace(PREFIX, '');
    const n = document.hidden ? Math.max(count, total) : waitedLong ? total : 0; // in the background the title carries what still waits, not only what arrived: a question that came while the person was away stays counted until it is answered (#11837)
    document.title = n > 0 ? `(${n > 99 ? '99+' : n}) ${bare}` : bare;
}

/** Something wants the person: counted in the title and, when this browser opted in, raised as a desktop alert. Only while this tab is in the background. Returns whether it was counted. */
export function noteAttention(kind, who = {}) {
    if (typeof document === 'undefined' || !document.hidden) return false;
    count++;
    paint();
    notifyAttention(kind, who);
    return true;
}

/** An agent's row wants the person (noteAttention with the names the dashboard shows: the agent, with its team when there are two, and the Coral it is on). */
export function noteRow(kind, s, id, onClick) {
    return noteAttention(kind, { agent: withTeam(s.display_name || s.name, s), where: (state.servers || []).find(x => x.id === sessionServer(s))?.label || '', tag: id, onClick });
}

/** The Inbox's number of things waiting for the person (the tab badge's): in the title while the tab is in the background. */
export function setAttentionTotal(n, oldestMs) {
    clearTimeout(longTimer); waitedLong = false;
    if (n > 0 && Number.isFinite(oldestMs)) { // a question left unanswered 5 minutes is in the title ("(1) Needs you") on screen too, with no sound and no strip (#15297, walk 17 H4)
        const left = oldestMs + LONG_WAIT_MS - Date.now();
        if (left <= 0) waitedLong = true; else longTimer = setTimeout(() => { waitedLong = true; paint(); }, left);
    }
    total = n;
    paint();
    if (n > (state.welcomeN || 0) && !document.hidden && !heldForGuide(n)) importOnce('./alerts_offer.js').then(m => { if (!m.offerAlertsAfterLaunch()) m.offerAlertsAgain(oldestMs); }).catch(() => {}); // the first question is the other moment alerts make sense (#15297): offered once per browser, nothing if already asked, on or blocked
}

/** Right after Launch your first team, the guide is the one item and the alerts strip would push it down (task #24509, beta walk #24473): the offer waits until the guide is handled
 *  (Needs you empty again after it came) or a second thing waits. first_team.js sets the hold at launch: '1' until the guide arrives, then '2' until Needs you is empty. */
export const ALERTS_AFTER_GUIDE_KEY = 'coral-alerts-after-guide';
export function heldForGuide(n) {
    let hold = null; try { hold = browserLocal.get(ALERTS_AFTER_GUIDE_KEY); } catch { return false; }
    if (!hold) return false;
    if (n >= 1 && hold === '1') { try { browserLocal.set(ALERTS_AFTER_GUIDE_KEY, '2'); } catch { /* blocked */ } hold = '2'; }
    if (n === 0 && hold === '2') { try { browserLocal.remove(ALERTS_AFTER_GUIDE_KEY); } catch { /* blocked */ } return false; }
    return n <= 1;
}

/** The person is back: the count goes. */
export function clearAttention() {
    if (count === 0) return;
    count = 0;
    paint();
}

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) clearAttention(); paint(); }); // hidden: the total shows; visible: the title is bare
    if (typeof window !== 'undefined') window.addEventListener('focus', () => { if (!document.hidden) clearAttention(); });
}
