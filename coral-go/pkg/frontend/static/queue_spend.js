/* Spend queues in the Queues tab (task #24844, spec #24830 section 4 and its Spend mock, slice 9): each budget as a meter (how much of it is used, in this period), then the agents whose work is held, the
 * rules, the records and the definition. This slice reads and tells the Orchestrators; it never holds, switches or asks, so the view shows no Needs you banner and no Waiting rows of its own: the only held
 * work it lists is an agent waiting for its model provider's limit, which is not a Coral budget. Everything is built with the DOM and textContent: names and descriptions are written by people and agents. */
import { markHidden } from './visible_marks.js';
import { importOnce } from './import_once.js';
import { isCloud } from './server_base.js';
import { pollEvery } from './overload.js';
const V = await importOnce('./analytics_viz.js');
const DT = await importOnce('./data_table.js');
const heldState = DT.tableState();
const { el } = V;

const words = v => markHidden(String(v ?? ''), { strict: true });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const TABS = [['held', 'Held and slowed'], ['rules', 'Rules'], ['records', 'Records'], ['definition', 'Definition']];

/** An amount as the mock writes it: 6.2M, 1.0M, 500K; an amount that is a budget's size drops a trailing .0 (8M). Dollars to the cent. */
export function spendFigure(v, unit, whole = false) {
    const n = Number(v) || 0;
    if (unit === 'usd') return `$${n.toFixed(2)}`;
    const one = (x, s) => { const t = x.toFixed(1); return (whole && t.endsWith('.0') ? t.slice(0, -2) : t) + s; };
    if (n >= 1e6) return one(n / 1e6, 'M');
    if (n >= 1e3) return whole ? one(n / 1e3, 'K') : `${Math.round(n / 1e3)}K`;
    return String(Math.round(n));
}
const unitWord = u => (u === 'usd' ? '' : ' tokens');
const scopeWord = m => (m.scope_kind === 'agent' ? 'agent' : m.scope_kind === 'team' ? 'team' : 'all teams');
const tone = (share, at) => (share >= 100 ? 'full' : at > 0 && share >= at ? 'hot' : 'ok');

/** The sidebar's rows for the Spend section: each queue, how many budgets, and how many agents wait for a provider's limit. */
export function spendNavItems(list) {
    return (list || []).map(q => {
        const n = (q.budgets || q.meters || []).length, waiting = (q.held || []).length, sub = plural(n, 'budget');
        return { key: `spend:${q.name}`, label: words(q.name), sub, icon: 'insights', ...(waiting ? { count: `${waiting} waiting`, words: `${sub}, ${waiting} waiting` } : { words: sub }) };
    });
}

/** One budget's meter: its name and scope, a bar, the amount used of the amount, and what is next (or what happened). */
function meter(m, tellAt) {
    const box = el('section', 'queue-spend-meter'); box.dataset.budget = m.name;
    const head = el('div', 'queue-spend-meter-h'); head.append(el('b', null, words(m.name)), el('span', null, [scopeWord(m), m.period?.word].filter(Boolean).join(' · ')));
    const share = Math.max(0, Number(m.share) || 0);
    const bar = el('div', 'queue-spend-bar'); bar.setAttribute('role', 'meter'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-valuenow', String(Math.min(share, 100)));
    bar.setAttribute('aria-label', `${words(m.name)}: ${share}% used`);
    const fill = el('i', `queue-spend-fill queue-spend-${tone(share, tellAt)}`); fill.style.width = `${Math.min(share, 100)}%`; bar.append(fill);
    const foot = el('div', 'queue-spend-meter-f');
    const used = el('span'); used.append(el('b', null, spendFigure(m.used, m.unit) + unitWord(m.unit)), ` of ${spendFigure(m.amount, m.unit, true)} · ${share}%`);
    let what = 'no rule: the meter only';
    if (m.stage === 'told') what = `now: the Orchestrators were told${(m.told || []).length ? ` (${(m.told || []).map(words).join(', ')})` : ''}`;
    else if (m.next) what = `next: tell the Orchestrators at ${m.next.at}%`;
    foot.append(used, el('span', 'queue-spend-next', what));
    box.append(head, bar, foot);
    return box;
}

const since = iso => { const t = Date.parse(iso); if (!t) return ''; const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
const clock = iso => { const t = new Date(iso); return isNaN(t) ? '' : t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }); };

/** The held agents, as the mock's table, drawn by the one table component (data_table): at 1280 its columns, folded narrow to the name and then each cell under its label, as the mock's phone cards. */
function heldTable(rows) {
    const columns = [
        { key: 'who', label: 'Who', tone: 'primary', width: 'content', cell: r => { const f = document.createDocumentFragment(); f.append(el('span', null, words(r.who))); if (r.team) f.append(el('span', 'queue-spend-team', words(r.team))); return f; } }, // the team under the name at 1280 and beside it in the phone's folded row, as the mock; the name opens nothing, so it is text, not a button
        { key: 'what', label: 'What is held', width: 'grow', cell: r => (r.reset_at ? `Waiting for its model provider's limit to reset at ${clock(r.reset_at)}` : words(r.what)) },
        { key: 'state', label: 'State', width: 'content', cell: () => DT.tag('Provider limit') },
        { key: 'budget', label: 'Budget', width: 'content', cell: () => 'not a Coral budget' },
        { key: 'since', label: 'Since', width: 'content', nowrap: true, cell: r => since(r.since) },
    ];
    const box = el('div', 'queue-spend-held');
    box.append(DT.dataTable({ label: 'Held and slowed', columns, rows, rowKey: r => `${r.team || ''}|${r.who}`, keepOrder: true, fold: 'labeled', foldAt: 36, sortBar: false, bare: true, keepColumns: true, state: heldState }).el);
    return box;
}

function rulesList(q) {
    const ul = el('ul', 'queue-spend-rules');
    for (const s of q.stages || []) {
        if (s.key === 'running') ul.append(el('li', null, 'Running: under every threshold, nothing changes.'));
        else if (s.key === 'told') ul.append(el('li', null, `At ${s.at}%: the Orchestrators of each team the budget covers are told on their board, once per budget and period.`));
    }
    ul.append(el('li', 'queue-spend-sub', 'A budget never stops a turn that is running, kills an agent or takes a task away. It is counted at most a minute late, so one long turn can pass it. Each budget is empty again at the start of its next period.'));
    return ul;
}

function recordsTable(recs) {
    if (!recs || !recs.length) return el('p', 'queue-tab-note', 'Nothing has happened yet: a notice is recorded here when a budget passes its share.');
    return V.plainTable(['When', 'Budget', 'What'], recs.map(r => [r.at ? new Date(r.at).toLocaleString() : '', words(r.budget), r.kind === 'told' ? `Told ${words(r.board)} at ${spendFigure(r.amount, 'tokens')}` : words(r.kind)]), { label: 'Records' });
}

function definitionDoc(q) {
    const doc = { description: q.description || undefined, teams: (q.teams || []).length ? q.teams : undefined, limits: { budgets: (q.budgets || []).map(b => ({ name: b.name, scope: b.scope, per: b.per, amount: b.amount, unit: b.unit })) }, stages: q.stages, done: { reset: q.reset || 'period' } };
    const pre = el('pre', 'queue-spend-def', words(JSON.stringify(doc, null, 2)));
    const how = el('p', 'queue-tab-note'); how.append('Change it with PUT /api/spend-queues/', el('code', null, words(q.name)), ' and this document; coral-board queues show prints where each budget stands.');
    const box = el('div'); box.append(pre, how); return box;
}

/** The view: reads the list for the sidebar and one queue for its page, again every 30 s while it is shown. */
export function createSpendView() {
    let list = null, one = null, oneName = '', error = '', tab = 'held', version = 0, changed = () => {}, timer = 0, isShown = () => false;
    const bump = () => { version++; changed(); };
    async function readList() {
        if (isCloud()) { if (list === null) { list = []; bump(); } return; }
        try {
            const r = await fetch('/api/spend-queues', { cache: 'no-store' });
            const next = r.ok ? ((await r.json()).queues || []) : [];
            if (JSON.stringify(next) !== JSON.stringify(list)) { list = next; bump(); }
        } catch { if (list === null) { list = []; bump(); } }
    }
    async function readOne(name) {
        if (!name || isCloud()) return;
        try {
            const r = await fetch(`/api/spend-queues/${encodeURIComponent(name)}`, { cache: 'no-store' });
            if (!r.ok) { error = r.status === 404 ? `There is no spend queue named ${name}.` : 'The budgets could not be read.'; one = null; bump(); return; }
            const next = await r.json();
            if (name === oneName && (JSON.stringify(next) !== JSON.stringify(one) || error)) { one = next; error = ''; bump(); }
        } catch { error = 'The budgets could not be read.'; bump(); }
    }
    function tick() { if (!isShown()) return; readList(); if (oneName) readOne(oneName); } // pollEvery skips a hidden tab and waits out an overloaded server
    return {
        start(onChange, shown) { changed = onChange; isShown = shown; readList(); if (!timer) timer = pollEvery(tick, 30000); },
        /** Leaving Queues stops the 30 s reads; coming back reads at once and starts them again. */
        pause() { clearInterval(timer); timer = 0; },
        resume() { readList(); if (!timer) timer = pollEvery(tick, 30000); },
        show(name) { if (name !== oneName) { oneName = name; one = null; error = ''; tab = 'held'; } readOne(name); },
        list: () => list,
        version: () => version,
        first: () => (list && list[0] ? list[0].name : ''),
        draw(host, name) {
            const q = one && one.name === name ? one : (list || []).find(x => x.name === name);
            host.append(el('h2', 'queue-tab-title', words(name || 'Spend')), el('p', 'queue-tab-desc', `Spend · ${words(q?.description || 'Budgets of model tokens per day, week or month, and what happens as they fill.')}`));
            if (error) { const p = el('p', 'queue-tab-note', error); p.setAttribute('role', 'status'); host.append(p); return; }
            if (!q) { const p = el('p', 'queue-tab-note', isCloud() ? 'Open Queues on the computer whose agents spend the tokens.' : 'Reading the budgets…'); p.setAttribute('role', 'status'); host.append(p); return; }
            const tellAt = (q.stages || []).find(s => s.key === 'told')?.at || 0;
            const meters = el('div', 'queue-spend-meters'); for (const m of q.meters || []) meters.append(meter(m, tellAt)); host.append(meters);
            const strip = el('div', 'tabs queue-res-tabs queue-spend-tabs'); strip.setAttribute('role', 'tablist'); strip.setAttribute('aria-label', `${words(name)}: views`);
            const pick = key => { if (key === tab) return; tab = key; bump(); queueMicrotask(() => document.getElementById(`queue-spend-tab-${key}`)?.focus({ preventScroll: true })); };
            for (const [key, label] of TABS) {
                const b = el('button', 'tab queue-res-tab', label); b.type = 'button'; b.id = `queue-spend-tab-${key}`; b.dataset.tab = key;
                b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(tab === key)); b.setAttribute('aria-controls', 'queue-spend-panel'); b.tabIndex = tab === key ? 0 : -1;
                if (tab === key) b.classList.add('active');
                b.addEventListener('click', () => pick(key));
                b.addEventListener('keydown', e => { if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return; e.preventDefault(); const i = TABS.findIndex(t => t[0] === key), n = TABS.length; pick(TABS[e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n][0]); });
                strip.append(b);
            }
            host.append(strip);
            const panel = el('div', 'queue-spend-panel'); panel.id = 'queue-spend-panel'; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', `queue-spend-tab-${tab}`);
            if (tab === 'held') {
                const held = q.held || [];
                if (held.length) panel.append(heldTable(held));
                else panel.append(el('p', 'queue-tab-note', 'Nothing is held or slowed. In this Coral a budget tells the Orchestrators; it does not hold work yet.'));
                const nc = q.not_counted || [];
                if (nc.length) panel.append(el('p', 'queue-spend-foot', `Not counted: ${nc.map(a => words(a.who)).join(', ')} (${nc.length === 1 ? 'its agent program reports' : 'their agent programs report'} no usage to Coral).`));
            } else if (tab === 'rules') panel.append(rulesList(q));
            else if (tab === 'records') panel.append(recordsTable(q.records));
            else panel.append(definitionDoc(q));
            host.append(panel);
        },
    };
}
