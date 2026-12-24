/* The Inbox's one Coral-made item: Launch your first team (#23922, task #24469), an ordinary Needs you row on a new install while it has no team and no agent.
 * Coral makes no Getting started checklist (task #24471, the Operator: "It should just be a regular item in the inbox for review under a goal of getting started tutorial", "the agent should
 * make this not coral"): the first team's Orchestrator sends the guide for review under its own goal (first_team.js ORCHESTRATOR_PROMPT). The settings the checklist kept on an older
 * install (inbox_welcome, inbox_welcome_done, inbox_welcome_dismissed, inbox_welcome_setup) are left as they are: never read, changed or deleted here. */
import { state } from './state.js';
import { serverFetch, currentServer, isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
import { browserSession } from './safe_storage.js';
let _shown = -1; // the open items drawn last: Needs you redraws when their number changes (they are listed, not counted: #19274)
const setWelcomeCount = n => { if (n !== _shown) { _shown = state.welcomeN = n; document.dispatchEvent(new CustomEvent('coral:welcome-changed')); } };

let _launching = false;
export const holdFirstTeam = on => { _launching = on; };
/** Launch your first team (#23922): the one item of a new install, due while the setting is on and there is no team and no agent (a sign-in terminal is not an agent). */
export function firstTeamDue() {
    if ((state.settings || {}).inbox_first_team !== 'on' || isCloud()) return false;
    if (_launching) return true; // its own agent shows in the list before the launch has answered
    if ((state.liveSessions || []).some(s => s.agent_type !== 'terminal') || _teams > 0) { save({ inbox_first_team: 'off' }, { auto: true }); return false; } // they started something another way: the row is not due again
    return true;
}
const row = (id, w) => ({ welcome: { id, ...w }, session_id: `welcome:${id}`, display_name: w.title, board_project: '', server: '', waiting_kind: 'welcome', waiting_summary: w.text, waiting_since: '' });

let _teams = null, _teamsAt = 0; // the teams on this Coral (GET /api/board/projects): read while the first team's row is due, at most every 5 s
function readTeams() {
    if (Date.now() - _teamsAt < 5000) return;
    _teamsAt = Date.now();
    serverFetch(currentServer(), '/api/board/projects').then(r => r.ok ? r.json() : null).then(rows => {
        const had = _teams; _teams = Array.isArray(rows) ? rows.length : null;
        if (_teams !== had) document.dispatchEvent(new CustomEvent('coral:welcome-changed'));
    }).catch(() => {});
}

/** The rows of Needs you that Coral makes: Launch your first team while it is due, else none. */
export function welcomeRows() {
    const on = (state.settings || {}).inbox_first_team === 'on';
    if (on) readTeams();
    const rows = on && firstTeamDue() ? [row('first', { title: 'Launch your first team', text: 'A team is a group of AI agents that work together on this computer.', go: 'Launch', dismiss: false })] : [];
    setWelcomeCount(rows.length); // the count follows the rows drawn: the row gone (launched, or something started another way) takes its count with it (task #24471)
    return rows;
}

let _saving = Promise.resolve();
export function save(values, { auto = false } = {}) { // auto: the page keeping its own count (a step done elsewhere), not a click: Activity does not record it (#16972)
    Object.assign(state.settings || (state.settings = {}), values);
    _saving = _saving.then(() => fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json', ...(auto ? { 'X-Coral-Auto-Save': '1' } : {}) }, body: JSON.stringify(values) })).catch(() => {}); // kept for this page if it fails: the server shows them again next time
}

/** Keep the Inbox's count in step with the rows drawn. Safe to call often; it writes nothing. */
export function syncWelcome() { welcomeRows(); }

/** The row's own action. The first team's row is already open (its controls are in the row), so its Open opens New team, the full launch with Run settings; it used to move focus to Launch, which a click does not show (task #27946). */
export async function runWelcome(id) {
    if (id === 'first') return importOnce('./first_team.js').then(m => m.openNewTeam());
}

/** Whether this page was opened at the bare address (no path, no query). The URL the person typed or tapped, not the live one: by the time the settings have loaded the app has moved to /agents (#11443). */
function bareStart() {
    let first = null;
    try { const timing = typeof PerformanceNavigationTiming === 'undefined' ? null : performance.getEntries().find(e => e instanceof PerformanceNavigationTiming); if (timing) first = new URL(timing.name); } catch { /* no entry for this page: the live address */ }
    const path = first ? first.pathname : location.pathname, query = first ? first.search : location.search;
    return (path === '/' || path === '') && !query;
}

/** A new install opens on the Inbox while it has welcome items, once per tab, only for the bare start (no link, no query). */
export function landOnWelcome() {
    if (!welcomeRows().length) return;
    if (!bareStart()) return;
    if (browserSession.get('coral-welcome-landed')) return; // storage that is blocked reads as empty: every start lands, and the items are short-lived
    browserSession.set('coral-welcome-landed', '1');
    window.switchNavTab?.('hub-inbox');
}
