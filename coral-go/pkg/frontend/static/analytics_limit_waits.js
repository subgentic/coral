/* The Cost page's Limit waits card (#21020, feature bets stage 1; the approved mock #21017): how often an agent was stopped by its vendor's usage limit and how it went on, per agent and day. It reads
 * GET /api/analytics/limit-waits (names and counts only, the Operator's alone, this computer only: through Coral Hub the card is not drawn). The range is the page's own; the Team select in the page bar
 * (beside the range, as in the mock) filters this card. A wait counts on the day it began, and so does how it ended; "early" is a resume before the reset time the vendor gave, whoever made it.
 * Everything is built with the DOM and textContent: an agent's name is written by its owner. */
import { importOnce } from './import_once.js';
import { isCloud } from './server_base.js';
const { dataTable, tableState, el } = await importOnce('./data_table.js');
const I = await importOnce('./analytics_info.js'); // the card's info icon (task #24410)


const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The range of the page's select as days: the card counts whole days, so an hour or a day is today. */
export const daysFor = period => ({ hour: 1, day: 1, week: 7, fortnight: 14, month: 30, quarter: 90 })[period] || 7;
/** A read's range for a period's name: days=N for a preset, from and to for a Custom range (task #24395). */
export const rangeFor = async period => { if (!String(period).startsWith('custom')) return `days=${daysFor(period)}`; const P = await importOnce('./analytics_period.js'); return P.rangeQuery(null, P.fromSig(period)); };

/** "2026-11-23" as "Mon 23 Nov" (the day itself, with no time zone in it). */
export function dayWords(day) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
    if (!m) return String(day || '');
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return `${WEEKDAYS[d.getUTCDay()]} ${+m[3]} ${MONTHS[+m[2] - 1]}`;
}

const count = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

/** What an answer of the read becomes for the card, or null when it is not one (an answer without its totals is a failed read, never zeros). */
export function limitWaitsModel(data) {
    if (!data || typeof data !== 'object' || !data.totals || typeof data.totals !== 'object' || !Array.isArray(data.rows)) return null;
    const rows = data.rows.filter(r => r && typeof r.agent === 'string').map(r => ({ agent: r.agent, day: String(r.day || ''), waits: count(r.waits), atReset: count(r.at_reset), early: count(r.early) }));
    return {
        tracking: data.tracking !== false,
        totals: { waits: count(data.totals.waits), atReset: count(data.totals.at_reset), early: count(data.totals.early) },
        rows, waiting: count(data.waiting),
        teams: Array.isArray(data.teams) ? data.teams.filter(t => typeof t === 'string' && t) : [],
    };
}

const state = { table: tableState(), seq: 0 };

function say(host, text, role) {
    const p = el('p', 'empty-state empty-state-tight lw-say', text);
    if (role) p.setAttribute('role', role);
    host.replaceChildren(p);
}

function kpi(value, label) {
    const k = el('div', 'lw-kpi');
    k.append(el('b', '', String(value)), el('span', 'lw-note', label));
    return k;
}

/** The card for a model: the header (its info icon says what a limit wait and "early" are), the three counts and the per-agent-and-day table. */
export function limitWaitsCard(m) {
    const card = el('div', 'lw-card'), head = el('div', 'an-ch');
    head.append(I.titled('h3', 'lw-sec', 'Limit waits')); // what a wait and "Early" mean are behind the title's info icon (task #24410)
    card.append(head);
    const kpis = el('div', 'lw-kpis');
    kpis.append(kpi(m.totals.waits, 'limit waits'), kpi(m.totals.atReset, 'resumed at reset'), kpi(m.totals.early, 'resumed early'));
    card.append(kpis);
    const cols = [
        { key: 'agent', label: 'Agent', primary: true, field: 'agent', sort: true },
        { key: 'day', label: 'Day', cell: r => dayWords(r.day), sortValue: r => r.day, sort: 'date', firstDir: 'desc' },
        { key: 'waits', label: 'Waits', field: 'waits', align: 'end', sort: 'number' },
        { key: 'atReset', label: 'At reset', field: 'atReset', align: 'end', sort: 'number' },
        { key: 'early', label: 'Early', field: 'early', align: 'end', sort: 'number' },
    ];
    const table = dataTable({ rowModes: 'numeric',
        label: 'Limit waits per agent and day', columns: cols, rows: m.rows, rowKey: r => `${r.agent}|${r.day}`, keepOrder: true, fold: 'labeled', foldAt: 22, sortBar: false, bare: true, keepColumns: true, scroll: true, state: state.table, // a half card at 1280 keeps its columns (task #24410)
        empty: { line: m.tracking ? 'No agent was stopped by a limit in this range.' : 'Limit waits are not being counted on this computer.' },
    });
    card.append(table.el);
    return card;
}

const teamSelect = () => document.getElementById('cost-team');

/** Adds teams to the Team select (never removes one: the choice stays while it is any team's; the cost page adds the teams that have spend, this card those that had waits). */
export function addTeams(teams) {
    const sel = teamSelect();
    if (!sel) return;
    const have = new Set([...sel.options].map(o => o.value));
    const keep = sel.value;
    for (const t of (teams || []).filter(x => typeof x === 'string' && x && !have.has(x))) sel.append(Object.assign(document.createElement('option'), { value: t, textContent: t }));
    if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
}

/** Reads the range's waits and draws the card into host. A later call supersedes an earlier one that has not answered. */
export async function showLimitWaits(host, period, computer = 'local') {
    const section = host && host.closest('.cost-section');
    if (!host) return;
    const mine = ++state.seq;
    if (isCloud() || computer !== 'local') { if (section) section.hidden = true; return; } // this computer's own record: not through Coral Hub
    if (section) section.hidden = false;
    const sel = teamSelect(); // the page re-reads everything when it changes (cost_dashboard.js), this card with it
    const team = sel ? sel.value : '';
    let data = null;
    try {
        const resp = await fetch(`/api/analytics/limit-waits?${await rangeFor(period)}${team ? `&team=${encodeURIComponent(team)}` : ''}`);
        if (mine !== state.seq) return;
        if (resp.status === 403) { say(host, 'The limit waits are for the person at this computer only.', 'status'); return; }
        data = resp.ok ? limitWaitsModel(await resp.json().catch(() => null)) : null;
    } catch { data = null; }
    if (mine !== state.seq) return;
    if (!data) { say(host, 'The limit waits could not be read. Refresh to try again.', 'status'); return; }
    addTeams(data.teams);
    host.replaceChildren(limitWaitsCard(data));
}
