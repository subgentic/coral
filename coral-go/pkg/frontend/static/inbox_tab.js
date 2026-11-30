import './board_fetch.js'; // shared retry-safe route helpers used statically by the lazy board views
import './inbox_servers.js'; // source helpers shared by lazy Inbox filters and lists
import { needsYou, askedRow } from './asked_before_restart.js';
import { unrecordedItem } from './waiting.js';
import { countUnread } from './needs_unread.js';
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
import { isCloud, nativeInbox, nativeNeeds, sessionServer } from './server_base.js';
import { importOnce } from './import_once.js';
import { markReady } from './ready.js';
import { resolveSessionIdentity, sessionStateInfo, askWords } from './session_state.js';
import './safe_markdown.js'; // the shared Inbox renderer's wrapper: the lazy Inbox modules import it, and a lazy module imports only what loads at startup (import_hygiene)

const INBOX_URL = '/inbox';
document.addEventListener('coral:reviews-changed', e => { countsRefresh?.(!e.detail?.countsUnchanged); updateInboxTab(); });
onProposalsChanged(updateInboxTab); // what agents asked to add and wait for the Operator's approval is a Needs you row (#11389)
onRunsChanged(updateInboxTab); // a failed run nobody has opened is a Needs you row (#9296)
onOperatorAsksChanged(updateInboxTab); // a question an agent asked the Operator is a Needs you row (#11417)
document.addEventListener('coral:asked-dismissed', updateInboxTab); // a question asked before Coral restarted leaves Needs you (#10368)
document.addEventListener('coral:question-read', updateInboxTab); // a question opened (or marked unread) leaves (or rejoins) the count, as its row's New tag does (#22675)
document.addEventListener('coral:welcome-changed', updateInboxTab); // a welcome item done, dismissed or hidden redraws Needs you (#11443)

/** How many agents are waiting for input right now, from the feed's list. */
export function waitingCount() {
    return countUnread((state.liveSessions || []).filter(needsYou).map(askedRow)) + !!unrecordedItem(state.liveSessions); // the rows the list draws (askedRow), through the list's own unread rule (#22675); the agents held until recorded are one item (#11415)
}
/** The questions to the Operator, as the rows the list draws (an opened one is listed without New, so it is not counted: #22675). */
const unreadAsks = () => countUnread(operatorAsks().map(a => ({ operatorAsk: a, server: a.server })));

/** The ONE number of unread things that need the person (every row it counts carries the list's New tag, #22675): the tab's badge, the sidebar's Needs you count and the page header all read it, so they cannot disagree (#15380 D). Each source is counted with the list's isNeedsUnread (needs_unread.js): the questions and agents here, the files in unreadReviewItems (the server's count applies the same rule, needsYouFileV), the goal items set by the sidebar; a failed run, a proposal, a skill, a grant or a welcome item has no read state, so its row is always New. Only what is live is counted: rows kept from a computer that is offline are shown, not counted (#15380 C). */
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
        countsRefresh = force => m.refreshCounts(force).then(changed => { if (changed) updateInboxTab(); }).catch(() => {});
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
    const reviewCount = reviewAttentionCount();
    const n = needsCount(reviewCount.value);
    const text = n > 99 ? '99+' : n ? `${n}${reviewCount.complete ? '' : '+'}` : ''; // "5", or "5+" when more are not read yet: the same number as the title, the strip and the sidebar (#17450)
    // Only what changed is written (nav_tabs.js redraws on any change).
    for (const counter of [badge, document.getElementById('phone-nav-inbox-badge')]) {
        if (!counter) continue;
        if (counter.textContent !== text) counter.textContent = text;
        if (counter.hidden !== (n === 0)) counter.hidden = n === 0;
    }
    const label = n ? `Inbox, ${n}${reviewCount.complete ? '' : '+'} ${state.grantN || _hooks.extra?.() || reviewCount.value || failedUnread().length || operatorAsks().length ? 'need your attention' : 'waiting for input'}` : reviewCount.complete ? null : 'Inbox, attention count incomplete';
    if (tab.getAttribute('aria-label') !== label) { if (label) tab.setAttribute('aria-label', label); else tab.removeAttribute('aria-label'); }
    setInboxCount('needs', n);
    tellAttention(n);
    if (n > 0 && !document.hidden) {
        const oldest = oldestWaiting();
        if (Date.now() - oldest >= 5 * 60 * 1000) importOnce('./alerts_offer.js').then(m => m.offerAlertsAgain(oldest));
    }
    _hooks.goals?.(); // goals that moved (a goal finished) are read again, at most every 30 s and not in a hidden tab: the age tick no longer reads them
    _hooks.needs?.(); // the Needs you rows, once the sidebar is loaded and while the Inbox is on screen
    announceNewlyWaiting(tab);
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

let _announced = null; // the agents that were waiting at the last look (null before the first)
const waitingKey = s => `${sessionServer(s)}|${s.session_id}`;
/** A screen reader hears who has just started waiting, once each (#4926): "<agent> needs you: <why>" in a polite live region of the Inbox. Only an agent that was not waiting at the last look is new, so a redraw of
 *  the list, a refresh of the same agents, or the page loading with agents already waiting says nothing. It speaks only while the Inbox is on screen: elsewhere the toast ("needs input") and the tab's badge
 *  carry it, and a second voice for the same agent would only repeat it. The look is kept up while the Inbox is not shown, so what waited meanwhile is in the list but not announced when it is opened. */
function announceNewlyWaiting(tab) {
    const rows = (state.liveSessions || []).filter(needsYou).map(askedRow);
    const now = new Set(rows.map(waitingKey));
    const before = _announced;
    _announced = now;
    if (!before) return;
    const live = document.getElementById('inbox-live');
    const shown = live && tab.classList.contains('active') && !document.getElementById('inbox-local')?.hidden;
    const fresh = rows.filter(s => !before.has(waitingKey(s)));
    if (!shown || !fresh.length) return;
    const span = document.createElement('span'); // a new node each time: the same words for the same agent waiting again are said again
    span.textContent = fresh.map(s => `${resolveSessionIdentity(s)} needs you: ${needsWords(s)}`).join('. ');
    live.replaceChildren(span);
}

/** What a Needs you row says an agent waits for, in one string: the state's words, then the agent's own ask when it has one (the same words as the row's two lines, so the announcement never differs from the row). */
const askOf = s => askWords(s.waiting_summary);
const needsWords = s => { const why = sessionStateInfo(s).label, ask = askOf(s); return ask && ask !== why ? `${why}. ${ask}` : why; };

export { askOf };

/** Which group of the dashboard's own Inbox a caller wants on screen (the Saved folder is brought up the same way): the Inbox's sidebar opens it. */
/** The group the Inbox opens on, named before the tab is switched to, so no frame shows the last group first (the bookmark opens the Inbox on Saved, #7431). */
export function rememberInboxGroup(name) { return importOnce('./inbox_sidebar.js').then(m => m.rememberGroup(name)); }
export function selectInboxTab(name) { return importOnce('./inbox_sidebar.js').then(m => m.openInboxGroup(name)); }
/** Words put in the open folder's search and run (the sidebar's Search all chats opens All chats this way, #10263). */
export function searchInboxFolder(text) { return importOnce('./inbox_sidebar.js').then(m => m.setInboxSearch(text)); }

/** Called by switchNavTab('hub-inbox'): where the hub serves the dashboard the page is loaded the first time the tab is shown, and kept after; elsewhere the dashboard's own Inbox is drawn. */
/** `folder` names the folder to open on (a chat folder from an old Chats link); `quiet` draws the Inbox without opening a table (a chat is on screen over it). */
export function showInboxTabContent({ folder = '', quiet = false } = {}) {
    const view = document.getElementById('inbox-view');
    if (!view) return;
    reportInboxOpened();
    if (!isCloud() || nativeInbox()) {
        const local = document.getElementById('inbox-local');
        if (local) local.hidden = false;
        importOnce('./inbox_sidebar.js').then(m => m.showInbox({ folder, quiet })).catch(() => {}); // the groups, their tables and a task's or a message's page
        return;
    }
    if (document.getElementById('inbox-frame')) return;
    // Made here, not in the page: a page that never shows the tab (a hub visit that stays on Agents) carries no empty frame.
    const frame = document.createElement('iframe');
    frame.id = 'inbox-frame';
    frame.className = 'inbox-frame';
    frame.dataset.coralHook = 'inbox-frame';
    frame.setAttribute('aria-label', 'Inbox'); // a title would be a tooltip over the content
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('allow', ''); // no camera, microphone, geolocation or other powerful features
    frame.addEventListener('load', () => markReady('hubFrameLoaded'), { once: true }); // window.__coralReady (#12124)
    frame.setAttribute('src', INBOX_URL);
    view.append(frame);
}

updateInboxTab();
