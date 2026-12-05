/* The Inbox's welcome items for a new install (#11443, the operator via coral-hub #139185): five rows in Needs you, each a real action that marks itself done when its step is seen.
 * The server turns them on for an install that has never run (inbox_welcome = on, server.go seedNewInstallInboxWelcome); one that has run never has the setting. What is done, read or dismissed is
 * kept in inbox_welcome_done (comma-separated ids) with the Coral's settings, so another browser agrees; when all five are done, or the person hides them, the setting goes off for good.
 * Detection is the step itself: an agent exists, a team exists, a computer or the Hub is connected. They are not alarms: not in the Inbox badge, no toast, no alert, and they sit under real work. */
import { state } from './state.js';
import { serverFetch, currentServer, isCloud } from './server_base.js';
import { importOnce } from './import_once.js';
import { browserSession } from './safe_storage.js';
let _shown = -1; // the open items drawn last: Needs you redraws when their number changes (they are listed, not counted: #19274)
const setWelcomeCount = n => { if (n !== _shown) { _shown = state.welcomeN = n; document.dispatchEvent(new CustomEvent('coral:welcome-changed')); } };

export const WELCOME_IDS = ['guide', 'agent', 'welcome', 'team', 'asks']; // the guide is the first thing a new person sees (#18825, the Operator: "This can be the first item we show users")
const GUIDE_URL = '/static/guide/getting-started.md';
export const WELCOME = {
    welcome: { title: 'Welcome to Coral', text: 'This is your Inbox. Anything an agent needs from you shows up here, so you never have to watch a terminal.', go: 'Got it', dismiss: false },
    agent: { title: 'Start your first agent', text: 'Pick a folder and a CLI, and Coral starts it for you.', go: 'New agent', dismiss: true },
    team: { title: 'Make a team so agents can work together', text: 'A team gives agents a shared board to talk and hand off work.', go: 'New team', dismiss: true },
    asks: { title: 'How agents ask you for things', text: 'Approvals, dialogs and review artifacts all land here. A short read, then it clears.', go: 'Read it', dismiss: true },
    setup: { title: 'Get set up with Claude, Codex or Antigravity', text: 'Coral runs agents through one of these. Set one up and the rest of this guide works.', go: 'Set up an agent', dismiss: false }, // #18752: shown first while none is ready, and clears itself
    guide: { title: 'Read the Coral guide', text: 'A short tour of the Inbox, launching your first agent, and teams and goals.', go: 'Open guide', dismiss: true },
};

let _launching = false;
export const holdFirstTeam = on => { _launching = on; };
/** Launch your first team (#23922): the one item of a new install, due while the setting is on and there is no team and no agent (a sign-in terminal is not an agent). */
export function firstTeamDue() {
    if ((state.settings || {}).inbox_first_team !== 'on' || isCloud()) return false;
    if (_launching) return true; // its own agent shows in the list before the launch has answered
    if ((state.liveSessions || []).some(s => s.agent_type !== 'terminal') || _teams > 0) { save({ inbox_first_team: 'off' }, { auto: true }); return false; } // they started something another way: the ordinary Getting started items
    return true;
}
/** After the launch the guide comes from the team's Orchestrator (#23922). */
const FROM_ORCHESTRATOR = { guide: { title: 'Getting started guide', text: 'A 3-minute tour: your Inbox, giving me goals, and adding agents.', go: 'Open guide', dismiss: true, from: 'Orchestrator \u00b7 demo-team' } };
const itemOf = id => ({ ...WELCOME[id], ...((state.settings || {}).inbox_first_team === 'launched' ? FROM_ORCHESTRATOR[id] : null) });
const row = (id, w) => ({ welcome: { id, ...w }, session_id: `welcome:${id}`, display_name: w.title, board_project: '', server: '', waiting_kind: 'welcome', waiting_summary: w.text, waiting_since: '' });

export const welcomeOn = () => (state.settings || {}).inbox_welcome === 'on';
const doneList = () => new Set(String((state.settings || {}).inbox_welcome_done || '').split(',').map(s => s.trim()).filter(id => WELCOME_IDS.includes(id) || id === 'setup'));

let _teams = null, _teamsAt = 0; // the teams on this Coral (GET /api/board/projects): read while the team step is open, at most every 5 s
function readTeams() {
    if (Date.now() - _teamsAt < 5000) return;
    _teamsAt = Date.now();
    serverFetch(currentServer(), '/api/board/projects').then(r => r.ok ? r.json() : null).then(rows => {
        const had = _teams; _teams = Array.isArray(rows) ? rows.length : null;
        if (_teams !== had) document.dispatchEvent(new CustomEvent('coral:welcome-changed'));
    }).catch(() => {});
}

let _setupNone = null, _probing = false, _setupShown = false; // #18752: whether none of the three agents is installed (null until the first answer)
function probeSetup() {
    if (_probing || (state.settings || {}).inbox_welcome_setup !== 'on' || _setupNone === false) return;
    _probing = true;
    importOnce('./setup_agent.js').then(m => m.noneReady()).then(none => {
        const had = _setupNone; _setupNone = none; _probing = false;
        if (!none) save({ inbox_welcome_setup: 'off', ...(_setupShown ? { inbox_welcome_done: [...new Set([...doneList(), 'setup'])].join(',') } : {}) }, { auto: true }); // one is ready: the row never comes back
        if (_setupNone !== had) document.dispatchEvent(new CustomEvent('coral:welcome-changed'));
    }).catch(() => { _probing = false; });
}
/** Whether the step of one item has happened. */
export function seen(id) {
    if (id === 'agent') return (state.liveSessions || []).length > 0;
    if (id === 'team') return _teams > 0;
    return false;
}

/** The ids no longer to show: done, read or dismissed before, or their step is seen now. */
export const finished = () => { const d = doneList(); for (const id of WELCOME_IDS) if (seen(id)) d.add(id); return d; };

/** The welcome rows of Needs you (the Inbox draws them like a failed run: an item with its own actions), none when they are off. */
export function welcomeRows() {
    if ((state.settings || {}).inbox_first_team === 'on') { readTeams(); if (firstTeamDue()) return [row('first', { title: 'Launch your first team', text: 'A team is a group of AI agents that work together on this computer.', go: 'Launch', dismiss: false })]; }
    if (!welcomeOn()) return [];
    if (!finished().has('team')) readTeams();
    probeSetup();
    const d = finished();
    if (_setupNone && (state.settings || {}).inbox_welcome_setup === 'on') _setupShown = true;
    return [...(_setupNone && (state.settings || {}).inbox_welcome_setup === 'on' ? ['setup'] : []), ...WELCOME_IDS.filter(id => !d.has(id))].map(id => row(id, itemOf(id)));
}

/** Existing saved completion ids supply the counter; no new goal or migration is needed. */
export function welcomeProgress() {
    const done = finished(), total = WELCOME_IDS.length + Number(_setupShown || done.has('setup') || (_setupNone && (state.settings || {}).inbox_welcome_setup === 'on'));
    const left = welcomeRows().length, completed = Math.max(0, total - left);
    return { left, total, done: completed, summary: completed ? `${left} left · ${completed} of ${total} done` : `${total} steps · From Coral`, label: `Getting started, ${left} left, ${completed} of ${total} done` };
}
export function hideGettingStarted() {
    save({ inbox_welcome: 'off' }); setWelcomeCount(0);
    document.dispatchEvent(new CustomEvent('coral:welcome-changed'));
}

let _saving = Promise.resolve();
export function save(values, { auto = false } = {}) { // auto: the page keeping its own count (a step done elsewhere), not a click: Activity does not record it (#16972)
    Object.assign(state.settings || (state.settings = {}), values);
    _saving = _saving.then(() => fetch('/api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json', ...(auto ? { 'X-Coral-Auto-Save': '1' } : {}) }, body: JSON.stringify(values) })).catch(() => {}); // kept for this page if it fails: the server shows them again next time
}

/** Keep the setting in step: a step seen is remembered (deleting the agent later brings nothing back), and with all five done the items are off for good. Safe to call often. */
export function syncWelcome({ quiet = false } = {}) {
    const hadOpen = _shown > 0;
    setWelcomeCount(welcomeRows().length); // before anything else
    if (!welcomeOn() || (state.settings || {}).inbox_first_team === 'on') return;
    if (!finished().has('team')) readTeams();
    const have = doneList(), now = finished();
    if (WELCOME_IDS.every(id => now.has(id)) && ((state.settings || {}).inbox_welcome_setup !== 'on' || _setupNone === false)) { save({ inbox_welcome_done: [...now].join(','), inbox_welcome: 'off' }, { auto: true }); if (hadOpen && !quiet) importOnce('./notifications.js').then(m => m.showToast('Getting started is done.')); return; }
    if (now.size === have.size && [...now].every(id => have.has(id))) return;
    save({ inbox_welcome_done: [...now].join(',') }, { auto: true });
}

function mark(id) {
    const d = finished(); d.add(id);
    save({ inbox_welcome_done: [...d].join(',') });
    syncWelcome();
    setWelcomeCount(welcomeRows().length);
    document.dispatchEvent(new CustomEvent('coral:welcome-changed'));
}

/** An item's own action. */
export async function runWelcome(id) {
    if (id === 'first') return importOnce('./first_team.js').then(m => m.focusFirstTeam()); // the ordinary row's Open action focuses its launch controls
    if (id === 'welcome') { mark('welcome'); return; }
    if (id === 'setup') { importOnce('./setup_agent.js').then(m => m.openSetupDialog({ onReady: () => { _setupNone = false; save({ inbox_welcome_setup: 'off', inbox_welcome_done: [...new Set([...doneList(), 'setup'])].join(',') }); syncWelcome(); setWelcomeCount(welcomeRows().length); document.dispatchEvent(new CustomEvent('coral:welcome-changed')); } })); return; }
    if (id === 'agent' || id === 'team') { return importOnce('./welcome_launch.js').then(m => m.openWelcomeLaunch(id)); }
    if (id === 'guide') { importOnce('./artifact_viewer.js').then(m => m.openBundledDocument({ title: 'Getting started with Coral', name: 'getting-started.md', url: GUIDE_URL })); return; } // the guide (about 1.2 MB with its pictures, inside the binary: served from the embedded files, never from the network) is read when the row is opened, never at start (page_weight)
    if (id === 'asks') importOnce('./welcome_asks.js').then(m => m.readAsks(WELCOME.asks.title, () => mark('asks'))); // the long read arrives when it is opened, not at start (page_weight)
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
