/* The Cost page's Waste card (#21127, feature bets stage 2, task 9; the approved mock #21055): per agent, how much of the input was the earlier conversation read again, how often the prompt cache
 * expired while the agent sat idle, and how often the conversation was compacted while idle. It reads GET /api/analytics/waste (names and counts only, the Operator's alone, this computer only: through
 * Coral Hub the card is not drawn). The range is the page's own; the Team select in the page bar narrows it. A figure the agent's vendor does not report is "Not reported", never a zero.
 * Everything is built with the DOM and textContent: an agent's name is written by its owner. */
import { importOnce } from './import_once.js';
import { isCloud } from './server_base.js';
const { dataTable, tableState, el } = await importOnce('./data_table.js');
const { rangeFor } = await importOnce('./analytics_limit_waits.js');
const I = await importOnce('./analytics_info.js'); // the card's info icon (task #24410)

export const NOT_REPORTED = 'Not reported';

const count = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const share = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(1, v) : 0);

/** "71%" for a share of 0..1. */
export const percent = v => `${Math.round(share(v) * 100)}%`;

/** What an answer of the read becomes for the card, or null when it is not one (an answer without its totals is a failed read, never zeros). */
export function wasteModel(data) {
    if (!data || typeof data !== 'object' || !data.totals || typeof data.totals !== 'object' || !Array.isArray(data.rows)) return null;
    const rows = data.rows.filter(r => r && typeof r.agent === 'string').map(r => ({ agent: r.agent, reread: share(r.reread_share), expiries: count(r.cache_expiries), compactions: count(r.idle_compactions) }));
    return { totals: { reread: share(data.totals.reread_share), expiries: count(data.totals.cache_expiries), compactions: count(data.totals.idle_compactions) }, rows };
}

export const WASTE_PAGE = 50; // the agents a first draw, and each Show more, adds (300 rows were 11,037 px, #24406)
const state = { table: tableState(), seq: 0, shown: WASTE_PAGE, key: '' };
const num = v => (v === null ? NOT_REPORTED : String(v));

function say(host, text, role) {
    const p = el('p', 'empty-state empty-state-tight lw-say', text);
    if (role) p.setAttribute('role', role);
    host.replaceChildren(p);
}

function kpi(value, label) {
    const k = el('div', 'lw-kpi');
    k.append(el('b', '', value), el('span', 'lw-note', label));
    return k;
}

/** The card for a model: the header (its info icon says what each figure means), the three figures and the per-agent table. */
export function wasteCard(m, redraw) {
    const card = el('div', 'lw-card'), head = el('div', 'an-ch');
    head.append(I.titled('h3', 'lw-sec', 'Waste')); // what waste is and what each figure means are behind the title's info icon (task #24410)
    card.append(head);
    const kpis = el('div', 'lw-kpis');
    kpis.append(kpi(percent(m.totals.reread), 're-read'), kpi(num(m.totals.expiries), 'cache expiries'), kpi(num(m.totals.compactions), 'idle compactions'));
    card.append(kpis);
    const cols = [
        { key: 'agent', label: 'Agent', primary: true, field: 'agent' },
        { key: 'reread', label: 'Re-read', cell: r => percent(r.reread), align: 'end' },
        { key: 'expiries', label: 'Cache expiries', cell: r => num(r.expiries), align: 'end' },
        { key: 'compactions', label: 'Idle compactions', cell: r => num(r.compactions), align: 'end' },
    ];
    const table = dataTable({ rowModes: 'numeric',
        label: 'Waste per agent', columns: cols, rows: m.rows.slice(0, state.shown), rowKey: r => r.agent, keepOrder: true, fold: 'labeled', foldAt: 22, sortBar: false, bare: true, keepColumns: true, scroll: true, state: state.table, // foldAt 22: a half card at 1280 keeps its columns (task #24410)
        empty: { line: 'No agent used input in this range.' },
        footer: m.rows.length > state.shown ? { text: `Showing ${state.shown} of ${m.rows.length} agents`, more: { label: 'Show more', run: () => { state.shown += WASTE_PAGE; if (redraw) redraw(); } } } : undefined,
    });
    const spread = el('div', 'lw-spread'); // on a phone each line's value sits at the right edge (cost_dashboard.css)
    spread.append(table.el);
    card.append(spread);
    return card;
}

/** Reads the range's waste and draws the card into host. A later call supersedes an earlier one that has not answered. */
export async function showWaste(host, period, computer = 'local') {
    const section = host && host.closest('.cost-section');
    if (!host) return;
    const mine = ++state.seq;
    if (isCloud() || computer !== 'local') { if (section) section.hidden = true; return; } // this computer's own record: not through Coral Hub
    if (section) section.hidden = false;
    const sel = document.getElementById('cost-team');
    const team = sel ? sel.value : '';
    let data = null;
    try {
        const resp = await fetch(`/api/analytics/waste?${await rangeFor(period)}${team ? `&team=${encodeURIComponent(team)}` : ''}`);
        if (mine !== state.seq) return;
        if (resp.status === 403) { say(host, 'The waste figures are for the person at this computer only.', 'status'); return; }
        data = resp.ok ? wasteModel(await resp.json().catch(() => null)) : null;
    } catch { data = null; }
    if (mine !== state.seq) return;
    if (!data) { say(host, 'The waste figures could not be read. Refresh to try again.', 'status'); return; }
    const key = `${period}|${team}`; // the 15 s refresh keeps the agents Show more added; a new range or team starts at the first page
    if (key !== state.key) { state.key = key; state.shown = WASTE_PAGE; }
    const draw = () => host.replaceChildren(wasteCard(data, draw));
    draw();
}
