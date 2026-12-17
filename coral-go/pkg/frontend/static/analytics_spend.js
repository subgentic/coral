/* The Analytics tab's "Tokens per commit" and "Task time" sections (#7526, #7530, UI/UX's pace r2 and task time layouts, analytics only: no banner, snooze, alert or Inbox item). For one team:
 *  - tokens per landed commit over the last 24 hours (or 7 days) against the 7 days before, the usual line, a bar a day or an hour (tokens or tool calls per commit), how it is counted, who spends. Tokens are input plus output with the cache reads
 *    beside them, never inside; a commit counts once when it reaches main, its author is the agent, an author that matches no agent is "Unattributed"; an agent with no source is "Not measured", never zero. A day with no commit has no bar.
 *  - task time: tasks done, median and slowest 1 in 10 from claimed to done, the wait before claimed, review time (assignment to approval), sent back 2 or more times, tasks done a day or an hour, and by agent. A measure the endpoint does not return is left out.
 * One read feeds both: GET /api/board/<team>/spend?range=24h|7d (or from and to, task #24395) sends counts and seconds, not ratios; the page divides. Everything is built with the DOM and textContent: agent names are written by agents. Lazy: cost_dashboard.js imports it. */
import { state } from './state.js';
import { compactFigure, compactDuration } from './format.js';
import { boardFetch, boardTeamKey, identityKey, isCloud, noteBoardLabels, serverFetch, splitKey, normServer, spendTeamKeys } from './server_base.js';
import { teamLabel } from './server_status.js';
import { browserLocal } from './safe_storage.js';
import { importOnce } from './import_once.js';
const V = await importOnce('./analytics_viz.js'); // the tiles and cards of every Analytics tab (task #24410)

const { dataTable, el } = await importOnce('./data_table.js'); // the shared table (#7743)
const { phoneOneLine } = await importOnce('./analytics_views.js'); // a phone: one line a row (#8982)

const TEAM_KEY = 'coral-spend-team';
const HOURLY_WHY = 'Hourly is for the last 24 hours.';
const DRIFT = 1.3; // the bar of a day is amber when it is 30% above usual (colour only: nothing is sent to anyone)
const model = { team: '', choices: [], range: 'range=24h', sig: 'day', hourly: true, word: '24 h', words: 'last 24 h', data: null, loading: false, error: '', seq: 0, metric: 'tokens', grain: 'day', doneGrain: 'day' };
let root = null, timeRoot = null;


/** 517K, 1.2M, 61M: tokens as a person reads them, the one figure format of the Analytics pages (format.js compactFigure, #9516); '' for a figure that is not a number. */
export function fmtTokens(n) { return Number.isFinite(Number(n)) ? compactFigure(Math.round(Number(n))) : ''; }
/** 38 s, 2 min, 1 h 02 min: a time as a person reads it, the one duration format of the Analytics pages (format.js compactDuration, #9540). */
export const fmtDur = compactDuration;
const tokensOf = (t) => (typeof t === 'number' ? t : t && typeof t.tokens === 'number' ? t.tokens : t ? (Number(t.input) || 0) + (Number(t.output) || 0) : 0); // input plus output (a day's row has the sum already): the cache is beside it
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The teams the person can look at, on this computer or through a hub: those with an agent on the list and every team with a board (#8811), then the one chosen last. */
const { machineNow, machineIsAll, machineOnline } = await importOnce('./analytics_machine.js');
function teams() {
    // Before a specific pick the two spend views can combine all computers.
    const server = machineNow(), combine = machineIsAll() || !state.hub;
    return spendTeamKeys(state.liveSessions, isCloud(), boards.keys)
        .filter(k => combine || normServer(splitKey(k).server) === server).sort((a, b) => teamLabel(a).localeCompare(teamLabel(b)));
}

// Every team with a board, on this computer and on each online computer of a hub (GET /api/board/projects), read when the section opens and again after half a minute: a team with spend and no agent running is
// then in the picker. A computer that does not answer adds none; the Cloud Hub's rule for another computer's teams is spendTeamKeys'.
const boards = { keys: [], at: 0, sig: '', reading: null };
function readBoards() {
    const servers = ['local', ...(state.hub ? (state.servers || []).filter(s => s && s.id && s.id !== 'local' && s.status === 'online').map(s => s.id) : [])], sig = servers.join();
    if (boards.reading || (sig === boards.sig && Date.now() - boards.at < 30000)) return boards.reading || Promise.resolve(false); // the same computers asked a moment ago: that answer
    boards.reading = Promise.all(servers.map(async server => {
        try {
            const r = await serverFetch(server, '/api/board/projects');
            const rows = r.ok ? await r.json() : [];
            if (!Array.isArray(rows)) return [];
            noteBoardLabels(rows, 'board_id', server);
            return rows.filter(x => x && x.board_id).map(x => identityKey(server, x.board_id));
        } catch { return []; }
    })).then(lists => {
        const next = [...new Set(lists.flat())].sort();
        const changed = next.join('\n') !== boards.keys.join('\n');
        boards.keys = next; boards.at = Date.now(); boards.sig = sig; boards.reading = null;
        return changed;
    });
    return boards.reading;
}

const ratio = (n, den) => (den > 0 && n != null ? n / den : null);

/** The numbers the cards and the sentence say, from the endpoint's counts. */
function figures(data, range) {
    const win = tokensOf(data.tokens && data.tokens.window), usual = tokensOf(data.tokens && data.tokens.usual);
    const c = data.commits || {};
    const noCommits = c.available === false; // the board's repo could not be read: say why, never a zero
    const per = noCommits ? null : ratio(win, c.window), usualPer = noCommits ? null : ratio(usual, c.usual);
    const above = per != null && usualPer ? Math.round((per / usualPer - 1) * 100) : null;
    const tc = data.tool_calls, measured = !!(tc && tc.measured_agents);
    return { noCommits, reason: String(c.reason || ''), win, usual, per, usualPer, above, commits: c.window || 0, usualCommits: c.usual || 0, unattributed: c.unattributed || 0, cacheReads: Number(data.tokens && data.tokens.window && data.tokens.window.cache_read) || 0,
        toolPer: measured ? ratio(num(tc.window), c.window) : null, usualToolPer: measured ? ratio(num(tc.usual), c.usual) : null, toolMeasured: tc ? [tc.measured_agents, tc.of_agents] : null, windowWord: range };
}

function headline(f) {
    if (f.noCommits && /no repository found/i.test(f.reason)) return `Tokens per commit needs a git folder, and none of ${model.data && model.data.allTeams ? "the teams'" : "this team's"} agents is in one. ${fmtTokens(f.win)} tokens were spent. Start the team in a folder that is a git repository (run git init in it) to see this.`; // none in use: the count has nothing to count (#10482)
    if (f.noCommits) return `Commits could not be read${f.reason ? `: ${f.reason}` : ''}. ${fmtTokens(f.win)} tokens were spent.`;
    if (!f.commits) return `No commit landed in ${f.windowWord}. ${fmtTokens(f.win)} tokens were spent.`;
    const parts = [`${fmtTokens(f.per)} tokens per commit`];
    if (f.usualPer) parts.push(`usual ${fmtTokens(f.usualPer)}`, f.above === 0 ? 'the same' : `${Math.abs(f.above)}% ${f.above > 0 ? 'above' : 'below'}`);
    return `${parts.join(', ')}.`;
}

/** Both views are one page shape (#7688, task #24410): the tiles, then the chart and the table side by side in two cards (one column on a phone). A sentence above the tiles only when there is no number to show. */
function shape(body, { note = '', cards, chart, table, cols = '' }) {
    if (note) body.append(el('p', 'spend-headline', note));
    body.append(cards);
    const row = el('div', 'an-row' + (cols ? ' ' + cols : '')); for (const c of [chart, table]) if (c) row.append(c);
    if (row.childNodes.length) body.append(row);
}

/** Two small toggles that act as one choice each (pressed buttons, 44 px on a phone): [{ key, label, disabled?, title? }]. */
function toggles(label, options, current, onPick) {
    const g = el('div', 'spend-toggle btn-seg'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', label);
    for (const o of options) {
        const b = el('button', 'btn spend-toggle-btn', o.label); b.type = 'button'; b.dataset.key = o.key;
        b.setAttribute('aria-pressed', String(current === o.key));
        if (o.disabled) { b.disabled = true; if (o.title) b.title = o.title; }
        b.addEventListener('click', () => onPick(o.key));
        g.append(b);
    }
    return g;
}

/** The bars of a trend: `rows` [{ label, value (null: no bar) }], the usual line when there is one; the chart's accessible name says what is drawn. */
function bars(rows, { usual = null, name, top: forceTop, amberAbove = null, unit }) {
    const peak = Math.max(1, forceTop || 0, ...rows.map(r => r.value || 0), usual || 0), p10 = 10 ** Math.floor(Math.log10(peak)), f = peak / p10;
    const top = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 4 ? 4 : f <= 5 ? 5 : 10) * p10; // a round top, so the four steps of the axis read as round figures (the mock's 0, 1M, 2M, 3M, 4M)
    const wrap = el('div', 'spend-bars'); wrap.setAttribute('role', 'img');
    wrap.setAttribute('aria-label', `${name}${usual ? `, usual ${unit(usual)}` : ''}: ${rows.map(r => `${r.label} ${r.value == null ? 'none' : unit(r.value)}`).join(', ')}`);
    rows.forEach((r, i) => {
        const col = el('div', 'spend-bar-col');
        if (r.value != null) {
            const bar = el('div', 'spend-bar');
            bar.style.height = `${Math.max(2, Math.round((r.value / top) * 100))}%`;
            if (i === rows.length - 1 && amberAbove && r.value > amberAbove) bar.classList.add('spend-bar-high');
            bar.title = `${r.label}: ${unit(r.value)}`;
            col.append(bar); // a day with nothing has no bar, not a stub
        }
        wrap.append(col);
    });
    if (usual) { const line = el('div', 'spend-usual'); line.style.bottom = `${Math.round((usual / top) * 100)}%`; line.setAttribute('aria-hidden', 'true'); wrap.append(line); }
    const frame = el('div', 'spend-plot'), axis = el('div', 'spend-xaxis'), step = Math.max(1, Math.ceil(rows.length / 8)); // a label under every bar, or under every few when there are many (task #24410)
    axis.setAttribute('aria-hidden', 'true');
    rows.forEach((r, i) => axis.append(el('span', null, i % step === 0 ? r.label : '')));
    const yaxis = el('div', 'spend-yaxis'); yaxis.setAttribute('aria-hidden', 'true'); // the figures beside the bars, as the other charts have (task #24410)
    for (let g = 4; g >= 0; g--) { const t = el('span', null, g ? unit((top * g) / 4) : '0'); t.style.bottom = `${g * 25}%`; yaxis.append(t); }
    const plot = el('div', 'spend-yplot'); plot.append(yaxis, wrap);
    frame.append(plot, axis);
    return frame;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (d) => { const [, m, day] = String(d.day || '').split('-').map(Number); return m ? `${MONTHS[m - 1]} ${day}` : String(d.day || ''); }; // "Nov 29", as the other charts say a day
const hourLabel = (d) => { const t = new Date(d.hour); return Number.isNaN(t.getTime()) ? String(d.hour || '') : `${String(t.getHours()).padStart(2, '0')}:00`; };

function chart(data, f) {
    const hourly = model.grain === 'hour' && Array.isArray(data.per_hour) && data.per_hour.length && model.hourly;
    const list = (hourly ? data.per_hour : data.per_day) || [];
    const tools = model.metric === 'tools';
    const value = (d) => (tools ? ratio(num(d.tool_calls), d.commits) : ratio(tokensOf(d), d.commits));
    const rows = list.map(d => ({ label: hourly ? hourLabel(d) : dayLabel(d), value: value(d) }));
    const usual = tools ? f.usualToolPer : f.usualPer;
    const unit = tools ? (v => (v >= 10 ? String(Math.round(v)) : v.toFixed(1))) : fmtTokens;
    const noun = tools ? 'Tool calls per commit' : 'Tokens per commit';
    const ctl = el('div', 'spend-controls');
    const toolsOn = !!(f.toolMeasured && f.toolMeasured[0]);
    ctl.append(toggles('Trend shows', [{ key: 'tokens', label: 'Tokens' }, { key: 'tools', label: 'Tool calls', disabled: !toolsOn, title: toolsOn ? '' : 'Not measured' }], model.metric, k => { model.metric = k; draw(); }),
        toggles('Trend by', [{ key: 'day', label: 'Daily' }, { key: 'hour', label: 'Hourly', disabled: !model.hourly || !(data.per_hour && data.per_hour.length), title: model.hourly ? '' : HOURLY_WHY }], hourly ? 'hour' : 'day', k => { model.grain = k; draw(); }));
    const box = V.card(`${noun}, each ${hourly ? 'hour' : 'day'}`, { info: 'Tokens per commit, each day', right: ctl }, bars(rows, { usual, name: `${noun} each ${hourly ? 'hour' : 'day'}, ${rows.length} ${hourly ? 'hours' : 'days'}`, amberAbove: usual ? usual * DRIFT : null, unit }));
    box.classList.add('spend-box');
    if (!usual) box.append(el('p', 'spend-note', `No usual yet: there is no commit in the 7 days before${tools ? ' or no tool call recorded' : ''}.`)); // a fact about the data stays on the page; what the dashed line means is behind the icon
    return box;
}

function table(data) {
    const agents = (Array.isArray(data.agents) ? data.agents : []).slice().sort((a, b) => (a.name === 'Unattributed') - (b.name === 'Unattributed') || (a.tokens == null) - (b.tokens == null) || (b.tokens || 0) - (a.tokens || 0));
    const none = a => a.name === 'Unattributed' || a.tokens == null; // one note under the name, not five empty or zero cells
    const figure = fn => a => (none(a) ? '' : fn(a));
    return dataTable({ rowModes: 'numeric', label: 'Who spends', fold: 'labeled', foldAt: 22, bare: true, keepColumns: true, scroll: true, rows: agents, rowKey: a => a.name || '', ...phoneOneLine([
        { key: 'name', label: data.allTeams ? 'Team' : 'Agent', tone: 'primary', cell: a => a.name || '', subtitle: a => (a.unread ? 'Could not be read' : a.name === 'Unattributed' ? 'Commits whose author matches no agent' : a.tokens == null ? 'Not measured' : '') },
        { key: 'tokens', label: 'Tokens', numeric: true, cell: figure(a => fmtTokens(a.tokens)) },
        { key: 'share_pct', label: 'Share', numeric: true, cell: figure(a => (a.share == null ? '' : `${Math.round(a.share * 100)}%`)) },
        { key: 'commits', label: 'Commits', numeric: true, cell: figure(a => (a.orchestrator ? 'team' : a.commits == null ? '—' : a.commits === 0 ? 'none' : String(a.commits))) },
        { key: 'cache_reads', label: 'Cache reads', numeric: true, cell: figure(a => (a.cache_reads == null ? '—' : fmtTokens(a.cache_reads))) },
        { key: 'tool_calls', label: 'Tool calls', numeric: true, cell: figure(a => (a.tool_calls == null ? (a.tool_calls_measured === false ? 'Not measured' : '—') : String(a.tool_calls))) },
    ], ['tokens']) }).el;
}

function drawSpend() {
    const body = root && root.querySelector('.spend-body'); if (!body) return;
    body.replaceChildren();
    body.setAttribute('aria-busy', String(model.loading));
    if (!model.team && !model.choices.length) { body.append(el('p', 'empty-state', 'Open a team to see how many tokens its commits take.')); return; }
    if (model.error) {
        const e = el('div', 'empty-state spend-error'); e.setAttribute('role', 'alert'); e.append(el('span', null, model.error + ' '));
        const b = el('button', 'btn btn-small', 'Retry'); b.type = 'button'; b.addEventListener('click', () => loadSpend()); e.append(b); body.append(e); return;
    }
    if (model.loading && !model.data) { body.append(el('p', 'empty-state', 'Loading…')); return; }
    const data = model.data; if (!data) return;
    if (data.allTeams) { // "All teams": one total, a commit two teams share counted once (task #24779); each team is still a button that sets the page bar's Team
        const note = el('div', 'spend-all-note'); note.append(el('p', 'spend-note', allTeamsNote(data)));
        const row = pickTeam('').querySelector('.spend-pick'); row.prepend(el('span', 'spend-pick-label', 'Open one team:')); note.append(row);
        body.append(note);
    }
    const f = figures(data, model.word);
    const tool = v => (v >= 10 ? String(Math.round(v)) : v.toFixed(1));
    const unmatched = !!(data.allTeams && data.commits && data.commits.unhashed && data.commits.unhashed.length); // an older Coral's commits cannot be matched by hash (task #24779 review)
    const cards = V.kpiStrip([ // the tiles of the approved mock (task #24410): a change with its direction, amber where the page warns (30% above usual)
        { label: 'Tokens per commit', value: f.commits ? fmtTokens(f.per) : '\u2014', delta: f.commits && f.above != null ? (f.above > 0 ? `\u25b2 ${f.above}% above usual` : f.above < 0 ? `\u25bc ${-f.above}% below usual` : 'same as usual') : '', good: f.above != null && f.above >= Math.round((DRIFT - 1) * 100) ? 'warn' : f.above < 0 ? true : null, note: f.commits ? (unmatched ? 'may be too low' : '') : 'no commit landed', info: true },
        { label: 'Usual', value: f.usualPer ? fmtTokens(f.usualPer) : '\u2014', note: '7 days before' },
        { label: 'Tool calls per commit', value: f.toolPer != null ? tool(f.toolPer) : 'Not measured', note: f.toolMeasured ? `${f.toolMeasured[0]} of ${f.toolMeasured[1]} agents measured` : '' },
        { label: 'Commits landed', value: String(f.commits), note: unmatched ? 'may double-count' : f.unattributed ? `${f.unattributed} unattributed` : '' },
        { label: 'Usual commits', value: String(f.usualCommits), note: '7 days before' },
        { label: 'Cache reads', value: fmtTokens(f.cacheReads) || '0', info: true },
    ]);
    const who = V.card('Who spends', {}, table(data));
    who.classList.add('spend-who');
    if (data.measured_agents != null && data.of_agents != null && data.measured_agents < data.of_agents) who.append(el('p', 'spend-note', `${data.measured_agents} of ${data.of_agents} agents measured.`));
    shape(body, { note: f.commits && !f.noCommits ? '' : headline(f), cards, chart: chart(data, f), table: who, cols: 'an-row-23' });
}

// ── task time ────────────────────────────────────────────────────────────


/** The one-sentence summary of task time, as Tokens per commit has one. */
function timeHeadline(w, u, word) {
    if (num(w.done) == null || !w.done) return `No task was done in the ${word}.`;
    const parts = [`${w.done} ${w.done === 1 ? 'task' : 'tasks'} done`];
    if (num(w.median_s) != null) { parts.push(`median ${fmtDur(w.median_s)}`); if (num(u.median_s) != null) parts.push(`usual ${fmtDur(u.median_s)}`); }
    return `${parts.join(', ')}.`;
}

/** "All teams" in the page bar: these counts are a team's own (its repository, its tasks), so the card offers each team as a button that sets the page bar's Team, the page's one team filter (task #24760). */
function pickTeam(words) {
    const box = el('div', 'empty-state spend-pick-wrap'); box.append(el('p', null, words));
    const row = el('div', 'spend-pick'); row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Teams');
    for (const t of model.choices) {
        const b = el('button', 'btn spend-pick-btn', teamLabel(t)); b.type = 'button';
        b.addEventListener('click', () => {
            const bar = document.getElementById('cost-team'); if (!bar) return;
            if (![...bar.options].some(o => o.value === t)) bar.append(new Option(teamLabel(t), t));
            bar.value = t; bar.dispatchEvent(new Event('change', { bubbles: true })); // the page re-reads for the team (cost_dashboard.js), this card with it
        });
        row.append(b);
    }
    box.append(row);
    return box;
}

function drawTime() {
    const body = timeRoot && timeRoot.querySelector('.time-body'); if (!body) return;
    body.replaceChildren();
    const tt = model.data && model.data.task_time;
    if (!model.team) { body.append(model.choices.length ? pickTeam('Task time is counted per team. Pick one:') : el('p', 'empty-state', 'Open a team to see how long its tasks take.')); return; } // the view is in the list for every team: with none, it says so
    if (!tt || model.error) { if (!model.loading) body.append(el('p', 'empty-state', model.error || 'No task time for this team yet.')); return; }
    const w = tt.window || {}, u = tt.usual || {};
    const usualDay = num(u.done) != null ? Math.round(u.done / 7) : null;
    const tiles = []; // a measure the read does not return is left out, as before
    if (num(w.done) != null) tiles.push({ label: 'Tasks done', value: String(w.done), note: usualDay != null ? `usual ${usualDay} a day` : '' });
    if (num(w.median_s) != null) tiles.push({ label: 'Median time', value: fmtDur(w.median_s), note: num(u.median_s) != null ? `usual ${fmtDur(u.median_s)}` : '', info: true });
    if (num(w.p90_s) != null) tiles.push({ label: 'Slowest 1 in 10', value: fmtDur(w.p90_s), note: num(u.p90_s) != null ? `usual ${fmtDur(u.p90_s)}` : '' });
    if (num(w.wait_median_s) != null) tiles.push({ label: 'Wait to be claimed', value: fmtDur(w.wait_median_s), info: true });
    if (num(w.review_median_s) != null) tiles.push({ label: 'In review', value: fmtDur(w.review_median_s), info: true });
    if (num(w.sent_back) != null) tiles.push({ label: 'Sent back 2+ times', value: `${w.sent_back} of ${w.done || 0}`, note: num(w.rounds_mean) != null ? `${w.rounds_mean.toFixed(1)} rounds average` : '' });
    const cards = V.kpiStrip(tiles);
    const hourly = model.doneGrain === 'hour' && Array.isArray(tt.per_hour) && tt.per_hour.length && model.hourly;
    const list = (hourly ? tt.per_hour : tt.per_day) || [];
    let box = null, sec = null;
    if (list.length) {
        const rows = list.map(d => ({ label: hourly ? hourLabel(d) : dayLabel(d), value: d.done ? d.done : null }));
        const usual = usualDay != null && !hourly ? usualDay : null;
        box = V.card('Tasks done', { right: toggles('Tasks done by', [{ key: 'day', label: 'Daily' }, { key: 'hour', label: 'Hourly', disabled: !model.hourly || !(tt.per_hour && tt.per_hour.length), title: model.hourly ? '' : HOURLY_WHY }], hourly ? 'hour' : 'day', k => { model.doneGrain = k; drawTime(); }) },
            bars(rows, { usual, name: `Tasks done each ${hourly ? 'hour' : 'day'}`, unit: v => String(Math.round(v)) })); // more tasks done than usual is good news: this chart is never amber
        box.classList.add('spend-box');
    }
    const agents = Array.isArray(tt.agents) ? tt.agents : [];
    if (agents.length) {
        const rows = agents.slice().sort((x, y) => (y.done || 0) - (x.done || 0));
        sec = V.card('By agent', { info: 'Task time by agent' }, dataTable({ rowModes: 'numeric', label: 'Task time by agent', fold: 'labeled', foldAt: 22, bare: true, keepColumns: true, scroll: true, rows, rowKey: a => a.name || '', ...phoneOneLine([
            { key: 'name', label: 'Agent', tone: 'primary', cell: a => a.name || '' },
            { key: 'done', label: 'Tasks done', numeric: true, cell: a => String(a.done || 0) },
            { key: 'median', label: 'Median time', numeric: true, cell: a => (num(a.median_s) != null ? fmtDur(a.median_s) : '\u2014') },
            { key: 'sent_back', label: 'Sent back', numeric: true, cell: a => (num(a.sent_back) != null ? String(a.sent_back) : '\u2014') },
        ], ['median']) }).el);
        sec.classList.add('spend-who');
    }
    shape(body, { note: num(w.done) == null || !w.done ? timeHeadline(w, u, model.words) : '', cards, chart: box, table: sec });
}

function draw() { drawSpend(); drawTime(); }

/** "All teams": every team's answer, read a few at a time, added up into one answer of the same shape (task #24779). */
async function loadAll(force = false) {
    const teamsNow = model.choices.slice(), key = `*|${teamsNow.join(',')}|${model.sig}`;
    if (!force && model.data && model.key === key && Date.now() - model.at < SPEND_FRESH_MS) { model.loading = false; draw(); return; }
    const seq = ++model.seq;
    model.loading = !model.data || model.key !== key; model.error = ''; if (model.loading) model.data = null;
    draw();
    const got = new Array(teamsNow.length);
    let next = 0;
    const worker = async () => { while (next < teamsNow.length) { const i = next++, team = teamsNow[i];
        try { const r = await boardFetch(team, `/spend?${model.range}`); got[i] = { team, data: r.ok ? await r.json() : null }; } catch { got[i] = { team, data: null }; } } };
    await Promise.all(Array.from({ length: Math.min(4, teamsNow.length) }, worker));
    if (seq !== model.seq) return;
    if (got.every(g => !g.data)) model.error = 'Spend could not be read.';
    else { model.data = combineTeams(got); model.key = key; model.at = Date.now(); }
    model.loading = false;
    draw();
}

/** The teams' answers as one: tokens, cache and tool calls added; commits counted once by hash; a team whose Coral sends no hashes adds its own counts and is named in commits.unhashed, since a commit it shares is then counted twice; the table is the teams. */
export function combineTeams(got) {
    const ok = got.filter(g => g.data), sum = (xs) => xs.reduce((a, b) => a + (Number(b) || 0), 0);
    const tok = (k) => { const ts = ok.map(g => (g.data.tokens || {})[k] || {}), cw = ts.filter(t => t.cache_write != null);
        return { input: sum(ts.map(t => t.input)), output: sum(ts.map(t => t.output)), cache_read: sum(ts.map(t => t.cache_read)), cache_write: cw.length ? sum(cw.map(t => t.cache_write)) : null }; };
    const withRepo = ok.filter(g => g.data.commits && g.data.commits.available);
    const seen = new Set(), win = new Set(), usual = new Set(), byDay = {}, byHour = {};
    const unhashed = [];
    let extraWin = 0, extraUsual = 0, capped = false;
    for (const g of withRepo) {
        const c = g.data.commits; capped = capped || !!c.capped;
        if (!Array.isArray(c.landed)) { extraWin += Number(c.window) || 0; extraUsual += Number(c.usual) || 0; if ((Number(c.window) || 0) + (Number(c.usual) || 0) > 0) unhashed.push(teamLabel(g.team)); // no list and no commits (omitempty) is nothing to count twice
            for (const p of g.data.per_day || []) byDay[p.day] = (byDay[p.day] || 0) + (Number(p.commits) || 0);
            for (const p of g.data.per_hour || []) byHour[p.hour] = (byHour[p.hour] || 0) + (Number(p.commits) || 0);
            continue; }
        for (const l of c.landed) { if (!l || !l.h || seen.has(l.h)) continue; seen.add(l.h); (l.w ? win : usual).add(l.h);
            if (l.day) byDay[l.day] = (byDay[l.day] || 0) + 1; if (l.hour) byHour[l.hour] = (byHour[l.hour] || 0) + 1; }
    }
    const firstReason = (ok.find(g => g.data.commits && g.data.commits.reason) || { data: { commits: {} } }).data.commits.reason || '';
    const commits = withRepo.length ? { available: true, window: win.size + extraWin, usual: usual.size + extraUsual, unattributed: 0, capped, shared: sum(withRepo.filter(g => Array.isArray(g.data.commits.landed)).map(g => g.data.commits.window)) - win.size, unhashed: withRepo.length > 1 ? unhashed : [], queue_landed: {} }
        : { available: false, reason: firstReason, window: 0, usual: 0, unattributed: 0 };
    const measured = ok.filter(g => g.data.tool_calls && g.data.tool_calls.measured_agents > 0);
    const tool_calls = { measured_agents: sum(ok.map(g => (g.data.tool_calls || {}).measured_agents)), of_agents: sum(ok.map(g => (g.data.tool_calls || {}).of_agents)),
        window: measured.length ? sum(measured.map(g => g.data.tool_calls.window)) : null, usual: measured.length ? sum(measured.map(g => g.data.tool_calls.usual)) : null };
    const series = (list, keyOf, commitsOf) => { const order = [], at = {};
        for (const g of ok) for (const p of g.data[list] || []) { const k = p[keyOf]; if (!(k in at)) { at[k] = { [keyOf]: k, tokens: 0, cache_read: 0, tool_calls: null, commits: withRepo.length ? commitsOf[k] || 0 : null }; order.push(k); }
            const q = at[k]; q.tokens += Number(p.tokens) || 0; q.cache_read += Number(p.cache_read) || 0; if (p.tool_calls != null) q.tool_calls = (q.tool_calls || 0) + p.tool_calls; }
        return order.sort().map(k => at[k]); };
    const windowTokens = (d) => tokensOf(d.tokens && d.tokens.window), total = sum(ok.map(g => windowTokens(g.data)));
    const agents = got.map(g => g.data ? { name: teamLabel(g.team), team: g.team, role: '', tokens: windowTokens(g.data), share: total ? windowTokens(g.data) / total : null,
        commits: g.data.commits && g.data.commits.available ? Number(g.data.commits.window) || 0 : null, cache_reads: Number(((g.data.tokens || {}).window || {}).cache_read) || 0,
        tool_calls: g.data.tool_calls && g.data.tool_calls.measured_agents > 0 ? g.data.tool_calls.window : null, tool_calls_measured: !!(g.data.tool_calls && g.data.tool_calls.measured_agents > 0), measured: true }
        : { name: teamLabel(g.team), team: g.team, role: '', tokens: null, unread: true });
    return { allTeams: true, teams: got.length, unread: got.length - ok.length, tokens: { window: tok('window'), usual: tok('usual') }, commits, tool_calls,
        per_day: series('per_day', 'day', byDay), per_hour: series('per_hour', 'hour', byHour), agents, measured_agents: tool_calls.measured_agents, of_agents: tool_calls.of_agents };
}

/** What the all-teams total is, in one line under the page title. */
function allTeamsNote(d) {
    const parts = [`All ${d.teams} teams together.`];
    const old = (d.commits.available && d.commits.unhashed) || [];
    if (d.commits.available && d.commits.shared > 0) parts.push(`${d.commits.shared} ${d.commits.shared === 1 ? 'commit is' : 'commits are'} in more than one team's repository and counted once.`);
    else if (!old.length) parts.push('A commit two teams share is counted once.');
    if (old.length) parts.push(`${old.join(', ')} ${old.length === 1 ? 'runs an older Coral that does not list its commits, so a commit it shares' : 'run an older Coral that does not list their commits, so a commit they share'} with another team may be counted twice: Commits landed may be too high and Tokens per commit too low.`);
    if (d.unread) parts.push(`${d.unread} ${d.unread === 1 ? 'team' : 'teams'} could not be read.`);
    return parts.join(' ');
}

const SPEND_FRESH_MS = 10000; // a read of this team and range is reused for ten seconds: switching Analytics views redrew from the same numbers and asked again each time (#9250); the 15 s poll and the Refresh button read again
async function loadSpend(force = false) {
    if (!machineOnline(machineNow())) { model.error = 'This computer is offline.'; draw(); return; }
    if (!model.team && model.choices.length) return loadAll(force);
    if (!model.team) { draw(); return; }
    const key = `${model.team}|${model.sig}`;
    if (!force && model.data && model.key === key && Date.now() - model.at < SPEND_FRESH_MS) { model.loading = false; draw(); return; }
    const seq = ++model.seq, team = model.team;
    model.loading = !model.data; model.error = '';
    draw();
    try {
        const r = await boardFetch(team, `/spend?${model.range}`);
        if (seq !== model.seq) return;
        if (r.status === 404) { model.data = null; model.error = 'No spend data for this team yet.'; }
        else if (!r.ok) throw new Error(String(r.status));
        else { const data = await r.json(); if (seq !== model.seq) return; model.data = data; model.key = key; model.at = Date.now(); }
    } catch { if (seq !== model.seq) return; model.error = 'Spend could not be read.'; }
    model.loading = false;
    draw();
}

const P = await importOnce('./analytics_period.js'); // the page bar's Period (task #24395)
/** The page's period as the sections read it: Last 24 hours and Last 7 days are the route's own words, any other period its from and to; a period of one day is hourly. */
function spendRange(sig) {
    const p = P.fromSig(sig), w = P.periodWindow(p);
    return { range: P.rangeQuery((d, k) => (k === 'day' ? 'range=24h' : k === 'week' ? 'range=7d' : null), p), hourly: w.days === 1, word: w.custom ? w.label : w.days === 1 ? '24 h' : `${w.days} days`, words: w.custom ? w.label : w.days === 1 ? 'last 24 h' : `last ${w.days} days` };
}

/** Mount the two sections in `host` (tokens per commit) and `timeHost` (task time) and read them: `period` is the Analytics time range. Called on every refresh of the tab. */
export function showSpend(host, period, timeHost, force = false) {
    const sr = spendRange(period);
    const list = teams();
    const saved = isCloud() ? '' : browserLocal.get(TEAM_KEY) || '';
    const barSel = document.getElementById('cost-team'), bar = barSel?.value ? boardTeamKey(machineNow(), barSel.value) : ''; // the page bar's Team select (#21111) picks the team here when it is one of these
    const pick = !!barSel && !bar && list.length > 1; // "All teams" and several: the card asks which, with the page bar's own Team (task #24760); never a second Team select that contradicts it
    const team = pick ? '' : bar || (list.includes(model.team) ? model.team : null) || (list.includes(saved) ? saved : (list[0] || '')); // a team in the page bar is the team, even before its board is in the list (else the card showed another)
    model.choices = pick ? list : [];
    const changed = machineNow() !== model.computer || team !== model.team || period !== model.sig;
    model.team = team; model.sig = period; Object.assign(model, sr);
    if (!host.dataset.built) {
        host.dataset.built = '1';
        const head = el('div', 'spend-head');
        const label = el('label', 'spend-team'); label.append(el('span', null, 'Team '));
        const sel = el('select', 'field field-dense cost-time-select spend-team-select'); sel.setAttribute('aria-label', 'Team for tokens per commit and task time');
        sel.addEventListener('change', () => { model.team = sel.value; try { if (!isCloud()) browserLocal.set(TEAM_KEY, sel.value); } catch { /* the choice lasts until the page closes */ } model.data = null; loadSpend(); });
        label.append(sel); head.append(label);
        importOnce('./team_picker.js').then(m => m.enhanceTeamSelect(sel), () => {}); // the one team picker (task #26578)
        host.replaceChildren(head, el('div', 'spend-body'));
    }
    root = host;
    if (timeHost) { if (!timeHost.dataset.built) { timeHost.dataset.built = '1'; timeHost.replaceChildren(el('div', 'time-body')); } timeRoot = timeHost; }
    const sel = host.querySelector('.spend-team-select');
    sel.replaceChildren(...list.map(t => new Option(teamLabel(t), t)));
    sel.value = team;
    host.querySelector('.spend-head').hidden = list.length < 2 || !!barSel; // the page bar's Team is the one team filter (tasks #24410, #24760): this select is for a page without it
    model.computer = machineNow();
    if (changed) { model.seq++; model.data = null; model.loading = false; model.error = ''; }
    readBoards().then(more => { if (more && host.isConnected) showSpend(host, period, timeHost); }); // the boards' teams came in: the picker is drawn again with them
    return loadSpend(force);
}
