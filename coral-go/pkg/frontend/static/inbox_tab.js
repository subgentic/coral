import './board_fetch.js'; // shared retry-safe route helpers used statically by the lazy board views
import './inbox_servers.js'; // source helpers shared by lazy Inbox filters and lists
import { needsYou, askedRow } from './asked_before_restart.js';
/* Inbox tab (#4718, #4811, #7472): on every Coral. Where the hub serves the dashboard it is the Coral Hub's /inbox page (what needs the Operator, what was saved) inside the dashboard, in a
 * frame whose address is the constant below: never built from a URL, a hash or a message, and nothing is posted to or read from the frame. On every other Coral the dashboard builds its own
 * Inbox on the shared sidebar: three groups, Needs you (the agents waiting for input, from the live list the dashboard already holds, each opening that agent), Tasks and Saved for later, whose names
 * open a table in the centre (inbox_sidebar.js, loaded the first time the tab is shown). This file is the part that is always loaded: the tab's badge with the number of agents waiting for input,
 * the three counts, and the announcement of an agent that has just started waiting. */

import { state } from './state.js';
import { reportInboxOpened } from './dashboard_analytics.js';
import { unreadReviewItems, refreshReviews, reviewAttentionCount, setReviewCounter } from './ask_filter.js';
import { failedUnread, refreshRuns, onRunsChanged } from './automation_runs.js';
import { pendingProposals, refreshProposals, onProposalsChanged } from './proposals_state.js';
import { goalDoneCount, closedByAgentCount } from './goal_done.js';
import { skillCount } from './needs_skills.js';
import { operatorAsks, refreshOperatorAsks, onOperatorAsksChanged } from './operator_asks.js';
import { isCloud, nativeInbox, nativeNeeds } from './server_base.js';
import { importOnce } from './import_once.js';
import { askWords } from './session_state.js';
import './safe_markdown.js'; // the shared Inbox renderer's wrapper: the lazy Inbox modules import it, and a lazy module imports only what loads at startup (import_hygiene)

document.addEventListener('coral:reviews-changed', e => { countsRefresh?.(!e.detail?.countsUnchanged); updateInboxTab(); });
onProposalsChanged(updateInboxTab); // what agents asked to add and wait for the Operator's approval is a Needs you row (#11389)
onRunsChanged(updateInboxTab); // a failed run nobody has opened is a Needs you row (#9296)
onOperatorAsksChanged(updateInboxTab); // a question an agent asked the Operator is a Needs you row (#11417)
document.addEventListener('coral:asked-dismissed', updateInboxTab); // a question asked before Coral restarted leaves Needs you (#10368)
document.addEventListener('coral:question-read', updateInboxTab); // #22675
document.addEventListener('coral:welcome-changed', updateInboxTab); // a welcome item done, dismissed or hidden redraws Needs you (#11443)

let unread = null; // the list's unread rule, lazy (#22675)
// It loads after the dashboard is painted (task #24151: it raced the first paint, page_weight_browser): startup_status.js calls this at first contentful paint. A tab opened in the background
// paints, and so counts, when it is shown: the badge is not seen before that, and the announcement speaks only while the Inbox is on screen.
export const inboxPainted = () => importOnce('./needs_unread.js').then(m => { unread = m; updateInboxTab(); });
const countUnread = rows => (unread ? unread.countUnread(rows) : 0); // before the rule loads nothing is counted: never a number above the unread rows (#22725)
/** How many agents are waiting for input right now, from the feed's list. */
export function waitingCount() {
    return countUnread((state.liveSessions || []).filter(needsYou).map(askedRow));
}
const unreadAsks = () => countUnread(operatorAsks().map(a => ({ operatorAsk: a, server: a.server })));

/** The ONE number of unread things that need the person: the tab's badge, the sidebar's Needs you count and the page header all read it, so they cannot disagree (#15380 D). Only what is live is counted: rows kept from a computer that is offline are shown, not counted (#15380 C). */
export function needsCount(reviews = reviewAttentionCount().value) {
    return (_hooks.extra?.() || 0) + (state.grantN || 0) + waitingCount() + reviews + failedUnread().length + pendingProposals().length + unreadAsks() + goalDoneCount() + (state.welcomeN || 0) + closedByAgentCount() + skillCount();
}

/** Something has waited for the person 5 minutes with alerts still off: the offer comes back once (alerts_offer.js decides whether this browser may be offered again). */
function oldestWaiting() { return Math.min(...[...(state.liveSessions || []).filter(needsYou).map(s => s.waiting_since), ...operatorAsks().map(a => a.at), ...unreadReviewItems().map(a => a.created_at)].map(Date.parse).filter(Number.isFinite)); } // Infinity when nothing waits
/** The background tab's title carries the same number as the badge (#11837). attention.js loads as soon as something waits (a tab that goes to the background after an item arrived must show it), not before: a page with nothing waiting adds neither the module nor a listener at start. The listener for the tab coming back (the alerts offer, #11893) is registered the first time something waits. */
let attentionReady = false, comebackHooked = false;
function tellAttention(n) {
    if (n > 0 && !comebackHooked) { comebackHooked = true; document.addEventListener('visibilitychange', () => { if (!document.hidden) updateInboxTab(); }); }
    if (n <= 0 && !attentionReady) return;
    importOnce('./attention.js').then(m => { attentionReady = true; m.setAttentionTotal(n, oldestWaiting()); });
}

// The files waiting for the Operator are counted by each computer after the first paint, at idle (#13172): the badge shows them without the Inbox having been opened and without reading a page of any team. The module is loaded then, not at startup.
let countsAsked = false, countsRefresh = null;
function scheduleReviewCounts() {
    if (countsRefresh) { countsRefresh(); return; }
    if (countsAsked) return;
    countsAsked = true;
    const go = () => importOnce('./review_counts.js').then(m => {
        setReviewCounter(m.countedUnread, m.countSummary);
        countsRefresh = m.refreshAttention.bind(null, updateInboxTab);
        countsRefresh();
    }).catch(() => {});
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 4000 }); else setTimeout(go, 2000);
}
/** Keep the tab's badge (and, where the dashboard builds its own Inbox, the Needs you list) in step with the live list. Safe to call often (after each list update). */
export function updateInboxTab() {
    const tab = document.getElementById('nav-tab-hub-inbox');
    if (!tab) return;
    if (tab.hidden) tab.hidden = false; // the Inbox is on every Coral
    const badge = document.getElementById('nav-tab-hub-inbox-badge');
    if (!badge) return;
    refreshReviews();
    scheduleReviewCounts();
    if (!isCloud() || nativeNeeds()) refreshOperatorAsks(); // Coral's own Needs you table on the Hub reads them from each online computer too (#13450); the questions asked of the Operator are read from this Coral too (#11417)
    if (state.settings?.inbox_welcome === 'on') importOnce('./welcome_items.js').then(m => m.syncWelcome()).catch(() => {}); // lazy
    refreshProposals(); // after the Inbox was first opened, and at most once in 20 seconds (proposals_state.js)
    if (!isCloud()) refreshRuns(); // the runs are read from this Coral only, and only once the Inbox or Automations has been shown
    // Keep the last published badge and accessible name while folder reads
    // settle. The sidebar hooks below still need to paint incoming rows.
    if (!_hooks.loading?.()) {
        const reviewCount = reviewAttentionCount();
        const n = unread ? needsCount(reviewCount.value) : 0; // no count until the unread rule has loaded: a number with no unread row was the Operator's report (#22675, #22725)
        const count = n + (reviewCount.complete ? '' : '+');
        const text = n > 99 ? '99+' : n ? count : ''; // "5", or "5+" when more are not read yet: the same number as the title, the strip and the sidebar (#17450)
        // Only what changed is written (nav_tabs.js redraws on any change).
        for (const counter of [badge, document.getElementById('phone-nav-inbox-badge')]) {
            if (!counter) continue;
            if (counter.textContent !== text) counter.textContent = text;
            if (counter.hidden !== (n === 0)) counter.hidden = n === 0;
        }
        const label = n ? `Inbox, ${count} ${state.grantN || _hooks.extra?.() || reviewCount.value || failedUnread().length || operatorAsks().length ? 'need your attention' : 'waiting for input'}` : reviewCount.complete ? null : 'Inbox, attention count incomplete';
        if (tab.getAttribute('aria-label') !== label) { if (label) tab.setAttribute('aria-label', label); else tab.removeAttribute('aria-label'); }
        setInboxCount('needs', n);
        tellAttention(n);

    }
    _hooks.goals?.(); // goals that moved (a goal finished) are read again, at most every 30 s and not in a hidden tab: the age tick no longer reads them
    _hooks.needs?.(); // the Needs you rows, once the sidebar is loaded and while the Inbox is on screen
    if (unread) importOnce('./inbox_announce.js').then(m => m.announceNewlyWaiting(tab)); // lazy (#22675: start bytes), after the paint with the unread rule (task #24151); calls resolve in order, so the first look is still the baseline
    document.dispatchEvent(new CustomEvent('coral:needs-updated'));
}

// The count of each of the Inbox's three groups (Needs you, Tasks, Saved) and how many tasks are high priority. A count that is not known yet (the tasks before the first read) is 0. The sidebar (once
// it is loaded) draws them in its group headers and tables: it is told through the hooks below.
const _counts = { needs: 0, tasks: 0, saved: 0 }, _high = { tasks: 0 };
const _hooks = {};
/** The Inbox's sidebar (inbox_sidebar.js) tells this file what to call when the list of agents waiting changes (needs) and when a count does (counts). */
export function onInboxHooks(h) { Object.assign(_hooks, h); }
/** The count of each Inbox folder right now (the phone's drawer shows them at the right, #11472). */
export const inboxCountsNow = () => ({ ..._counts });
export function setInboxCount(kind, n, high = 0) {
    if (!(kind in _counts)) return;
    n = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    high = Number.isFinite(high) && high > 0 ? Math.min(Math.floor(high), n) : 0;
    if (_counts[kind] === n && (kind !== 'tasks' || _high.tasks === high)) return;
    _counts[kind] = n;
    if (kind === 'tasks') _high.tasks = high;
    _hooks.counts?.();
}

/** What an agent's own ask says (inbox_announce.js speaks it after the state's words, as the row's two lines do). */
const askOf = s => askWords(s.waiting_summary);

export { askOf };

/** Which group of the dashboard's own Inbox a caller wants on screen (the Saved folder is brought up the same way): the Inbox's sidebar opens it. */
/** The group the Inbox opens on, named before the tab is switched to, so no frame shows the last group first (the bookmark opens the Inbox on Saved, #7431). */
export function rememberInboxGroup(name) { return importOnce('./inbox_sidebar.js').then(m => m.rememberGroup(name)); }
export function selectInboxTab(name, ifShown) { const ok = typeof ifShown === 'function' ? ifShown : ifShown ? (state.inboxNavCurrent || true) : false; return importOnce('./inbox_sidebar.js').then(m => m.openInboxGroup(name, ok)); } // ifShown: see openInboxGroup
/** Switches to the Inbox on a named folder: the switch itself opens that folder, so the folder the Inbox would reopen (Needs you: seconds on a busy Coral) is not built on the way (task #27143). */
export function openInboxFolder(name) { window.switchNavTab?.('hub-inbox', { folder: name }); return selectInboxTab(name, state.inboxNavCurrent || true); }
/** Words put in the open folder's search and run (the sidebar's Search all chats opens All chats this way, #10263). */
export function searchInboxFolder(text) { return importOnce('./inbox_sidebar.js').then(m => m.setInboxSearch(text)); }

/** Called by switchNavTab('hub-inbox'): where the hub serves the dashboard the page is loaded the first time the tab is shown, and kept after; elsewhere the dashboard's own Inbox is drawn. */
/** `folder` names the folder to open on (a chat folder from an old Chats link); `quiet` draws the Inbox without opening a table (a chat is on screen over it). */
export function showInboxTabContent({ folder = '', quiet = false, isCurrent = null } = {}) {
    const view = document.getElementById('inbox-view');
    if (!view || (isCurrent && !isCurrent())) return;
    reportInboxOpened();
    if (!isCloud() || nativeInbox()) {
        const local = document.getElementById('inbox-local');
        if (local) local.hidden = false;
        return importOnce('./inbox_sidebar.js').then(m => (!isCurrent || isCurrent()) && m.showInbox({ folder, quiet, isCurrent })).catch(() => {}); // the groups, their tables and a task's or a message's page
    }
    return importOnce('./inbox_frame.js').then(m => (!isCurrent || isCurrent()) && m.showInboxFrame(view)); // the hub's page in a frame: lazy (task #24151: start bytes)
}

updateInboxTab();
