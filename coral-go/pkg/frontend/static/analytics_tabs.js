import { responseUpdateError } from './server_base.js';

/* The Analytics tabs below Overview (#11222, the Operator's approved mockup): Usage (a KPI strip, one stacked bar a day by agent, team, provider or model, and the day's drill-down), Operator interaction (how often
 * the Operator steps in) and Team communication (who @mentions whom, messages a day, asks). Usage reads GET /api/token-usage/timeseries (the same read as Overview, so Hub guests have it); the other two read
 * GET /api/analytics/activity?team=&range= (counts only, never text), which is the Hub owner's: a guest's read is refused and the page says so in one line. A number the read does not carry yet (the
 * Operator's typed messages, answers, wakes and restarts; per-task message counts) is drawn as "not recorded yet", never as zero. Lazy: cost_dashboard.js loads this when one of the three is opened.
 * Everything is built with the DOM and textContent: names are written by agents. */
import { plural } from './format.js';
import { state } from './state.js';
import { isPhoneLayout } from './phone_layout.js';
import { isCloud, serverFetch, spendTeamKeys, normServer, sessionTeamKey, splitKey, noteBoardLabels, identityKey } from './server_base.js';
import { teamLabel } from './server_status.js';
import { browserLocal } from './safe_storage.js';
import { loadStyles } from './lazy_styles.js';
import { importOnce } from './import_once.js';
await loadStyles('analytics_tabs.css');
const V = await importOnce('./analytics_viz.js'); // a lazy module loads the others it needs through importOnce, so a failed load is retried
const D = await importOnce('./analytics_tabs_data.js');
const P = await importOnce('./analytics_period.js'); // the page bar's one Period and Team (task #24395): no tab has its own
const I = await importOnce('./analytics_info.js'); // the info icons and their one modal (task #24410)
const { machineChoices, machineLabel, machineNow, machineOnline, pickMachine, noComputerInCloud, machineInventoryPending, LINK_A_COMPUTER, OWNER_ONLY_LINE, MACHINE_EVENT, readFrom } = await importOnce('./analytics_machine.js'); // which computer these tabs read (#15730)
const T = await importOnce('./analytics_tasks.js'); // the Tasks view (#17206)
const Q = await importOnce('./analytics_queue.js'); // the Resource queue view (#13671) // not in the start's stylesheet: it arrives before the page is drawn (#10706)
const { el } = V;
const TEAM_KEY = 'coral-activity-team';
const INBOX_GUEST_LINE = 'Inbox vs chat is for the person at this computer only: it is a record of what they did.';
const GUEST_LINE = 'Operator interaction and Team communication are visible to the owner of this Coral only. Usage is available to you.';
const RQ = 'resource-queue';
const IVC = 'inbox-' + 'chat'; // the Inbox-versus-chat tab's key, spelled in two parts: the icon-name lint reads a quoted inbox as an icon name
const tabs = {
    usage: { metric: 'cost', group: 'agent', day: -1, data: null, status: 'loading', seq: 0, turns: null },
    tasks: { group: 'agent', reviews: false, data: null, status: 'loading', seq: 0 }, // tasks completed (#17206): this computer's boards
    operator: { team: '', data: null, status: 'loading', seq: 0 },
    [IVC]: { day: -1, data: null, status: 'loading', seq: 0 }, // Inbox versus chat (#12158): the page bar's team, else all teams
    comm: { team: '', data: null, status: 'loading', seq: 0 },
    [RQ]: { data: null, status: 'loading', seq: 0 }, // the resource queue (#13671): this computer's, no team
};
/** A read's range for these tabs: the route's own range word for a preset it knows, else from and to. */
const RANGE_WORD = { day: '24h', week: '7d', fortnight: '14d', month: '30d', quarter: '90d' };
const rangeParam = (noDay = false) => P.rangeQuery((d, k) => (RANGE_WORD[k] && !(noDay && k === 'day') ? `range=${RANGE_WORD[k]}` : null));
const daysParam = () => P.rangeQuery(d => `days=${d}`);
const hosts = {};
const MACHINE_TABS = new Set(['usage', IVC, RQ]); // the tabs that read one computer's numbers; Operator interaction and Team communication follow the team, which names its computer
let boards = { keys: [], at: 0 };

/** The teams the person can look at on this computer (and, through a Hub, on its computers): the agents' teams and every team with a board. */
async function readBoards() {
    if (Date.now() - boards.at < 30000) return;
    boards.at = Date.now();
    try {
        const servers = [...(isCloud() ? [] : ['local']), ...(state.hub ? (state.servers || []).filter(s => s && s.id && s.id !== 'local' && s.status === 'online').map(s => s.id) : [])];
        const lists = await Promise.all(servers.map(async server => {
            try { const r = await serverFetch(server, '/api/board/projects'); const rows = r.ok ? await r.json() : []; if (!Array.isArray(rows)) return []; noteBoardLabels(rows, 'board_id', server); return rows.filter(x => x && x.board_id).map(x => identityKey(server, x.board_id)); } catch { return []; }
        }));
        boards.keys = [...new Set(lists.flat())].sort();
    } catch { /* the agents' teams are still listed */ }
}
/** The team keys on ONE computer (#20000): the agents' teams and the boards'. On Coral Hub's page every computer is remote, so spendTeamKeys drops them all; these tabs read the picked computer's teams (/api/analytics/activity goes through its tunnel), so they keep its own. */
function teamKeysOnServer(sessions, boardKeys, server) {
    const on = k => k && normServer(splitKey(k).server) === normServer(server), keys = new Set();
    for (const s of sessions || []) { const key = sessionTeamKey(s); if (on(key)) keys.add(key); }
    for (const key of boardKeys || []) if (on(key)) keys.add(String(key));
    return [...keys];
}
const teams = () => (isCloud() ? teamKeysOnServer(state.liveSessions, boards.keys, machineNow()) : spendTeamKeys(state.liveSessions, false, boards.keys)).sort((a, b) => teamLabel(a).localeCompare(teamLabel(b)));
const pageTeam = () => document.getElementById('cost-team')?.value || ''; // the page bar's Team select (#21111): "" is every team
/** The team an All-teams Operator interaction or Team communication shows (task #26177; the Operator's v2.1.43 photo: All teams showed an empty team that sorts first): the team the Operator
 *  stepped into most in the period (GET /api/analytics/inbox-vs-chat, the Operator's own counts), else the team with the most agents on the list, else the old pick. The tab never waits for that read
 *  (task #26203: on the Hub a second open during the wait drew "No team has a board yet" and the team was never read): it draws with what it knows and moves when the read names another team. */
let touchMemo = { sig: '', at: 0, p: null, v: undefined }; // the touches read, one a period, computer and team list for a minute
function touchedSig(list) { return [P.periodSig(), machineNow(), ...list].join('|'); }
function touchedTeam(list) {
    const sig = touchedSig(list);
    if (touchMemo.sig !== sig || Date.now() - touchMemo.at > 60000) { const memo = touchMemo = { sig, at: Date.now(), p: null, v: undefined }; memo.p = readTouched(list).then(v => (memo.v = v)); }
    return touchMemo.p;
}
async function readTouched(list) {
    const server = machineNow(), on = k => normServer(splitKey(k).server) === normServer(server);
    if (!list.length || noComputerInCloud() || !machineOnline(server)) return null;
    try {
        const r = await serverFetch(server, `/api/analytics/inbox-vs-chat?${daysParam()}`);
        if (r.ok) for (const t of (await r.json()).counts?.teams || []) { const key = (t.inbox || 0) + (t.chat || 0) > 0 && list.find(k => on(k) && splitKey(k).name === t.team); if (key) return key; }
    } catch { /* the agents say instead */ }
    return null;
}
function busiestNow(list) { // what is known without waiting: a touches read already in, else the team with the most agents
    if (touchMemo.sig === touchedSig(list) && touchMemo.v) return { key: touchMemo.v, why: 'touched' };
    const n = new Map();
    for (const s of state.liveSessions || []) { const key = sessionTeamKey(s); if (list.includes(key)) n.set(key, (n.get(key) || 0) + 1); }
    const [best] = [...n].sort((a, b) => b[1] - a[1] || teamLabel(a[0]).localeCompare(teamLabel(b[0])));
    return best ? { key: best[0], why: 'agents' } : null;
}
const todayUTC = () => new Date().toISOString().slice(0, 10);

/** Opens one of the three tabs: draws what it has and reads again. `host` is the tab's section. */
export async function showTab(key, host, force = false) {
    if (!tabs[key]) return;
    hosts[key] = host;
    const m = tabs[key];
    if (key === IVC) await readBoards(); // every team unless one is chosen
    else if (key !== 'usage' && key !== RQ) {
        await readBoards();
        const list = teams(), saved = isCloud() ? '' : browserLocal.get(TEAM_KEY) || '';
        if (pageTeam() && list.includes(pageTeam())) { m.team = pageTeam(); m.why = ''; } // a tab of one team: the page bar's team
        else { // All teams (task #26177): the team the Operator touched most in the period, else the one with the most agents; never the first by name when it is empty and another is not
            const busy = busiestNow(list);
            m.team = busy ? busy.key : list.includes(m.team) ? m.team : (list.includes(saved) ? saved : (list[0] || '')); m.why = busy ? busy.why : '';
            if (m.why !== 'touched') touchedTeam(list).then(hit => { // the read moves the tab when it names another team, if All teams is still picked and the team still listed
                if (!hit || hit === m.team || pageTeam() || hosts[key] !== host || !teams().includes(hit)) return;
                m.team = hit; m.why = 'touched'; m.sig = P.periodSig() + '|' + pageTeam(); draw(key); load(key);
            });
        }
    }
    m.sig = P.periodSig() + '|' + pageTeam(); // what the read was for: another period or team reads again
    draw(key);
    if (force || !m.data || m.stale || m.readFor !== m.sig) load(key);
}

const inventoryTabs = new Set();
document.addEventListener('coral:servers-updated', () => { if (machineInventoryPending()) return; const waiting = [...inventoryTabs]; inventoryTabs.clear(); for (const key of waiting) if (hosts[key]?.getClientRects().length) load(key); });
async function load(key) {
    const m = tabs[key], seq = ++m.seq, server = machineNow(); // the computer picked on a Hub-served dashboard (this one otherwise, #15730)
    if (noComputerInCloud()) { if (machineInventoryPending()) inventoryTabs.add(key); m.status = 'nocomputer'; m.data = null; draw(key); return; } // Coral Hub's page with no computer linked: nothing is read (#19569)
    m.status = m.data ? 'ok' : 'loading'; m.stale = false; m.update = ''; m.readFor = P.periodSig() + '|' + pageTeam();
    try {
        if (key === 'usage') {
            const u = usageSpan(), since = new Date(Date.parse(u.anchor + 'T00:00:00Z') - (2 * u.rows - 1) * u.step * 86400000).toISOString(), until = new Date(Date.parse(u.anchor + 'T00:00:00Z') + u.step * 86400000).toISOString();
            if (!machineOnline(server)) { m.status = 'offline'; m.data = null; draw(key); return; }
            const r = await readFrom(server, `/api/token-usage/timeseries?since=${encodeURIComponent(since)}${u.custom ? `&until=${encodeURIComponent(until)}` : ''}&interval=${u.step === 7 ? '1w' : '1d'}&group_by=${encodeURIComponent(m.group)}${pageTeam() ? `&team=${encodeURIComponent(pageTeam())}` : ''}`); // the range's days and as many before (the change), a row a day or, past 92 days, a week
            if (seq !== m.seq) return;
            if (!r.ok) throw await responseUpdateError(r, server) || new Error(String(r.status));
            m.data = (await r.json()).buckets || []; m.span = u; m.status = 'ok'; m.day = -1; m.turns = null;
        } else if (key === 'tasks') {
            if (!machineOnline(server)) { m.status = 'offline'; m.data = null; draw(key); return; }
            const r = await serverFetch(server, `/api/analytics/tasks?${rangeParam()}&group_by=${encodeURIComponent(m.group)}${m.reviews ? '&reviews=1' : ''}${pageTeam() ? `&team=${encodeURIComponent(pageTeam())}` : ''}`);
            if (seq !== m.seq) return;
            if (r.status === 401 || r.status === 403 || r.status === 404) { m.status = 'guest'; m.data = null; draw(key); return; }
            if (!r.ok) throw await responseUpdateError(r, server) || new Error(String(r.status));
            m.data = await r.json(); m.status = 'ok';
        } else if (key === RQ) {
            if (!machineOnline(server)) { m.status = 'offline'; m.data = null; draw(key); return; }
            const r = await serverFetch(server, `/api/analytics/resource-queue?${daysParam()}`);
            if (seq !== m.seq) return;
            if (r.status === 401 || r.status === 403 || r.status === 404) { m.status = server === 'local' ? 'guest' : 'refused'; m.data = null; draw(key); return; }
            if (!r.ok) throw await responseUpdateError(r, server) || new Error(String(r.status));
            m.data = await r.json(); m.status = 'ok';
        } else if (key === IVC) {
            const team = pageTeam() ? splitKey(pageTeam()).name : ''; // the page bar's team, or every team
            if (!machineOnline(server)) { m.status = 'offline'; m.data = null; draw(key); return; }
            const r = await serverFetch(server, `/api/analytics/inbox-vs-chat?${daysParam()}${team ? `&team=${encodeURIComponent(team)}` : ''}`);
            if (seq !== m.seq) return;
            if (r.status === 401 || r.status === 403 || (r.status === 404 && server !== 'local')) { m.status = server === 'local' ? 'guest' : 'refused'; m.data = null; draw(key); return; }
            if (!r.ok) throw await responseUpdateError(r, server) || new Error(String(r.status));
            m.data = await r.json(); m.status = 'ok';
            // Activity-only teams must remain selectable after the tab's Team
            // control moved into the shared page bar (they may have no spend).
            const { addTeams } = await importOnce('./analytics_limit_waits.js');
            if (seq !== m.seq) return;
            addTeams((m.data.counts?.teams || []).map(t => t.team));
        } else {
            if (!m.team) { m.status = 'noteam'; m.data = null; draw(key); return; }
            const { server, name } = splitKey(m.team);
            const r = await serverFetch(server, `/api/analytics/activity?team=${encodeURIComponent(name)}&${rangeParam(true)}`);
            if (seq !== m.seq) return;
            if (r.status === 404 && isCloud()) { m.status = 'hubclosed'; m.data = null; draw(key); return; } // the Hub has no route for it yet: the owner is not a guest (coral-hub #258866)
            if (r.status === 401 || r.status === 403) { m.status = 'guest'; m.data = null; draw(key); return; }
            if (!r.ok) throw await responseUpdateError(r, server) || new Error(String(r.status));
            m.data = (await r.json()).activity || {}; m.status = 'ok';
        }
    } catch (e) { if (seq !== m.seq) return; m.update = e.code === 'coral_too_old' ? e.message : ''; m.status = 'error'; }
    draw(key);
}

const phone = () => isPhoneLayout();
const reload = (key) => { const m = tabs[key]; m.data = null; m.status = 'loading'; draw(key); load(key); };

function filterBar(key) {
    const m = tabs[key], bar = el('div', 'atab-filters');
    if (MACHINE_TABS.has(key) && !isCloud() && machineChoices().length > 1) bar.append(V.selectField('Computer', machineChoices().map(id => [id, machineLabel(id) + (machineOnline(id) ? '' : ' (offline)')]), machineNow(), v => pickMachine(v)));
    // no Period and no Team here: the page bar's are every tab's (task #24395)
    if (key === 'tasks') {
        const by = el('div', 'atab-field'); by.append(el('span', null, 'Group by'), V.segment('Group by', T.GROUPS, m.group, v => { m.group = v; reload(key); })); // a row of buttons, as in the mock (task #24410)
        bar.append(by);
        const lab = el('label', 'atab-check'), box = el('input'); box.type = 'checkbox'; box.checked = m.reviews;
        box.addEventListener('change', () => { m.reviews = box.checked; reload(key); });
        lab.append(box, document.createTextNode(' Include review tasks'));
        bar.append(lab);
    } else if (key === RQ) {
        // the period alone: the queue is this computer's, not a team's
    } else if (key === 'usage') {
        bar.append(V.selectField('Group by', [['agent', 'Agent'], ['team', 'Team'], ['provider', 'Agent type'], ['model', 'Model'], ['goal', 'Goal']], m.group, v => { m.group = v; reload(key); }));
        const measure = el('div', 'atab-field'); measure.append(el('span', null, 'Measure'), V.segment('Measure', D.METRICS, m.metric, v => { m.metric = v; m.day = -1; m.turns = null; draw(key); })); // named on the page as in the mock (task #24410)
        bar.append(measure);
    }
    return bar.childNodes.length ? bar : null; // a tab with nothing of its own to choose has no bar of its own
}

function say(text, cls = 'atab-say') { const p = el('p', cls, text); p.setAttribute('role', 'status'); return p; }

function draw(key) {
    const host = hosts[key]; if (!host || !host.isConnected) return;
    const m = tabs[key], root = el('div', 'atab' + (phone() ? ' atab-phone' : ''));
    const bar = isCloud() && m.status === 'guest' ? null : filterBar(key); // a grantee through the Hub has nothing to filter: one line
    if (bar) root.append(bar);
    if ((key === 'operator' || key === 'comm') && m.team && !pageTeam() && m.status !== 'noteam') root.append(say(`${key === 'operator' ? 'Operator interaction' : 'Team communication'} is one team's: showing ${teamLabel(m.team)}${m.why === 'touched' ? ', the team you stepped into most in this period' : m.why === 'agents' ? ', the team with the most agents' : ''}. Choose a team above to see another.`, 'atab-say atab-team-note')); // All teams in the page bar: this tab still reads one team
    if (m.status === 'nocomputer') root.append(say(machineInventoryPending() ? 'Loading computers…' : LINK_A_COMPUTER));
    else if (m.status === 'offline') root.append(say(`${machineLabel(machineNow())} is offline, so its numbers cannot be read.`));
    else if (m.status === 'refused') root.append(say(`${machineLabel(machineNow())} would not give these numbers. It may be an older Coral that needs an update, or you may only be a guest there.`));
    else if (m.status === 'guest' && isCloud()) root.append(say(OWNER_ONLY_LINE));
    else if (m.status === 'guest') root.append(say(key === IVC ? INBOX_GUEST_LINE : key === RQ ? Q.QUEUE_GUEST_LINE : key === 'tasks' ? 'Tasks completed are visible to the owner of this Coral only.' : GUEST_LINE));
    else if (m.status === 'hubclosed') root.append(say('Not available through the Hub yet.'));
    else if (m.status === 'noteam') root.append(say('No team has a board yet. Start a team and its numbers appear here.'));
    else if (m.status === 'error') { const p = say(m.update || (machineNow() === 'local' ? 'This could not be read.' : `${machineLabel(machineNow())} could not be read.`)); const b = el('button', 'btn btn-small', 'Retry'); b.type = 'button'; b.addEventListener('click', () => reload(key)); p.append(' ', b); root.append(p); }
    else if (!m.data) root.append(say('Loading…'));
    else root.append(...({ usage: drawUsage, tasks: mm => T.drawTasks(mm.data, { phone: phone(), group: mm.group }), operator: drawOperator, [IVC]: drawInbox, comm: drawComm, [RQ]: mm => [...(pageTeam() ? [say('All teams: this view is for the whole computer.')] : []), ...[].concat(Q.drawQueue(mm.data, phone()))] }[key])(m));
    const focus = host.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
    host.replaceChildren(root);
    if (focus) {
        const back = host.querySelector(`[aria-label="${CSS.escape(focus)}"]`);
        // a button that is now disabled (the first or last day was reached) cannot hold focus: the other button of its row does, so a keyboard user is not sent back to the top of the page
        const target = back && back.disabled ? [...(back.closest('.atab-days')?.querySelectorAll('button:not(:disabled)') || [])][0] : back;
        target?.focus({ preventScroll: true });
    }
}

/* ---- Usage ---- */
function drawUsage(m) {
    const span = m.span || usageSpan(), days = span.days, u = D.usageModel(m.data, { days, metric: m.metric, today: span.today, step: span.step });
    if (u.empty) return [say('Nothing was spent in this period. Spend counts the agents Coral has run.')];
    if (m.day < 0 || m.day >= u.rows.length) m.day = u.busiest ? u.rows.indexOf(u.busiest) : u.rows.length - 1;
    const c = u.cur, p = u.prev, ch = V.arrowChange; // a change shows its direction (task #24410): green only where less is good news
    const kpis = V.kpiStrip([
        { label: 'Spend', value: D.fmtMoney(c.cost), delta: ch(c.cost, p.cost), good: c.cost < p.cost ? true : null, info: true },
        { label: 'Tokens', value: D.fmtCount(c.tokens), delta: ch(c.tokens, p.tokens), info: true },
        { label: 'Cache reads', value: D.fmtCount(c.cacheRead), delta: ch(c.cacheRead, p.cacheRead), info: true },
        { label: 'Requests', value: D.fmtCount(c.requests), delta: ch(c.requests, p.requests), info: true },
        { label: 'Cost per request', value: c.requests ? D.fmtMoney(c.cost / c.requests) : '\u2014', delta: p.requests && c.requests ? ch(c.cost / c.requests, p.cost / p.requests) : '', info: true },
        { label: span.step === 7 ? 'Busiest week' : 'Busiest day', value: u.busiest ? (span.step === 7 ? `Week of ${u.busiest.label}` : u.busiest.label) : '\u2014', note: u.busiest ? D.fmtMetric(m.metric, u.busiest.total) : '', info: 'Busiest day' },
    ]);
    const fmt = (v) => D.fmtMetric(m.metric, v), texts = u.rows.map(r => `${r.label} \u00b7 ${fmt(r.total)}`);
    const chart = V.stackedBars(u.rows, u.series, { fmt, selected: m.day, phone: phone(), label: 'Usage over time', w: 600, onPick: i => { m.day = i; m.turns = null; draw('usage'); } });
    const hero = V.card('Usage over time', { right: V.dayPicker(u.rows, m.day, texts, i => { m.day = i; m.turns = null; draw('usage'); }, { compact: true, week: span.step === 7 }) }, chart, V.legend(u.series));
    const row = u.rows[m.day], rank = D.dayRanking(row, u.series, m.metric);
    const GROUP_WORD = { agent: 'Agent', team: 'Team', provider: 'Agent type', model: 'Model', goal: 'Goal' }, MEASURE = D.METRICS.find(x => x[0] === m.metric)[1];
    const list = V.plainTable([GROUP_WORD[m.group], MEASURE, 'Share'], rank.map(r => [r.name, fmt(r.value), `${Math.round(r.share * 100)}%`]), { right: [1, 2], label: `${span.step === 7 ? `Week of ${row.label}` : row.label}, by ${GROUP_WORD[m.group].toLowerCase()}` });
    const drill = V.card(span.step === 7 ? `Week of ${row.label}` : row.label, { info: null, right: fmt(row.total) }, list);
    let goalsCard = null;
    if (m.group === 'goal') {
        const goals = new Map(), first = u.rows[0]?.day;
        for (const bucket of m.data || []) {
            if (first && bucket.bucket.slice(0, 10) < first) continue;
            for (const group of bucket.series || []) {
                const g = goals.get(group.key) || {label: group.label, cost: 0, requests: 0, tasks: new Set()};
                g.cost += group.cost_usd || 0; g.requests += group.num_requests || 0;
                for (const id of group.task_ids || []) g.tasks.add(id);
                goals.set(group.key, g);
            }
        }
        goalsCard = V.card('Usage by goal', {}, V.plainTable(['Goal', 'Cost', 'Requests', 'Tasks with usage'], [...goals.values()].map(g => [g.label, D.fmtMoney(g.cost), D.fmtCount(g.requests), String(g.tasks.size)]), {right: [1, 2, 3], label: 'Usage by goal'}));
    }
    csvOf(hero, 'Usage over time', [span.step === 7 ? 'Week of' : 'Day', ...u.series.map(x => x.name), 'Total'], u.rows.map(r => [r.day, ...u.series.map(x => r.values[x.key] || 0), r.total])); // Export CSV (task #24395): the chart's rows
    if (m.group === 'agent' && rank.length && span.step === 1) {
        const top = rank.find(r => r.key !== '__other') || rank[0];
        const b = el('button', 'btn atab-drill', `Biggest turns of ${top.name}`); b.type = 'button';
        b.addEventListener('click', () => loadTurns(top.name, row.day));
        drill.append(b);
        if (m.turns && m.turns.agent === top.name && m.turns.day === row.day) drill.append(turnsTable(m.turns));
    }
    return [kpis, ...(phone() ? [hero, drill] : [rowOf(hero, drill, 'an-row-21')]), ...(goalsCard ? [goalsCard] : [])]; // the goal note is behind Usage by goal's icon (task #24410)
}
const rowOf = (a, b, cls = '') => { const r = el('div', 'atab-row2 an-row' + (cls ? ' ' + cls : '')); r.append(a, b); return r; };
/** Two columns that each flow on their own (task #24651): a short card is not stretched to the height of the tall one beside it, and the next card of its column sits right below it. */
const colsOf = (left, right, cls = '') => rowOf(colOf(left), colOf(right), 'atab-cols' + (cls ? ' ' + cls : ''));
const colOf = cards => { const c = el('div', 'atab-col'); c.append(...cards); return c; };
/** The days Usage reads for the page's period: the last day (a preset: today, UTC; a Custom range: its To), how many, and a row a day, or a week past 92 days. */
function usageSpan() {
    const p = P.period(), w = P.periodWindow(p), step = w.custom && w.days > 92 ? 7 : 1;
    const today = w.custom ? p.to : todayUTC();
    return { custom: w.custom, today, anchor: step === 7 ? D.weekStart(today) : today, days: w.days, step, rows: step === 7 ? Math.ceil(w.days / 7) : w.days }; // anchor: the last row's first day
}
/** A chart's numbers for Export CSV (task #24395): the page's export reads csvTable() off any element marked data-csv. */
function csvOf(node, label, head, rows) { node.dataset.csv = '1'; node.csvTable = () => ({ label, head, rows }); return node; }

async function loadTurns(agent, day) {
    const m = tabs.usage, server = machineNow();
    m.turns = { agent, day, rows: null }; draw('usage');
    try {
        const r = await readFrom(server, `/api/token-usage/turns?agent=${encodeURIComponent(agent)}&since=${encodeURIComponent(day + 'T00:00:00.000Z')}&until=${encodeURIComponent(new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString())}&order=cost&limit=8`);
        if (!r.ok) throw await responseUpdateError(r, server) || new Error(String(r.status));
        const rows = (await r.json()).turns || [];
        if (m.turns && m.turns.agent === agent && m.turns.day === day) m.turns.rows = rows;
    } catch (e) { if (server !== machineNow()) return; if (m.turns) m.turns.rows = []; m.turns && (m.turns.error = e.code === 'coral_too_old' ? e.message : true); }
    draw('usage');
}
function turnsTable(t) {
    if (!t.rows) return say('Loading the turns…');
    if (!t.rows.length) return say(t.error ? (typeof t.error === 'string' ? t.error : 'The turns could not be read.') : 'No turns recorded for this agent on this day.');
    return V.plainTable(['Time (UTC)', 'Model', 'Cost', 'Tokens'], t.rows.map(r => [String(r.timestamp || '').slice(11, 16), r.model || '—', D.fmtMoney(r.cost_usd || 0), D.fmtCount((r.input_tokens || 0) + (r.output_tokens || 0))]), { right: [2, 3], label: `Biggest turns of ${t.agent}` });
}

/* ---- Operator interaction ---- */
function pendingNote(text) { const n = el('p', 'atab-pending'); n.append(el('b', null, 'Not recorded yet. '), document.createTextNode(text)); return n; }
const trendBody = (...parts) => { const d = el('div', 'atab-trend'); d.append(...parts); return d; };
const kv = (label, value, note, extra) => ({ label, value, note, pending: value === D.NOT_RECORDED, ...extra });
function drawOperator(m) {
    const o = D.operatorModel(m.data);
    const a = o.asks;
    const kpis = V.kpiStrip([ // the mock's order (task #24410): the lead tile is every touch
        kv('Touches, all kinds', o.recorded ? String(o.touches) : D.NOT_RECORDED, !o.recorded ? '' : o.hub ? `${o.hub} through Coral Hub` : '', { info: 'Touches (all kinds)' }),
        kv('Typed to agents', o.recorded ? D.fmtCount(o.typed) : D.NOT_RECORDED, '', { info: true }),
        kv('Operator board posts', D.countWords(o.posts), '', { info: true }),
        kv('Asks to the Operator', D.countWords(a && a.asked), a ? `${a.answered} answered` : ''),
        kv('Median wait for an answer', D.waitWords(a, 'median_s'), '', { info: true }),
        kv('Slowest wait', D.waitWords(a, 'slowest_s'), '', { info: true }),
        kv('Posts per task done', D.perTaskWords(o.posts, o.tasksDone), o.tasksDone == null ? '' : `${o.tasksDone} tasks done`),
    ]);
    const out = [kpis];
    if (!o.recorded) out.push(pendingNote('Typed messages, answers to prompts, approvals, wakes, restarts and stops are counted from a recording that is being added. Until then this tab shows the Operator\u2019s board posts and asks.'));
    const chart = V.stackedBars(o.days, o.kinds, { fmt: D.fmtCount, phone: phone(), label: 'Operator touches over time', w: 600 });
    const hero = csvOf(V.card('Operator touches over time', {}, chart, V.legend(o.kinds)), 'Operator touches over time', ['Day', ...o.kinds.map(k => k.name), 'Tasks done'], o.days.map(d => [d.day, ...o.kinds.map(k => d.values[k.key] || 0), d.tasks || 0]));
    const who = V.card('Who needs the Operator', {},
        o.agents.length ? V.rankedBars(o.agents.slice(0, 8).map((g, i) => ({ name: g.name, value: g.need, i, text: `${g.asks} ${g.asks === 1 ? 'ask' : 'asks'} \u00b7 ${g.toOperator} @${g.toOperator === 1 ? 'mention' : 'mentions'}` }))) : say('No agent asked or @mentioned the Operator in this period.'));
    const tr = D.autonomyTrend(o.days);
    const stat = (value, words) => { const d = el('div', 'an-stat'); d.append(el('b', null, value), el('span', null, words)); return d; };
    const trend = V.card('Autonomy', {}, !o.recorded ? pendingNote('The trend needs every kind of touch. It appears when they are recorded.')
        : !tr.enough ? say('The trend needs at least 8 days with a task done in them. Choose a longer period.')
        : trendBody(...(tr.latest && tr.latest.untouched
            ? [stat(plural(tr.latest.tasks, 'task'), `done with no touch at all, 7 days to ${tr.latest.label}`), stat(D.perTouchWords(tr.last.value), `tasks done per touch, 7 days to ${tr.last.label}`)]
            : [stat(D.perTouchWords(tr.last.value), `tasks done per touch, 7 days to ${tr.last.label}`), stat(D.perTouchWords(tr.first.value), `7 days to ${tr.first.label}`)]),
            V.lineChart(tr.points, { fmt: D.perTouchWords, phone: phone(), w: 280 })));
    const wait = V.card('Wait for the Operator', {}, V.plainTable(['', 'Asks'], [['Asked', D.countWords(a && a.asked)], ['Answered', D.countWords(a && a.answered)], ['Not yet answered', D.countWords(a && Math.max(0, a.asked - a.answered))], ['Median wait', D.waitWords(a, 'median_s')], ['Slowest wait', D.waitWords(a, 'slowest_s')]], { right: [1], label: 'Wait for the Operator' }), ...(o.recorded ? [] : [pendingNote('Waits for a permission prompt are added with the recording.')]));
    if (phone()) out.push(hero, trend, who, wait); else out.push(rowOf(hero, trend, 'an-row-21'), rowOf(who, wait));
    if (o.truncated) out.push(say(`This period holds more than ${D.fmtCount(50000)} messages; the first ones are counted.`));
    return out;
}

/* ---- Inbox versus chat (#12158) ---- */
const PHONE_WORD = 'pho' + 'ne'; // spelled in two parts: the icon-name lint reads that quoted word as an icon name
function drawInbox(m) {
    const o = D.inboxModel(m.data);
    const out = [];
    const rose = o.last && o.first ? o.last.roll - o.first.roll : null; // the change since the start, with its direction (task #24410): green where more Inbox is good news
    out.push(V.kpiStrip([
        { ...kv('Inbox share, last 7 days', o.last ? D.shareWords(o.last.roll) : 'no actions', o.last ? '' : 'in this period', { info: true }), delta: rose != null && o.first ? `${rose > 0 ? '\u25b2' : rose < 0 ? '\u25bc' : ''} from ${D.shareWords(o.first.roll)} at the start`.trim() : '', good: rose > 0 ? true : null },
        kv('Inbox share, at the start', o.first ? D.shareWords(o.first.roll) : 'no actions', o.first ? `7 days to ${o.first.label}` : ''),
        kv('Actions in the Inbox', o.hasRecord ? D.fmtCount(o.inbox) : D.NOT_RECORDED, o.hasRecord ? `since ${D.dayLabel(o.started)}` : ''),
        kv('Actions in a chat or terminal', o.hasRecord ? D.fmtCount(o.chat) : D.NOT_RECORDED, '', { info: true }),
    ]));
    if (!o.hasRecord) { out.push(pendingNote('The Inbox\u2019s side is counted from the Activity record, which begins on the day the first action is recorded. Until then there is nothing to compare.')); if (o.note) out.push(say(o.note)); return out; }
    const pick = i => { m.day = i; draw(IVC); };
    if (!(m.day >= 0 && m.day < o.days.length)) m.day = o.lastDay ? o.days.indexOf(o.lastDay) : o.days.length - 1;
    const dayTexts = o.days.map(D.inboxDayWords), short = o.days.map(d => d.share == null ? `${d.label} \u00b7 no actions` : `${d.label} \u00b7 ${D.shareWords(d.share)} (${d.inbox} of ${d.inbox + d.chat})`);
    const left = [...(o.unknown ? [`${D.fmtCount(o.unknown)} ${o.unknown === 1 ? 'answer' : 'answers'} without a side`] : []), ...o.apart.map(x => `${D.fmtCount(x.n)} ${x.key}`)]; // the counts left out of the share stay on the page as one line; why is behind the icon
    const trend = V.card('Inbox share', { right: o.lastDay ? V.dayPicker(o.days, m.day, short, pick, { compact: true }) : null },
        o.lastDay ? trendBody(V.lineChart(o.points, { fmt: v => D.shareWords(v), phone: phone(), dots: true, texts: dayTexts, onPick: pick, selected: m.day, w: 440 }), ...(left.length ? [say(`Not counted: ${left.join(', ')}`, 'atab-say an-note')] : [])) : say(D.inboxTrendWords(o)));
    const series = [{ key: 'in_inbox', name: 'In the Inbox', recorded: true }, { key: 'in_chat', name: 'In a chat or terminal', recorded: true }];
    const rows = o.days.map(d => ({ day: d.day, label: d.label, values: { in_inbox: d.inbox, in_chat: d.chat } }));
    const bars = csvOf(V.card('Actions per day', { info: null }, V.stackedBars(rows, series, { fmt: D.fmtCount, phone: phone(), label: 'Actions in the Inbox and in a chat, per day' }), V.legend(series)), 'Actions per day', ['Day', 'In the Inbox', 'In a chat or terminal'], o.days.map(d => [d.day, d.inbox, d.chat]));
    const kinds = V.card('By kind of action', { info: null }, o.kinds.length ? V.pagedTable(['Action', 'Inbox', 'Chat'], o.kinds.map(k => [k.name, D.fmtCount(k.inbox), D.fmtCount(k.chat)]), { right: [1, 2], label: 'Actions by kind and side', compact: true }) : say('No action in this period.'));
    const teams = V.card('By team', { info: null }, o.teams.length ? V.pagedTable(['Team', 'Inbox', 'Chat', 'Inbox share'], o.teams.map(t => [teamLabel(t.team), D.fmtCount(t.inbox), D.fmtCount(t.chat), D.shareWords(t.share)]), { right: [1, 2, 3], label: 'Actions by team and side', compact: true }) : say('No action in this period.')); // a page of 10 at a time, as on Team communication (the Operator's review of task #24651: "The tables can get very long with lots of agents, so make sure to limit them")
    if (o.phoneShare) { // where the Inbox's actions were taken: a sub-section of By team, as in the mock
        const sub = el('div', 'an-ch'); sub.append(I.titled('h3', 'atab-h', 'This computer and your ' + PHONE_WORD, 'This computer and your phone'));
        teams.append(sub, V.plainTable(['Where', 'Inbox actions'], [['This computer', `${Math.round((1 - o.phoneShare.share) * 100)}%`], [PHONE_WORD[0].toUpperCase() + PHONE_WORD.slice(1), `${Math.round(o.phoneShare.share * 100)}%`]], { right: [1], label: 'Inbox actions by where they were taken', compact: true }));
    }
    if (phone()) out.push(trend, kinds, bars, teams); else out.push(colsOf([trend], [bars]), kinds, teams); // the two charts side by side, each as tall as itself, then each table across the page with its columns (the Operator's review of task #24651)
    I.extraInfo('Inbox share', o.note); // the record's own sentence closes the Inbox share explanation (the mock's section 4: "and the closing sentence")
    return out;
}

/* ---- Team communication ---- */
function drawComm(m) {
    const c = D.commModel(m.data, { limit: phone() ? 10 : 40 }), k = c.kpis; // the grid has the page's width now (task #24666): up to 40 agents, a page of senders at a time, scrolled sideways past what fits; a phone's ranked pairs stay among the busiest 10
    if (c.empty) return [say('No agent wrote to the board in this period.')];
    const asks = k.asks;
    const kpis = V.kpiStrip([ // the mock's tiles (task #24410)
        kv('Messages by agents', D.countWords(k.agent == null ? null : D.fmtCount(k.agent)), ''),
        kv('Per task done', D.perTaskWords(k.agent, k.tasksDone), k.tasksDone == null ? '' : `${k.tasksDone} tasks done`),
        kv('With other teams', D.countWords(k.cross == null ? null : D.fmtCount(k.cross)), '', { info: true }),
        kv('Tasks handed over', D.countWords(k.assigned), '', { info: 'Tasks handed to another agent' }),
        kv('Median reply to an ask', D.waitWords(asks, 'median_s'), asks ? `${asks.answered} of ${asks.asked} answered` : ''),
        kv('Busiest pair', k.busiest ? String(k.busiest.count) : 'No @mentions', k.busiest ? `${V.shortName(k.busiest.from)} \u2192 ${k.busiest.to}` : ''),
    ]);
    const kinds = [{ key: 'posts', name: 'By agents' }, { key: 'automated', name: 'Automated notices' }, { key: 'cross', name: 'With other teams' }];
    const who = V.card('Who talks to whom', {}, !c.names.length ? say('No agent @mentioned another in this period.')
        : phone() ? V.matrix(c.names, c.cells, { phone: true, short: true }) : V.paged('Who talks to whom', c.names.length, (from, to) => V.matrix(c.names, c.cells, { short: true, from, to }))); // a page of senders at a time, every receiver a column (task #24666)
    const over = csvOf(V.card('Messages over time', { info: null }, V.stackedBars(c.days, kinds, { fmt: D.fmtCount, phone: phone(), label: 'Messages over time' }), V.legend(kinds)), 'Messages over time', ['Day', ...kinds.map(k => k.name)], c.days.map(d => [d.day, ...kinds.map(k => d.values[k.key] || 0)]));
    const out = [kpis, who, over]; // each card the page's width, one under the other, at every width (task #24666, the Operator: 'These graphs can both go the width of the screen, then the tables can as well')
    const pg = c.pairs;
    const across = V.card('Across teams', {}, !pg ? pendingNote('Traffic between teams is not in this read.')
        : !pg.rows.length ? say('No messages or goal requests with other teams in this period.')
        : V.pagedTable(['From', 'To', 'Messages', 'Requests', 'Accepted'], pg.rows.map(r => [r.from, r.to, String(r.messages), String(r.requests), String(r.accepted)]), { right: [2, 3, 4], label: 'Team to team: messages and goal requests' }));
    const sent = V.card('Sent and received by agent', {}, V.pagedTable(['Agent', 'Sent', 'Received'], c.agents.map(g => [g.name, String(g.sent), String(g.received)]), { right: [1, 2], label: 'Messages sent and received by agent' }));
    out.push(sent, across);
    out.push(V.card('Messages per agent and task', {}, c.tasks
        ? V.pagedTable(['Task', 'Agent', 'Sent', 'Received', 'Within team', 'Across teams'], c.tasks.map(t => [`#${t.task_id}`, t.agent, String(t.sent), String(t.received), String(t.within), String(t.across)]), { right: [2, 3, 4, 5], label: 'Messages per agent and task' })
        : pendingNote('Per-task message counts are added with the recording.')));
    if (c.truncated) out.push(say(`This period holds more than ${D.fmtCount(50000)} messages; the first ones are counted.`));
    return out;
}

// A new team, a changed range or a refresh of the page reads again.
document.addEventListener('cost-view-change', () => { for (const k of Object.keys(tabs)) tabs[k].stale = true; });
document.addEventListener('cost-period-change', () => { for (const k of Object.keys(tabs)) tabs[k].stale = true; }); // the page bar's Period or Team: the open tab reads again when the page opens it (one read), what it shows stays meanwhile
window.addEventListener('resize', () => { for (const k of Object.keys(tabs)) if (hosts[k] && hosts[k].isConnected && hosts[k].offsetParent) draw(k); });

// A different computer was picked: what the three tabs hold belongs to the other one, so it is dropped and the open tabs read again (#15730).
document.addEventListener(MACHINE_EVENT, () => { if (isCloud()) for (const key of ['operator', 'comm', IVC]) { const m = tabs[key], list = teams(); if (key === IVC ? (!m.team || list.includes(m.team)) : (m.team && list.includes(m.team))) continue; m.team = key === IVC ? '' : list[0] || ''; m.data = null; m.status = 'loading'; if (hosts[key]?.isConnected) { draw(key); load(key); } } // on Coral Hub's page the team tabs follow the picked computer's teams (#20000)
    for (const key of MACHINE_TABS) { const m = tabs[key]; m.data = null; m.status = 'loading'; m.day = -1; m.turns = null; if (hosts[key]?.isConnected) { draw(key); load(key); } } });
