/* Which view the dashboard shows (moved out of utils.js, #5065; no behaviour change). */
import { checkAgentView } from './agent_view.js';
import { setDockPage } from './dock_page.js';
import { state } from './state.js';
import { isCloud, normServer, LOCAL_SERVER } from './server_base.js';
import { builtScreen } from './phone_screens.js';
import { syncPhoneFab } from './phone_fab.js';
import { mountTopPhoneBar } from './phone_bar.js';

// Follow size changes while the current view stays open (#26540).
const syncLargeText = () => document.body.classList.toggle('large-text', parseFloat(getComputedStyle(document.documentElement).fontSize) >= 24);
if (typeof MutationObserver === 'function') new MutationObserver(syncLargeText).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

const VIEW_IDS = [
    "reef-view",
    "mobile-agent-list",
    "welcome-screen",
    "chats-empty-view",
    "live-session-view",
    "history-session-view",
    "scheduler-view",
    "group-table-view",
    "messageboard-view",
    "team-page-view",
    "workflows-view",
    "cost-dashboard-view",
    "timeline-view",
    "kanban-view",
    "docs-view",
    "servers-view",
    "inbox-view",
    "artifacts-view",
    "skills-view",
    "queue-view",
];

const VIEW_DISPLAY = {
    "reef-view": "block",
    "mobile-agent-list": "flex",
    "welcome-screen": "flex",
    "chats-empty-view": "flex",
    "live-session-view": "flex",
    "history-session-view": "flex",
    "scheduler-view": "block",
    "group-table-view": "", // its stylesheet chooses block for tables and flex for a phone Inbox frame
    "messageboard-view": "flex",
    "team-page-view": "flex",
    "workflows-view": "block",
    "cost-dashboard-view": "flex",
    "timeline-view": "flex",
    "kanban-view": "flex",
    "docs-view": "block",
    "servers-view": "block",
    "inbox-view": "flex",
    "artifacts-view": "flex",
    "skills-view": "block",
    "queue-view": "block",
};

const FULL_WIDTH_VIEWS = new Set([
    "timeline-view",
    "kanban-view",
    "servers-view",
    "inbox-view",
    "artifacts-view",
]); // not skills-view or queue-view: the Skills Store has its sidebar (#12997)

let _viewChanges = 0;
const shownHooks = [];

/** fn(viewId) runs after every showView. */
export function onViewShown(fn) { shownHooks.push(fn); }

/** How many times showView has run: a view that loads asynchronously compares it to tell whether another view was shown meanwhile. */
export function viewChanges() { return _viewChanges; }

/** Build the welcome screen from its template (once). A phone shows the agent list as its home and never builds it (#4497); a wide window builds it at start. */
export function buildWelcome() {
    const host = document.getElementById('welcome-screen');
    const tpl = document.getElementById('welcome-template');
    if (!host || !tpl) return false;
    host.appendChild(tpl.content.cloneNode(true));
    tpl.remove();
    document.dispatchEvent(new CustomEvent('coral:welcome-built'));
    return true;
}

export function showView(activeId) {
    mountTopPhoneBar(); // the page's one phone bar (built once; css draws it only on a phone)
    _viewChanges++;
    state.atWelcome = activeId === 'welcome-screen'; // the welcome page is on screen: no agent row is the selected one (session_rows.js, #10035)
    if (activeId === 'welcome-screen') buildWelcome();
    for (const id of VIEW_IDS) {
        const el = document.getElementById(id);
        if (el) el.style.display = id === activeId ? VIEW_DISPLAY[id] : "none";
    }
    const layout = document.querySelector('.layout');
    if (layout) layout.classList.toggle('sidebar-hidden', FULL_WIDTH_VIEWS.has(activeId) && !(activeId === 'inbox-view' && !isCloud())); // the Inbox has its pane except as the hub's frame (#7472)
    document.body.classList.toggle('live-session-active', activeId === 'live-session-view');
    document.body.classList.toggle('agent-home-active', activeId === 'mobile-agent-list');
    document.body.classList.toggle('team-page-active', activeId === 'team-page-view'); // a phone's team page is a drill-down with its own bar (#11239 slice B): the page's top pill is not drawn
    const screen = builtScreen(activeId, document.body.getAttribute('data-nav-tab') || '', document.body.dataset.phonePage || ''); // the phone's navigation model (#11236): the screen's declared nav slot says whether the bottom bar shows and which slot is lit (phone_screens.js)
    document.body.classList.toggle('phone-nav-on', !!screen?.nav);
    if (screen) document.body.dataset.phoneType = screen.type; else delete document.body.dataset.phoneType;
    syncLargeText();
    syncPhoneFab(screen && screen.fab); // the + of a top-level list page: its kind and its menu (phone_fab.js)
    for (const it of document.querySelectorAll('.phone-nav-slot[data-phone-nav]')) { const on = !!screen && screen.nav === it.dataset.phoneNav; it.classList.toggle('active', on); if (on) it.setAttribute('aria-current', 'page'); else it.removeAttribute('aria-current'); } // the phone's Agents page has its own top bar in its header (#11096)
    // Which CLI the agent page on screen is, for the lines that are about one CLI only (the "Claude is not signed in" line, #6070): its type, or "remote" for an agent on another computer or seen through
    // Coral Hub (this computer's CLI says nothing about it); empty off an agent's page. Plain CSS reads it, so no listener is needed at startup.
    const open = activeId === 'live-session-view' ? state.currentSession : null;
    const cli = !open || open.type !== 'live' || !open.agent_type ? '' : (isCloud() || normServer(open.server) !== LOCAL_SERVER) ? 'remote' : open.agent_type;
    if ((document.body.getAttribute('data-agent-cli') || '') !== cli) document.body.setAttribute('data-agent-cli', cli); // (written only when it changes: the startup sequence does not gain a write)
    setDockPage(activeId); // the right sidebar follows the kind of page: its tabs and its own open state (#4539)
    for (const fn of shownHooks) fn(activeId); // the way back from an item to its group's table follows the view (sidebar_groups.js, #7443)
    document.dispatchEvent(new CustomEvent('coral:view-shown', { detail: activeId })); // for a module that must not import this one (launch_cards.js: the Home goal card's teams read, #13109)
    checkAgentView(); // the agent's pollers and terminal socket follow whether its page is on screen (#3719)
}
