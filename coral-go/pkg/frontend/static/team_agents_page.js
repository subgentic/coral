const { withRowModes } = await importOnce('./list_row_modes.js');
const modeRows = withRowModes([{key:'name',label:'Agent',width:'minmax(8rem,1fr)'},{key:'doing',label:'Doing',width:'minmax(10rem,2fr)'},{key:'open',label:'Tasks',width:'64px'},{key:'model',label:'Model',width:'100px'},{key:'search',label:'Search',width:'72px'},'status','updated'], { ownHeader: true, aliases: { onTask: 'updated' } });
/* The team page's Agents tab (#7453 stage 3, UI/UX's Team view design): status chips with counts, one table of everyone on the board (Agent, Status, Doing, Provider and more), and an agent's own page.
 * A live row opens that agent's chat (local or a Hub computer's), by click or Enter, with no button of its own (#15857); an ended agent's or a terminal's row opens its page, where Resume is. "Remind <name>" is on the agent's own page and opens a small dialog (the message, a repeat, Remind): the message goes now as an @mention board message to the agent, and with a repeat the repeating reminder is set too; then "Reminded <name>."
 * in a polite status. An agent that already has a repeating reminder has Edit reminder and Remove reminder on its page. Everything drawn is built with the DOM and textContent: names, reasons and task titles are written by agents.
 * Lazy: team_page.js imports it. */
import { reasonOf } from './request_json.js';
import { importOnce } from './import_once.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('team_agents.css');
import { foldWayBack } from './way_back.js';
import { state } from './state.js';
import { toggleAgentSleep } from './agent_actions.js';
import { modelName, typeName } from './model_labels.js'; // the Model column's words (#16671); the start bundle holds it, so no await in this lazy module (#18160)
import { boardFetch, inTeam, keyLabel, isCloud, splitKey, sessionServer, serverUrl } from './server_base.js';
import { pollEvery } from './overload.js';
import { OPERATOR_ID } from './utils.js';
import { isPhoneLayout } from './phone_layout.js';
const { taskLabel, taskText } = await importOnce('./task_label.js');
import { refreshTeamAvailability, pollTeamAvailability, remindAgent, stopAgentReminder } from './team_availability.js';
const { openRemindDialog, REPEATS } = await importOnce('./team_remind_dialog.js');
const { searchChip, readSearchLevels, readBoardLevels, openSearchAccess } = await importOnce('./search_access.js'); // how far an agent's chat search reaches (#11048)
const { isArchivedAgent, shownAgentCount, teamIsArchived } = await importOnce('./archived_teams.js'); // the tab's count and this list use one rule (tasks #27884, #27929)
const Toolbar = await importOnce('./team_toolbar.js'); // the one toolbar of the team tabs (#7717)
const { el } = await importOnce('./team_table.js');
const { rowHeader } = await importOnce('./inbox_row.js'); // an agent is a row of the shared library (task #22432, mock v4)
// lazy modules load the others they need through importOnce, so a failed load is retried

const DT = await importOnce('./data_table.js');
const { statusMark } = await importOnce('./status_mark.js'); // lazy like this page: a lazy module is loaded through importOnce (import_hygiene)
const { mountAgentReviewSettings } = await importOnce('./agent_review_settings.js');
const { mountAgentReminders } = await importOnce('./agent_reminders.js');

// The chips: the statuses people look for first; any other status that has agents gets its own chip after them.
// One word for a working agent (#15830, design guidelines 4.5): Working covers busy and an idle agent whose task is started; the task number is in Doing. The strip keeps four (All, Working, Has a task, Sleeping); the other states are in a More select beside it.
const STRIP = ['working', 'has_task', 'sleeping'], MORE = ['available', 'queued', 'waiting', 'needs_input', 'offline', 'unavailable', 'unknown', 'archived'];
const BUCKET_WORD = { working: 'Working', has_task: 'Has a task', available: 'Waiting for work', queued: 'Queued', waiting: 'Waiting', needs_input: 'Needs input', sleeping: 'Sleeping', offline: 'Not running', archived: 'Archived', unavailable: 'Unavailable', unknown: 'Not reported' };
const MARK = { working: 'working', needs_input: 'waiting', sleeping: 'sleeping', offline: 'done', unavailable: 'failed' }; // any other state is the grey hollow dot
const PROVIDER = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', antigravity: 'Antigravity', gemini: 'Antigravity', pi: 'Pi', terminal: 'Terminal' };

const model = { team: '', data: null, levels: new Map(), filter: 'all', search: '', failed: '', loading: false };
let root = null, hooks = {};
const subscribed = new Set(); // teams the operator is already subscribed to on this page, so a Remind is one write
let itemStatus = null; // the agent page's own live region while that page is on screen: the tab's is hidden then and would not be read
const say = (t) => { const s = itemStatus && itemStatus.isConnected && !itemStatus.closest('[hidden]') ? itemStatus : root && root.querySelector('.team-agents-status'); if (s) { s.textContent = ''; s.textContent = t; } };
const btn = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };

// One status per agent (#10603, the Beta tester): an agent that is idle with a task already in progress is working on it, not "Task assigned, idle" beside "#1 in progress".
const startedTask = (a) => (a.tasks || []).find(t => t.status === 'in_progress'); const doingTask = (a) => startedTask(a) || (a.tasks || [])[0]; // the task in progress, else the first queued: the Doing column never shows a queued task while another is under way (walk 3 M2)
// Archived (#19674): ended, out of the list; the server's offline + ended_session is one too
const includeArchived = () => teamIsArchived(model.team); // the rule the tab's count uses (task #27929)
const isArchived = isArchivedAgent;
const bucket = (a) => { if (isArchived(a)) return 'archived'; const v = a.availability === 'waiting' && !(a.tasks || []).length ? 'available' : a.availability || 'unknown'; return v === 'busy' || (v === 'task_idle' && startedTask(a)) ? 'working' : v === 'task_idle' ? 'has_task' : v; }; // exclusive: every agent is in one, so the counts add up
const statusWord = (a) => BUCKET_WORD[bucket(a)] || 'Not reported';
const statusNode = (a) => statusMark(MARK[bucket(a)] || 'idle', statusWord(a)); // the shared mark: a shape and a word, no blue
// dropAt is one of the steps data_table.css has (62, 52, 36, 28, 20, 16): 32 and 33 had no rule, so those two columns never gave way and a phone's Status chip and row broke (#14903). Open tasks and Time on current task (#14861, the Operator): the tasks assigned to the agent that are pending, in progress or in review (a link to the Tasks tab filtered to the agent), and how long it has had its task in progress (since the claim; a dash with none).
const openTasksOf = (a) => Number(a.open_tasks) || 0;
const claimedAt = (a) => { const t = a.task_since && a.availability !== 'sleeping' ? Date.parse(a.task_since) : NaN; return Number.isFinite(t) ? t : null; }; // a sleeping agent shows no running clock: a dash, not a time that keeps counting (walk 16 M10)
/** "1 h 12 m", "5 m", "2 d 3 h": the time the agent has had its current task, from the claim; '' when it has none. */
export function onTaskWords(a, now = Date.now()) {
    const at = claimedAt(a);
    if (at === null) return '';
    const mins = Math.max(0, Math.floor((now - at) / 60000));
    if (mins < 1) return '<1m';
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60), m = mins % 60;
    if (h < 24) return m ? `${h}h ${m}m` : `${h}h`;
    const d = Math.floor(h / 24), hh = h % 24;
    return hh ? `${d}d ${hh}h` : `${d}d`;
}
let modelMemo = new WeakMap(); // each agent's model, worked out once per drawing: a sort asks for it on every compare (#18160)
const modelOf = (a) => { let m = modelMemo.get(a); if (m === undefined) { const s = (state.liveSessions || []).find(x => inTeam(x, model.team) && ((a.session_id && x.session_id === a.session_id) || x.name === a.name)); m = s ? modelName(s.agent_type, s.model, sessionServer(s)) : ''; modelMemo.set(a, m); } return m; };
const modelFull = (a) => { const s = (state.liveSessions || []).find(x => inTeam(x, model.team) && ((a.session_id && x.session_id === a.session_id) || x.name === a.name)); const name = modelOf(a); return s && name ? `${typeName(s.agent_type)} · ${name}` : ''; }; // "Claude · Opus 4.1" for the table; a phone keeps the short name (R2-MUST-4)
const quietLink = (text, run) => { const b = el('button', 'ir-link', text); b.type = 'button'; b.addEventListener('click', e => { e.stopPropagation(); run(e); }); return b; }; // the shared muted underlined link (R2-MUST-6)
const providerOf = (a) => PROVIDER[a.agent_type] || (a.agent_type ? a.agent_type.charAt(0).toUpperCase() + a.agent_type.slice(1) : 'Claude');
const canRemind = (a) => a.availability !== 'offline' && (a.agent_type !== 'terminal' || a.reminder); // a reminder to an ended agent does nothing (#8271) // a terminal is not an agent: a reminder to it does nothing (UI audit #5589)
// A task nobody has picked up says what it waits on (#10200): the agent it is for, not just "pending".
// the tasks it waits on, when it waits on any (#10222); one on another board is named with its board (#10287), as its number alone would read as a task of this team
const waitsOn = (t) => [...(Array.isArray(t.waiting_on) ? t.waiting_on : []).map(n => `#${Number(n)}`), ...(Array.isArray(t.waiting_on_elsewhere) ? t.waiting_on_elsewhere : []).map(b => `${keyLabel(String(b.board_id || ''))} #${Number(b.id)}`)].join(', ');
const taskLine = (t, a) => { const l = taskLabel(t.id, t.title), phrase = `${t.status === 'pending' && t.parked_reason === 'backlog' && !t.parked_until ? 'in the backlog' : (t.status === 'pending' || t.status === 'blocked') && waitsOn(t) ? `waiting on ${waitsOn(t)}` : t.status === 'pending' && a && a.name ? `waiting for ${a.name} to pick it up` : String(t.status || '').replaceAll('_', ' ')}`; return l.review ? `${l.before}${l.head} (${phrase})${l.tail.replace(' · ', ': ')}` : `${l.head} ${phrase}: ${t.title}`; };
/** What the agent is doing: its first task as one line, else the reason its status gives. */
const joinedWords = (a) => (a.join_notice === 'told' ? 'Team told' : a.join_notice === 'not_told' ? 'Team not told yet' : ''); // an agent added to the team with no task yet: whether its Orchestrator was told (#17343)
const startupOf = a => { const row = (state.liveSessions || []).find(s => inTeam(s, model.team) && (a.session_id ? s.session_id === a.session_id : s.name === a.name)); return row && row.waiting_for_input && row.waiting_kind === 'startup' ? row.waiting_summary : ''; };
const shortDoing = (a, doing) => { const t = doingTask(a); if (t && !startupOf(a)) return taskText(t.id, t.title); return doing === statusWord(a) || doing === BUCKET_WORD[bucket(a)] ? '' : doing; }; // the task's title alone; a reason that only repeats the status chip is dropped (R2-MUST-6)
const doingOf = (a) => startupOf(a) || (a.tasks && a.tasks.length ? taskLine(doingTask(a), a) + (a.tasks.length > 1 ? ` (+${a.tasks.length - 1} more)` : '') : [a.reason || '', joinedWords(a)].filter(Boolean).join(' · '));

/** The statuses with at least one agent, in the order of the chips, with their counts. */
function chipCounts(agents) {
    const count = {};
    for (const a of agents) count[bucket(a)] = (count[bucket(a)] || 0) + 1;
    const row = k => ({ key: k, label: BUCKET_WORD[k] || k, count: count[k] || 0 });
    const extra = Object.keys(count).filter(k => !STRIP.includes(k) && !MORE.includes(k)); // a state this page does not know yet still has a place
    return { strip: [{ key: 'all', label: 'All', count: agents.filter(a => includeArchived() || !isArchived(a)).length }, ...STRIP.map(row)], more: [...MORE, ...extra].filter(k => count[k] || k === 'available').map(row) };
}

// ── the tab ──────────────────────────────────────────────────────────────

window.addEventListener('kill', () => { if (model.team) load(); }); // a kill from the sidebar or an agent's own page: the rows read the change at once
async function load(poll = false) { // poll: the timer, focus and tab-visible reads (one /status shared with the sidebar and the header); every other caller is a user action and reads fresh
    const team = model.team; if (!team) return;
    if (!model.data) { model.loading = true; draw(); }
    try {
        const data = await (poll ? pollTeamAvailability(team) : refreshTeamAvailability(team, true));
        if (team !== model.team) return;
        if (!data || !Array.isArray(data.agents)) throw new Error('no answer');
        model.data = data; model.failed = '';
        model.levels = await readSearchLevels(team);
        const adHoc = data.agents.filter(a => a.session_id && !model.levels.has(a.name) && a.availability !== 'archived'); // agents that joined a board have no member row: their level is a row of their session (task #26557)
        if (adHoc.length) { const byRow = await readBoardLevels(team); if (team !== model.team) return; for (const a of adHoc) model.levels.set(a.name, { sessionId: a.session_id, level: byRow.get(a.session_id) || 'own' }); }
        hooks.onCount?.(shownAgentCount(data, model.team)); // the sidebar group lists a team's live agents and keeps an archived one in its own section: the tab says the same number (#10164); the Archived chip still finds it
    } catch (e) {
        if (team !== model.team) return;
        model.failed = 'The agents could not be read.';
    }
    model.loading = false;
    draw();
}

/** Send the reminder: the message now, as an @mention board message to the agent; with a repeat, also the repeating reminder (POST /reminder). Resolves to { ok, error }. */
async function sendReminder(agent, { message, seconds, cron, timezone }) {
    const name = agent.name, team = model.team;
    try {
        let cronSet = false;
        if (cron) { // Custom (cron) (#21330): set first, through the person's own reminder route (which holds the line to the server's rules; the Hub does not serve it, so the dialog does not offer Custom there): a refused line sends nothing, so a second try does not repeat the message
            const { server, name: board } = splitKey(team);
            const rr = await fetch(serverUrl('/api/reminders', server), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: message, kind: 'cron', at: cron, timezone, board, to: name }) });
            if (!rr.ok) { const b = await rr.json().catch(() => ({})); return { ok: false, error: `The reminder was not set: ${await reasonOf(b, `HTTP ${rr.status}`)}` }; }
            cronSet = true;
        }
        if (!subscribed.has(team)) {
            const r = await boardFetch(team, '/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: OPERATOR_ID, job_title: 'Operator' }) });
            if (r.ok) subscribed.add(team);
        }
        const r = await boardFetch(team, '/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: OPERATOR_ID, as: 'Operator', content: `@${name} ${message}` }) });
        if (!r.ok) { const b = await r.json().catch(() => ({})); return { ok: false, error: `Could not remind ${name}: ${await reasonOf(b, `HTTP ${r.status}`)}` }; }
        let every = cronSet ? `on the cron line ${cron}` : '';
        if (seconds > 0) {
            const rr = await boardFetch(team, '/reminder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscriber_id: agent.subscriber_id || name, message, interval_seconds: seconds }) });
            if (!rr.ok) { const b = await rr.json().catch(() => ({})); return { ok: false, error: `${name} was reminded, but the repeat was not set: ${await reasonOf(b, `HTTP ${rr.status}`)}` }; }
            every = (REPEATS.find(x => x[0] === seconds) || [])[2] || '';
        }
        say(`Reminded ${name}${every ? ` and ${every}` : ''}.`);
        if (every) load();
        return { ok: true };
    } catch (e) {
        return { ok: false, error: `Could not remind ${name}: ${e && e.message ? e.message : 'no answer'}` };
    }
}

const askRemind = (agent, opener) => openRemindDialog(agent.name, { opener, custom: !isCloud(), onSend: (v) => sendReminder(agent, v) });

/** The agent's chat: its live session, local or a Hub computer's; null when it has none (an ended agent, a terminal). */
const openChat = (session) => { window.switchNavTab?.('agents'); window.selectLiveSession?.(session.name, session.agent_type, session.session_id, session.server, { focusChat: true }); };

/** "Remove from this board" (#11112, the Operator's clean-up of a leftover seat): DELETE /api/board/{team}/seats/{subscriber}, after a confirm. The agent keeps running; it just has no seat on this board. The route is the Operator's alone and never goes through the Hub, so the button is not drawn there. */
function removeSeatButton(agent, ctx) {
    const b = btn('btn btn-danger', 'Remove from this board', null);
    b.setAttribute('aria-label', `Remove ${agent.name} from this board`);
    b.addEventListener('click', async () => {
        const { showConfirmModal } = await importOnce('./confirm_dialog.js');
        const { showToast } = await importOnce('./utils.js');
        showConfirmModal('Remove from this board', `Take ${agent.name}'s seat off ${keyLabel(model.team)}? It stops getting this board's messages and tasks and can no longer post to it. The agent itself keeps running.`, async () => {
            try {
                const r = await boardFetch(model.team, `/seats/${encodeURIComponent(agent.subscriber_id)}`, { method: 'DELETE' });
                if (!r.ok) { const d = await r.json().catch(() => ({})); showToast(await reasonOf(d, `Could not remove ${agent.name} from the board`), true); return; }
                showToast(`${agent.name} was removed from the board`);
                await load(); ctx.onBack();
            } catch { showToast(`Could not remove ${agent.name} from the board`, true); }
        }, null, { label: 'Remove seat', danger: true });
    });
    return b;
}

/** Resume an ended agent from its earlier chat: the same action as Continue this chat, Resume session in All chats (resume_ended.js), on the agent's page (#15294, #15857). Null when the server named no session to resume. */
function resumeButton(agent, cls, onDone) {
    const e = agent.ended_session; if (!e || !isArchived(agent)) return null;
    const b = btn(cls, 'Start', null);
    b.setAttribute('aria-label', `Start ${agent.name}`);
    b.addEventListener('click', async (ev) => {
        ev.stopPropagation(); b.disabled = true;
        const { showToast } = await importOnce('./utils.js');
        try {
            const { resumeEndedAgent } = await importOnce('./resume_ended.js');
            await resumeEndedAgent(splitKey(model.team).server, { agentType: e.agent_type, sid: e.session_id, name: agent.name }, splitKey(model.team).name);
            showToast(`${agent.name} is back in "${keyLabel(model.team)}".`);
            await load(); onDone?.();
        } catch (err) { showToast(err.message || `Could not resume ${agent.name}.`, true); b.disabled = false; }
    });
    return b;
}

/** The live session a row opens, or null (an ended agent, a terminal: no chat). */
function chatSessionOf(agent) { return agent.availability !== 'offline' && agent.agent_type !== 'terminal' ? sessionOf(agent) : null; }

// The Orchestrator first, then the agents that need a person (the header's "N need attention" opens this tab): a waiting agent, then a queued one, then an offline one; the rest in the sidebar's order.
const NEEDS = ['waiting', 'needs_input']; // an ended agent needs no one: it sorts with the rest (#8271)
const rank = (a) => { const i = NEEDS.indexOf(a.availability); return i < 0 ? NEEDS.length : i; };
const isOrchestrator = (a) => /orchestrator/i.test(`${a.role || ''} ${a.name || ''}`);
function sidebarIndex(a) {
    const live = (state.liveSessions || []).filter(s => inTeam(s, model.team));
    const i = live.findIndex(s => (a.session_id && s.session_id === a.session_id) || s.name === a.name);
    return i < 0 ? live.length : i;
}
function visibleAgents() {
    const all = (model.data && model.data.agents) || [];
    const byState = model.filter === 'all' ? all.filter(a => includeArchived() || !isArchived(a)) : all.filter(a => bucket(a) === model.filter);
    const q = model.search.trim().toLowerCase();
    const shown = q ? byState.filter(a => `${a.name || ''} ${a.role || ''}`.toLowerCase().includes(q)) : byState;
    return [...shown].sort((x, y) => (isOrchestrator(y) - isOrchestrator(x)) || (rank(x) - rank(y)) || (sidebarIndex(x) - sidebarIndex(y)));
}

function drawChips(host) {
    const agents = (model.data && model.data.agents) || [];
    const chips = chipCounts(agents);
    if (model.filter !== 'all' && ![...chips.strip, ...chips.more].some(c => c.key === model.filter)) model.filter = 'all';
    // The one toolbar line (#7717): the search field and the status pills (one compact select when they do not fit); Add agent stays in the page header.
    host.append(Toolbar.build({
        id: 'team-agents-search', label: 'Search agents', placeholder: 'Search agents', value: model.search,
        onSearch: text => { model.search = text; draw(); },
        pills: { label: 'Show agents that are', current: model.filter, items: chips.strip, more: chips.more,
            onPick: key => { model.filter = isPhoneLayout() && key === 'working' && model.filter === key ? 'all' : key; draw(); root.querySelector('.team-tb-filter > button')?.focus({ preventScroll: true }); say(`Showing ${visibleAgents().length} agent${visibleAgents().length === 1 ? '' : 's'}`); } },
    }));
    const moreSelect = host.querySelector('.team-tb-more');
    if (moreSelect) {
        moreSelect.options[0].textContent = 'More states';
        const group = moreSelect.parentElement, strip = el('div', 'goals-chips');
        strip.append(...[...group.children].filter(child => child !== moreSelect));
        group.classList.remove('goals-chips'); group.classList.add('team-tb-with-more');
        group.prepend(strip);
    }
    // a phone shows two chips, All and Working, with the compact select laid over All (team_agents.css): the state picked there is what that chip says, "Sleeping 1 ▾" as the mock's "Active 4 ▾" (task #22710);
    // the label is an attribute only the phone's CSS shows, so the wide strip's All pill keeps its words, and the select is kept as wide as the chip it covers
    const face = host.querySelector('.goals-chip[data-filter="all"]'), sel = host.querySelector('select.team-tb-select'), picked = model.filter !== 'working' && [...chips.strip, ...chips.more].find(c => c.key === model.filter);
    if (face && picked) { face.setAttribute('data-face', `${picked.label} ${picked.count}`); face.replaceChildren(el('span', 'team-chip-words', face.textContent)); } // a phone hides the words (display: none, out of the accessible name too): a screen reader hears the picked state alone (task #22729)
    if (face && sel && window.ResizeObserver) new ResizeObserver(() => { sel.style.width = getComputedStyle(sel).position === 'absolute' ? face.offsetWidth + 'px' : ''; }).observe(face);
}


// ── the rows (task #22432 part B: the shared row library, mock v4): one row an agent, a table at 1280 and a two-band row on a phone ──
const TONE = { working: 'blue', needs_input: 'amber', unavailable: 'red' }; // any other state is the quiet grey chip
const keyOf = ag => ag.subscriber_id || ag.session_id || ag.name;
const agentRowTarget = (root, key) => { const r = root && [...root.querySelectorAll('.ir-row')].find(x => x.dataset.rowKey === String(key)); return r || null; };
const sortBy = { key: 'onTask', dir: 'asc' };
const SORTS = { name: ag => ag.name || '', status: statusWord, doing: doingOf, open: openTasksOf, onTask: ag => claimedAt(ag) === null ? 0 : Date.now() - claimedAt(ag), model: modelOf };
const BLANK = { onTask: ag => claimedAt(ag) === null, model: ag => !modelOf(ag) }; // a row with nothing here is last under either order
function sorted(rows) {
    const f = SORTS[sortBy.key]; if (!f) return rows;
    const sign = sortBy.dir === 'asc' ? 1 : -1, blank = BLANK[sortBy.key];
    return [...rows].sort((x, y) => { if (blank && blank(x) !== blank(y)) return blank(x) ? 1 : -1; const a = f(x), b = f(y); return sign * (typeof a === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })); });
}
const wakeAct = (ag) => { if (ag.availability !== 'sleeping' || isArchived(ag)) return null; const s = (state.liveSessions || []).find(x => inTeam(x, model.team) && ((ag.session_id && x.session_id === ag.session_id) || x.name === ag.name)); return s ? { label: 'Wake', primary: true, title: `Wake ${ag.name}`, run: () => toggleAgentSleep(s.name || ag.name, s.agent_type, s.session_id, 'wake') } : null; };
function agentModel(ag, table, searchShown) {
    const chat = !isArchived(ag) && chatSessionOf(ag), n = openTasksOf(ag), t = onTaskWords(ag), doing = doingOf(ag), prov = modelOf(ag), provFull = modelFull(ag) || prov;
    const open = n ? quietLink(String(n), () => importOnce('./nav.js').then(nav => importOnce('./routes.js').then(r => nav.go(r.keyRoute('team', model.team, 'tasks', null, new URLSearchParams({ agent: ag.name }).toString()))))) : null;
    if (open) open.setAttribute('aria-label', `${n} open ${n === 1 ? 'task' : 'tasks'}: ${ag.name}`);
    const av = DT.avatar(ag.name).firstChild; av.classList.add('ir-agent-dot');
    const resume = resumeButton(ag, 'btn btn-small btn-quiet', null);
    const actions = [chat && { label: 'Open chat', ariaLabel: `Open chat with ${ag.name}`, run: () => openChat(chat) }, wakeAct(ag), resume && { label: 'Start', primary: true, run: () => resume.click() }, canRemind(ag) && ag.agent_type !== 'terminal' && { label: 'Remind', title: `Remind ${ag.name}`, run: b => askRemind(ag, b) }].filter(Boolean);
    const modelChip = prov ? Object.assign(el('span', 'agent-model', table ? provFull : prov), { title: provFull }) : null;
    const t0 = doingTask(ag), doingNode = !shortDoing(ag, doing) ? el('span', null, '\u2014') : t0 && !startupOf(ag) ? Object.assign(quietLink(shortDoing(ag, doing), () => importOnce('./nav.js').then(nav => importOnce('./routes.js').then(r => nav.go(r.keyRoute('team', model.team, 'tasks', taskLabel(t0.id, t0.title).target))))), { title: doing }) : Object.assign(el('span', null, shortDoing(ag, doing)), { title: doing }); // the task it is on opens that task (mock v4)
    const cols = table ? [
        { key: 'doing', node: doingNode },
        { key: 'open', align: 'end', node: open ? (open.append(el('span', 'agents-open-word', ' open')), open) : el('span', 'agents-open-zero', '0') }, // the default row size draws its fields in one line with no heads: "1 open", and no bare 0 (task #28048); Compact's Tasks column keeps the number
        { key: 'model', node: modelChip || el('span', null, '\u2014') },
        ...(searchShown ? [{ key: 'search', node: searchChip((model.levels.get(ag.name) || {}).level) || el('span') }] : []),
    ] : [...(modelChip ? [{ key: 'model', node: modelChip }] : []), ...(n ? [{ key: 'open', text: `${n} open` }] : []), ...(searchShown && searchChip((model.levels.get(ag.name) || {}).level) ? [{ key: 'search', node: searchChip((model.levels.get(ag.name) || {}).level) }] : [])]; // a phone: the model and the open count sit in the strip beside the status
    return { kind: 'agent', kindLabel: 'Agent', key: keyOf(ag), icon: av, title: ag.name, cls: 'agents-row',
        context: table ? [] : [ag.availability === 'sleeping' ? 'Idle · ready to wake' : shortDoing(ag, doing) || '\u2014'],
        status: { text: statusWord(ag), tone: TONE[bucket(ag)] || 'neutral' }, time: ag.task_since && t ? { at: ag.task_since } : { label: '\u2014' }, cols, actions,
        open: { menu: false, run: () => hooks.openAgent?.(ag, null) } }; // #22873: the row opens details; chat is the first shared hover/touch action.
}
function agentRows(rows, searchShown) {
    const phone = isPhoneLayout(), table = !phone;
    const list = modeRows.rowList({ label: `Agents, ${rows.length}`, table, cls: 'agents-rows' });
    const heads = [{ key: 'name', label: 'Agent', sort: true }, { key: 'doing', label: 'Doing', sort: true }, { key: 'open', label: 'Tasks', sort: true, align: 'end' }, { key: 'model', label: 'Model', sort: true }, ...(searchShown ? [{ key: 'search', label: 'Search' }] : []), { key: 'status', label: 'Status', sort: true, align: 'end' }, { key: 'onTask', label: 'On task', sort: true, align: 'end' }];
    if (table) {
        list.style.setProperty('--ir-cols', `minmax(14rem, 1.1fr) minmax(0, 2fr) 3.5rem minmax(8.5rem, 1fr) ${searchShown ? '7rem ' : ''}114px 72px`);
        list.append(modeRows.rowHeader({ columns: heads, sort: sortBy.key ? sortBy : null, onSort: (key, dir) => { sortBy.key = key; sortBy.dir = dir; draw(); } }));
    }
    for (const ag of sorted(rows)) {
        const { row } = modeRows.rowOf(agentModel(ag, table, searchShown), { table });
        const tm = row.querySelector('.ir-time'), t = onTaskWords(ag); if (tm && t) tm.textContent = t; // R4 says how long the task has run ("1 h 12 m"), not when it started
        else if (tm) { tm.textContent = '—'; tm.setAttribute('aria-label', 'none'); }
        if (isOrchestrator(ag)) row.querySelector('.ir-mode-title')?.append(el('span', 'agent-lead', 'Lead')); // the team's lead (mock v4)
        list.append(row);
    }
    return list;
}

function draw() {
    modelMemo = new WeakMap(); // the sessions may have changed since the last drawing (#18160)
    const body = root && root.querySelector('.team-agents-body'); if (!body) return;
    const a = document.activeElement;
    const held = a && body.contains(a) ? (a.classList.contains('ir-row') ? `row:${a.dataset.rowKey}` : a.dataset.filter ? `chip:${a.dataset.filter}` : '') : '';
    body.replaceChildren();
    if (model.failed) { const f = el('div', 'goals-failed'); f.setAttribute('role', 'alert'); f.append(el('span', null, model.failed), btn('btn btn-small', 'Retry', () => load())); body.append(f); }
    if (model.loading) { body.append(el('p', 'goals-note', 'Checking agents…')); return; }
    const data = model.data;
    if (!data) return;
    if (!data.agents.length) { body.append(el('div', 'empty-state empty-state-tight', 'No agents on this board yet.')); return; }
    drawChips(body);
    const rows = visibleAgents(), searchShown = [...model.levels.values()].some(l => l && l.level && l.level !== 'own');
    body.append(agentRows(rows, searchShown));
    if (held) { const sel = held.startsWith('row:') ? agentRowTarget(body, held.slice(4)) : body.querySelector(`.goals-chip[data-filter="${CSS.escape(held.slice(5))}"]`); sel?.focus({ preventScroll: true }); }
}

// The tab keeps itself current, as Tasks does: when the window comes back to the front, and every 15 s while the tab is on screen.
let watching = false;
function refresh() {
    if (!root || !root.isConnected || root.closest('[hidden]') || document.hidden || model.loading) return;
    load(true);
}
function watch() {
    if (watching) return;
    watching = true;
    pollEvery(refresh, 15000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    // Sleep team or Wake team: the rows say so now, not at the next poll (#12335).
    document.addEventListener('coral:team-sleep-changed', e => { if (e.detail && e.detail.team === model.team && root && root.isConnected) load(); });
}

/** Show the team's agents in `host`. hooks: onCount(n), openAgent(agent, opener). */
export function showAgents(host, team, h = {}) {
    if (team !== model.team) { sortBy.key = 'onTask'; sortBy.dir = 'asc'; Object.assign(model, { team, data: null, filter: 'all', search: '', failed: '', loading: false }); }
    hooks = h;
    if (!host.dataset.built) {
        host.dataset.built = '1';
        const page = el('div', 'goals-page goals-table-page');
        const status = el('div', 'team-agents-status sr-only'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
        page.append(status, el('div', 'team-agents-body'));
        host.replaceChildren(page);
    }
    root = host.firstChild;
    draw();
    watch();
    importOnce('./team_workers.js').then(m => m.attachWorkers(root, team)).catch(() => {}); // the approved workers: their section and the From chips
    return load();
}

/** Put the focus back on an agent's row (the agent page's back link). */
export function focusAgentRow(key) {
    const t = agentRowTarget(root, key);
    if (t) t.focus({ preventScroll: true });
}

// ── an agent's page ──────────────────────────────────────────────────────

const fact = (dl, k, v) => { if (v == null || v === '') return; const d = el('div', 'goals-fact'); d.append(el('dt', null, k)); const dd = el('dd'); if (v instanceof Node) dd.append(v); else dd.textContent = String(v); d.append(dd); dl.append(d); };

function sessionOf(agent) {
    const live = (state.liveSessions || []).filter(s => inTeam(s, model.team));
    return live.find(s => agent.session_id && s.session_id === agent.session_id) || live.find(s => s.name === agent.name) || null;
}

/** An agent's own page, under the Agents tab's header: back link, the name, status, what it does, and Remind and Open chat. ctx: { onBack }. */
export function renderAgentPage(host, agent, ctx) {
    host.replaceChildren();
    host.setAttribute('aria-label', agent.name);
    const back = el('button', 'back-link goals-back'); back.type = 'button';
    const arrow = el('span', 'goals-back-arrow', '←'); arrow.setAttribute('aria-hidden', 'true');
    back.append(arrow, el('span', null, ' Agents'));
    back.addEventListener('click', () => ctx.onBack());
    const page = el('div', 'goals-page goals-table-page team-agent-page');
    const status = el('div', 'team-agents-status sr-only'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const h = el('h2', 'goals-detail-title', agent.name); h.tabIndex = -1; h.id = 'team-agent-title';
    const line = el('div', 'goals-detail-line'); line.append(statusNode(agent));
    const dl = el('dl', 'facts goals-facts');
    fact(dl, 'Provider', providerOf(agent));
    fact(dl, 'Role', agent.role);
    fact(dl, 'Status', agent.reason);
    if (agent.tasks && agent.tasks.length) { const ul = el('ul', 'team-agent-tasks'); for (const t of agent.tasks) ul.append(el('li', null, taskLine(t, agent))); fact(dl, 'Working on', ul); }
    if (agent.reminder) fact(dl, 'Repeating reminder', agent.reminder_interval_seconds ? `every ${Math.round(agent.reminder_interval_seconds / 60)} min` : 'on');
    itemStatus = status;
    page.append(status, back, h, line, dl);
    const bar = el('div', 'goals-pinbar');
    if (canRemind(agent) && agent.agent_type !== 'terminal') {
        const b = btn('btn', 'Remind', null); b.setAttribute('aria-label', `Remind ${agent.name}`);
        b.addEventListener('click', () => askRemind(agent, b));
        bar.append(b);
    }
    const session = sessionOf(agent), reach = model.levels.get(agent.name);
    if (reach) { const c = searchChip(reach.level); if (c) line.append(c); const b = btn('btn', 'Search access\u2026', null); b.setAttribute('aria-label', `Search access for ${agent.name}`); b.addEventListener('click', () => openSearchAccess({ name: agent.name, team: model.team, ...reach }, { opener: b, onChanged: () => load().then(() => renderAgentPage(host, agent, ctx)) })); bar.append(b); }
    if (!isCloud() && !String(model.team).startsWith('@') && agent.subscriber_id) bar.append(removeSeatButton(agent, ctx)); // the Operator takes a seat off the board (#11112): on this computer only, never through the Hub
    if (agent.availability === 'archived' && session && session.session_id) importOnce('./kill_session.js').then(m => bar.prepend(...m.archivedButtons(agent, session, async () => { await load(); ctx.onBack(); })));
    const resume = resumeButton(agent, 'btn btn-primary', () => { const fresh = ((model.data && model.data.agents) || []).find(a => a.name === agent.name); if (fresh) renderAgentPage(host, fresh, ctx); }); if (resume) bar.append(resume); // the page reads the agent again once it is back (it was the row's Resume before, #15857)
    if (session) bar.append(btn('btn', 'Open chat', () => openChat(session)));
    if (agent.reminder) {
        const id = agent.subscriber_id || agent.name;
        bar.append(btn('btn', 'Edit reminder', () => remindAgent(model.team, id, agent, () => load())), btn('btn', 'Remove reminder', async () => { if (await stopAgentReminder(model.team, id, () => load())) ctx.onBack(); }));
    }
    page.append(bar);
    foldWayBack(page, '.goals-back', '.goals-detail-title');
    host.append(page);
    if (agent.agent_type !== 'terminal') mountAgentReviewSettings(page, model.team, agent.subscriber_id || agent.name);
    if (agent.agent_type !== 'terminal' && agent.session_id) mountAgentReminders(page, model.team, agent).catch(() => {}); // the Operator's reminders for it (#19350); none through the Hub
    h.focus({ preventScroll: true });
}

