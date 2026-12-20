/* Phone Teams view (#26217). Computer-qualified team keys prevent cross-machine collisions. */
import { loadStyles } from './lazy_styles.js';
await loadStyles('phone_teams.css');
import { state } from './state.js';
import { browserLocal } from './safe_storage.js';
import { escapeAttr, escapeHtml } from './html_escape.js';
import { sessionServer, sessionTeamKey, keyLabel, normServer } from './server_base.js';
import { sessionGoalText, sessionUnreadCount, resolveSessionIdentity, sessionStateInfo, SESSION_STATES } from './session_state.js';
import { registerActions } from './actions.js';
import { importOnce, loadedModule } from './import_once.js';
import { agentRowMark, inView } from './session_rows.js';
import { quickPick } from './group_cards.js';
import { _sortByOrder, _sortGroups } from './list_order.js';

// A team row's second line (task #27173): the newest message any of its agents sent or was sent (last_message of the live rows, which a computer reached through the Hub carries too), else the lead's goal.
let teamActivity, teamActivityText, activityLoading = false, activityFailed = false;
function activityReady() {
    const activity = loadedModule('./team_activity.js');
    if (activity) { ({teamActivity, teamActivityText} = activity); return true; }
    if (!activityLoading && !activityFailed) {
        activityLoading = true;
        importOnce('./team_activity.js').then(() => { activityLoading = false; syncPhoneTeams(); }, () => { activityLoading = false; activityFailed = true; syncPhoneTeams(); });
    }
    return false;
}

const phone = () => window.matchMedia('(max-width: 639px)').matches;
const esc = escapeHtml;
let currentTeam = null;
const teams = new Map();
const attention = new Map(), attentionPending = new Set();
function refreshAttention() {
    for (const t of teams.values()) {
        if (attentionPending.has(t.key) || Date.now() - (attention.get(t.key)?.at || 0) < 30000) continue;
        attentionPending.add(t.key);
        importOnce('./inbox_sidebar.js').then(m => m.refreshTeamNeedsCount(t.key)).then(count => {
            attention.set(t.key, {at: Date.now(), value: count.value || 0, complete: count.complete, firstReviewName: count.firstReviewName});
            syncPhoneTeams();
        }).catch(() => { attention.set(t.key, {at: Date.now(), value: 0, complete: false}); })
          .finally(() => attentionPending.delete(t.key));
    }
}
export function teamInitials(name) {
    const words = String(name).split(/[-_\s]+/).filter(Boolean);
    if (words.at(-1)?.toLowerCase() === 'team') words.pop();
    return words.slice(0, 2).map(w => w[0]).join('').toUpperCase() || 'T';
}
const label = s => resolveSessionIdentity(s) || s.display_name || s.name || 'Agent';
// Same lead rule as desktop leadOf (#27878): pick the agent titled Orchestrator (board_job_title, else role/display name/name), shown agents first then all live team agents, falling back to board_is_orchestrator only when none is titled Orchestrator; an explicit false still excludes (#27904).
const sameSession = (a, b) => !!a && !!b && a.session_id === b.session_id && sessionServer(a) === sessionServer(b);
const isCurrent = s => sameSession(s, state.currentSession);
const orchTitle = s => /^orchestrator$/i.test(s.board_job_title || s.role || s.display_name || s.name || '');
const orchFlag = s => s.board_is_orchestrator === true || (s.board_is_orchestrator !== false && orchTitle(s));
const leadOf = (agents, all) =>
    agents.find(s => s.board_is_orchestrator !== false && orchTitle(s))
    || all.find(s => s.board_is_orchestrator !== false && orchTitle(s))
    || agents.find(orchFlag)
    || all.find(orchFlag);
const isLead = (t, s) => sameSession(t?.lead, s);
function collect() {
    teams.clear(); const solo = [];
    for (const s of state.liveSessions || []) {
        if (s.archived || s.team_archived || (s.agent_type === 'terminal' && s.sleeping)) continue; // a terminal whose shell is gone is not listed or counted (task #27669)
        if (!s.board_project) { solo.push(s); continue; }
        const key = sessionTeamKey(s);
        if (!teams.has(key)) teams.set(key, {key, name: keyLabel(key), board: s.board_project, server: sessionServer(s), agents: []});
        teams.get(key).agents.push(s);
    }
    for (const t of teams.values()) {
        const shown = t.agents.filter(s => inView(s) || isCurrent(s));
        const all = (state.liveSessions || []).filter(s => sessionTeamKey(s) === t.key && !s.archived && !s.team_archived);
        t.lead = leadOf(shown, all);
        if (teamActivity) Object.assign(t, teamActivity(t.agents.map(s => {
            const i = sessionStateInfo(s);
            return {...s, working: i.key === 'working' || i.key === 'compacting', waiting_for_input: SESSION_STATES[i.key]?.attention || s.waiting_for_input};
        })));
        // needs: what an agent is blocked on, for the row and the sheet's words (task #27118); items: all that waits in the team's Needs you, for the bar and the tile that open it.
        t.needs = loadedModule('./inbox_sidebar.js')?.teamBlockedCount(t.key) ?? (loadedModule('./operator_asks.js')?.operatorAsks() || []).filter(a => a.board === t.board && normServer(a.server) === normServer(t.server)).length;
        t.items = Math.max(t.needs, attention.get(t.key)?.value || 0);
        t.firstReviewName = attention.get(t.key)?.firstReviewName || '';
        t.unread = t.agents.reduce((n,s) => n + sessionUnreadCount(s), 0);
    }
    return solo;
}
const pinsUnder = t => { const v = state.settings?.pinned_agents; if (!v || v === '[]') return ''; const m = loadedModule('./pins.js'); if (!m) { importOnce('./pins.js').then(() => { if (phone()) syncPhoneTeams(); }, () => {}); return ''; } return m.pinnedUnder(t.key, t.agents, t.name, true); }; // a team's pinned agents under its row (task #27639); pins.js only when something is pinned
const pulse = t => teamActivityText ? teamActivityText(t, t.needs, true) : 'Loading counts…';
const attrs = t => `data-team-key="${escapeAttr(t.key)}"`;
function avatar(name, cls='phone-team-avatar') { return `<span class="${escapeAttr(cls)}">${esc(teamInitials(name))}</span>`; }
// Task #26888 (the approved Teams colors mock): flat hairline rows with no avatar tile (and, task #27629, no status dot), and colour only for what needs you (amber) and the working count (green); every other word is grey.
function pulseHtml(t) {
    if (!teamActivityText) return esc(pulse(t));
    // Task #27667 (the approved Calm Tree list): line 2 is the signal only: what needs you (amber) and what is working (blue); a calm team says Idle, a sleeping one how many are asleep.
    const parts = [];
    const needs = t.needs || t.agents.filter(a => !a.sleeping && SESSION_STATES[sessionStateInfo(a).key]?.attention).length; // a member asking counts even before the Needs you count arrives
    if (needs) parts.push(`<span class="pt-needs-inline phone-team-needs-text">${needs} needs you</span>`);
    if (t.working) parts.push(`<span class="pt-working-count">${t.working} working</span>`);
    if (!parts.length) parts.push(`<span class="pt-muted-seg">${t.awake ? 'Idle' : t.asleep + ' asleep'}</span>`);
    return parts.join(' <span class="pt-sep" aria-hidden="true">·</span> ');
}
function row(t) {
    const open = teamOpen(t.key);
    const label = `${open ? 'Collapse' : 'Expand'} ${t.name}`;
    const sig = teamActivityText ? pulseHtml(t).replace(/<[^>]*>/g, '').replace(/\s*·\s*/g, ', ') : '', name = sig ? `${label}, ${sig}` : label; // the signal is part of the button's name: a screen reader hears what needs you (task #27667)
    return `<div class="phone-team-line${escapeAttr(t.needs ? ' needs-you' : '')}"><button type="button" class="phone-team-row${escapeAttr(t.needs ? ' needs-you' : '')}" data-on-click="phone-team-expand" ${attrs(t)} aria-expanded="${escapeAttr(String(open))}" aria-label="${escapeAttr(name)}"><span class="phone-team-copy"><span class="phone-team-top"><strong>${esc(t.name)}</strong>${t.awake ? `<span class="phone-team-awake">${t.awake}</span>` : ''}</span><span class="phone-team-pulse">${pulseHtml(t)}</span></span></button><button type="button" class="phone-team-open-page" data-on-click="phone-team-open-page" ${attrs(t)} aria-label="${escapeAttr('Open ' + t.name + ' team page')}">${OPEN_ICON}</button><button type="button" class="phone-team-expand" data-on-click="phone-team-chevron" ${attrs(t)} aria-expanded="${escapeAttr(String(open))}" aria-label="${escapeAttr('Show agents in ' + t.name)}" tabindex="-1" aria-hidden="true">${open ? CHEV_DOWN : CHEV_RIGHT}</button></div>${open ? teamAgents(t) : ''}`;
}
// Task #27625: a team row's chevron shows its agents under the row, as the desktop Teams view's fold does: awake agents in the list's order, then the asleep ones behind one "N asleep" fold (the team sheet's words and key), Orchestrator first.
const chev = d => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`, CHEV_RIGHT = chev('M9 5l7 7-7 7'), CHEV_DOWN = chev('M5 9l7 7 7-7');
const OPEN_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 19H5V5h7V3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2v-7h-2v7zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3h-7z"/></svg>';
const openKey = key => `coral-phone-team-open:${key}`;
const teamOpen = key => browserLocal.get(openKey(key)) === '1';
const leadFirst = (t, list) => [...list.filter(s => isLead(t, s)), ...list.filter(s => !isLead(t, s))];
// The team's Needs you group first (task #27984, team_needs.js): its number is the row's count, each agent behind it once with what it needs; they leave the groups below.
const NO_NEEDS = {n: 0, by: new Map(), loose: 0}, teamNeeds = t => { const m = loadedModule('./team_needs.js'); if (!m) needsLoad ||= importOnce('./team_needs.js').then(() => syncPhoneTeams(), () => { needsLoad = null; }); return m?.teamNeeds(t) || NO_NEEDS; }; // loaded with importOnce, so a failed load is retried (import_hygiene); the list redraws when it arrives (task #27984)
let needsLoad = null; // task #28211: team_needs.js is asked for by the first team drawn (teamNeeds), not when this module loads: it sits in the Inbox's lazy file, which a list with no team never needs
function needsGroup(t, needs) {
    if (!needs.n) return '';
    const more = needs.loose ? `<button type="button" class="btn btn-quiet phone-team-needs-more" data-on-click="phone-team-needs-page" ${attrs(t)}>${needs.loose === needs.n ? 'Open Needs you' : esc(`${needs.loose} more in Needs you`)}</button>` : '';
    return `<div class="phone-teams-section phone-team-needs-section"><strong>NEEDS YOU · ${Number(needs.n)}</strong></div>${[...needs.by].map(([s, words]) => sheetAgentRow(s, words)).join('')}${more}`;
}
function teamAgents(t) {
    const needs = teamNeeds(t), sorted = _sortByOrder(t.agents).filter(s => !needs.by.has(s)), visible = leadFirst(t, sorted.filter(s => inView(s) || isCurrent(s))), asleep = leadFirst(t, sorted.filter(s => !inView(s) && !isCurrent(s)));
    const expanded = browserLocal.get(`coral-sleeping-expanded:${t.key}`) === 'true';
    const fold = asleep.length ? `<button type="button" class="btn btn-quiet phone-team-agents-asleep" data-on-click="phone-team-row-asleep" ${attrs(t)} aria-expanded="${escapeAttr(String(expanded))}" aria-label="${escapeAttr(asleep.length + ' asleep in ' + t.name)}">${esc(`${asleep.length} asleep`)}</button>${expanded ? asleep.map(s => sheetAgentRow(s)).join('') : ''}` : '';
    return `<div class="phone-team-agents" role="group" aria-label="${escapeAttr('Agents in ' + t.name)}" ${attrs(t)}>${needsGroup(t, needs)}${needs.n && visible.length ? `<div class="phone-teams-section phone-team-rest-section"><strong>OTHERS · ${visible.length}</strong></div>` : ''}${visible.map(s => sheetAgentRow(s)).join('')}${fold}</div>`;
}

// An agent's state on the phone's cards says what the desktop row says (session_state.js), not only Working or Ready: an agent asking a question says Needs input (task #26782), a failed last turn says so (task #26727).
// Ready stays the word for a turn that ended and an idle agent; a state that needs you wears '!', a calm one '○'. text is the card's words; short is the team sheet's pill word.
function agentState(s) {
    const i = sessionStateInfo(s), working = i.key === 'working' || i.key === 'compacting';
    if (working) return { working, text: i.label };
    if (i.key === 'your_turn' || (i.key === 'idle' && i.label === 'Idle')) return { working, text: 'Ready', short: 'Ready' };
    return { working, attention: !!i.attention, text: i.attention ? `! ${i.label}` : i.label, short: SESSION_STATES[i.key]?.pill || i.label };
}
function soloRow(s) {
    const st = agentState(s);
    return `<button type="button" class="phone-solo-row" data-on-click="phone-solo-open" data-session-id="${escapeAttr(s.session_id)}" data-server="${escapeAttr(sessionServer(s))}"><span class="phone-team-copy"><span class="phone-team-top"><strong>${esc(label(s))}</strong></span><span class="phone-team-summary">${esc(sessionGoalText(s) || 'No messages yet')}</span><span class="phone-team-pulse"><span class="${escapeAttr(st.working ? 'pt-working-count' : 'pt-muted-seg')}">${esc(s.agent_type === 'terminal' ? 'Terminal · Connected' : st.text + (s.agent_type ? ' · '+s.agent_type : ''))}</span></span></span></button>`;
}
export function syncPhoneTeams() {
    const host = document.getElementById('mobile-agent-list'); if (!host) return;
    host.querySelector('.mobile-list-header')?.classList.toggle('phone-teams-filters-open', browserLocal.get('coral_display_panel_open') === '1');
    if (!phone()) {
        delete host.dataset.phoneTeams;
        const title=host.querySelector('.phone-teams-toggle');if(title){title.classList.remove('phone-teams-toggle');title.textContent='Agents';}
        host.querySelector('.phone-teams-tools')?.remove();
        syncPhoneTeamHeader(null);return;
    }
    host.setAttribute('data-phone-teams', browserLocal.get('coral-phone-agents-view') === 'agents' ? 'agents' : 'teams');
    if (!activityReady() && activityFailed) {
        host.classList.remove('phone-teams-no-cards');
        let list = host.querySelector('.phone-teams-list');
        if (!list) { list = document.createElement('section'); list.className = 'phone-teams-list'; host.append(list); }
        const error = '<div class="notice notice-error" role="alert">Could not load team counts. <button type="button" class="btn btn-small" data-on-click="phone-teams-retry">Retry</button></div>';
        if (list.innerHTML !== error) list.innerHTML = error;
        return;
    }
    const solo = collect();
    host.classList.toggle('phone-teams-no-cards', !teams.size && !solo.length);
    if (teams.size && host.dataset.phoneTeams === 'teams' && host.getClientRects().length) refreshAttention();
    const bar = host.querySelector('.phone-bar');
    if (bar && !bar.querySelector('.phone-teams-toggle')) {
        const title = bar.querySelector('.phone-bar-title');
        title.textContent = ''; title.classList.add('phone-teams-toggle');
        title.innerHTML = `<button type="button" data-on-click="phone-teams-mode" data-mode="teams" aria-label="Show teams">Teams</button><button type="button" data-on-click="phone-teams-mode" data-mode="agents" aria-label="Show individual agents">Agents</button>`;
        const account = bar.querySelector('.phone-account-btn');
        account.before(Object.assign(document.createElement('span'), {className:'phone-teams-tools', innerHTML:`<button type="button" data-on-click="phone-teams-search" aria-label="Search agents and messages"><span class="material-icons" aria-hidden="true">search</span></button><button type="button" class="sidebar-groupby-btn" data-on-click="display-panel-toggle" data-display-button title="Group and filter" aria-expanded="false" aria-controls="mobile-display-panel" aria-label="Group and filter"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M7 12h10M10 17h4"/></svg><span class="display-dot" data-display-badge hidden></span></button><button type="button" data-on-click="phone-fab" data-phone-teams-new aria-label="New" aria-haspopup="menu" aria-expanded="false"><span aria-hidden="true">+</span></button>`}));
    }
    host.querySelectorAll('.phone-teams-toggle button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === host.dataset.phoneTeams)));
    let list = host.querySelector('.phone-teams-list');
    if (!list) { list = document.createElement('section');list.className='phone-teams-list';host.append(list); }
    const query=(host.querySelector('.mobile-search-input')?.value||'').trim().toLowerCase();
    const matches=s => [label(s),sessionGoalText(s)].join(' ').toLowerCase().includes(query);
    const matched=[...teams.values()].filter(t=>t.name.toLowerCase().includes(query)||t.agents.some(matches));
    const AT=loadedModule('./active_teams.js');
    if(!AT && matched.some(t=>t.agents.every(s=>s.sleeping))) importOnce('./active_teams.js').then(()=>{if(phone())syncPhoneTeams();},()=>{});
    const entries=_sortGroups(matched.map(t=>[t.key,t.agents])); // the saved order, else first seen: the feed's order changes on every refresh (task #27626), so it is not the list's
    const picked=query ? Object.assign(entries,{idle:0,hide:false}) : (AT ? AT.pick(entries,{hold:true}) : Object.assign(quickPick(entries),{idle:0,hide:false}));
    const shownTeams=picked.map(([k])=>teams.get(k)).filter(Boolean);
    const asleepRow=picked.idle ? `<button type="button" class="btn btn-quiet" style="min-height:44px;width:100%;justify-content:flex-start;text-align:left;padding:0 16px" data-on-click="teams-show-all" aria-expanded="${escapeAttr(picked.hide?'false':'true')}">${esc(picked.hide?`${picked.idle} asleep team${picked.idle===1?'':'s'}`:'Hide asleep teams')}</button>` : '';
    const shownSolo=solo.filter(matches);
    const html = `<div class="phone-teams-section"><strong>TEAMS · ${shownTeams.length}</strong><span>Tap to expand</span></div>${shownTeams.map(t => row(t) + (teamOpen(t.key) ? '' : pinsUnder(t))).join('')}${asleepRow}<div class="phone-teams-section"><strong>SOLO · ${shownSolo.length}</strong><span>No team</span></div>${shownSolo.map(soloRow).join('')}`;
    if (list.innerHTML !== html) {
        // A redraw (counts arriving, a toggle) replaces the buttons; focus goes back to the same control (task #27625).
        const f = list.contains(document.activeElement) ? document.activeElement : null, id = b => [b.dataset.onClick, b.dataset.teamKey || '', b.dataset.sessionId || '', b.dataset.server || ''].join('|'), was = f && id(f);
        list.innerHTML = html;
        if (was) [...list.querySelectorAll('button')].find(b => id(b) === was)?.focus({preventScroll: true});
    }
    syncPhoneTeamHeader(state.currentSession);
}
async function openAgent(s) {
    if (!s) return;
    const m = await importOnce('./sessions.js');
    await m.selectLiveSession(s.name, s.agent_type, s.session_id, sessionServer(s));
    syncPhoneTeamHeader(s);
}
async function openPage(t, tab='messages') {
    closeSheet();
    const m = await importOnce('./team_page.js');
    await m.openTeamPage(t.key, {tab});
}
export function syncPhoneTeamHeader(s) {
    const identity = document.getElementById('terminal-header-identity'); if (!identity) return;
    const t = s?.board_project && teams.get(sessionTeamKey(s));
    const on = phone() && t && isLead(t, s);
    document.getElementById('live-session-view')?.classList.toggle('phone-team-chat', !!on);
    let teamIdentity = document.getElementById('phone-team-chat-identity');
    let roster = document.querySelector('[data-phone-team-roster]');
    if (!on) { teamIdentity?.remove();roster?.remove(); currentTeam = null;document.getElementById('phone-team-needs')?.remove();return; }
    currentTeam = t;
    if (!teamIdentity) { teamIdentity=document.createElement('button');teamIdentity.id='phone-team-chat-identity';teamIdentity.type='button';teamIdentity.setAttribute('data-on-click','phone-team-sheet');identity.after(teamIdentity); }
    const html = `${avatar(t.name)}<span><strong>${esc(t.name)} ▾</strong><small>${pulse(t)} · Orchestrator</small></span>`;
    if (teamIdentity.innerHTML !== html) teamIdentity.innerHTML = html;
    if (!roster) { roster=document.createElement('button');roster.type='button';roster.setAttribute('data-phone-team-roster','');roster.setAttribute('data-on-click','phone-team-sheet');teamIdentity.after(roster); }
    const n=t.agents.filter(s=>s.agent_type!=='terminal').length;roster.innerHTML=`<span class="material-icons" aria-hidden="true">group</span> ${Number(n)}`;roster.setAttribute('aria-label',`Team roster, ${n} agents`);
    let needs=document.getElementById('phone-team-needs');
    if(t.items){
        if(!needs){needs=document.createElement('button');needs.id='phone-team-needs';needs.type='button';needs.setAttribute('data-on-click','phone-team-needs');document.querySelector('#live-session-view .terminal-header')?.append(needs);}
        const words=`${t.items} ${t.items===1?'item':'items'} waiting on you${t.firstReviewName ? ' · '+t.firstReviewName : ''} · Review`;
        needs.textContent=`${t.items} Review ›`;needs.setAttribute('aria-label',words);needs.title=words;
    }else needs?.remove();
    const input=document.getElementById('command-input');if(input)input.placeholder=`Message ${t.name}...`;
}
function closeSheet() { document.querySelector('.phone-team-sheet')?.close(); document.querySelector('.phone-team-sheet')?.remove(); }
function sheetAgentRow(s, needs = null) {
    const [mark, word] = agentRowMark(s), line = needs ? needs.join(' · ') : (s.session_id === state.currentSession?.session_id ? 'Viewing now · ' : '') + (sessionGoalText(s) || 'No messages yet');
    const lead = isLead(teams.get(sessionTeamKey(s)), s);
    return `<button class="phone-team-sheet-agent${escapeAttr(isCurrent(s) ? ' is-current' : '')}" type="button" data-on-click="phone-solo-open" data-session-id="${escapeAttr(s.session_id)}" data-server="${escapeAttr(sessionServer(s))}"><span class="phone-solo-avatar">${esc(label(s)[0]||'A')}<span class="phone-agent-mark ${escapeAttr(mark)}" role="img" aria-label="${escapeAttr(word)}" title="${escapeAttr(word)}"></span></span><span><strong>${esc(label(s))}</strong><small${needs ? ' class="phone-team-need-line"' : ''}>${esc(line)}</small></span><span class="phone-team-agent-state">${esc(lead?'Open':(st=>(st.working?st.text:st.short)+' ›')(agentState(s)))}</span></button>`;
}
function showSheet() {
    const t=currentTeam;if(!t)return;closeSheet();
    const needs = teamNeeds(t), all = t.agents.filter(s => s.agent_type !== 'terminal'), agents = all.filter(s => !needs.by.has(s)), terms = t.agents.filter(s => s.agent_type === 'terminal'); // terminals are their own group, last (task #27669)
    const visible = leadFirst(t, agents.filter(s => inView(s) || isCurrent(s)));
    const asleep = leadFirst(t, agents.filter(s => !inView(s) && !isCurrent(s)));
    const termsHtml = terms.length ? `<div class="phone-teams-section"><strong>TERMINALS · ${terms.length}</strong></div>${terms.map(s => sheetAgentRow(s)).join('')}` : '';
    const expanded = browserLocal.get(`coral-sleeping-expanded:${t.key}`) === 'true';
    const asleepHtml = asleep.length ? `<button type="button" class="btn btn-quiet" style="min-height:44px;width:100%;justify-content:flex-start;text-align:left" data-on-click="phone-team-sheet-asleep" aria-expanded="${escapeAttr(expanded ? 'true' : 'false')}" aria-label="${escapeAttr(asleep.length + ' asleep in ' + t.name)}">${esc(`${asleep.length} asleep`)}</button>${expanded ? asleep.map(s => sheetAgentRow(s)).join('') : ''}` : '';
    const d=document.createElement('dialog');d.className='phone-team-sheet' + (t.items ? ' has-needs' : '');d.setAttribute('aria-label',`${t.name} team`);
    d.innerHTML=`<div class="phone-team-sheet-head">${avatar(t.name)}<span><strong>${esc(t.name)}</strong><small>${all.length} agents · ${t.working} working · ${t.needs} needs you</small></span><button type="button" data-on-click="phone-team-sheet-close" aria-label="Close team sheet">×</button></div><div class="phone-team-sheet-tiles">${[['messages','Board','chat_bubble_outline'],['goals','Goals','flag'],['tasks','Tasks','check_box'],['needs','Needs','error_outline']].map(([tab,name,icon])=>`<button type="button" data-on-click="phone-team-page" data-tab="${escapeAttr(tab)}"><span class="material-icons" aria-hidden="true">${esc(icon)}</span>${esc(name)}${tab==='needs'&&t.items?' '+t.items:''}</button>`).join('')}</div>${needsGroup(t, needs)}<div class="phone-teams-section"><strong>TEAM AGENTS · ${all.length}</strong><button type="button" data-on-click="phone-team-add"><span aria-hidden="true">+</span> Add agent</button></div>${visible.map(s => sheetAgentRow(s)).join('')}${asleepHtml}${termsHtml}<button class="phone-team-full-page" type="button" data-on-click="phone-team-page" data-tab="artifacts">Open full Team page (Artifacts, Knowledge, Settings) ›</button>`;
    document.body.append(d);d.showModal();
}
const toggleTeam = el => { const k = openKey(el.dataset.teamKey); if (teamOpen(el.dataset.teamKey)) browserLocal.remove(k); else browserLocal.set(k, '1'); el.focus(); syncPhoneTeams(); };
registerActions({
    'phone-teams-retry': () => {activityFailed=false;syncPhoneTeams();},
    'phone-teams-mode': el => {browserLocal.set('coral-phone-agents-view',el.dataset.mode);syncPhoneTeams();},
    'phone-teams-search': () => {const h=document.getElementById('mobile-agent-list');h.classList.toggle('phone-teams-searching');h.querySelector('.mobile-search-input')?.focus();},
    'phone-solo-open': el => {const s=state.liveSessions.find(s=>s.session_id===el.dataset.sessionId&&sessionServer(s)===el.dataset.server);closeSheet();return openAgent(s);},
    'phone-team-open-page': el => { const t = teams.get(el.dataset.teamKey); if (t) return openPage(t); },
    'phone-team-chevron': toggleTeam,
    'phone-team-expand': toggleTeam,
    'phone-team-row-asleep': el => { const k = `coral-sleeping-expanded:${el.dataset.teamKey}`; browserLocal.set(k, browserLocal.get(k) === 'true' ? 'false' : 'true'); el.focus(); syncPhoneTeams(); },
    'phone-team-sheet': showSheet,
    'phone-team-sheet-asleep': () => {
        if (!currentTeam) return;
        const k = `coral-sleeping-expanded:${currentTeam.key}`;
        browserLocal.set(k, browserLocal.get(k) === 'true' ? 'false' : 'true');
        showSheet();
        // The new sheet opens at the top, even if the toggle was below a long roster.
        document.querySelector('.phone-team-sheet[open] [data-on-click="phone-team-sheet-asleep"]')?.focus();
    },
    'phone-team-needs': () => currentTeam && openPage(currentTeam,'needs'),
    'phone-team-needs-page': el => { const t = teams.get(el.dataset.teamKey) || currentTeam; closeSheet(); if (t) return openPage(t, 'needs'); },
    'phone-team-sheet-close': closeSheet,
    'phone-team-page': el => currentTeam && openPage(currentTeam,el.dataset.tab),
    'phone-team-add': () => {const t=currentTeam;closeSheet();if(t)window.showAddAgentToBoard?.(t.key,t.agents.find(s=>s.working_directory)?.working_directory||'');},
});

// The home launcher follows its header button even when notices or larger text move it.
document.addEventListener('click', event => {
    const button = event.target.closest('[data-phone-teams-new]');
    if (button) document.getElementById('phone-fab-menu')?.style.setProperty('--phone-team-menu-top', `${button.getBoundingClientRect().bottom + 4}px`);
}, true);
