/* The Cost page's External API calls card (task #25490, the design note of task #25454): how often agents called a service outside this computer (GitHub, a Git remote, a package registry, a website, an SSH host,
 * an MCP server), counted from the agent transcripts Coral already reads. It reads GET /api/analytics/outside-calls (service, agent, team and day counts only: never a command, an address or an argument; the
 * Operator's alone, this computer only: through Coral Hub the card is not drawn). It counts CALLS, not requests, and a build that fetches inside its own process is not seen, so the figures are a floor and the card says so.
 * Laid out as the Waste card is: the range is the page's own, the Team select narrows it. Built with the DOM and textContent: a name is written by its owner. */
import { importOnce } from './import_once.js';
import { isCloud } from './server_base.js';
import { loadStyles } from './lazy_styles.js';
import { isPhoneLayout } from './phone_layout.js';
await loadStyles('analytics_tabs.css'); // the chart's lines, dots and axis text are styled there
const { dataTable, tableState, el } = await importOnce('./data_table.js');
const { rangeFor } = await importOnce('./analytics_limit_waits.js');
const I = await importOnce('./analytics_info.js');
const V = await importOnce('./analytics_viz.js');

const count = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
const text = v => (typeof v === 'string' ? v : '');

/** The words for a service name the server sends ("github-api", "registry:npm", "host:example.com"). Unknown shapes are shown as they are, after "Other:". */
export function serviceLabel(s) {
    s = text(s);
    const i = s.indexOf(':'), kind = i < 0 ? s : s.slice(0, i), rest = i < 0 ? '' : s.slice(i + 1);
    switch (kind) {
        case 'github-api': return 'GitHub';
        case 'git-host': return 'Git remote';
        case 'websearch': return 'Web search';
        case 'registry': return `${rest} registry`;
        case 'host': return rest === 'unknown' ? 'A website (address not shown)' : rest;
        case 'web': return `Web page: ${rest}`;
        case 'ssh-host': return (rest === '?' || rest === 'unknown') ? 'SSH host' : `SSH: ${rest}`;
        case 'mcp': return `MCP: ${rest}`;
        case 'cli': return `${rest} CLI`;
        case 'net': return `Network: ${rest}`;
        case 'other': return 'Other'; // a name the server cleaned away (task #25514): not "Other: other"
        default: return s ? `Other: ${s}` : 'Other';
    }
}

/** What an answer of the read becomes for the card, or null when it is not one (an answer without its totals is a failed read, never zeros). */
export function outsideModel(data) {
    if (!data || typeof data !== 'object' || !data.totals || typeof data.totals !== 'object') return null;
    const list = (a, f) => (Array.isArray(a) ? a.filter(r => r && typeof r === 'object').map(f) : []);
    return {
        totals: { outside: count(data.totals.outside_calls), unknown: count(data.totals.unknown_calls), mayReach: count(data.totals.may_reach_out), read: count(data.totals.sessions_read), unread: count(data.totals.sessions_unread) },
        services: list(data.by_service, r => ({ service: text(r.service), calls: count(r.calls) })),
        teams: list(data.by_team, r => ({ team: text(r.team), calls: count(r.calls) })),
        agents: list(data.by_agent, r => ({ agent: text(r.agent), team: text(r.team), calls: count(r.calls), top: text(r.top_service) })),
        days: list(data.series, r => ({ day: text(r.day), calls: count(r.calls) })),
    };
}

export const OUTSIDE_PAGE = 50; // the rows a first draw, and each Show more, adds
const state = { tables: { service: tableState(), team: tableState(), agent: tableState() }, seq: 0, shown: OUTSIDE_PAGE, key: '' };

function say(host, line, role) {
    const p = el('p', 'empty-state empty-state-tight lw-say', line);
    if (role) p.setAttribute('role', role);
    host.replaceChildren(p);
}

function kpi(value, label) {
    const k = el('div', 'lw-kpi');
    k.append(el('b', '', String(value)), el('span', 'lw-note', label));
    return k;
}

const shortDay = d => (/^\d{4}-\d{2}-(\d{2})$/.test(d) ? d.slice(5) : d);

function table(label, columns, rows, rowKey, st, empty, extra) {
    return dataTable({ rowModes: 'numeric', label, columns, rows, rowKey, keepOrder: true, fold: 'labeled', foldAt: 22, sortBar: false, bare: true, keepColumns: true, scroll: true, state: st, empty: { line: empty }, ...(extra || {}) }).el;
}

/** The card for a model: the header (its info icon says what is counted), the figures, calls per day, and the tables by service, team and agent. */
export function outsideCard(m, redraw) {
    const card = el('div', 'lw-card'), head = el('div', 'an-ch');
    head.append(I.titled('h3', 'lw-sec', 'External API calls'));
    card.append(head);
    const kpis = el('div', 'lw-kpis');
    kpis.append(kpi(m.totals.outside, 'external API calls'), kpi(m.services.length, 'services'), kpi(m.agents.length, 'agents'));
    card.append(kpis);
    const body = el('div', 'lw-spread oc-body');
    if (m.days.length) {
        const phone = isPhoneLayout();
        const pts = m.days.map(d => ({ value: d.calls, label: shortDay(d.day) }));
        const chart = V.lineChart(pts, { fmt: v => String(Math.round(v)), phone, dots: true, texts: m.days.map(d => `${d.day}: ${d.calls} external API calls`), w: 440 });
        const wrap = el('div', 'oc-chart');
        wrap.setAttribute('role', 'img');
        wrap.setAttribute('aria-label', `External API calls per day: ${m.days.map(d => `${d.day} ${d.calls}`).join(', ')}`);
        wrap.append(el('h4', 'lw-sub', 'Calls per day'), chart);
        body.append(wrap);
    }
    body.append(el('h4', 'lw-sub', 'By service'), table('External API calls by service', [
        { key: 'service', label: 'Service', primary: true, cell: r => serviceLabel(r.service) },
        { key: 'calls', label: 'Calls', cell: r => String(r.calls), align: 'end' },
    ], m.services.slice(0, state.shown), r => r.service, state.tables.service, 'No agent called an outside service in this range.',
    m.services.length > state.shown ? { footer: { text: `Showing ${state.shown} of ${m.services.length} services`, more: { label: 'Show more', run: () => { state.shown += OUTSIDE_PAGE; if (redraw) redraw(); } } } } : null));
    body.append(el('h4', 'lw-sub', 'By team'), table('External API calls by team', [
        { key: 'team', label: 'Team', primary: true, cell: r => r.team || 'No team' },
        { key: 'calls', label: 'Calls', cell: r => String(r.calls), align: 'end' },
    ], m.teams.slice(0, state.shown), r => r.team, state.tables.team, 'No team called an outside service in this range.'));
    body.append(el('h4', 'lw-sub', 'By agent'), table('External API calls by agent', [
        { key: 'agent', label: 'Agent', primary: true, field: 'agent' },
        { key: 'team', label: 'Team', cell: r => r.team || 'No team' },
        { key: 'top', label: 'Most called', cell: r => (r.top ? serviceLabel(r.top) : '') },
        { key: 'calls', label: 'Calls', cell: r => String(r.calls), align: 'end' },
    ], m.agents.slice(0, state.shown), r => `${r.agent}\u0000${r.team}`, state.tables.agent, 'No agent called an outside service in this range.',
    m.agents.length > state.shown ? { footer: { text: `Showing ${state.shown} of ${m.agents.length} agents`, more: { label: 'Show more', run: () => { state.shown += OUTSIDE_PAGE; if (redraw) redraw(); } } } } : null));
    const notes = [];
    if (m.totals.mayReach) notes.push(`${m.totals.mayReach} more calls (builds and tests) may have fetched files inside their own process and are not counted.`);
    if (m.totals.unknown) notes.push(`${m.totals.unknown} commands were not recognised and are not counted.`);
    if (m.totals.unread) notes.push(`${m.totals.unread} sessions had no readable transcript.`);
    notes.push('These are calls, not requests: one command can make many requests.');
    body.append(el('p', 'empty-state empty-state-tight lw-note oc-note', notes.join(' ')));
    card.append(body);
    return card;
}

/** Reads the range's external API calls and draws the card into host. A later call supersedes an earlier one that has not answered. */
export async function showOutsideCalls(host, period, computer = 'local') {
    const section = host && host.closest('.cost-section');
    if (!host) return;
    const mine = ++state.seq;
    if (isCloud() || computer !== 'local') { if (section) section.hidden = false; say(host, 'External API calls are the record of one computer. Open Analytics on that computer to see them.', 'status'); return; } // this computer's own record: not through Coral Hub; the tab says so (task #25552)
    if (section) section.hidden = false;
    const sel = document.getElementById('cost-team');
    const team = sel ? sel.value : '';
    let data = null;
    try {
        const resp = await fetch(`/api/analytics/outside-calls?${await rangeFor(period)}${team ? `&team=${encodeURIComponent(team)}` : ''}`);
        if (mine !== state.seq) return;
        if (resp.status === 403) { say(host, 'The external API calls are for the person at this computer only.', 'status'); return; }
        data = resp.ok ? outsideModel(await resp.json().catch(() => null)) : null;
    } catch { data = null; }
    if (mine !== state.seq) return;
    if (!data) { say(host, 'The external API calls could not be read. Refresh to try again.', 'status'); return; }
    const key = `${period}|${team}`;
    if (key !== state.key) { state.key = key; state.shown = OUTSIDE_PAGE; }
    const draw = () => host.replaceChildren(outsideCard(data, draw));
    draw();
}
