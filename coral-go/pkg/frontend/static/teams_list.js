const { withRowModes } = await importOnce('./list_row_modes.js');
const modeRows = withRowModes([{key:'name',label:'Team',width:'minmax(12rem,1fr)'},'status','agent','updated','star']);
/* The Inbox's Teams folder on the shared rows (task #22530, team mock v4 frame "0. Teams list"). A team is one 2-line row: its name (and its computer when it is not this one), then "4 active goals ·
 * 6 agents (3 working)"; on the right its star, its agents as a stack, its status (N need you, Working, All well, Asleep, Archived) and when it last spoke. The hover has Open team and Sleep or Wake
 * (an archived team: Open team and Restore), the rest is in its ⋯. The archived teams follow in a list of their own under "Archived teams · N". All, Active and Archived pick which (the toolbar's pills).
 *   teamsShow() / setTeamsShow(key)       -> which teams the folder lists: 'all', 'active' or 'archived'
 *   teamsNode(teams, ctx)                 -> the folder's lists; teams: [{ key, board, name, server, host, archived, archivedAt, stamp, starred, open(), star(on), actions }]
 *   teamsSignature(teams)                 -> what the rows show, so the folder is drawn again only when it changes
 *   phoneHead(count, onNew) / findButton() -> a phone's head (the mock): "Teams 4" and + Team in the top bar, the search behind a Search button in the row below
 * Names come from boards and agents: they are only ever text. */
import { importOnce } from './import_once.js';
import { state } from './state.js';
import { loadStyles } from './lazy_styles.js';
import { isPhoneLayout, isPhoneBar } from './phone_layout.js';
let flags = null; importOnce('./has_flags.js').then(m => { flags = m; }).catch(() => {}); // the field shows by a has_flags name: flag it before the focus (task #25535)
const [{ parts, rowTime }, AT, LB, TO, TD] = await Promise.all([importOnce('./inbox_row.js'), importOnce('./archived_teams.js'), importOnce('./list_base.js'), importOnce('./team_order.js'), importOnce('./team_drag.js'), loadStyles('teams_list.css')]);

let show = 'all';
export const teamsShow = () => show;
export function setTeamsShow(key) { show = ['active', 'archived'].includes(key) ? key : 'all'; }

let needsOf = null, redraw = null, refreshNeeds = null; // the team page's own Needs you count (inbox_sidebar.js teamNeedsCount), read once that file is loaded: it loads this folder, so it is not awaited here
importOnce('./inbox_sidebar.js').then(m => { needsOf = m.teamNeedsCount; refreshNeeds = m.refreshTeamNeedsCount; redraw?.(); }).catch(() => {});
document.addEventListener('coral:team-needs-count', () => redraw?.());

const TONE = { warn: 'tl-warn', active: 'tl-active', ok: 'tl-ok', muted: 'tl-muted' }; // spelled whole so the stylesheet's census finds them
const n = (c, w) => `${c} ${w}${c === 1 ? '' : 's'}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : ''; };
const agentsOf = t => (state.liveSessions || []).filter(a => a.board_project === t.board && !a.archived);

/** What a team's row says, from its agents, its goals and what waits for the person. */
function facts(t) {
    const agents = agentsOf(t), awake = agents.filter(a => !a.sleeping), working = awake.filter(a => a.working).length;
    const attention = needsOf?.(t.key);
    const needs = t.archived ? 0 : Math.max(0, Number(attention?.value) || 0), goals = AT.openGoals(t.key);
    if (t.archived) { const kept = AT.goalsKept(t.key), when = day(t.archivedAt); return { agents, line: [n(kept, 'kept goal'), when ? `archived ${when}` : 'archived'].join(' · '), status: ['Archived', 'neutral'], tone: 'muted' }; }
    const crew = !agents.length ? 'no agents' : working ? `${n(agents.length, 'agent')} (${working} working)` : awake.length ? `${n(agents.length, 'agent')}${needs || !attention?.complete ? '' : ' · all caught up'}` : `${n(agents.length, 'agent')} · all sleeping`;
    const line = [goals == null ? '' : n(goals, 'active goal'), crew].filter(Boolean).join(' · ');
    const [status, tone] = needs ? [[`${needs} need you`, 'amber'], 'warn'] : working ? [['Working', 'blue'], 'active'] : awake.length ? [['All well', 'green'], 'ok'] : agents.length ? [['Asleep', 'neutral'], 'muted'] : [null, 'muted'];
    return { agents, awake, line, status, tone };
}

/** The agents as a stack of three circles and "+N" (the mock), named for a screen reader. */
function stack(agents) {
    const w = document.createElement('span'); w.className = 'tl-stack'; w.setAttribute('role', 'img'); w.setAttribute('aria-label', agents.map(a => a.display_name || a.name).join(', '));
    for (const a of agents.slice(0, 3)) w.append(parts.agentNode({ name: a.display_name || a.name, run: () => {} }).firstChild); // the circle alone (aria-hidden): the stack is named
    if (agents.length > 3) { const m = document.createElement('span'); m.className = 'tl-more'; m.textContent = `+${agents.length - 3}`; w.append(m); }
    return w;
}

function teamModel(t) {
    const f = facts(t), asleep = !t.archived && f.agents.length > 0 && !f.awake.length;
    const open = isPhoneLayout() ? [] : [{ label: 'Open team', primary: true, run: () => t.open() }]; // a phone's ⋯ starts with the row's own Open
    const actions = [...open, t.archived ? { label: 'Restore', run: () => window.toggleTeamSleep?.(t.key, 'restore') } : { label: asleep ? 'Wake' : 'Sleep', run: () => window.toggleTeamSleep?.(t.key, asleep ? 'wake' : 'sleep') }];
    const more = t.archived ? [] : [...t.actions.filter(a => a.label !== 'Open team' && a.label !== 'Sleep team').map(a => ({ ...a, description: a.help })), { label: 'Move up', run: () => TO.moveTeam(t.key, -1, liveKeys) }, { label: 'Move down', run: () => TO.moveTeam(t.key, 1, liveKeys) }]; // an archived team's two actions are both on its hover (a phone's ⋯ lists them); a hint is said under the item's name
    return { kind: 'team', kindLabel: 'Team', icon: 'team', key: t.key, cls: `tl-row ${TONE[f.tone]}`, title: t.name, name: t.name, done: t.archived, open: { run: () => t.open(), label: `Open team ${t.name}` },
        badges: t.host ? [{ text: t.host }] : [], context: [f.line], star: { on: !!t.starred, run: () => t.star(!t.starred) }, agent: f.agents.length ? { name: f.agents[0].display_name || f.agents[0].name, node: stack(f.agents) } : undefined,
        status: f.status ? { text: f.status[0], tone: f.status[1] } : undefined, time: t.stamp ? { at: t.stamp } : undefined, actions, more, data: { team: t.key } };
}
let liveKeys = []; // the live teams as drawn, top to bottom: what Move up, Move down and a drop count places in (task #26577)
const teamRow = t => { const { row } = modeRows.rowOf(teamModel(t)); if (!t.archived) row.append(TD.gripNode(t.key, t.name)); return row; };

/** The folder's lists: the teams the pills pick, the archived ones in their own list under their heading. */
export function teamsNode(teams, ctx = {}) {
    redraw = ctx.redraw || null;
    teams = TO.sortTeams(teams);
    if (show !== 'archived') for (const t of teams.filter(t => !t.archived)) refreshNeeds?.(t.key);
    const live = teams.filter(t => !t.archived), gone = teams.filter(t => t.archived), wrap = document.createElement('div'); wrap.className = 'tl-wrap';
    // one list element per folder, kept across draws; a team whose facts did not change keeps its row (list_base.js, task #25658)
    const list = (teams, key, label) => { const l = LB.stableList(listHost, key, () => { const e = modeRows.rowList({ star: true, cls: 'tl-list', label }); e.dataset.list = key; return e; }); if (key === 'teams') { liveKeys = teams.map(x => x.key); TD.enableTeamDrag(l, { rowSel: '.ir-row', keyOf: r => r.dataset.team, keys: () => liveKeys, move: (k, i) => TO.moveTeamTo(k, i, liveKeys), redraw: () => redraw?.() }); } const sig = teams.map(teamSig).join('|'); const o = { key: x => x.key, model: teamModel }; if (!LB.unchanged(l, sig)) { LB.patchRows(l, teams, { ...o, sig: teamSig, build: teamRow }); LB.markDrawn(l, sig); } else LB.rebindRows(l, teams, o); return l; }; // a skipped redraw still hands the kept rows this draw's teams, so a click runs their callbacks
    if (show !== 'archived' && live.length) wrap.append(list(live, 'teams', 'Teams'));
    if (show !== 'active' && gone.length) {
        const head = document.createElement('div'); head.className = 'tl-section';
        const left = document.createElement('span'), count = document.createElement('span'), right = document.createElement('span');
        left.textContent = 'Archived teams '; count.className = 'tl-n'; count.textContent = `· ${gone.length}`; left.append(count);
        right.className = 'tl-n'; right.textContent = 'Open without restoring'; const wide = document.createElement('span'); wide.className = 'tl-wide'; wide.textContent = ' · opens in Inbox'; right.append(wide); // a phone says the first words only (the mock)
        head.append(left, right); wrap.append(head, list(gone, 'teams-archived', 'Archived teams'));
    }
    return wrap;
}

const listHost = {}; // the key the folder's lists are kept under
const teamSig = t => { const f = facts(t); return JSON.stringify([isPhoneLayout(), t.key, t.name, t.host, t.archived, t.stamp, t.stamp ? rowTime(t.stamp) : '', t.starred, f.line, f.status, f.tone, f.awake?.length, f.agents.map(a => [a.name, a.display_name]), t.actions.map(a => [a.label, a.help])]); }; // with the time as the words shown now: no ticker redraws a kept row's "14m ago" (task #25757)
export const teamsSignature = teams => JSON.stringify([show, !!needsOf, TO.sortTeams(teams).map(t => { const f = facts(t); return [t.key, t.name, t.host, t.archived, t.stamp, t.stamp ? rowTime(t.stamp) : '', t.starred, f.line, f.status, f.agents.map(a => [a.name, a.display_name])]; })]); // the time as the words shown now too, so the folder draws again when "14m ago" moves on (task #25757)

/* A phone's head (team mock v4, the phone frame): the top bar says "Teams 4" with + Team at its right, and the search waits behind a small Search button in the row under it (the bar's own search field
 * shows when it is pressed). Only where the top phone bar is drawn (isPhoneBar); teams_list.css shows the head only while the Teams folder's bar has its Search button. */
let searchOpen = false;
const headOf = () => document.querySelector('#top-phone-bar > .tl-phone-head');
export function phoneHead(count, onNew) {
    const bar = document.getElementById('top-phone-bar'); if (!bar || !isPhoneBar()) return;
    let head = headOf();
    if (!head) {
        head = document.createElement('span'); head.className = 'tl-phone-head';
        const c = document.createElement('span'); c.className = 'tl-phone-count';
        const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-small tl-phone-new'; const plus = document.createElement('span'); plus.setAttribute('aria-hidden', 'true'); plus.textContent = '+'; b.append(plus, ' Team'); b.setAttribute('aria-label', 'New team'); // the mock's "+ Team": the plus is a glyph, the button is named New team (create_button_census)
        b.addEventListener('click', () => head._onNew?.());
        head.append(c, b); bar.append(head);
    }
    head._onNew = onNew;
    head.firstChild.textContent = String(count); head.firstChild.setAttribute('aria-label', n(count, 'active team'));
    head.toggleAttribute('data-search', searchOpen);
}
let find = null;
export function findButton() {
    if (!find) {
        find = document.createElement('button'); find.type = 'button'; find.className = 'btn btn-small tl-find'; find.textContent = 'Search'; find.setAttribute('aria-label', 'Search teams');
        find.addEventListener('click', () => { searchOpen = !searchOpen; const head = headOf(); head?.toggleAttribute('data-search', searchOpen); if (head) flags?.flagUp(head); find.setAttribute('aria-expanded', String(searchOpen)); if (searchOpen) document.querySelector('#top-phone-bar .phone-bar-search')?.focus(); });
    }
    find.setAttribute('aria-expanded', String(searchOpen));
    return find;
}
