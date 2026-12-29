import { openTask } from './task_navigation.js';
const { noteBack, putBack } = await importOnce('./back_place.js'); // the list's place for Back (task #26991)
import { menuMove } from './menu_keys.js';
/* The team page (#7453, UI/UX's one team page): the page a team's row opens. Its header (the team's name and ONE status, Add agent and More) and its tab strip (Goals, Messages, Tasks, Agents, Artifacts, Knowledge, Settings) never move; under them
 * is the tab's table or an item's page (a goal's, a task's) with a link back that returns the focus to the row; documents open in the detail pane on the right (detail_pane.js). The address follows: /team/<name>/<tab>[/<n>].
 * This module is the shell: each tab's own panel is built the first time the tab is opened by its own module (goals_view.js, team_tasks_page.js, team_artifacts_page.js); Messages is the board's own column moved in (message_board.js),
 * and Agents, Knowledge and Settings are today's panels of the right dock moved in, until their own builds (stage 3 of #7453). Lazy: loaded by openTeamPage (lazy_panels.js). */
import { state } from './state.js';
import { showSidebarPane } from './sidebar.js';
import { keyLabel, splitKey, boardFetch, teamFetch, isCloud, teamWorkDir, inTeam } from './server_base.js';
const { wakingSince, stopWaking } = await importOnce('./team_waking.js'); // lazy like this file (the Wake action loads it too)
import { showView } from './utils.js';
import { loadStyles } from './lazy_styles.js';
import { note, go, currentRoute } from './nav.js';
import { keyRoute, routeKey, parse, TEAM_TABS, BOARDS_FOLDER } from './routes.js';
import { importOnce } from './import_once.js';
import { scrollBehavior } from './motion.js';
import { refreshTeamAvailability, pollTeamAvailability } from './team_availability.js';
import { pollEvery } from './overload.js';
import { onViewShown } from './view_switch.js';
import { setPreviewSession } from './preview_pane.js';
import { renderLiveSessions } from './render.js';
import { watchScrollCue } from './scroll_cue.js';
import { isPhoneLayout, PHONE_QUERY } from './phone_layout.js';
const { isArchived, openGoalCount, shownAgentCount } = await importOnce('./archived_teams.js');
await loadStyles('team_archived.css');
await loadStyles('team_phone_compact.css');
await loadStyles('team_tabs.css'); // the tab strip's steady widths (count room, no width animation): not at start (page_weight), loaded with the page before the strip is built (#15494)
const { revealInStrip } = await importOnce('./strip_reveal.js'); // a part of the team page's group: loaded with it
const { closeDetailPane } = await importOnce('./detail_pane.js'); // a lazy module loads the others it needs through importOnce, so a failed load is retried
const { el } = await importOnce('./team_table.js');
const { copyForAgent } = await importOnce('./agent_copy_button.js'); // the More menu's Copy for an agent (#15993; the robot beside the name is gone)
const { drawStartupWaits } = await importOnce('./team_startup_waits.js');
const { quietFocus } = await importOnce('./quiet_focus.js');

const PHONE_MORE = ['artifacts', 'knowledge', 'messages', 'activity', 'branches', 'linked']; // Below 640px Artifacts joins the existing overflow tabs (#26219); wider layouts retain their original primary tabs.
const LABEL = { goals: 'Goals', needs: 'Needs you', messages: 'Board', activity: 'Activity', tasks: 'Tasks', agents: 'Agents', artifacts: 'Artifacts', knowledge: 'Knowledge', branches: 'Branches', linked: 'Linked teams' };
const S = { team: '', inbox: false, tab: 'goals', item: null, counts: {}, built: false, countSeq: 0, navSeq: 0, noGoal: false }; // noGoal: the next Tasks tab opens filtered to the tasks that serve no goal (the Goals table's last row, #7717)
const $ = (id) => document.getElementById(id);

// A team no board has (a mistyped /team/<name>, #8848): the page says so and offers the way back, with none of a team's tabs, New goal or Add agent. Asked once per team of the page's life, with the same rule as
// the Artifacts route's 404 (#8821: BoardKnown), so a new empty team that exists keeps its page; a probe that fails (offline, a computer that does not answer) leaves the page as it was.
const missing = new Map(); // team key -> true (no such team) / false
export async function teamIsMissing(team) {
    if (missing.has(team)) return missing.get(team);
    try {
        const r = await boardFetch(team, '/artifacts?limit=1');
        const gone = r.status === 404 && (((await r.clone().json().catch(() => null)) || {}).code === 'board_not_found');
        if (r.ok || gone) missing.set(team, gone);
        return gone;
    } catch { return false; }
}
function drawMissing(on) {
    $('team-page-view')?.classList.toggle('team-page-no-team', on);
    const box = $('team-page-missing'); if (!box) return;
    box.hidden = !on;
    if (on) { $('team-page-missing-line').textContent = `No team named ${splitKey(S.team).name}`; }
}

const currentTeamPage = () => (S.team && $('team-page-view') && $('team-page-view').style.display !== 'none' ? { team: S.team, tab: S.tab } : null);

// ── the shell ────────────────────────────────────────────────────────────

function buildOnce() {
    if (S.built) return;
    S.built = true;
    const tabs = $('team-tabs');
    for (const t of TEAM_TABS) {
        const b = el('button', 'tab team-tab'); b.type = 'button'; b.id = `team-tab-${t}`; b.dataset.tab = t;
        b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', 'false'); b.setAttribute('aria-controls', `team-panel-${t}`); b.tabIndex = -1;
        b.append(el('span', 'team-tab-label', LABEL[t]), el('span', 'tab-count team-tab-count'));
        b.addEventListener('click', () => { goTab(t, { focus: false, user: true }); });
        tabs.append(b);
    }
    buildTabsMore(tabs);
    drawTabEdges = watchScrollCue(tabs);
    let phone = isPhoneLayout();
    window.addEventListener('resize', () => { const changed = phone !== isPhoneLayout(); phone = isPhoneLayout(); drawCounts(); syncTabsMore(); syncTabStop(); revealInStrip(tabs, $(`team-tab-${S.tab}`)); drawTabEdges(); if (changed && S.tab === 'linked' && !S.item && currentTeamPage()) fillTab('linked'); });
    let stripW = tabs.clientWidth; tabs.addEventListener('scroll', () => { if (tabs.clientWidth === stripW && Math.abs(tabs.scrollLeft - (tabs._revealedTo ?? tabs.scrollLeft)) > 1) tabs._moved = true; }, { passive: true });
    const ro = new ResizeObserver(() => { if (!tabs.isConnected) { ro.disconnect(); return; } const w = tabs.clientWidth; if (w === stripW || tabs._moved) { stripW = w; return; } stripW = w; revealInStrip(tabs, $(`team-tab-${S.tab}`)); }); ro.observe(tabs); // the strip's width changes when the page does (a turned phone, the text size): it rests on a tab's edge at its new width, unless a person has scrolled it since the last reveal (#18906); the Show more tabs arrow keeps its room while tabs wait past the strip's end, so it never changes the width itself (#18972); the observer is let go with the strip
    tabs.addEventListener('keydown', (e) => {
        const list = [...tabs.querySelectorAll('[role=tab]')].filter(b => b.getClientRects().length), i = list.indexOf(document.activeElement); // a phone's tabs behind More are not in the row
        if (i < 0) return;
        const to = { ArrowRight: (i + 1) % list.length, ArrowLeft: (i - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        list[to].focus();
        goTab(list[to].dataset.tab, { focus: true, user: true }); // selection follows focus
    });
    $('team-page-health').addEventListener('click', () => { goTab('needs', { user: true }); });
    $('team-page-missing-back')?.addEventListener('click', () => { go({ view: 'agents' }); });
    $('team-page-back-agent')?.addEventListener('click', backToAgent);
    $('team-page-bar-back')?.addEventListener('click', () => { if (backTo) backToAgent(); else go(cameFrom ? (u => parse(u.pathname, u.search))(new URL(cameFrom, location.origin)) : { view: 'agents' }); }); // a phone's bar arrow: back to the agent it came from, else to the agent list (#11239)
    $('team-page-add-agent').addEventListener('click', () => { window.showAddAgentToBoard?.(S.team, teamDir()); });
    const search = el('button', 'btn btn-icon team-page-search'); search.id = 'team-page-search'; search.type = 'button'; search.setAttribute('aria-label', 'Search this team tab'); search.setAttribute('aria-expanded', 'false');
    search.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></svg>';
    search.addEventListener('click', () => { const on = $('team-page-view').classList.toggle('team-search-open'); search.setAttribute('aria-expanded', String(on)); if (on) $('team-page-view').querySelector('.team-panel:not([hidden]) input[type="search"], .team-panel:not([hidden]) .list-bar-search')?.focus(); });
    $('team-page-actions').append(search);
    buildMore();
    syncStop();
    // A click or a tap that opens a page or the pane puts the focus on its heading by script: no ring for a pointer, the ring for a key (the dialogs' rule, quiet_focus.js).
    $('team-page-view').addEventListener('click', () => quietFocus($('team-page-view')), true);
}

/** A phone's tab row: the first four tabs, Goals, Agents, Tasks and Artifacts, then More (Knowledge, Board, Settings behind it): the row never scrolls sideways (the audit's point 5, #8572). The More button sits beside the tab list, not in it (it is a menu button, not a tab); on a desktop it is not drawn. */
function buildTabsMore(tabs) {
    const row = el('div', 'team-tabs-row'); row.id = 'team-tabs-row';
    tabs.replaceWith(row); row.append(tabs);
    const b = el('button', 'tab team-tab team-tab-more'); b.type = 'button'; b.id = 'team-tab-more';
    b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-controls', 'team-tabs-more-menu'); b.setAttribute('aria-label', 'More tabs');
    b.append(el('span', 'team-tab-label', 'More'));
    const menu = el('div', 'menu team-more-menu team-tabs-more-menu'); menu.id = 'team-tabs-more-menu'; menu.hidden = true; menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'More tabs');
    for (const t of PHONE_MORE) {
        const m = el('button', 'menu-item'); m.type = 'button'; m.setAttribute('role', 'menuitem'); m.dataset.tab = t;
        m.append(el('span', 'team-more-label', LABEL[t]), el('span', 'tab-count team-tab-count'));
        menu.append(m);
    }
    row.append(b, menu);
    const next = el('button', 'team-tabs-next'); next.type = 'button'; next.id = 'team-tabs-next'; next.setAttribute('aria-label', 'Show more tabs'); // a tappable cue at the strip's end while tabs wait past it (css, off the strip's data-more); it replaces the end chevron then (#17816)
    next.addEventListener('click', () => { tabs._moved = true; /* a person's scroll, even before its first scroll event: the strip is not put back by a width change (#18963) */ tabs.scrollBy({ left: tabs.clientWidth * 0.7, behavior: scrollBehavior() }); });
    b.before(next); // beside the scrolling strip, before More: a tab never lies under it (#18867)
    for (const [side, glyph] of [['start', '‹'], ['end', '›']]) {
        const cue = el('span', `team-strip-edge team-strip-edge-${side}`, glyph);
        cue.setAttribute('aria-hidden', 'true'); row.append(cue);
    }
    b.addEventListener('click', async () => { syncTabsMore(); (await importOnce('./menu_button.js')).toggleMenu(b); }); // its keys (arrows, Escape, Tab) and outside click are the shared menu's
    menu.addEventListener('click', (e) => {
        const m = e.target.closest('[data-tab]'); if (!m) return;
        importOnce('./menu_button.js').then(x => x.closeMenus());
        goTab(m.dataset.tab, { focus: false, user: true }).then(() => $('team-tab-more')?.focus()); // the tab is not on a phone's row: the keyboard stays on More
    });
}

/** More follows the page: it is the current tab (underlined, named for it, in its words and for a screen reader) while one of its tabs is open, and its items carry the counts of their tabs. */
function syncTabsMore() {
    const b = $('team-tab-more'); if (!b) return;
    const here = PHONE_MORE.includes(S.tab) && (S.tab !== 'artifacts' || innerWidth < 640) && !S.item ? S.tab : '';
    b.classList.toggle('is-current', !!here);
    const word = b.querySelector('.team-tab-label'); if (word) word.textContent = here ? (here === 'linked' ? 'Linked' : LABEL[here]) : 'More'; // the open tab's own name (Board, Knowledge) while one behind More is open, so the row names where the person is (#10759)
    b.setAttribute('aria-label', here ? `${LABEL[here]}, more tabs` : 'More tabs');
    for (const m of document.querySelectorAll('#team-tabs-more-menu [data-tab]')) {
        m.hidden = m.dataset.tab === 'artifacts' && innerWidth >= 640;
        const c = document.querySelector(`#team-tab-${m.dataset.tab} .team-tab-count`), mine = m.querySelector('.team-tab-count');
        mine.textContent = c ? c.textContent : ''; mine.hidden = !c || c.hidden || !c.textContent;
        m.setAttribute('aria-current', m.dataset.tab === here ? 'true' : 'false');
        if (m.dataset.tab !== here) m.removeAttribute('aria-current');
    }
}

/** The folder the team works in: where an agent added to it starts. */
function teamDir() { return teamWorkDir(state.liveSessions, S.team); } // by the team's key: a team on another computer is "@server/name" and its sessions say the bare name (#9970)

// More: the board's own actions (Export, Pause, Select, Delete), moved here from the board view's hidden holder (message_board.html) while this page is on screen (they keep their ids and their handlers).
let moreOpen = false;
/** The team's settings, in a popout over the page (#8853): the header's Settings button and its phone More item. */
function openSettings() { importOnce('./team_settings_modal.js').then(m => m.openTeamSettings(S.team)).catch(e => console.error('team settings', e)); }

/** Stopping a team: one menu, the same words and the same actions as the team's row in the sidebar (Sleep team or Wake team, Reset team, Stop agents; the last two apart, each asks first). A wide header has the Stop button; a phone's has the same items in More (#10008, Beta Tester and Mobile tester). */
const teamArchived = () => isArchived(S.team) || (state.liveSessions || []).some(s => inTeam(s, S.team) && s.team_archived); // the board's archived flag (the projects list, Archive team; the live rows carry it too, #21850)
const teamAsleep = () => { const m = (state.liveSessions || []).filter(s => inTeam(s, S.team)); return m.length > 0 && m.every(s => s.sleeping); };
function stopItems() {
    const m = (state.liveSessions || []).filter(s => inTeam(s, S.team));
    const why = m.length ? '' : 'No agent of this team is running'; // a team with no live agent has nothing to put to sleep, reset or stop: say so, do not offer a button that does nothing (#10187)
    if (teamArchived()) return [{ key: 'restore', label: 'Restore team', hint: 'Brings the team back to the sidebar; its agents come back asleep', run: () => window.toggleTeamSleep?.(S.team, 'restore') }]; // an archived team has nothing to sleep, reset or stop (#17491)
    // Sleep team while any agent is awake, Wake team while any sleeps: a half-asleep team has both (#17536).
    return [
        ...[['sleep', 'Sleep team', 'Stops every agent for now; Wake team starts them again', !m.length || m.some(s => !s.sleeping)], ['wake', 'Wake team', 'Starts the sleeping agents again', m.some(s => s.sleeping)]].filter(x => x[3]).map(([mode, label, hint]) => ({ key: mode, label, hint, why, run: () => window.toggleTeamSleep?.(S.team, mode) })),
        { key: 'reset', label: 'Reset team (clear context)', hint: 'Clears every agent\'s context; each starts in a new chat', why, run: () => window.resetTeam?.(S.team) },
        { key: 'archive', label: 'Archive team', hint: 'Puts the team away; nothing is deleted. Restore team brings it back', run: () => window.toggleTeamSleep?.(S.team, 'archive') },
        { key: 'kill', label: 'Stop agents', hint: 'Ends every agent now; their chats stay in History', danger: true, why, run: () => window.killBoard?.(S.team) },
    ];
}
/** The team's stop items, last in More under a line (labels follow the team: asleep or not; #15856: Stop agents is no longer a button of its own). */
function syncStop() {
    const host = $('team-page-more-menu'); if (!host) return;
    const items = stopItems(), drawn = JSON.stringify(items.map(i => [i.key, i.label, i.hint, i.why, i.danger])), del = $('mb-delete-btn');
    const removeLast = del?.parentElement === host, tail = removeLast ? del.previousElementSibling : host.lastElementChild;
    if (host.dataset.stopItems === drawn && tail?.dataset.stop === items.at(-1).key && !(removeLast && del.nextElementSibling)) return; // the status is read many times a second on a busy team: the same items, still last, stay (task #26982)
    host.dataset.stopItems = drawn;
    for (const old of host.querySelectorAll('[data-stop], .team-more-stop-sep')) old.remove();
    const r = el('hr', 'overflow-menu-divider team-more-stop-sep'); r.dataset.stop = 'sep'; host.append(r);
    for (const it of items) {
        const b = el('button', `menu-item team-more-stop${it.danger ? ' menu-item-danger' : ''}`); const label = el('span', 'menu-item-text', it.label); if (it.hint && !it.why) label.append(el('span', 'menu-item-hint', it.hint)); b.append(label); b.type = 'button'; b.dataset.stop = it.key;
        if (it.why) { b.disabled = true; b.setAttribute('aria-disabled', 'true'); b.append(' ', el('span', 'overflow-menu-note', it.why)); } b.addEventListener('click', () => { if (it.why) return; importOnce('./menu_button.js').then(x => x.closeMenus()); it.run(); });
        host.append(b);
    }
    if (del && del.parentElement === host) host.append(del); // Remove team is the very last item, after Stop agents
}

function buildMore() {
    const host = $('team-page-actions');
    const b = el('button', 'btn team-page-more'); b.type = 'button'; b.id = 'team-page-more'; b.setAttribute('aria-label', 'More team actions'); // the word is More (#15856); its name says more of what, so it is not the tab strip's More tab (#10942)
    b.innerHTML = '<svg class="team-more-dots" viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="19" r="1.7"/></svg><span class="team-more-word">More</span>'; /* a phone draws the dots (#11239 slice B), a wide screen the word; the name is Actions on both */ b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-controls', 'team-page-more-menu');
    const menu = el('div', 'menu team-more-menu'); menu.id = 'team-page-more-menu'; menu.hidden = true; menu.setAttribute('aria-label', 'More team actions');
    const add = el('button', 'menu-item team-more-add', 'Add agent'); add.type = 'button'; add.id = 'team-page-more-add'; // a phone's header has one button: More, with Add agent first, then Settings
    add.addEventListener('click', () => { window.showAddAgentToBoard?.(S.team, teamDir()); });
    const settings = el('button', 'menu-item team-more-settings', 'Settings'); settings.type = 'button'; settings.id = 'team-page-more-settings';
    settings.addEventListener('click', () => { openSettings(); });
    const tpl = Object.assign(el('button', 'menu-item', 'Save as template'), { type: 'button', id: 'team-page-more-template', onclick: () => window.saveTeamFromSidebar?.(S.team) });
    const copy = el('button', 'menu-item team-more-copy', 'Copy for an agent'); copy.type = 'button'; copy.id = 'team-page-more-copy';
    copy.addEventListener('click', () => { copyForAgent('board', () => `Team \u201c${keyLabel(S.team)}\u201d, its board: run coral-board read`); });
    const context = el('p', 'menu-note team-more-context');
    menu.append(add, settings, tpl, copy, context);
    // The compact phone shell hides the Board toolbar's More; keep its actions
    // here, forwarding to the original handlers so Board paging stays the owner.
    for (const label of ['Expand all', 'Collapse all', 'Jump to first message', 'Jump to latest message']) {
        const item = el('button', 'menu-item team-more-board-search', label); item.type = 'button';
        item.dataset.tableOnly = String(label === 'Expand all' || label === 'Collapse all');
        item.addEventListener('click', () => [...document.querySelectorAll('#mb-tools .list-bar-more-menu button')].find(source => source.textContent === label)?.click());
        menu.append(item);
    }
    host.append(b, menu);
    const set = (open, { focus = false } = {}) => { moreOpen = open; menu.hidden = !open; if (open) context.textContent = [$('team-page-status')?.textContent, S.tab === 'goals' ? $('team-page-view').querySelector('.goals-require')?.title : ''].filter(Boolean).join(' · '); b.setAttribute('aria-expanded', String(open)); if (open) menu.style.setProperty('--more-max', `${Math.max(160, Math.floor(innerHeight - menu.getBoundingClientRect().top - 12))}px`); /* the room under the button: at 200% text the header is tall and the menu must scroll inside the window, not run off it (#15856) */ if (open) [...menu.querySelectorAll('button:not([hidden]):not([disabled])')].find(item => item.getClientRects().length > 0)?.focus(); else if (focus) b.focus(); };
    b.addEventListener('click', () => { if (!moreOpen) { syncStop(); for (const item of menu.querySelectorAll('.team-more-board-search')) item.hidden = S.tab !== 'messages' || (item.dataset.tableOnly === 'true' && !$('mb-messages')?.classList.contains('mb-table')); } set(!moreOpen); }); // the Stop items in it follow the team (asleep or not) each time it opens, not when it closes: nothing under the pointer moves on the click that shuts it (#16394)
    menu.addEventListener('click', (e) => { if (e.target.closest('button')) set(false); });
    document.addEventListener('keydown', (e) => { if (moreOpen && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); set(false, { focus: true }); } }, true);
    document.addEventListener('click', (e) => { if (moreOpen && !menu.contains(e.target) && !b.contains(e.target)) set(false); });
    // The menu keyboard (menu_keys.js, #16432): Up, Down, Home and End move between the items that are shown, from the button or from an item; Tab closes the menu and goes on from its button, as every other menu does.
    host.addEventListener('keydown', (e) => { // on the host: the focus is on the button, not in the menu, when the menu opens (QA2 on #16432)
        if (!moreOpen) return;
        if (e.key === 'Tab') { set(false, { focus: menu.contains(e.target) }); return; } // from a menu item, leave through More; from Add agent, let Tab reach More normally
        const list = [...menu.querySelectorAll('button:not([hidden]):not([disabled])')].filter(i => i.getClientRects().length > 0);
        const to = menuMove(e.key, list.length, list.indexOf(document.activeElement));
        if (to >= 0) { e.preventDefault(); list[to].focus(); }
    });
}
const BOARD_ACTIONS = ['mb-export-btn', 'mb-pause-btn', 'mb-select-btn', 'mb-delete-btn'];
function adoptBoardActions() {
    const menu = $('team-page-more-menu'); if (!menu) return;
    // Keep the Stop group immediately before Delete so the next status read
    // doesn't have to rebuild unchanged actions to put them back in order.
    const stop = menu.querySelector('.team-more-stop-sep');
    for (const id of BOARD_ACTIONS) {
        const b = $(id);
        if (!b || b.parentElement === menu) continue;
        b.dataset.home = b.parentElement ? b.parentElement.id : '';
        menu.insertBefore(b, id === 'mb-delete-btn' ? null : stop);
    }
    const pause = $('mb-pause-btn'); if (pause) { const asleepWord = /^Wake/.test(pause.textContent); pause.hidden = asleepWord; const pn = $('mb-pause-note'); if (pn) pn.hidden = asleepWord; } // while the team sleeps its Sleep item is the Wake team (#16394)
    // what Pause board does, in words under it (Mobile tester, #10008): a title is no help on a phone
    if (pause && !$('mb-pause-note')) { const n = el('span', 'menu-note', /^Resume/.test(pause.textContent) ? 'Agents get messages again when you resume.' : 'Agents stop receiving new messages until you resume.'); n.id = 'mb-pause-note'; pause.after(n); pause.setAttribute('aria-describedby', 'mb-pause-note'); }
    for (const id of BOARD_ACTIONS) { const b = $(id); if (b) b.style.display = ''; } // display-ok: the holder's markup hides these with an inline display:none, which message_board.js clears the same way
    const sel = $('mb-select-btn'); if (sel) { sel.hidden = false; sel.disabled = S.tab !== 'messages'; if (sel.disabled) sel.setAttribute('aria-disabled', 'true'); else sel.removeAttribute('aria-disabled'); }
}
function releaseBoardActions() {
    const home = $('mb-more-menu'); if (!home) return;
    for (const id of BOARD_ACTIONS) { const b = $(id); if (b && b.parentElement !== home) { home.append(b); b.hidden = false; } }
}

// ── the header: the team's name and one status ───────────────────────────

/** The header again (the board was renamed). */
export const refreshTeamHeader = () => { if (S.team) drawHeader(); };

let backTo = null; // the agent whose dock's Board tab opened this page (#10703)
/** This team page's address: under /inbox/teams when it was opened from the Inbox's Teams (team mock v4, "Via Inbox → Teams"), else /team. */
const here = (team, tab, item = null, query = '') => ({ ...keyRoute('team', team, tab, item, query), ...(S.inbox ? { inbox: true } : {}) });
let cameFrom = ''; // the address the person came into this team from, for the phone bar's arrow (#15163)
async function backToAgent() {
    const to = backTo; backTo = null; $('team-page-back-agent').hidden = true;
    await window.selectLiveSession(to.name, to.agent_type, to.session_id || '', to.server);
    if (isPhoneLayout()) window.toggleAgenticPanel?.(true);
    $('agentic-tab-board').click();
}

/** "← Teams /" before the name when the page was opened from the Inbox's Teams (team mock v4): back to that folder, by the history when it is the screen before. */
function drawCrumb() {
    let c = $('team-page-crumb');
    if (!S.inbox) { c?.remove(); $('team-page-bar-back')?.setAttribute('aria-label', 'Back to Agents'); return; }
    $('team-page-bar-back')?.setAttribute('aria-label', 'Back to Teams');
    if (c) return;
    c = el('nav', 'team-page-crumb'); c.id = 'team-page-crumb'; c.setAttribute('aria-label', 'Breadcrumb');
    const folder = { view: 'inbox-boards', sub: 'boards' }, path = '/inbox/boards', a = el('a', 'team-page-crumb-link', '\u2190 Teams'); a.href = path;
    a.addEventListener('click', e => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return; e.preventDefault(); if (String(history.state?.prev || '').split('?')[0] === path) history.back(); else go(folder); });
    const slash = el('span', 'team-page-crumb-slash', '/'); slash.setAttribute('aria-hidden', 'true');
    c.append(a, slash);
    $('team-page-title').before(c);
}

function drawHeader() {
    drawCrumb();
    const h = $('team-page-title');
    h.textContent = keyLabel(S.team);
    const server = splitKey(S.team).server;
    if (isCloud() || (server && server !== 'local')) {
        const computer = (state.servers || []).find(s => s.id === server);
        if (computer) h.append(el('span', 'team-page-machine', ` on ${computer.label || computer.id}`));
    }
    document.title = `${keyLabel(S.team)} · Coral`;
    const archived = teamArchived();
    if (archived) h.append(' ', el('span', 'chip team-page-archived-chip', 'Archived')); // an archived team is read-only (team mock v4, "Archived team opened in Inbox"): Archived on its name's line, no Add agent; More keeps Restore team
    for (const id of ['team-page-add-agent', 'team-page-more-add']) { const x = $(id); if (x) x.hidden = archived; }
    $('team-page-view')?.classList.toggle('team-archived', archived); // read-only: the Goals tab drops New goal (team_archived.css)
    let b = $('team-page-archived'); // an archived team opened from the Teams page says so, with Restore team (#21850)
    if (archived) {
        if (!b) { b = el('div', 'team-page-archived'); b.id = 'team-page-archived'; b.setAttribute('role', 'status'); }
        const phone = isPhoneLayout(); // a computer's notice is under the name, a phone's under the tabs, in fewer words (team mock v4)
        const strip = $('team-tabs-row') || $('team-tabs'); // the strip and its More tab are one row
        if (phone) { if (b.previousElementSibling !== strip) strip.after(b); } else if (b.parentElement !== $('team-page-head')) $('team-page-head').append(b);
        const restore = el('button', 'btn btn-primary btn-small', 'Restore team'); restore.type = 'button'; restore.addEventListener('click', () => window.toggleTeamSleep?.(S.team, 'restore'));
        b.replaceChildren(el('span', null, phone ? 'Archived \u2014 board, goals and tasks are kept.' : `${keyLabel(S.team)} is archived. Its board, goals and tasks are kept.`), restore);
    } else b?.remove();
}
matchMedia(PHONE_QUERY).addEventListener?.('change', () => { if (S.team && $('team-page-archived')) drawHeader(); }); // the notice follows the layout: under the name or under the tabs
document.addEventListener('coral:team-archived-changed', () => { if (S.team && $('team-page-head')) { drawHeader(); syncStop(); drawStatus(S.statusData); importOnce('./team_pause.js').then(m => m.readTeamPause(S.team)); } }); // Archive or Restore: the header, the status and the pause line follow at once, not on the next poll (task #23298)

/** A phone's status is a compact badge beside the name (team mock v4, Gemini's MUST-12): the status line's words, shortened ("All well", "Asleep", "Starting 1/3"); the whole sentence stays in the live region for a
 *  screen reader, so the badge is hidden from it. A count that needs attention is not this badge: it is the team-health button itself, drawn as the count (team_archived.css), so it stays a named button. A computer's
 *  CSS hides the badge: its header has the line itself. The badge is the title's sibling, so a long name is cut before the badge is. */
function shortStatus(text) {
    const t = String(text || '').trim(); let m;
    if (!t || t === 'Status unavailable' || /^\d+ needs? attention$/.test(t)) return null;
    if ((m = /^Waking the team: (\d+) of (\d+)/.exec(t))) return { text: `Waking ${m[1]}/${m[2]}`, tone: 'unknown' };
    if ((m = /^(\d+) of (\d+) agents have not sent/.exec(t))) return { text: `Starting ${Number(m[2]) - Number(m[1])}/${m[2]}`, tone: 'unknown' };
    const words = { 'Checking attention status': 'Checking', 'No agent has sent a first message yet': 'Starting', 'Finished: your turn': 'Your turn' };
    return { text: words[t] || t, tone: t === 'All well' || t === 'Finished: your turn' ? 'well' : 'unknown' };
}
function syncStatusChip() {
    const h = $('team-page-title'); if (!h) return;
    const chip = shortStatus($('team-page-status')?.textContent); let c = $('team-page-status-chip');
    if (!chip) { c?.remove(); return; }
    if (!c) { c = el('span', 'team-status-chip'); c.id = 'team-page-status-chip'; c.setAttribute('aria-hidden', 'true'); h.after(c); }
    const cls = `chip team-status-chip ${chip.tone}`; if (c.className === cls && c.textContent === chip.text) return; // the same badge is not drawn again
    c.className = cls;
    c.replaceChildren(el('span', 'team-status-dot'), el('span', 'team-status-words', chip.text)); // the words in a span: with little room the badge is its dot (team_archived.css)
}

function drawStatus(data) { drawStatusLine(data); syncStatusChip(); }
function drawStatusLine(data) {
    const s = $('team-page-status'); if (!s) return;
    let startup = $('team-page-startup');
    if (!startup) { startup = el('div'); startup.id = 'team-page-startup'; $('team-page-head').append(startup); }
    drawStartupWaits(startup, S.team);
    clearTimeout(S.attentionTimer); S.attentionTimer = null;
    syncStop();
    S.statusData = data;
    const live = (state.liveSessions || []).filter(row => inTeam(row, S.team));
    const attention = S.attention;
    const n = attention?.value || 0;
    if (live.length && (!data || !data.agents?.length)) data = { agents: live.map(row => ({ availability: row.sleeping ? 'sleeping' : 'unknown' })) };
    if (!data || !Array.isArray(data.agents)) { s.textContent = 'Status unavailable'; s.className = 'team-page-status unknown'; const health = $('team-page-health'); if (health) health.hidden = true; return; } // kept in the page and empty: a live region that is shown and filled in one turn is not announced
    // a team with no agent has nothing to be well: a name no board has (a mistyped /team/<name>) said All well in green (#8839 c); say nothing
    if (!data.agents.length && !n) { s.textContent = ''; s.className = 'team-page-status'; const hb = $('team-page-health'); if (hb) hb.hidden = true; return; }
    const uncertainAttention = !attention?.complete || attention.ownerOnly;
    const shown = n; // the exact source used by the team's Needs you tab (#17625)
    const waking = wakingSince(S.team) > 0;
    // no signal yet, or (right after Wake, while the read still says so) still asleep: nothing says they are well (#10006), and a just-woken team is counted as it reports (#10052, #10359)
    const notYet = a => a.availability === 'unknown' || (waking && a.availability === 'sleeping');
    const unknown = data.agents.filter(notYet).length;
    S.unknown = uncertainAttention ? Math.max(1, unknown) : unknown; // while an agent has not reported, the page reads again every 3 s (startCounts)
    const asleep = !waking && teamAsleep(); // every agent of the team asleep: "Asleep", not "All well" in green (Mobile tester, #10359)
    // Just woken from here: how many have reported so far, until all have (or two minutes pass), not only "waiting" (#10052).
    const wakingNow = unknown > 0 && !n && waking;
    if (!unknown) stopWaking(S.team);
        // every task done, none open, nobody working and nothing needs the person: not the same as "All well" while the team is still at it (walk 21 H2, #15304)
    const finished = !shown && !unknown && S.counts.tasks === 0 && S.tasksDone > 0 && data.agents.every(a => a.availability !== 'busy' && a.availability !== 'needs_input' && a.availability !== 'waiting');
    const stopped = teamArchived() || (!live.length && !shown && data.agents.every(a => ['offline', 'archived'].includes(a.availability))); // an archived team's state is its Archived chip, not Asleep beside it (task #23298)
    const feedGone = !!document.querySelector('#connection-bar.notice-warn'); // the "No connection, retrying" bar is up: an agent that cannot be read is not one that has not written (walk 53, #17169)
    const text = stopped ? '' : uncertainAttention ? 'Checking attention status' : asleep ? 'Asleep' : wakingNow ? `Waking the team: ${data.agents.length - unknown} of ${data.agents.length} agents have sent their first message.` : shown ? `${shown} ${shown === 1 ? 'needs' : 'need'} attention` : unknown ? (feedGone ? 'Reconnecting' : unknown === data.agents.length ? 'No agent has sent a first message yet' : `${unknown} of ${data.agents.length} agents have not sent a first message yet`) : finished ? 'Finished: your turn' : 'All well';
    // When agents need attention the visible status is a button to the Agents tab (beside the live region, which keeps saying it and is then only for a screen reader: the button's name is not announced twice); "All well" is plain text.
    const b = $('team-page-health');
    if (b) {
        b.hidden = !shown || uncertainAttention;
        if (shown && !uncertainAttention && b.dataset.said !== text) { b.dataset.said = text; b.replaceChildren(el('span', 'team-status-dot'), el('span', 'team-health-words', text)); b.firstChild.setAttribute('aria-hidden', 'true'); b.setAttribute('aria-label', `Team health: ${text}`); b.dataset.n = String(shown); }
    }
    if (s.textContent === text) return; // the same words are not said again
    s.className = `team-page-status ${stopped || uncertainAttention || asleep ? 'unknown' : shown ? 'needs sr-only' : unknown ? 'unknown' : 'well'}`; // Asleep takes the neutral dot, as waiting does
    if (!text) { s.replaceChildren(); return; } // an ended team's empty header has no orphan status dot
    const dot = el('span', 'team-status-dot'); dot.setAttribute('aria-hidden', 'true');
    s.replaceChildren(dot, document.createTextNode(text));
}

/** A phone's bar says what waits for the person: the team's Needs you count beside the title (the strip scrolls so the Needs you tab may be off the left edge, #8149 keeps the open tab whole), and a tap opens that tab (#15185). Drawn only for a number; a desktop's CSS hides it. */
function syncBarNeeds() {
    const head = $('team-page-head'), n = String(S.counts.needs ?? ''), shown = /^[1-9]/.test(n); let b = $('team-page-bar-needs');
    if (!head || (!shown && !b)) return;
    if (!shown) { b.remove(); head.classList.remove('has-needs'); return; }
    if (!b) { loadStyles('team_bar_needs.css'); b = el('button', 'team-bar-needs'); b.id = 'team-page-bar-needs'; b.type = 'button'; b.addEventListener('click', () => goTab('needs', { user: true, focus: true })); head.append(b); head.classList.add('has-needs'); }
    b.textContent = n; b.setAttribute('aria-label', `Needs you: ${n} waiting. Open the Needs you tab`); b.title = `Needs you: ${n}`;
}

function drawCounts() {
    for (const t of TEAM_TABS) {
        const c = document.querySelector(`#team-tab-${t} .team-tab-count`); if (!c) continue;
        const n = S.counts[t];
        c.toggleAttribute('data-pending', n === undefined && ['goals', 'needs', 'agents', 'tasks', 'knowledge'].includes(t));
        const text = n ? String(n) : ''; // no badge at zero or unknown: one rule for every tab
        if (c.textContent !== text) c.textContent = text;
        c.toggleAttribute('data-positive', t === 'needs' && /^[1-9]/.test(text));
        // Empty counts take no room on desktop; phone counts live in accessible names and More, so the primary labels never move.
        const label = $(`team-tab-${t}`).querySelector('.team-tab-label');
        // a space between the word and its count, so the tab is read "Goals 2"
        const word = isPhoneLayout() && t === 'needs' ? 'Needs' : LABEL[t];
        if (label.textContent !== word) label.textContent = word;
        $(`team-tab-${t}`).setAttribute('aria-label', `${LABEL[t]}${text ? ' ' + text : ''}`);
    }
    syncBarNeeds();
    // A background count must not move a tab under a pending tap or undo a person's scroll (#17307). Navigation and resize reveal the selected tab.
    queueMicrotask(drawTabEdges);
}

/** Needs you from every source by one rule (task #27884): a known number is kept; '…' or 'N+' (a read in flight, partial or failed) keeps this team's last known one. */
function setNeeds(text) {
    if (!/^…$|\+$/.test(text)) S.needsAt = { team: S.team, text };
    S.counts.needs = S.needsAt?.team === S.team ? S.needsAt.text : text;
}
/** The counts on the tabs and the header's status: three light reads, repeated while the page is on screen.
 * Consume failed JSON replies too: discarding a Response leaves its stream alive across page visits (#8169). */
async function readCounts(poll = false) { // poll: the timer's read, which shares one /status with the sidebar and the Agents tab; opening the page and a sleep or wake read fresh
    const team = S.team, seq = ++S.countSeq;
    if (!team) return;
    S.counts.needs ??= '…';
    importOnce('./inbox_sidebar.js').then(m => m.refreshTeamNeedsCount(team).then(count => {
        if (seq !== S.countSeq || team !== S.team) return;
        S.attention = count; setNeeds(m.teamNeedsText(count)); drawCounts(); drawStatus(S.statusData);
    })).catch(() => { if (seq === S.countSeq && team === S.team) { setNeeds('…'); drawCounts(); } });
    const knowledge = S.knowledgeFor === team ? null : (S.knowledgeFor = team, teamFetch(team, n => `/api/teams/detail/${encodeURIComponent(n)}/knowledge`).then(async r => { const data = await r.json(); return r.ok ? data : null; }).catch(() => null)); // the Knowledge tab's count once per team, with the others (the notes are read again when the tab opens)
    importOnce('./team_pause.js').then(m => m.readTeamPause(team)); // the pause is read on every poll, so a pause made elsewhere (another tab, a restart) shows here too
    const [goals, tasks, avail, kn] = await Promise.allSettled([
        openGoalCount(team),
        boardFetch(team, '/tasks?counts=1').then(async r => { const data = await r.json(); return r.ok ? data : null; }),
        poll ? pollTeamAvailability(team) : refreshTeamAvailability(team, true),
        knowledge,
    ]);
    if (seq !== S.countSeq || team !== S.team) return;
    if (Number.isFinite(goals.value)) S.counts.goals = goals.value; // open goals, as the sidebar's Goals and the Goals list count them (#15340)
    const t = tasks.value;
    if (t && Number.isFinite(t.total_completed)) S.tasksDone = t.total_completed; // for the header's Finished state (#15304)
    if (t && Number.isFinite(t.total_open)) S.counts.tasks = (state.teamTasksOpen && state.teamTasksOpen.team === String(team) && Number.isFinite(state.teamTasksOpen.n) ? state.teamTasksOpen.n : t.total_open); // the list's own Open count when it has been read, so the tab and the list agree (#12248)
    if (avail.value && Array.isArray(avail.value.agents)) {
        S.counts.agents = shownAgentCount(avail.value, team); // the Agents list's own rule, so the tab holds one number whichever source drew it last (task #27884)
    }
    const k = kn.value;
    if (k) S.counts.knowledge = k.exists ? ((k.index ? 1 : 0) + (Array.isArray(k.agents) ? k.agents.length : 0)) : 0;
    drawStatus(avail.value);
    drawCounts();
}
window.addEventListener('kill', () => { if (currentTeamPage()) readCounts(); }); // Kill all updates the header and counts with the sidebar (#16360).
// A Wake or a Sleep from here: the status is read and drawn at once, not at the next poll (#10359).
function syncNeedsCount() {
    if (!S.team || !currentTeamPage()) return;
    const team = S.team;
    importOnce('./inbox_sidebar.js').then(m => { if (S.team !== team) return; const count = m.teamNeedsCount(team); S.attention = count; setNeeds(m.teamNeedsText(count)); drawCounts(); drawStatus(S.statusData); });
}
window.addEventListener('coral:live-list-rendered', () => { if (S.team && currentTeamPage()) drawStatus(S.statusData); });
document.addEventListener('coral:needs-updated', () => { if (S.team && currentTeamPage()) drawStatus(S.statusData); syncNeedsCount(); });
document.addEventListener('coral:team-needs-count', e => { if (e.detail?.team === S.team) syncNeedsCount(); });
document.addEventListener('coral:team-pause-changed', e => { if (e.detail?.team === S.team) drawStatus(S.statusData); });
document.addEventListener('coral:team-sleep-changed', e => { if (S.team && e.detail && e.detail.team === S.team) readCounts(); });
function startCounts() {
    readCounts();
    S.fastUntil = Date.now() + 120000; // each opening of a team page starts its two minutes
    if (S.timer) return;
    // The status is read every 30 s, and every 3 s for the first two minutes while an agent has not sent its first message, so the header follows the posts of a team that is starting (#10589: it said "2 of 3 waiting" 15 s after the third had posted)
    let tick = 0;
    S.timer = pollEvery(() => { const v = $('team-page-view'); if (!v || v.style.display === 'none' || !S.team) return; tick++; if (tick % 10 === 0 || (S.unknown && Date.now() < S.fastUntil)) readCounts(true); }, 3000);
}

// ── tabs ─────────────────────────────────────────────────────────────────

const panel = (t) => $(`team-panel-${t}`);

/** Which edges of the tab strip hide more tabs (it scrolls sideways when the tabs are wider than the window): the fade at that edge says so. */
let drawTabEdges = () => {}; // set when the strip is built: the one scroll cue (scroll_cue.js)

/** The strip is ONE Tab stop: the selected tab, or, when it is behind More on a phone (no box in the row), the row's first tab: otherwise no tab of the row is reachable by Tab and a keyboard user would get past the whole tablist (#8791: Board is behind More now). */
function syncTabStop() {
    const tabs = TEAM_TABS.map(t => $(`team-tab-${t}`)).filter(Boolean), shown = tabs.filter(b => b.getClientRects().length > 0);
    const selected = tabs.find(b => b.getAttribute('aria-selected') === 'true');
    for (const b of tabs) b.tabIndex = b === selected && shown.includes(b) ? 0 : -1;
    if (shown.length && !shown.some(b => b.tabIndex === 0)) shown[0].tabIndex = 0;
}

function markTab(tab) {
    for (const t of TEAM_TABS) {
        const b = $(`team-tab-${t}`), on = t === tab;
        b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1;
        panel(t).hidden = !on;
    }
    syncTabStop();
    $('team-panel-item').hidden = true;
    syncTabsMore();
    revealInStrip($('team-tabs'), $(`team-tab-${tab}`)); // the selected tab is whole inside the strip, and no tab is cut at its left (on load and on change)
    drawTabEdges();
}

/** Choose a tab (the person pressed it, a key moved to it, or an address named it). */
let disposeNeeds = null, disposeActivity = null;
export async function goTab(tab, { focus = false, user = false, item = 0, replace = false } = {}) {
    if (!TEAM_TABS.includes(tab)) tab = 'goals';
    disposeNeeds?.(); disposeNeeds = null;
    disposeActivity?.(); disposeActivity = null;
    S.navSeq++;
    closeDetailPane();
    leaveMessages(tab);
    closeItem(false);
    S.tab = tab; S.item = null;
    markTab(tab);
    adoptBoardActions();
    if (user || item) note(here(S.team, tab, item || null), { replace });
    S.itemPending = !!item; // a task is being opened: the Tasks list must not rewrite its address meanwhile (#8898)
    try { await fillTab(tab, item); } finally { S.itemPending = false; }
    // Lazy panel styles can change the strip's geometry after markTab measured it.
    if (S.tab === tab) { revealInStrip($('team-tabs'), $(`team-tab-${tab}`)); drawTabEdges(); }
    if (focus) { const b = $(`team-tab-${tab}`); (b.getClientRects().length ? b : $('team-tab-more')).focus(); } // a tab behind More is not in the row
}

const teamHooks = () => ({
    openTask: (task) => openTask(S.team, task.id),
    openGoal: (id) => openGoalPage(id),
    onItem: (id) => { if (S.tab === 'goals' && !S.quiet) note(here(S.team, 'goals', id || null)); },
    onCount: (n) => { },
    onMissing: (id) => itemNotFound('goal', id, 'goals'),
});

/** A goal or task the address names is not on this team: say so by name, with the way back to the list (#15295). */
async function itemNotFound(what, id, tab, retry = null) {
    const team = S.team;
    // The address asked for this view, so a module that fails to load is not dropped quietly (#16376: one dropped request left the route on /tasks/77 with nothing on screen): it is tried once more, and a second failure says so in a toast.
    let m;
    try { m = await importOnce('./np.js'); } catch { m = await importOnce('./np.js', 'the page that says it was not found').catch(() => null); }
    if (!m) return;
    return m.showNotFound({ what, id: `#${id}`, back: { view: 'team', id: splitKey(team).name, server: splitKey(team).server, sub: tab }, backLabel: `Back to ${what === 'goal' ? 'Goals' : 'Tasks'}`, unread: retry }).catch(e => console.error('[coral]', e));
}

async function fillTab(tab, item = 0) {
    const team = S.team, host = panel(tab), seq = S.navSeq, find = S.find; S.find = null; // used once: the tab chosen again later is as the person left it
    const stale = () => seq !== S.navSeq || tab !== S.tab || team !== S.team; // another tab was chosen while this one's module loaded: it must not draw over the newer one
    try {
        if (tab === 'goals') {
            const m = await importOnce('./goals_view.js');
            if (stale()) return;
            m.showGoals(host, team, { page: true, hooks: { ...teamHooks(), onCount: (n, open) => { S.counts.goals = open; drawCounts(); } } });
            if (item) m.openGoalWhenKnown(item); else if (m.openGoalId()) { S.quiet = true; m.closeGoal(); S.quiet = false; }
        } else if (tab === 'needs') {
            const m = await importOnce('./inbox_sidebar.js');
            if (stale()) return;
            disposeNeeds = m.showTeamNeeds(host, team, { onCount: count => { setNeeds(count); drawCounts(); } });
        } else if (tab === 'tasks') {
            const m = await importOnce('./team_tasks_page.js');
            if (stale()) return;
            const noGoal = S.noGoal; S.noGoal = false;
            const query = S.tasksQuery; S.tasksQuery = '';
            await m.showTasks(host, team, { ...teamHooks(), noGoal, query, onCount: (n) => { S.counts.tasks = n; drawCounts(); },
                onFilters: (qs) => { if (!S.quiet && S.tab === 'tasks' && !S.item && !S.itemPending) note(here(S.team, 'tasks', null, qs), { replace: true }); } }); // the address keeps the filters (#7782)
            if (stale()) return;
            if (item) await openTaskById(item);
        } else if (tab === 'activity') {
            const m = await importOnce('./team_activity_page.js');
            if (stale()) return;
            disposeActivity = m.showTeamActivity(host, team);
        } else if (tab === 'artifacts') {
            const m = await importOnce('./team_artifacts_page.js');
            if (stale()) return;
            m.showArtifacts(host, team, { find, onCount: (n, more) => { S.counts.artifacts = more ? `${n}+` : n; drawCounts(); }, emptyText: () => (teamDir() ? `Files you add or agents share appear here. Agents read them from here; they are not copied into ${teamDir().split(/[\\/]/).filter(Boolean).at(-1)}.` : '') });
        } else if (tab === 'messages') {
            const m = await importOnce('./message_board.js');
            if (stale()) return;
            m.showBoardInPage(team, host, item || null, find?.query || '');
            adoptBoardActions();
        } else if (tab === 'agents') {
            const m = await importOnce('./team_agents_page.js');
            if (stale()) return;
            await m.showAgents(host, team, { openAgent: (agent) => openAgentPage(agent), onCount: (n) => { S.counts.agents = n; drawCounts(); } });
        } else if (tab === 'knowledge') {
            const m = await importOnce('./team_knowledge_page.js');
            if (stale()) return;
            await m.showKnowledge(host, team, { onCount: (n) => { S.counts.knowledge = n || null; drawCounts(); } });
        } else if (tab === 'linked') {
            const m = await importOnce('./team_linked_teams.js');
            if (stale()) return;
            await m.drawLinkedTeams($('team-page-links'), team, { isCurrent: () => !stale(), onCount: n => { S.counts.linked = n; drawCounts(); syncTabsMore(); } });
        } else if (tab === 'branches') {
            const m = await importOnce('./branches_tab.js');
            if (stale()) return;
            await m.showTeamBranches(host, team); // the repositories the team's agents work in, read-only (goal #11)
        }
    } catch (e) { console.error('team page tab', tab, e); host.textContent = ''; host.append(el('p', 'goals-note', 'This tab could not be shown. Reload the page and try again.')); }
}

function leaveMessages(nextTab) {
    if (nextTab === 'messages') return;
    importOnce('./message_board.js').then(m => m.leaveBoardPage?.()).catch(() => {});
}

// ── item pages ───────────────────────────────────────────────────────────

/** A board task always belongs to its team's Tasks tab. Ignore a read if navigation moved on. */
async function openTaskById(id) {
    const team = S.team, seq = S.navSeq;
    const m = await importOnce('./team_tasks_page.js');
    const host = $('team-panel-item');
    let missing = false, unread = false;
    const full = await m.readTask(team, id, () => { missing = true; }, () => { unread = true; });
    if ((missing || !full) && seq === S.navSeq && team === S.team && S.tab === 'tasks') { itemNotFound('task', id, 'tasks', unread && !missing ? () => openTask(team, id) : null); return; } // a task that could not be read at all (both tries failed) is said too, never a blank route (#16403)
    if (!full || seq !== S.navSeq || team !== S.team || S.tab !== 'tasks') return;
    const origin = panel('tasks');
    S.item = { kind: 'task', id, origin };
    // opened from a goal's task list: Back returns to that goal and says it (#8898); by address or from the Tasks tab it is the list
    const fromGoal = /^\/team\/.+\/goals\/\d+$/.test(String(history.state?.prev || '').split('?')[0]);
    const { shortLabel } = await importOnce('./inbox_back_label.js');
    const backLabel = fromGoal ? (shortLabel(history.state?.from) || 'Goal') : 'Tasks';
    if (!fromGoal) noteBack(`team:${team}:tasks`, origin.querySelector(`.ir-row[data-task-id="${Number(id)}"]`)); // Back or the arrow brings the reader to this row, in place (task #26991)
    origin.hidden = true;
    host.hidden = false;
    (full ? m.renderTaskPage : m.renderTaskGone)(host, full || { id }, {
        project: S.team, backLabel,
        openGoal: (id) => { closeItem(false); openGoalPage(id); },
        openTask: (t) => openTask(S.team, t.id), // a follow-up listed on the task's page
        onBack: () => { if (fromGoal) { history.back(); focusGoalTask(full.id); } else closeItem(true); },
    });
    note(here(team, 'tasks', id));
}

/** An agent's page under the Agents tab's header: the same header and tabs, a link back that returns to the row. */
async function openAgentPage(agent) {
    const m = await importOnce('./team_agents_page.js');
    const host = $('team-panel-item'), origin = panel('agents');
    S.item = { kind: 'agent', id: agent.subscriber_id || agent.session_id || agent.name, origin };
    origin.hidden = true;
    host.hidden = false;
    m.renderAgentPage(host, agent, { onBack: () => closeItem(true) });
}

/** After Back from a task opened from a goal: the keyboard is on that task's row in the goal's column (on a phone, where the column is the next screen, on the Tasks button), never the heading (#7404, #8898). Waits for the goal to be drawn again. */
let focusingTask = 0;
async function focusGoalTask(id) {
    // The goal's list is drawn again once or twice as its data arrives (on a slow machine or a slow Hub that is seconds after the first draw), and a row that had the focus is gone with its draw: the focus falls to the page.
    // So the row is focused when it first shows and again whenever the focus has fallen to the page, until it has held for half a second (#10946, red on epoch). A person who moved the focus elsewhere is left alone.
    let heldSince = -1;
    const mine = focusingTask = (focusingTask || 0) + 1; // a later Back (or a later call) ends this one: two loops of one page never both put the focus back (#11980)
    for (let i = 0; i < 160 && mine === focusingTask; i++) {
        const target = document.querySelector(`#team-panel-goals .goal-list .ir-row[data-task-id="${Number(id)}"] .ir-name`); // the goal's Tasks tab is the shared rows (task #23710): the row's title button
        if (target && S.tab === 'goals') {
            const on = document.activeElement;
            if (on === target) { if (heldSince < 0) heldSince = i; if (i - heldSince >= 10) return; }
            else if (!on || on === document.body || (heldSince < 0 && on.closest('#team-panel-goals .goals-back, #goals-detail-title'))) { target.focus(); heldSince = document.activeElement === target ? i : -1; } // the page's own focus (the body, the goal's way back or its heading) is taken; a control the person moved to before the row was back is theirs (#12547)
            else return;
        }
        await new Promise(r => setTimeout(r, 50));
    }
}

function closeItem(restoreFocus) {
    if (!S.item) return;
    const { origin, id, kind } = S.item;
    S.item = null;
    $('team-panel-item').hidden = true;
    $('team-panel-item')._taskConversation?.destroy({ keepDrafts: true });
    $('team-panel-item')._taskConversation = null;
    $('team-panel-item').replaceChildren();
    origin.hidden = false;
    const focusRow = () => importOnce('./team_tasks_page.js').then(m => { if (!m.focusTaskRow(id)) $('team-tab-tasks')?.focus(); });
    const kept = kind === 'task' && putBack(`team:${S.team}:tasks`, origin, focusRow); // by the arrow or by Back: the list where it was, the keyboard on the row (task #26991); a row gone since: the old focus (task #27019)
    if (restoreFocus && kind === 'agent') importOnce('./team_agents_page.js').then(m => m.focusAgentRow(id));
    else if (restoreFocus) {
        note(here(S.team, 'tasks')); if (!kept) focusRow();
    }
}

async function openGoalPage(id) {
    if (S.tab !== 'goals') await goTab('goals', { user: true, item: id });
    else { const m = await importOnce('./goals_view.js'); m.openGoalWhenKnown(id); }
}

// ── opening the page ─────────────────────────────────────────────────────

/** Open a team's page. opts: { tab, item, silent (the router is showing it: write no address), replace, query (Tasks, Artifacts and Board: the words to show), file and fileName (Artifacts: the id and the name of the file to open) }. */
export async function openTeamPage(team, opts = {}) {
    if (!team) return false;
    // Another team while this one's settings hold edits: ask first, and stay where we are when the person declines.
    if (S.team && S.team !== team && currentTeamPage()) {
        const { hasUnsavedTeamSettings, confirmTeamWorkspaceChange } = await importOnce('./team_working_mode.js');
        if (hasUnsavedTeamSettings() && !(await confirmTeamWorkspaceChange())) return false;
    }
    const tab = TEAM_TABS.includes(opts.tab) ? opts.tab : 'goals';
    S.noGoal = tab === 'tasks' && !!opts.noGoal;
    S.tasksQuery = tab === 'tasks' ? opts.query || '' : '';
    S.find = (tab === 'artifacts' || tab === 'messages') && (opts.query || opts.file) ? { query: opts.query || '', file: opts.file || '', name: opts.fileName || '' } : null; // the words, and the one file, the search box (Cmd+K) was opened for (task #26958)
    const changed = S.team !== team;
    S.inbox = 'inbox' in opts ? !!opts.inbox : changed ? false : S.inbox; // opened from the Inbox's Teams: the Inbox's folders stay at the side and Inbox is the lit tab (team mock v4)
    if (changed) { S.team = team; S.counts = {}; S.tasksDone = 0; S.item = null; S.knowledgeFor = ''; }
    if (changed) { // where the person came from: the page before this one (this address when a click opens it, the one before it in history when the router did), for the phone bar's arrow (#15163)
        const at = location.pathname + location.search, ours = u => /^\/(team|inbox\/teams)\//.test(u), was = ours(at) ? history.state?.prev : at;
        cameFrom = typeof was === 'string' && was.startsWith('/') && !ours(was) ? was : '';
    }
    importOnce('./board_fetch.js').then(m => m.fetchProjects()).then(() => S.team === team && (drawHeader(), syncStop()), () => {}); // the board's label, and whether the team is archived (the banner, Restore team; #21850)
    state.selectedTeam = team; state.teamInInbox = S.inbox; // the team on screen (the sidebar marks its row; the panels moved in read it)
    if (changed && state.liveSessions?.length) renderLiveSessions(state.liveSessions); // the sidebar marks the new team's row (#16669)
    state.boardPageProject = team;
    state.currentBoardServer = splitKey(team).server;
    document.dispatchEvent(new CustomEvent('coral:board-server'));
    showView('team-page-view');
    const home = S.inbox ? 'hub-inbox' : 'agents';
    showSidebarPane(home); // the Inbox's folders when it was opened from the Inbox's Teams, else the agent list (#17510)
    if (!S.noMark) for (const b of document.querySelectorAll('.top-nav-tab')) { const on = b.id === `nav-tab-${home}`; b.classList.toggle('active', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); } // team mock v4: the tab it was opened under is lit, Inbox or Agents (the approved mock replaces #15449's no tab)
    buildOnce();
    if (changed) { S.attention = null; // another team: the tables of the last one go, the moved-in panels and the board's column are drawn again for this one
        for (const t of ['goals', 'tasks', 'artifacts', 'agents', 'knowledge']) { const p = panel(t); p.removeAttribute('data-built'); p.replaceChildren(); }
        $('team-page-links').replaceChildren(); $('team-page-links').hidden = true;
        drawCounts(); drawStatus(null);
        $('team-pause-bar')?.toggleAttribute('hidden', true); // the last team's pause line
    }
    backTo = opts.backTo || (changed ? null : backTo);
    $('team-page-back-agent').hidden = !backTo;
    if (backTo) $('team-page-back-agent').textContent = `\u2190 Back to ${backTo.display_name || backTo.name}`;
    drawHeader();
    drawMissing(missing.get(team) === true);
    if (changed && !missing.has(team)) teamIsMissing(team).then(gone => { if (gone && S.team === team) { drawMissing(true); drawStatus(null); } });
    if (S.item) closeItem(false);
    if (!opts.silent) note(here(team, tab, opts.item || null), { replace: !!opts.replace, from: opts.from || '' });
    startCounts();
    await goTab(tab, { item: opts.item || 0 });
    return true;
}

/** The route changed under the page (Back, Forward, a link): show what it names without writing another address. */
export async function applyTeamRoute(team, tab, item, query = '', under) {
    // The tab it is under (team mock v4; the team route says, the board route has switched already): /inbox/teams/<team> draws the Inbox's folders first (Teams current, no table, no address), then the page over it; a team of the Agents list lights Agents.
    // A team route the person has already left does nothing (task #25042): the first call waits for this module, and under load the Back and the next folder (the Inbox's Activity) can land
    // first; switching the Inbox to Teams then would take the folder on screen away from them. The same check again after the Inbox has drawn. Only the route says under (true or false):
    // a call of the page's own (openBoardLink's missing team, the redirect below) has none and is not checked.
    const stillHere = () => { const r = currentRoute(); return r?.view === 'team' && routeKey(r) === team && !!r.inbox === !!under; };
    if (under !== undefined && !stillHere()) return;
    if (under) { window.switchNavTab('hub-inbox', { fromHistory: true, folder: BOARDS_FOLDER, quiet: true }); await state.inboxShowing; if (!stillHere()) return; }
    else if (under === false) window.switchNavTab('agents', { fromHistory: true });
    const inbox = !!under;
    S.quiet = true;
    try {
        if (S.team === team && currentTeamPage() && S.inbox !== inbox) return await openTeamPage(team, { tab, item, query, silent: true, inbox }); // the same team under the other tab (Inbox or Agents): drawn again, lit under that tab
        if (S.team === team && currentTeamPage() && !item && S.item) { closeItem(false); }
        if (S.team === team && currentTeamPage() && S.tab === tab && !S.item) {
            if (tab === 'goals') { const m = await importOnce('./goals_view.js'); if (item) m.openGoalWhenKnown(item); else if (m.openGoalId()) m.closeGoal(); return true; }
        }
        return await openTeamPage(team, { tab, item, query, silent: true, inbox });
    } finally { S.quiet = false; }
}

/** /board/<team>, the old board page (#8061): the team page's Messages tab in its place. A team that is not there gets the page's "No team named" state: its Messages tab would subscribe the viewer and so create the board (#11624). */
export async function openBoardLink(team) {
    window.switchNavTab('agents', { fromHistory: true, noMark: true }); // the old link marks no tab (#15449, start_tab_current), a missing team included
    S.noMark = true; // read by openTeamPage
    try {
        if (await teamIsMissing(team)) return await applyTeamRoute(team, 'goals', 0, '');
        return await openTeamPage(team, { tab: 'messages', replace: true });
    } finally { S.noMark = false; }
}

/** Leave the page: the board's column goes back to its own page and the dock's panels back to the dock. */
function leaveTeamPage() {
    disposeNeeds?.(); disposeNeeds = null;
    disposeActivity?.(); disposeActivity = null;
    state.lastTeamTab = S.tab; // the tab it was on, for the way back from another tab (#10008)
    S.navSeq++;
    closeItem(false);
    closeDetailPane();
    releaseBoardActions();
    importOnce('./message_board.js').then(m => m.leaveBoardPage?.()).catch(() => {});
    if (S.inbox) { state.selectedTeam = null; state.teamInInbox = false; S.inbox = false; } // a team seen in the Inbox is not the Agents list's open team: the Agents tab opens its own home
    S.team = ''; S.item = null;
    backTo = null;
}

// Another page on screen (an agent, Chats, Jobs): the team page lets go of what it borrowed.
onViewShown(id => { if (id !== 'team-page-view' && S.team) leaveTeamPage(); });

/** Leaving the team page for another page (an agent, a tab, a route): the team is no longer the one on screen. Resolves false when the person declines to discard unsaved settings,
 *  and the page stays. (This was the legacy team context's exit, which the page's team shared: one place now.) */
export async function exitTeamPage({ force = false } = {}) {
    if (!state.selectedTeam) return true;
    if (!force) {
        const { hasUnsavedTeamSettings, confirmTeamWorkspaceChange } = await importOnce('./team_working_mode.js');
        if (hasUnsavedTeamSettings() && !(await confirmTeamWorkspaceChange())) return false;
    }
    state.selectedTeam = null;
    setPreviewSession(state.currentSession?.type === 'live' ? state.currentSession.session_id : null);
    if (state.liveSessions?.length) renderLiveSessions(state.liveSessions); // the sidebar's team row is not marked any more
    document.dispatchEvent(new CustomEvent('coral:route-changed')); // the Saved list and its count are of the agent or team shown (#4792)
    return true;
}
