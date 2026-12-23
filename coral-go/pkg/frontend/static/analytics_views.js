/* The Analytics tab's list of views (#7473, UI/UX's part-2 audit): the sidebar lists the views (Overview, one per table, the two per-team ones) and the page shows the one chosen, so the
 * page is one view at a time under a 20/700 title: its name, the time range and the live mark under it. Every section of the page carries data-cview, and the page's data-view
 * says which one is on screen (cost_dashboard.css shows only that one). The time range is a select in the page's header beside Refresh (#7666). On a phone the list is the page and a view is the screen after it. */
import { escapeHtml, escapeAttr } from './utils.js';
import { isPhoneLayout } from './phone_layout.js';
import { setText } from './dom_write.js';
import { state } from './state.js';
import { note } from './nav.js';
import { importOnce } from './import_once.js';

// One sidebar entry per metric (the Operator's design, #9236): Overview, Tokens per commit, Task time, Tool and API calls. The groupings (provider, model, thinking level, team, agent, branch, task) are a
// Group by selector inside Overview, not entries of their own: each is still a page of its own under /analytics/<key> (a link keeps working), drawn as Overview with that grouping chosen.
export const VIEWS = [
    { key: 'overview', label: 'Overview', icon: 'insights', section: 'Spend', question: 'What am I spending?' }, // each page is subtitled by the question it answers (#10482)
    { key: 'usage', label: 'Usage', icon: 'timeline', section: 'Spend', question: 'Where does the usage go, day by day?' }, // the three below Overview (#11222): Overview stays the landing page
    { key: 'subscriptions', label: 'Subscriptions', icon: 'badge', section: 'Spend', question: 'How much of each plan is left?' }, // task #28736: the plan limits of the subscription providers, on their own tab (not a card in the Inbox or above Usage)
    { key: 'operator', label: 'Operator interaction', icon: 'person', section: 'Team', question: 'How often does the Operator have to step in?' },
    { key: 'inbox-' + 'chat', label: 'Inbox vs chat', icon: 'swap_vert', section: 'Team', question: 'Am I switching to the Inbox?' }, // #12158: the share of what the Operator does in the Inbox, and whether it is rising
    { key: 'resource-queue', label: 'Resource queue', icon: 'queue', section: 'Team', question: 'Is the queue helping us coordinate?' }, // #13671: how much the resource queue is used and whether heavy runs stopped overlapping
    { key: 'comm', label: 'Team communication', icon: 'forum', section: 'Team', question: 'Who talks to whom, and how much?' },
    { key: 'per-commit', label: 'Tokens per commit', icon: 'commit', section: 'Work', question: 'What did each commit cost?' },
    { key: 'task-time', label: 'Task time', icon: 'hourglass_top', section: 'Work', question: 'How long do tasks take?' },
    { key: 'tasks', label: 'Tasks', icon: 'task_alt', section: 'Work', question: 'How many tasks is each agent completing?' }, // #17206: tasks completed, by agent, team, agent type or model
    { key: 'outside-calls', label: 'External API calls', icon: 'public', section: 'Work', question: 'Which services outside this computer do agents call?' }, // task #25552: the card of task #25490, on its own tab and nowhere else
    { key: 'calls', label: 'Tool and API calls', icon: 'api', question: 'Which calls does the work make?', advanced: true }, // Coral's own routes and tools, not what a person asks of spend: under Advanced (#10521)
    { key: 'provider', label: 'By provider', under: 'overview', hidden: true },
    { key: 'model', label: 'By model', under: 'overview', hidden: true },
    { key: 'thinking', label: 'By thinking level', under: 'overview', hidden: true },
    { key: 'team', label: 'By team', under: 'overview', hidden: true },
    { key: 'agent', label: 'By agent', under: 'overview', hidden: true },
    { key: 'branch', label: 'By branch', under: 'overview', hidden: true },
    { key: 'task', label: 'By task', under: 'overview', hidden: true },
    { key: 'goal', label: 'By goal', under: 'overview', hidden: true },
    { key: 'agent-detail', label: 'Agent', under: 'overview', hidden: true }, // one agent over the range: opened from the Agent grouping's Details, not listed (analytics_agent.js, #7930)
];
export const GROUPS = [['all', 'All'], ['provider', 'Provider'], ['model', 'Model'], ['thinking', 'Thinking level'], ['team', 'Team'], ['agent', 'Agent'], ['branch', 'Branch'], ['task', 'Task'], ['goal', 'Goal']];

// Coral Hub's page shows every view (coral-hub #261001): the reads of Tasks, Tokens per commit, Task time, Inbox vs chat, the resource queue and Team communication are the computer owner's through the Hub (pkg/tunnel).
let current = 'overview';
let query = '';
let advancedOpen = false; // the Advanced entry of the list is open: the views that are not a person's first questions

const page = () => document.getElementById('cost-dashboard-view');

function shown() {
    const q = query.trim().toLowerCase();
    const listed = VIEWS.filter(v => !v.hidden && (q || !v.advanced || advancedOpen || current === v.key)); // a search finds an advanced view too; the open one stays listed
    return q ? listed.filter(v => v.label.toLowerCase().includes(q)) : listed;
}

/** The Advanced entry of the list opens and closes the views under it. */
export function toggleAdvanced() { advancedOpen = !advancedOpen; drawViews(); }

/** The sidebar's list: one button per view, the open one marked. */
function drawViews() {
    const list = document.getElementById('cost-nav-list');
    if (!list) return;
    const held = list.contains(document.activeElement) ? document.activeElement.dataset.view : null; // the list is drawn again: the keyboard stays on its row
    const rows = shown(), on = (VIEWS.find(v => v.key === current) || {}).under || current; // a grouping and an agent's page are under Overview
    const row = v => `<li class="session-list-item list-row${escapeAttr(v.key === on ? ' active list-row-current' : '')}"><button type="button" class="row-btn"${v.key === on ? ' aria-current="true"' : ''}${v.icon ? ` data-icon="${escapeAttr(v.icon)}"` : ''} data-on-click="analytics-view" data-view="${escapeAttr(v.key)}">${escapeHtml(v.label)}</button></li>`;
    const open = advancedOpen || query.trim() || current === 'calls';
    const toggle = query.trim() || !VIEWS.some(v => v.advanced) ? '' : `<li class="session-list-item list-row"><button type="button" class="row-btn" data-view="advanced-toggle" data-icon="tune" aria-expanded="${escapeAttr(open ? 'true' : 'false')}" data-on-click="analytics-advanced">Advanced</button></li>`;
    list.innerHTML = rows.length ? rows.filter(v => !v.advanced).map((v, i, all) => (!query.trim() && v.section && v.section !== all[i - 1]?.section ? `<li class="session-list-heading"><h2 class="group-head view-list-title">${escapeHtml(v.section)}</h2></li>` : '') + row(v)).join('') + toggle + rows.filter(v => v.advanced).map(row).join('') : '<li class="empty-state empty-state-tight">No view matches the search.</li>';
    if (held) list.querySelector(`.row-btn[data-view="${CSS.escape(held)}"]`)?.focus({ preventScroll: true });
    importOnce('./sidebar_folder_rail.js').then(m => m.drawFolderRail('tokens', 'Analytics', rows.map(v => ({ key: v.key, label: v.label, icon: v.icon })), on, key => selectView(key, { focus: true }))).catch(() => {}); // the collapsed rail's icons (#15820)
}

export function filterViews(text) { query = String(text || ''); drawViews(); }

/** The Group by selector of Overview (the same switch as the two metric pages, analytics_efficiency.js): All is Overview's own page, each other choice is that grouping's page. One row of buttons, one select on a phone. */
function drawGroupBar(key) {
    const el = page(); if (!el) return;
    let bar = document.getElementById('cost-group-bar');
    const on = key === 'overview' ? 'all' : GROUPS.some(g => g[0] === key) ? key : null; // Overview and its groupings show the bar; calls, the metrics and one agent's page do not
    if (!on) { if (bar) bar.hidden = true; syncGroupChip(null); return; }
    if (!bar) {
        bar = document.createElement('div'); bar.id = 'cost-group-bar'; bar.className = 'eff-switch';
        const label = document.createElement('div'); label.className = 'eff-switch-label'; label.textContent = 'Group by';
        const seg = document.createElement('div'); seg.className = 'eff-seg btn-seg'; seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Group by');
        const pick = document.createElement('select'); pick.className = 'field field-dense cost-time-select eff-pick'; pick.setAttribute('aria-label', 'Group by');
        for (const [value, text] of GROUPS) {
            const b = document.createElement('button'); b.type = 'button'; b.className = 'btn eff-seg-btn'; b.textContent = text; b.dataset.group = value;
            b.addEventListener('click', () => selectView(value === 'all' ? 'overview' : value, { focus: true }));
            seg.append(b); pick.append(new Option(text, value));
        }
        pick.addEventListener('change', () => selectView(pick.value === 'all' ? 'overview' : pick.value, { focus: true }));
        bar.append(label, seg, pick);
        (el.querySelector('[data-cview]') || el.firstChild)?.before(bar);
    }
    bar.hidden = false;
    syncGroupChip(on);
    for (const b of bar.querySelectorAll('.eff-seg-btn')) b.setAttribute('aria-pressed', String(b.dataset.group === on));
    const pick = bar.querySelector('.eff-pick'); if (pick) pick.value = on;
}

/** A phone's Group chip (task #26251): the Group by row as one select in the page bar's strip, "Group: All"; the wide screen keeps the row (the select is not drawn there). */
function syncGroupChip(on) {
    const pick = document.getElementById('cost-group-pick'); if (!pick) return;
    if (!pick.options.length) {
        for (const [value, text] of GROUPS) pick.append(new Option(`Group: ${text}`, value));
        pick.addEventListener('change', () => selectView(pick.value === 'all' ? 'overview' : pick.value, { focus: true }));
    }
    pick.hidden = !on;
    if (on) pick.value = on;
}

/** A phone's Period chip says the range short ("Last 24h"); a wider screen keeps the words ("Last 24 hours"). The option's label is what the select draws. */
const SHORT_PERIOD = { day: 'Last 24h', week: 'Last 7d', fortnight: 'Last 14d', month: 'Last 30d', quarter: 'Last 90d', custom: 'Custom' };
let phoneQuery = null;
function syncPeriodChip() {
    const sel = document.getElementById('cost-time-range'); if (!sel) return;
    if (!phoneQuery && window.matchMedia) { phoneQuery = window.matchMedia('(max-width: 600px)'); phoneQuery.addEventListener?.('change', syncPeriodChip); }
    const phone = !!phoneQuery?.matches;
    for (const o of sel.options) { if (phone && SHORT_PERIOD[o.value]) o.label = SHORT_PERIOD[o.value]; else o.removeAttribute('label'); }
}

/** The time range as the page says it under the title ("Last 24 hours"), from the header's select. */
export function syncRangeLine() {
    syncPeriodChip();
    const sel = document.getElementById('cost-time-range');
    const opt = sel && sel.options[sel.selectedIndex];
    const line = document.getElementById('cost-range-line'); if (line) line.toggleAttribute('data-custom', !!sel && sel.value === 'custom'); // a preset is said by the Period itself (task #24410)
    if (opt) setText(document.getElementById('cost-range-text'), sel.value === 'custom' && sel.dataset.words ? sel.dataset.words : opt.textContent); // a Custom range in words, "Nov 3 to Dec 4" (task #24395)
}

/** Shows a view: the page's data-view, its title and the list's marks; on a phone it is the screen after the list. */
export function selectView(key, { focus = false, fromHistory = false } = {}) {
    const v = VIEWS.find(x => x.key === key) || VIEWS[0];
    current = v.key;
    state.analyticsView = v.key;
    if (!fromHistory) note({ view: 'analytics', sub: v.key }); // the page is in the address (#8606): a click and Back stay in step
    const el = page();
    if (el) {
        el.dataset.view = v.key;
        if (isPhoneLayout()) el.setAttribute('data-phone-item', ''); else el.removeAttribute('data-phone-item');
    }
    for (const sec of document.querySelectorAll('#cost-dashboard-view [data-cview]')) sec.hidden = sec.dataset.cview !== v.key || sec.dataset.empty === '1'; // a section with nothing to say (data-empty, the "Nothing counted" note) is not drawn as an empty box when its view opens (#10979)
    setText(document.getElementById('cost-view-title'), v.under && v.key !== 'agent-detail' ? 'Overview' : v.label); // a grouping is Overview with a grouping chosen
    const asked = document.getElementById('cost-view-question'), qv = v.under && v.key !== 'agent-detail' ? VIEWS.find(x => x.key === v.under) : v; // a grouping keeps Overview's question; one agent's page names its own
    if (asked) { setText(asked, v.key === 'agent-detail' ? '' : (qv.question || '')); asked.hidden = !asked.textContent; }
    syncRangeLine();
    const titleWord = document.getElementById('cost-view-title')?.textContent || '';
    importOnce('./analytics_info.js').then(I => { const slot = document.getElementById('cost-view-info'); if (slot && current === v.key) slot.replaceChildren(...(I.INFO[titleWord] ? [I.infoButton(titleWord)] : [])); }).catch(() => {}); // the title's info icon (task #24410): what the page counts
    drawViews();
    drawGroupBar(v.key);
    document.dispatchEvent(new CustomEvent('cost-view-change', { detail: v.key })); // a view with a chart over time reads it (cost_dashboard.js)
    const status = document.getElementById('cost-status');
    if (status && focus) setText(status, `Showing ${v.label}`);
    if (focus && isPhoneLayout()) document.getElementById('cost-view-title')?.focus({ preventScroll: true });
}

/** On a phone: back from a view to the list. */
export function phoneBack() {
    page()?.removeAttribute('data-phone-item');
    note({ view: 'analytics' }); // the list
    drawViews();
    (document.querySelector('#cost-nav-list .row-btn[aria-current="true"]') || document.querySelector('#cost-nav-list .row-btn'))?.focus({ preventScroll: true }); // the view just left, else the first
}

/** The tab was opened: the list is drawn, the view that was open stays (a phone opens on it too, Overview the first time). */
export function showViews() {
    const el = page();
    const ask = state.analyticsAsk; // a route asked for a page (/analytics/<page>): read once
    state.analyticsAsk = null;
    if (el && isPhoneLayout()) el.removeAttribute('data-phone-item');
    selectView(ask ? ask.view : current, { fromHistory: true });
} // a phone opens on the page (Overview, or the one a link names), not the bare list of pages: the way back (phoneBack) shows the list (#10064)

/** An Analytics table on a phone is one line a row (#8982): its name column (the primary one, else the first) and the figure the table is read for (`keep`: column keys) stay, a row's own link stays (a column
 *  `details`), the others drop as the table narrows, the later columns first (the shared one-line table's dropAt, #8931). Returns the table's config to spread: { columns } as it was on a wider screen, or with
 *  oneLine and the columns' widths and dropAt on a phone. */
const DROP_AT = [28, 36, 52]; // the one-line table's thresholds in rem (data_table.css): the 52 goes first as the table narrows, the 28 last
export function phoneOneLine(columns, keep, lead) { // lead: the key of the column the table is about, when it is not the primary one or the first (By model's is Model, a filter column Provider comes before it)
    if (!isPhoneLayout()) return { columns };
    const first = lead || (columns.find(c => c.primary) || columns[0]).key, kept = new Set([first, 'details', ...keep]);
    let later = 0;
    return { oneLine: true, columns: columns.map(c => (kept.has(c.key)
        ? { ...c, width: c.key === first ? 'grow' : c.key === 'details' ? '4.5rem' : '6rem' }
        : { ...c, width: '6rem', dropAt: DROP_AT[Math.min(later++, 2)] })) };
}
