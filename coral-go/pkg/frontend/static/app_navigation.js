/* Dashboard tab navigation and the home view. */

import { isPhoneLayout } from './phone_layout.js';
import { clearPhonePageName } from './phone_bar.js';
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { urlSearchFor } from './search_filters.js';
import { showSidebarPane } from './sidebar.js';
import { note, currentRoute, routeSeq } from './nav.js';
import { liveRoute, keyRoute } from './routes.js';
import { showView, viewChanges } from './utils.js';
import { syncMobileAgentList } from './mobile.js';
import { sessionServer } from './server_base.js';
import { refreshGroupTable } from './sidebar_groups.js';
import { loadAutomations, loadCostDashboard, loadDocs } from './lazy_panels.js';
import { isCloud, nativeInbox } from './server_base.js';
import { getHistoryPage } from './history_state.js';
import { loadHistoryFiltered } from './history_filters.js';
import { historyRoute } from './history_source.js';
import { stopCostDashboard } from './app_panels.js';

let _navGeneration = 0;

export function switchNavTab(tab, opts = {}) {
    clearPhonePageName(); // a page the phone bar opened inside a view (its Tasks) is over once another tab is chosen (#11401)
    // The Chats tab is the Inbox's chat folders (#7776) on a local Coral: an old link, a shortcut or a Back to the chats opens the Inbox on the folder (All chats unless one is named), and an open chat shows under the Inbox. The hub keeps its Chats tab.
    // The Hub's native Inbox (Goal #100, nativeInbox()) is the same: its Chats and Board tabs are gone from the top bar, so a link, a shortcut or Back to either opens the Inbox (the chat folders, or the Boards folder).
    const routeTab = tab, toBoards = tab === 'board' && nativeInbox(), chatsInInbox = (tab === 'history' && (!isCloud() || nativeInbox())) || toBoards;
    if (toBoards) opts = { ...opts, folder: 'chats-group' };
    // The Inbox tab chosen while the Inbox already shows one of its pages (a goal, a task, a file): back to the Inbox's front door, Needs you, not the same page again (#16633). A link or Back (fromHistory) and a named folder keep their own way.
    if (routeTab === 'hub-inbox' && !opts.fromHistory && !opts.initial && !opts.folder && document.body.getAttribute('data-nav-tab') === 'hub-inbox' && document.getElementById('inbox-page') && !document.getElementById('inbox-page').hidden && !nativeInbox()) opts = { ...opts, folder: 'needs' };
    if (chatsInInbox) tab = 'hub-inbox';
    // A panel that loads on first use (lazy_panels.js) shows its view only if
    // nothing else was selected or shown while it loaded. Once loaded it shows at once.
    const generation = ++_navGeneration;
    const ifHere = (p, f, v = viewChanges()) => p.then(m => generation === _navGeneration && v === viewChanges() && f(m), () => {});
    const showWhenLoaded = (load, fn) => load.module ? load.module[fn]() : ifHere(load(), m => m[fn]());
    // Clean up any active cost dashboard timer when leaving tokens tab
    stopCostDashboard();
    if (tab !== 'servers') importOnce('./servers_tab.js').then(m => m.leaveServersTab());
    state.stopQueue?.(tab); // the lazy Queue owns its leave-tab guard and polling (#24413)
    if (tab !== 'automations') state.stopWorkflowPoll?.(); // stop workflow run polling when leaving Automations (#28947)
    // The URL follows the tab (#3532): a tab the user chose is a history entry. Servers writes its
    // own (it can carry a server); the board tab names no board, so it keeps the URL.
    const TAB_ROUTE = { agents: 'agents', history: 'chats', automations: 'automations', tokens: 'analytics', docs: 'docs', skills: 'skills', queue: 'queue' };
    if (!opts.fromHistory && TAB_ROUTE[routeTab]) {
        const cur = currentRoute();
        const route = tabRoute(routeTab, TAB_ROUTE[routeTab]);
        if (!cur || cur.view !== route.view || cur.id !== route.id || cur.server !== route.server || cur.sub !== route.sub && route.view === 'analytics') note(route);
    }

    // Toggle sidebar visibility — full-width views hide the sidebar
    const fullWidthTabs = new Set(['servers', 'artifacts', 'skills', ...(isCloud() ? ['hub-inbox'] : [])]); // Workflows, Analytics and the Inbox have their sidebars (#7471, #7473, #7472), except where the hub serves the Inbox as a frame
    const layout = document.querySelector('.layout');
    if (layout) layout.classList.toggle('sidebar-hidden', fullWidthTabs.has(tab));

    // Update the nav buttons: page navigation, so the current one is aria-current="page".
    if (!opts.initial) document.querySelectorAll('.top-nav-tab').forEach(btn => { btn.classList.remove('active'); btn.removeAttribute('aria-current'); }); // the startup default marks none: the start route's tab is marked by startNav (#11612)
    if (document.body.getAttribute('data-nav-tab') !== tab) document.body.setAttribute('data-nav-tab', tab); // what a page-scoped note (the Claude sign-in line) follows
    const activeTab = document.getElementById(`nav-tab-${tab}`);
    if (activeTab && !opts.initial && !opts.noMark) { activeTab.classList.add('active'); activeTab.setAttribute('aria-current', 'page'); }

    // The sidebar shows the pane of the tab (its header, list and pinned action: sidebar.js)
    showSidebarPane(tab);

    // Switch main view based on tab
    if (tab === 'board') {
        importOnce('./message_board.js', 'the message board').then(m => m.showMessageBoardProjects());
    } else if (tab === 'automations') {
        document.getElementById('scheduler-view')?.removeAttribute('data-phone-item'); // a phone opens Automations on its list
        showView('scheduler-view');
        if (loadAutomations.module) loadAutomations.module.showAutomationsTab(); else ifHere(loadAutomations(), m => m.showAutomationsTab());
    } else if (tab === 'docs') {
        showWhenLoaded(loadDocs, 'showDocsTab');
    } else if (tab === 'servers') {
        showView('servers-view');
        if (!opts.fromHistory) note(opts.focusId ? { view: 'servers', id: opts.focusId } : { view: 'servers' });
        importOnce('./servers_tab.js').then(m => m.showServersTabContent(opts.focusId));
    } else if (tab === 'hub-inbox') {
        // The hub's /inbox page in a frame where the hub serves the dashboard, the dashboard's own Inbox (Needs you, Saved for later) on every other Coral (#4811); the tab writes no address of its own.
        const chatOpen = chatsInInbox && state.currentSession && state.currentSession.type === 'history';
        showView(chatOpen ? 'history-session-view' : 'inbox-view');
        const seq = routeSeq(), isCurrent = () => generation === _navGeneration && seq === routeSeq();
        state.inboxNavCurrent = isCurrent;
        state.inboxShowing = importOnce('./inbox_tab.js').then(m => isCurrent() && m.showInboxTabContent({ folder: opts.folder || (chatsInInbox ? state.inboxFolder?.key || 'chats' : ''), quiet: chatOpen || opts.quiet, isCurrent })); // quiet: its folders only, no table and no address (a team page opens over it, #22446); the route waits for it
    } else if (tab === 'skills') {
        // The Skills Store: the Operator's list, the approval view and Import (skills_tab.js), local Coral only; it writes its own address.
        showView('skills-view');
        ifHere(importOnce('./skills_tab.js'), m => m.showSkillsTab({ id: opts.skillId, folder: opts.skillFolder }));
    } else if (tab === 'queue') {
        // The resource queue of this computer or a linked one (queue_tab.js, #16030), local Coral only; it writes the address above.
        showView('queue-view');
        ifHere(importOnce('./queue_tab.js'), m => m.showQueueTab());
    } else if (tab === 'artifacts') {
        // The hub's /artifacts page in a frame (artifacts_tab.js), the Inbox's way; the tab writes no address of its own.
        showView('artifacts-view');
        importOnce('./artifacts_tab.js').then(m => m.showArtifactsTabContent());
    } else if (tab === 'tokens') {
        showWhenLoaded(loadCostDashboard, 'showCostDashboard');
    } else if (tab === 'history') {
        // History is populated by the background indexer, so the cached list may
        // have changed while another tab was active. Refresh it whenever the
        // user returns while preserving the current page and filters.
        loadHistoryFiltered();
        showView(state.currentSession && state.currentSession.type === 'history' ? 'history-session-view' : 'chats-empty-view');
    } else if (tab === 'agents' && state.selectedTeam && !opts.fromHistory) {
        // The team page that was on screen when another tab was chosen is the Agents tab's page again, on the tab it was on (the Inbox and back no longer drops to Home, #10008)
        if (!document.getElementById('team-page-view')?.getClientRects().length) window.openTeamPage?.(state.selectedTeam, { tab: state.lastTeamTab, silent: true }); // the address was written above; a team page already on screen stays as it is (its tab is the one it is on, not the one it was last left on)
    } else if (tab === 'agents' && isPhoneLayout()) {
        syncMobileAgentList();
        showView('mobile-agent-list');
    } else if (tab === 'agents') {
        // Restore previously selected session or show welcome
        showView(state.currentSession && state.currentSession.type === 'live' ? 'live-session-view' : 'welcome-screen');
    }
    // A tab with groups that shows its empty page opens on its first group's table (sidebar_groups.js)
    if (tab === 'history') refreshGroupTable(tab); // Automations opens its folder itself (automations.js)
}

function tabRoute(tab, view) {
    const cur = state.currentSession;
    if (tab === 'agents' && state.selectedTeam && !state.teamInInbox) return keyRoute('team', state.selectedTeam); // a team on screen in the Inbox is the Inbox's: Agents opens its own home
    if (tab === 'agents' && cur && cur.type === 'live' && !isPhoneLayout()) return liveRoute(sessionServer(cur), cur.session_id);
    if (tab === 'tokens' && !isPhoneLayout() && state.analyticsView !== 'overview') return { view, sub: state.analyticsView }; // the page that was open (a phone starts at the list)
    if (tab === 'history') return historyRoute(cur?.type === 'history' ? cur.name : null, currentChatsQuery());
    return { view };
}

export function currentChatsQuery() {
    return urlSearchFor(getHistoryPage(), '').replace(/^\?/, '');
}

export function showHome() {
    showView(isPhoneLayout() ? "mobile-agent-list" : "welcome-screen");
    // Deselect sidebar items: the welcome page replaces the open chat, so its row is no longer the selected one (the list's rows are .session-group-item since the one-line rows; the old selector matched none, #10035)
    document.querySelectorAll('.sidebar .session-item.active, .sidebar .session-item.selected, .sidebar .session-group-item.active').forEach(el => {
        el.classList.remove('active', 'selected', 'list-row-current');
        if (el.getAttribute('aria-current') === 'true') el.removeAttribute('aria-current');
    });
}
