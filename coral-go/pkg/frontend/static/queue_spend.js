/* Spend queues in the Queues tab (tasks #24844 to #24846, spec #24830 section 4 and its Spend mock, slices 9 to 11): each budget as a meter (how much of it is used, in this period, and how much of that
 * paid calls made), the Operator's open question about a used-up budget with its answers (Needs you), then the agents whose work is held (Waiting: a budget is used up; Provider limit: not a Coral
 * budget), the rules (with each priced command), the records (with each paid call) and the definition. It never switches models (slice 12). Everything is built with the DOM and textContent: names and descriptions are written by people and agents. */
import { markHidden } from './visible_marks.js';
import { importOnce } from './import_once.js';
import { isCloud, serverFetch } from './server_base.js';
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
const scopeWord = m => (m.scope_kind === 'agent' ? 'agent' : m.scope_kind === 'team' ? 'team' : m.scope_kind === 'goal' ? `goal #${m.scope?.goal}` : 'all teams');
const tone = (share, at) => (share >= 100 ? 'full' : at > 0 && share >= at ? 'hot' : 'ok');

/** The sidebar's rows for the Spend section: each queue, how many budgets, and how many agents wait for a provider's limit. */
export function spendNavItems(list) {
    return (list || []).map(q => {
        const n = (q.budgets || q.meters || []).length, waiting = (q.held || []).filter(h => !/^slowed/.test(h.state)).length, sub = plural(n, 'budget');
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
    const used = el('span'); used.append(el('b', null, spendFigure(m.used, m.unit) + unitWord(m.unit)), ` of ${spendFigure((Number(m.amount) || 0) + (Number(m.added) || 0), m.unit, true)} · ${share}%`);
    if (m.added > 0) used.append(` · ${spendFigure(m.added, m.unit, true)} added ${m.period?.word || ''}`.trimEnd());
    if (m.paid > 0) used.append(` · ${spendFigure(m.paid, m.unit)}${unitWord(m.unit)} in paid calls`);
    const NEXT = { told: 'tell the Orchestrators', slowed: 'new tasks start on the cheaper model', waiting: 'new work waits', asked: 'you are asked' };
    let what = 'no rule: the meter only';
    if (m.stage === 'waiting' || m.stage === 'asked') what = `now: new work waits${m.stage === 'asked' ? ' · you were asked' : ''}`;
    else if (m.stage === 'slowed') what = 'now: new tasks start on the cheaper model'; // slice 12 (task #24847), the mock's words
    else if (m.stage === 'told') what = `now: the Orchestrators were told${(m.told || []).length ? ` (${(m.told || []).map(words).join(', ')})` : ''}`;
    if (m.next && !['slowed', 'waiting', 'asked'].includes(m.stage)) { // a slowed meter says only what happens now, as the mock
        const next = `${NEXT[m.next.key] || words(m.next.key)} at ${m.next.at}%${m.pending && ['slowed', 'waiting', 'asked'].includes(m.next.key) ? ', once you approve it' : ''}`;
        what = m.stage === 'told' ? `${what} · next: ${next}` : `next: ${next}`;
    }
    foot.append(used, el('span', 'queue-spend-next', what));
    box.append(head, bar, foot);
    return box;
}

const since = iso => { const t = Date.parse(iso); if (!t) return ''; const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
const clock = iso => { const t = new Date(iso); return isNaN(t) ? '' : t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }); };

// A Coral budget's states, as the mock's pills: Waiting is amber (slice 10); the cheaper model, switched or at the next task, is blue (slice 12, task #24847).
const STATE = { waiting: ['queue-spend-waiting', 'Waiting'], slowed: ['queue-spend-slowed', 'Cheaper model'], slowed_next: ['queue-spend-slowed', 'Cheaper model next'] };

/** The held agents, as the mock's table, drawn by the one table component (data_table): at 1280 its columns, folded narrow to the name and then each cell under its label, as the mock's phone cards. */
function heldTable(rows) {
    const columns = [
        { key: 'who', label: 'Who', tone: 'primary', width: 'content', cell: r => { const f = document.createDocumentFragment(); f.append(el('span', null, words(r.who))); if (r.team) f.append(el('span', 'queue-spend-team', words(r.team))); return f; } }, // the team under the name at 1280 and beside it in the phone's folded row, as the mock; the name opens nothing, so it is text, not a button
        { key: 'what', label: 'What is held', width: 'grow', cell: r => (r.reset_at ? `Waiting for its model provider's limit to reset at ${clock(r.reset_at)}` : words(r.what)) },
        { key: 'state', label: 'State', width: 'content', cell: r => STATE[r.state] ? el('span', `chip chip-tag ${STATE[r.state][0]}`, STATE[r.state][1]) : DT.tag('Provider limit') },
        { key: 'budget', label: 'Budget', width: 'content', cell: r => (STATE[r.state] ? [words(r.budget), r.word].filter(Boolean).join(' · ') : 'not a Coral budget') },
        { key: 'since', label: 'Since', width: 'content', nowrap: true, cell: r => since(r.since) },
    ];
    const box = el('div', 'queue-spend-held');
    box.append(DT.dataTable({ label: 'Held and slowed', columns, rows, rowKey: r => `${r.state}|${r.budget || ''}|${r.team || ''}|${r.who}`, keepOrder: true, fold: 'labeled', foldAt: 36, sortBar: false, bare: true, keepColumns: true, state: heldState }).el);
    return box;
}

const KIND = { claude: 'Claude', codex: 'Codex', pi: 'Pi', agy: 'Antigravity', antigravity: 'Antigravity', gemini: 'Gemini', hermes: 'Hermes', opencode: 'OpenCode' };

function rulesList(q) {
    const ul = el('ul', 'queue-spend-rules');
    for (const s of q.stages || []) {
        if (s.key === 'running') ul.append(el('li', null, 'Running: under every threshold, nothing changes.'));
        else if (s.key === 'told') ul.append(el('li', null, `At ${s.at}%: the Orchestrators of each team the budget covers are told on their board, once per budget and period.`));
        else if (s.key === 'slowed') ul.append(el('li', null, `At ${s.at}%: new tasks start on the cheaper model: ${Object.entries(s.model || {}).sort().map(([k, v]) => `${words(KIND[k] || k)} agents on ${words(v)}`).join(', ')}. A Claude agent is switched between its tasks; another kind at its next start; any other kind is not switched. It goes back at the next period.`));
        else if (s.key === 'waiting') ul.append(el('li', null, `At ${s.at}%: new work waits. An agent in the budget's scope is refused its next task (a goal's budget passes over the goal's tasks), and an Orchestrator's wake or launch of it is refused; it keeps its place.`));
        else if (s.key === 'asked') ul.append(el('li', null, `At ${s.at}%: you are asked in Needs you, once per budget and period: ${(s.offer || ['wait']).map(o => (o === 'wait' ? 'let it wait' : `add ${spendFigure(o.add, '', true)}`)).join(', or ')}.`));
    }
    for (const b of q.budgets || []) for (const x of b.match || []) ul.append(el('li', null, `A command with "${words(x.words)}" counts an estimated ${spendFigure(x.amount, 'usd')} in ${words(b.name)} before it runs${(q.stages || []).some(s => s.key === 'waiting') ? ', and is held when that budget is used up' : ''}.`));
    const how = el('li'); how.append('An agent records a paid call with ', el('code', null, `coral-board queues spend "${words(q.name)}" --amount 0.40 --unit usd --what "image API"`), '; with --wait it asks first and waits for room.');
    ul.append(how);
    if (q.pending) ul.append(el('li', null, 'This queue waits for your approval in Needs you: until then it tells, and switches, holds and asks nothing.'));
    ul.append(el('li', 'queue-spend-sub', 'A budget never stops a turn that is running, kills an agent or takes a task away. It is counted at most a minute late, so one long turn can pass it. Each budget is empty again at the start of its next period.'));
    return ul;
}

function recordsTable(recs, q) {
    const unitOf = name => (q?.budgets || []).find(b => b.name === name)?.unit || 'tokens';
    if (!recs || !recs.length) return el('p', 'queue-tab-note', 'Nothing has happened yet: a notice is recorded here when a budget passes its share, and each paid call when it is made.');
    return V.plainTable(['What', 'Budget', 'When'], recs.map(r => [recordWords(r, unitOf(r.budget)), isPaid(r) ? 'each that covers it' : words(r.budget), r.at ? new Date(r.at).toLocaleString() : '']), { wrap: [0], label: 'Records' }); // what happened first, in the widest column: a phone's table drops the last column first, and a paid call's line is the one to keep, whole: it wraps (task #24846)
}

const isPaid = r => /^paid$/.test(r.kind); // not a quoted word: the icon scan would read it as an icon's name

function recordWords(r, unit = 'tokens') {
    if (r.kind === 'told') return `Told ${words(r.board)} at ${spendFigure(r.amount, unit)}${unitWord(unit)}`;
    if (r.kind === 'held') return `${words(r.what)} (${words(r.board)}) waits${r.amount > 0 ? `: task #${Math.round(r.amount)}` : ''}`;
    if (r.kind === 'asked') return `You were asked on ${words(r.board)}`;
    if (r.kind === 'slowed') return `${words(r.agent)} (${words(r.board)}) moved to ${words(r.model)}${r.what ? ` from ${words(r.what)}` : ''}`;
    if (r.kind === 'restored') return r.what ? `${words(r.agent)} (${words(r.board)}) went back to ${words(r.what)}` : `${words(r.agent)} (${words(r.board)}) stays on ${words(r.model)} for the new period`;
    if (r.kind === 'added') return `${spendFigure(r.amount, unit, true)}${unitWord(unit)} added by ${words(r.what || 'the Operator')}`;
    if (isPaid(r)) return `Paid call${/^match$/.test(r.period) ? ' (an estimate)' : ''}: ${spendFigure(r.amount, r.unit)}${unitWord(r.unit)} for ${words(r.what)}, by ${words(r.agent || 'the Operator')}${r.board ? ` (${words(r.board)})` : ''}`;
    return words(r.kind);
}

/** The Operator's open question about a used-up budget, as the mock's Needs you bar: what waits, when it starts again, and the answers the definition offers. A click answers the same question as in Needs you. */
function askBar(q, m, answer) {
    const bar = el('section', 'queue-spend-ask'); bar.setAttribute('aria-label', `Needs you: ${words(m.name)}`);
    const held = (q.held || []).find(h => h.state === 'waiting' && h.budget === m.name && h.task_id);
    const next = held ? `Its next task, ${held.what.replace(/^Task /, '')}, is waiting. ` : 'New work in its scope waits. ';
    const again = m.per === 'week' ? 'on Monday' : m.per === 'month' ? 'on the 1st' : 'at midnight';
    const text = el('div', 'queue-spend-ask-text');
    text.append(el('b', null, `Needs you: ${words(m.name)} reached its budget ${/^today$/.test(m.period?.word || '') ? 'for today' : words(m.period?.word || '')}`), el('span', null, `${next}The budget starts again ${again}.`));
    const acts = el('div', 'queue-spend-ask-actions');
    (m.ask.buttons || []).forEach((b, i) => {
        const btn = el('button', i === 0 ? 'btn btn-primary btn-small' : 'btn btn-small', words(b.label)); btn.type = 'button';
        btn.addEventListener('click', () => answer(m.ask, b, btn));
        acts.append(btn);
    });
    bar.append(text, acts);
    return bar;
}

function definitionDoc(q) {
    const doc = { description: q.description || undefined, teams: (q.teams || []).length ? q.teams : undefined, limits: { budgets: (q.budgets || []).map(b => ({ name: b.name, scope: b.scope, per: b.per, amount: b.amount, unit: b.unit, match: (b.match || []).length ? b.match : undefined })) }, stages: q.stages, done: { reset: q.reset || 'period' } };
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
    let answerError = '';
    /** Answer the budget's question from the view: the same claim of the same button as in Needs you (only the person at this computer may), then read again. */
    async function answer(ask, b, btn) {
        btn.disabled = true; answerError = '';
        try {
            const r = await serverFetch('local', `/api/board/${encodeURIComponent(ask.board)}/asks/${encodeURIComponent(ask.message_id)}/buttons/${encodeURIComponent(b.id)}/claim`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            if (!r.ok) { let d = null; try { d = await r.json(); } catch { /* no body */ } answerError = (d && (d.message || d.error)) || 'The answer was not taken.'; }
        } catch { answerError = 'The answer was not taken.'; }
        readList(); if (oneName) await readOne(oneName); bump();
    }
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
            if (q.pending) { const p = el('p', 'queue-spend-pending', 'This queue waits for your approval in Needs you: until then it tells the Orchestrators, and holds and asks nothing.'); p.setAttribute('role', 'note'); host.append(p); }
            for (const m of q.meters || []) if (m.ask && (m.ask.buttons || []).length) host.append(askBar(q, m, answer));
            if (answerError) { const p = el('p', 'queue-tab-note', answerError); p.setAttribute('role', 'alert'); host.append(p); }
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
                else panel.append(el('p', 'queue-tab-note', (q.stages || []).some(s => s.key === 'waiting') ? 'Nothing is held or slowed.' : 'Nothing is held or slowed. This queue tells the Orchestrators; it holds no work.'));
                const nc = q.not_counted || [];
                if (nc.length) panel.append(el('p', 'queue-spend-foot', `Not counted: ${nc.map(a => words(a.who)).join(', ')} (${nc.length === 1 ? 'its agent program reports' : 'their agent programs report'} no usage to Coral).`));
            } else if (tab === 'rules') panel.append(rulesList(q));
            else if (tab === 'records') panel.append(recordsTable(q.records, q));
            else panel.append(definitionDoc(q));
            host.append(panel);
        },
    };
}
