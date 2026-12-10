import { responseUpdateError } from './server_base.js';

import { openTask } from './task_navigation.js';
/* Token Usage Dashboard — token usage and cost UI */

import { showView, escapeHtml, escapeAttr } from './utils.js';
import { state } from './state.js';
import { nameSpan } from './agent_live.js';
import { emptyState } from './dom_write.js';
import { isPaused } from './overload.js';
import { keyLabel, noteBoardLabels, isCloud } from './server_base.js';
import { compactFigure, compactDuration, formatCost, noDataWords, costDigits } from './format.js';
import { importOnce } from './import_once.js';
import { isPhoneLayout } from './phone_layout.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('cost_dashboard.css'); // the page's rules are not in the start's stylesheet: they arrive before the page is drawn or shown (#10706)
const { dataTable, tableState, link: dtLink, chip, tag, avatar } = await importOnce('./data_table.js'); // the shared table (#7743)
await importOnce('./data_table_text_size.js').catch(() => {}); // the tables' text-size watcher (task #25626) is in this tab's group, so the first visit asks for no file of its own (task #25650)
const { showViews, syncRangeLine, phoneOneLine } = await importOnce('./analytics_views.js'); // the sidebar's list of views and the page's title (#7473)
const agentDetail = await importOnce('./analytics_agent.js'); // one agent over the range, opened from By agent (#7930)
const series = await importOnce('./analytics_series.js'); // the lines over time above By provider, By model, By team and By agent (#7857)
const { syncEfficiency } = await importOnce('./analytics_efficiency.js'); // the Group by switch and the comparison of Tokens per commit and Task time (Goal #77)
const { readTaskCosts, readAllTaskCosts, PAGE: TASK_PAGE } = await importOnce('./analytics_cost_tasks.js'); // By task and By goal read one page of the range's tasks (#24405)
const { readNow, noComputerInCloud, machineInventoryPending, LINK_A_COMPUTER, OWNER_ONLY_LINE, machineChoices, machineLabel, machineOnline, machineNow, pickMachine, MACHINE_EVENT } = await importOnce('./analytics_machine.js'); // in cloud every read goes to the chosen computer, none with no computer linked (#19569)
const P = await importOnce('./analytics_period.js'); // the page bar's one Period and Team, kept in this browser (task #24395)
const V = await importOnce('./analytics_viz.js'); // the tiles and cards of the tabs: Tool and API calls uses them too (task #24410)
const { showSpend } = await importOnce('./analytics_spend.js'); // a lazy module loads the others it needs through importOnce, so a failed load is retried

// What an empty table says: where the numbers come from and what to try (#6975), not just that there are none.
const COUNTS_NOTE = 'Nothing counted in this range. Spend counts the agents Coral has run; a chat you ran outside Coral is not included.';

function _formatTime(isoStr) {
    if (!isoStr) return '\u2014';
    try {
        const d = new Date(isoStr);
        return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
            + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch { return isoStr; }
}

function _formatDuration(startStr, endStr) {
    if (!startStr) return '\u2014';
    try {
        const start = new Date(startStr);
        const end = endStr ? new Date(endStr) : new Date();
        const diffMs = end - start;
        if (diffMs < 0) return '\u2014';
        return compactDuration(diffMs / 1000); // the Analytics duration format (#9540)
    } catch { return '\u2014'; }
}

function _findSession(sessionId) {
    if (!sessionId || !state.liveSessions) return null;
    return state.liveSessions.find(s => s.session_id === sessionId) || null;
}

let _costRefreshTimer = null;

// ── Sort & Filter State ─────────────────────────────────────

// Per-column dropdown filters: { "table:field": Set of selected values }
// Empty set = show all (no filter active)
const _colFilters = {};

// Raw data caches — populated on fetch, re-rendered on sort/filter
const _rawData = {
    provider: [], model: [], thinking: [], agent: [], team: [], branch: [], task: [], goal: [],
};

// Currently open dropdown (only one at a time)
let _openDropdown = null;

function _rerender(table) {
    switch (table) {
        case 'provider': _renderProviderTable(_rawData.provider); break;
        case 'model':   _renderModelTable(_rawData.model); break;
        case 'thinking': _renderThinkingTable(_rawData.thinking); break;
        case 'agent':   _renderAgentTable(_rawData.agent); break;
        case 'team':    _renderTeamTable(_rawData.team); break;
        case 'branch':  _renderBranchTable(_rawData.branch); break;
        case 'task':    _taskLimit = TASK_PAGE; _refreshTaskTables(); break; // a column filter: the server filters (#24405)
        case 'goal':    if (_taskData) _renderGoalTable(_taskData); break;
    }
}

// Apply all active column filters for a table
function _applyColFilters(rows, table, fieldExtractors) {
    let result = rows;
    for (const [field, extractor] of Object.entries(fieldExtractors)) {
        const key = `${table}:${field}`;
        const selected = _colFilters[key];
        if (selected && selected.size > 0) {
            result = result.filter(r => selected.has(extractor(r)));
        }
    }
    return result;
}

function _hasActiveFilter(table, field) {
    const key = `${table}:${field}`;
    const s = _colFilters[key];
    return s && s.size > 0;
}

// What each table is called, as its section's heading says (#6432): a sort or filter button is named for its column and its table, so "Cost" is not six buttons that read the same.
const CARD_TITLES = { provider: 'Providers', model: 'Models', thinking: 'Thinking levels', agent: 'Agents', team: 'Teams', branch: 'Branches', task: 'Tasks', goal: 'Goals' }; // the card around each group-by table (task #24410)
const TABLE_TITLES = { provider: 'By Provider', model: 'By Model', thinking: 'By Thinking Level', agent: 'By Agent', team: 'By Team', branch: 'By Branch', task: 'By Task', goal: 'By Goal' };

// Open/close the column filter dropdown
function _openFilter(table, field, anchorEl) {
    _closeDropdown();

    const key = `${table}:${field}`;
    const data = _rawData[table] || [];
    const extractor = _getFilterExtractor(table, field);

    // Collect unique values
    const uniqueVals = [...new Set(data.map(r => extractor(r)))].filter(v => v).sort();
    if (uniqueVals.length === 0) return;

    const selected = _colFilters[key] || new Set();

    // Create dropdown
    const dropdown = document.createElement('div');
    dropdown.className = 'cost-filter-dropdown';
    dropdown.onclick = (e) => e.stopPropagation();

    // Search input
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'cost-filter-search';
    search.placeholder = 'Search...';
    search.autocomplete = 'off';
    dropdown.appendChild(search);

    // Actions row
    const actions = document.createElement('div');
    actions.className = 'cost-filter-actions';
    actions.innerHTML = `<button class="cost-filter-action-btn" data-action="all">Select All</button><button class="cost-filter-action-btn" data-action="none">Clear</button>`;
    dropdown.appendChild(actions);

    // Items container
    const itemsContainer = document.createElement('div');
    itemsContainer.className = 'cost-filter-items';
    dropdown.appendChild(itemsContainer);

    function renderItems(query) {
        const q = (query || '').toLowerCase();
        const filtered = q ? uniqueVals.filter(v => v.toLowerCase().includes(q)) : uniqueVals;
        itemsContainer.innerHTML = filtered.map(val => {
            const checked = selected.size === 0 || selected.has(val) ? 'checked' : '';
            return `<label class="cost-filter-item"><input type="checkbox" class="check" ${checked} data-val="${escapeHtml(val)}"><span>${escapeHtml(val)}</span></label>`;
        }).join('');
    }

    renderItems('');

    search.addEventListener('input', () => renderItems(search.value));

    // Handle checkbox changes
    itemsContainer.addEventListener('change', (e) => {
        const cb = e.target;
        if (!cb.dataset.val) return;
        if (cb.checked) {
            // If all are now checked, clear filter (show all)
            const allChecked = itemsContainer.querySelectorAll('input[type=checkbox]');
            const checkedCount = [...allChecked].filter(c => c.checked).length;
            if (checkedCount === uniqueVals.length) {
                _colFilters[key] = new Set();
            } else {
                if (!_colFilters[key]) _colFilters[key] = new Set();
                _colFilters[key].add(cb.dataset.val);
            }
        } else {
            // If unchecking and no filter exists yet, create one with all except this
            if (!_colFilters[key] || _colFilters[key].size === 0) {
                _colFilters[key] = new Set(uniqueVals.filter(v => v !== cb.dataset.val));
            } else {
                _colFilters[key].delete(cb.dataset.val);
            }
        }
        _rerender(table);
    });

    // Select All / Clear
    actions.addEventListener('click', (e) => {
        const action = e.target.dataset.action;
        if (action === 'all') {
            _colFilters[key] = new Set();
            renderItems(search.value);
            _rerender(table);
        } else if (action === 'none') {
            _colFilters[key] = new Set(['__none__']); // impossible value to match nothing
            itemsContainer.querySelectorAll('input[type=checkbox]').forEach(c => c.checked = false);
            _rerender(table);
        }
    });

    // Position relative to anchor
    const rect = anchorEl.getBoundingClientRect();
    dropdown.style.position = 'fixed';
    dropdown.style.top = (rect.bottom + 4) + 'px';
    dropdown.style.left = Math.min(rect.left, window.innerWidth - 220) + 'px';
    document.body.appendChild(dropdown);

    _openDropdown = dropdown;

    // Close on outside click
    setTimeout(() => {
        document.addEventListener('click', _closeDropdown, { once: true });
    }, 0);
}

function _closeDropdown() {
    if (_openDropdown) {
        _openDropdown.remove();
        _openDropdown = null;
    }
}

function _getFilterExtractor(table, field) {
    const extractors = {
        'provider:agent_type': r => r.agent_type || '',
        'model:model': r => r.model || '',
        'model:agent_type': r => r.agent_type || '',
        'thinking:agent_type': r => r.agent_type || '',
        'thinking:model': r => r.model || '',
        'thinking:level': r => r.level || '',
        'agent:agent_name': r => r.display_name || r.agent_name || '',
        'agent:board_name': r => r.board_name || '',
        'agent:folder': r => r.folder || '',
        'team:board_name': r => r.board_name || '(no team)',
        'branch:branch': r => (r.repo_name && r.branch ? `${r.repo_name} : ${r.branch}` : r.branch) || '(unknown)',
        'branch:board_name': r => r.board_name || '(no team)',
        'task:assigned_to': r => r.assigned_to || '',
        'task:priority': r => r.priority || 'medium',
    };
    return extractors[`${table}:${field}`] || (() => '');
}

export async function showCostDashboard() {
    showView('cost-dashboard-view');
    showViews();
    const exp = document.getElementById('cost-export');
    if (exp && !exp.dataset.bound) { exp.dataset.bound = '1'; exp.addEventListener('click', _openCostExport); document.getElementById('cost-team')?.addEventListener('change', _teamChanged); _bindPeriodBar(); _bindStaticInfo(); } // the Team select re-reads the whole page (#21037) // the Export CSV control (#21021): bound here, so the start path carries nothing for it
    _syncPeriodBar();
    await _refreshCostDashboard();
    stopCostDashboard(); // clear any existing timer
    _costPolling = true; _tickMs = TICK_MS; _schedule(TICK_MS);
}

// Idle reads (task #24605, goal #376: "no more than 1 API request every few seconds while idle"). The page used to read all of itself every 15 s, about 16 requests each time
// (summary, task costs, four timeseries, by team, by branch, limit waits, waste...): ~32 in 30 s. Now each tick asks one thing, the range's summary, and reads the rest only
// when its totals moved (a new turn, a new request). Nothing moved: the next look waits twice as long, 15 s, 30 s, then every 60 s; a change brings it back to 15 s. The whole page
// is read again at least every 5 minutes regardless (limit waits, waste, a task's state, Today rolling over). A hidden tab or an overloaded Coral asks nothing; on coming back the
// page looks at once. A person's own action (the period, the team, Refresh) reads everything at once, as before.
// Totals that keep moving (agents at work, or a rolling range losing its oldest hour) read the whole page at most every 2 minutes. Meanwhile the 15 s check's own answer
// draws the headline figures (Total cost, Requests, the token cards: "Live", #10740), so a busy Coral makes about 21 requests in 2 minutes here, not 52 a minute
// (FD6's seeded measure). Coming back to the tab reads it all at once.
const TICK_MS = 15000, MAX_TICK_MS = 60000, FULL_EVERY_MS = 300000, MOVED_EVERY_MS = 120000;
let _costPolling = false, _tickMs = TICK_MS, _lastFullRead = 0, _lastTotals = null, _moved = false, _back = false, _seenTotals = null;
function _schedule(ms) { clearTimeout(_costRefreshTimer); _costRefreshTimer = setTimeout(_tick, ms); }
async function _tick() {
    _costRefreshTimer = null;
    if (!_costPolling) return;
    try {
        if (document.hidden || isPaused('')) return; // asked again when the tab shows (below) or at the next tick
        const back = _back; _back = false;
        const since = Date.now() - _lastFullRead, due = since >= FULL_EVERY_MS || (_moved && since >= MOVED_EVERY_MS);
        if (!due && !(await _totalsMoved())) _tickMs = Math.min(_tickMs * 2, MAX_TICK_MS);
        else if (due || back || since >= MOVED_EVERY_MS || !_seenTotals) { _tickMs = TICK_MS; await _refreshCostDashboard(); } // no answer to draw from: the full read says why
        else { // moved: draw the figures the check read now; the rest of the page is read when its 2 minutes are up
            _moved = true; _lastTotals = JSON.stringify(_seenTotals); _paintTotals(_seenTotals); _flashLiveIndicator();
            _tickMs = Math.min(TICK_MS, MOVED_EVERY_MS - since);
        }
    } catch (e) { console.error('[cost-dashboard] idle check:', e); } finally { if (_costPolling && !_costRefreshTimer) _schedule(_tickMs); }
}
/** The headline figures from a summary's totals: the full read's and the idle check's (task #24605). */
function _paintTotals(t) {
    _setText('cost-input-tokens', compactFigure(t.input_tokens || 0));
    _setText('cost-output-tokens', compactFigure(t.output_tokens || 0));
    _setText('cost-cache-read', compactFigure(t.cache_read_tokens || 0));
    _setText('cost-cache-write', compactFigure(t.cache_write_tokens || 0));
    _setText('cost-total-requests', Number(t.num_requests || 0).toLocaleString('en-US')); // the calls recorded, written 1,695 as the mock does (task #24410): the figure By agent's Requests column adds up to
    _setText('cost-total-cost', formatCost(t.cost_usd || 0, { zeroAsTwo: true }));
}
/** One read: the range's summary. True when its totals differ from the ones the page last drew (or it could not be read: the full read then says why, as before). */
async function _totalsMoved() {
    if (isCloud() && (noComputerInCloud() || machineInventoryPending())) return true; // the full read knows what to say for these
    const { costRange } = await importOnce('./cost_data.js');
    const w = _win(), sinceParam = w.custom ? `?${P.fromTo(w)}` : costRange(_period(), Date.now()).sinceParam;
    _seenTotals = null;
    const r = await _readTeam(`/api/token-usage/summary${sinceParam}`, { cache: 'no-store' }).catch(() => null);
    if (!r || !r.ok) return true;
    const t = ((await r.json().catch(() => null)) || {}).totals || null, totals = JSON.stringify(t);
    if (totals !== _lastTotals) { _seenTotals = t; return true; }
    _flashLiveIndicator(); // the figures were read and are the same: say when
    return false;
}
document.addEventListener('visibilitychange', () => { if (_costPolling && !document.hidden) { _tickMs = TICK_MS; _back = true; _schedule(0); } }); // back on the tab: look now, and read it all at once if anything moved

/** Coral's own routes (the dashboard's calls to its server: an api or proxy row no agent made) are noise: the table is the person's work, so they are left out, and with nothing else it says nothing, not a list of /api paths (#6382, first-run report #6370 item 11; also beside real calls, #7719). */
export function shownCallMetrics(rows) {
    const own = r => (r.call_type === 'api' || r.call_type === 'proxy') && !r.agent_name;
    return rows.filter(r => !own(r)); // never listed, even beside real calls: they grew with every refresh of this page (#7719)
}

let _callArgs = null; // the range the calls table last asked for, read when its view opens
async function _refreshCallMetrics(w, hours) {
    const el = document.getElementById('call-metrics-summary');
    if (!el) return;
    _callArgs = [w, hours];
    if (state.analyticsView !== 'calls') return; // 26.7k nodes drawn while hidden (#24406): read and draw the table only when its view is on screen
    const label = w.custom ? w.label : w.label.toLowerCase();
    const readServer = machineNow();
    try {
        const response = await readNow(`/api/call-metrics/summary?hours=${Math.ceil(hours)}${w.custom ? `&${P.fromTo(w)}` : ''}`, { cache: 'no-store' }); // a Custom range: from and to (task #24395); hours stays for an older Coral
        if (!response.ok) throw await responseUpdateError(response, readServer) || new Error('metrics unavailable');
        if (readServer !== machineNow()) return;
        const data = await response.json();
        const rows = shownCallMetrics(data.rows || []).filter(r => !_team() || r.board_name === _team()); // the Team select (#21111): the calls the rows name that team for
        // Metrics past the raw-row cap are not stored (#5359): say so, so a gap after a burst is not read as quiet (#5368).
        const dropped = data.cap_dropped > 0 ? `<p class="empty-state">${Number(data.cap_dropped)} calls were not recorded since Coral started: the call metrics table was full.</p>` : '';
        // The server keeps calls for a limited time (#3261) and answers with the window it used: a longer range says so.
        const keptDays = data.hours > 0 && data.hours < hours ? Math.round(data.hours / 24) : 0;
        const kept = keptDays ? `<p class="empty-state">Calls are kept for ${Number(keptDays)} days, so this shows the last ${Number(keptDays)} days, not the ${escapeHtml(label)}.</p>` : '';
        if (!rows.length) { emptyState(el, `No tool calls ${keptDays ? `in the last ${keptDays} days` : w.custom ? `from ${label}` : `in the ${label}`} yet. They appear once an agent has used a tool.`, 'empty-state'); if (kept + dropped) el.insertAdjacentHTML('beforeend', kept + dropped); return; }
        el.innerHTML = kept + dropped;
        const st = _tables.calls || (_tables.calls = tableState());
        if (!st.sort) st.sort = { key: 'calls', dir: 'desc' };
        const dash = v => v || '—';
        _callsPhone = isPhoneLayout();
        const figure = v => Number(v || 0).toLocaleString('en-US'), calls = rows.reduce((n, r) => n + (r.calls || 0), 0), errors = rows.reduce((n, r) => n + (r.errors || 0), 0);
        const slow = rows.reduce((a, r) => ((r.avg_duration_ms || 0) > (a?.avg_duration_ms || 0) ? r : a), null); // the three tiles over the table, as the mock draws them (task #24410)
        el.append(V.kpiStrip([
            { label: 'Calls', value: figure(calls) },
            { label: 'Errors', value: figure(errors), note: calls ? `${(Math.round((errors / calls) * 1000) / 10).toString()}% of calls` : '' },
            { label: 'Slowest on average', value: slow ? slow.operation : '\u2014', note: slow ? `${figure(Math.round(slow.avg_duration_ms))} ms` : '' },
        ]));
        el.append(V.card('Tool and API calls', { info: null }, dataTable({ rowModes: 'numeric', label: 'Tool and API calls', fold: 'labeled', bare: true, scroll: true, state: st, rows, rowKey: r => `${r.operation}|${r.call_type}|${r.agent_name}|${r.board_name}`, ...phoneOneLine([
            { key: 'operation', label: 'Operation', sort: true, tone: 'primary', field: 'operation' },
            { key: 'call_type', label: 'Type', sort: true, field: 'call_type' },
            { key: 'agent', label: 'Agent', sort: true, sortValue: r => r.agent_name || '', cell: r => (r.agent_name ? nameSpan(r.agent_name, { board: r.board_name || '' }) : dash(r.agent_name)) },
            { key: 'team', label: 'Team', sort: true, sortValue: r => r.board_name || '', cell: r => dash(r.board_name) },
            _numCol('calls', 'Calls', r => r.calls || 0, figure, { foldFirst: true }),
            _numCol('errors', 'Errors', r => r.errors || 0, figure, { foldFirst: true }),
            _numCol('avg_ms', 'Avg ms', r => Math.round(r.avg_duration_ms || 0), figure, { foldFirst: true }),
        ], ['calls']) }).el));
    } catch (e) { if (readServer !== machineNow()) return; emptyState(el, e.code === 'coral_too_old' ? e.message : 'Call metrics unavailable', 'empty-state'); }
}

document.addEventListener('cost-view-change', e => { if (e.detail === 'calls' && _callArgs) _refreshCallMetrics(..._callArgs); }); // the table is drawn when its view opens

export function stopCostDashboard() {
    _costPolling = false;
    if (_costRefreshTimer) {
        clearTimeout(_costRefreshTimer);
        _costRefreshTimer = null;
    }
}

// Each table is named by its section's heading, whenever the table is drawn again (a sort, a filter, a refresh) (#6432).
let _tableNamer = null;
function _nameCostTables() {
    let n = 0;
    for (const sec of document.querySelectorAll('#cost-dashboard-view .cost-section')) {
        const h = sec.querySelector('.cost-section-title'), t = sec.querySelector('table');
        n++;
        if (!h || !t) continue;
        if (!h.id) h.id = `cost-title-${n}`;
        if (t.getAttribute('aria-labelledby') !== h.id) t.setAttribute('aria-labelledby', h.id);
    }
}
function _watchCostTables() {
    const view = document.getElementById('cost-dashboard-view');
    if (_tableNamer || !view) return;
    _tableNamer = new MutationObserver(_nameCostTables);
    _tableNamer.observe(view, { childList: true, subtree: true });
    _nameCostTables();
}

/** The range line's comparison, "Last 24 hours · Change against the prior 24 hours": the dot is its own element, so a phone, where the line wraps, can leave it out and the comparison does not start a line with it (#10649). */
function _setCompare(text) {
    const el = document.getElementById('cost-compare-text');
    if (!el) return;
    if (!text) { el.replaceChildren(); return; }
    const dot = document.createElement('span'); dot.className = 'cost-compare-sep'; dot.setAttribute('aria-hidden', 'true'); dot.textContent = ' \u00b7 ';
    el.replaceChildren(dot, document.createTextNode(text));
}

/** Today's and this month's cost under the Total cost figure: two reads of the same summary the page uses, from the start of the day and of the month (the person's zone), whatever the range chosen above. */
async function _refreshCalendarCost() {
    const el = document.getElementById('cost-calendar-cost');
    if (!el) return;
    const { calendarSince } = await importOnce('./cost_data.js');
    const since = calendarSince(Date.now());
    try {
        const [day, month] = await Promise.all([since.today, since.month].map(s => _readTeam(`/api/token-usage/summary?since=${encodeURIComponent(s)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null))));
        const cost = d => formatCost((d && d.totals && d.totals.cost_usd) || 0, { zeroAsTwo: true });
        el.replaceChildren(...(day && month ? [['Today', cost(day)], ['This month', cost(month)]] : []).map(([w, f]) => { const sp = document.createElement('span'), b = document.createElement('b'); b.textContent = f; sp.append(`${w} `, b); return sp; })); // the figure bold, as the mock has it (task #24410); the text is still "Today $1.00"
    } catch { el.replaceChildren(); }
}

let _refreshDone = Promise.resolve(), _rechecking = false; // the page read in flight, and the one totals re-check (#19182)
export async function _refreshCostDashboard(opts) { const p = _readCostDashboard(opts); _refreshDone = p.catch(() => {}); await p; }

/** The Totals check's one re-read (#17633, #19182): only the open view's table and its chart, not the whole page. A refresh already reading is waited for, not skipped: the check has used up its one re-read, so dropping it would leave the mismatch red; two re-checks at once are one read. */
export async function _recheckTotals(view) {
    if (_rechecking || !SERIES_VIEWS[view]) return;
    _rechecking = true;
    try {
        await _refreshDone;
        const { costRange, providerRows, modelRows, agentRows } = await importOnce('./cost_data.js');
        const w = _win(), sinceParam = w.custom ? `?${P.fromTo(w)}` : costRange(_period(), Date.now()).sinceParam;
        const r = await _readTeam(`/api/token-usage/${view === 'team' ? 'by-team' : 'summary'}${sinceParam}`, { cache: 'no-store' }), d = r.ok ? await r.json() : null;
        if (d && view === 'team') _renderTeamTable(_teamRows(d.teams));
        else if (d && view === 'provider') _renderProviderTable(providerRows(d.by_agent_type));
        else if (d && view === 'model') _renderModelTable(modelRows(d.by_model));
        else if (d) _renderAgentTable(agentRows(d.by_agent, state.liveSessions));
        await _refreshSeries(view); // the chart, and the table drawn again beside it
    } catch (e) { console.error('[cost-dashboard] totals re-check:', e); } finally { _rechecking = false; }
}

/** A share grantee (View) through the Hub: the computer answers 403 to the owner-only Analytics, so the page says that in one line and draws no cards, bars or empty team (coral-hub #259186). */
function _ownerOnly(on) {
    const view = document.getElementById('cost-dashboard-view'); let line = document.getElementById('cost-owner-only');
    if (on && !line) { line = document.createElement('p'); line.id = 'cost-owner-only'; line.className = 'cost-note'; line.setAttribute('role', 'status'); line.textContent = OWNER_ONLY_LINE; document.querySelector('#cost-page .cost-header')?.after(line); }
    if (line) line.hidden = !on;
    if (view) view.hidden = on;
    if (on) document.getElementById('cost-computer-pick')?.remove();
}

/** Coral Hub's own page (cloud, #19569): every number is one computer's, so the header has the Computer picker, and with no computer linked the page says so and reads nothing. True when there is nothing to read. */
let waitingInventory = false;
document.addEventListener('coral:servers-updated', () => { if (waitingInventory && !machineInventoryPending()) { waitingInventory = false; if (document.getElementById('cost-dashboard-view')?.getClientRects().length) _refreshCostDashboard(); } });
function _syncComputerBar() {
    const cloud = isCloud(), choices = cloud ? machineChoices() : [];
    let line = document.getElementById('cost-no-computer');
    // The bar loads when first needed, never at the top of this module: its own import of analytics_machine.js (a member of this group) would wait on the group file that is waiting on it (#20207).
    if (cloud && choices.length > 1) importOnce('./computer_bar.js').then(({ computerBar }) => { document.getElementById('cost-computer-pick')?.remove(); document.querySelector('#cost-page .cost-header')?.after(computerBar({ id: 'cost-computer-pick', choices: machineChoices(), current: machineNow(), onPick: pickMachine })); }).catch(e => console.error('[cost-dashboard] computer bar:', e));
    else document.getElementById('cost-computer-pick')?.remove();
    const none = noComputerInCloud();
    if (none && !line) { line = document.createElement('p'); line.id = 'cost-no-computer'; line.className = 'cost-note'; line.setAttribute('role', 'status'); line.textContent = LINK_A_COMPUTER; document.querySelector('#cost-page .cost-header')?.after(line); }
    waitingInventory = machineInventoryPending();
    if (line) { line.hidden = !none; line.textContent = waitingInventory ? 'Loading computers…' : LINK_A_COMPUTER; }
    document.getElementById('cost-page')?.setAttribute('aria-busy', String(waitingInventory));
    if (waitingInventory) document.querySelectorAll('#cost-page .cost-card-value').forEach(n => { n.textContent = '—'; });
    return none;
}
document.addEventListener(MACHINE_EVENT, () => { if (isCloud() && document.getElementById('cost-dashboard-view')?.getClientRects().length) _refreshCostDashboard(); }); // another computer picked: the page reads that one

async function _readCostDashboard({ force = false } = {}) {
    _lastFullRead = Date.now(); _moved = false; // the idle check counts from here (task #24605)
    _watchCostTables();
    if (_syncComputerBar()) return; // cloud with no computer linked: nothing is asked of any origin
    if (force && TAB_VIEWS.has(state.analyticsView)) openTab(state.analyticsView, true); // Refresh on one of the three tabs reads it again (#11222)
    const { costRange, providerRows, modelRows, thinkingRows, agentRows } = await importOnce('./cost_data.js'); // the range and the rows, pure (#8359); loaded when the page first refreshes, as the page's other lazy parts are
    const chosen = document.getElementById('cost-time-range')?.value; // the select is the bar: a preset set on it (a script, a test) is the period even with no change event
    if (chosen && chosen !== 'custom' && chosen !== P.period().key) { P.setPeriod({ key: chosen }); _showCustom(false); }
    const period = _period(), w = _win(), sig = w.sig;
    const preset = costRange(w.custom ? 'day' : period, Date.now());
    const hoursAgo = w.custom ? w.hours : preset.hoursAgo, since = w.custom ? new Date(w.fromMs).toISOString() : preset.since;
    const sinceParam = w.custom ? `?${P.fromTo(w)}` : preset.sinceParam, interval = w.interval, tsParams = w.custom ? `?${P.fromTo(w)}&interval=${interval}` : preset.tsParams; // a Custom range: from and to on every read (task #24395)
    const rangeSel = document.getElementById('cost-time-range'); if (rangeSel) rangeSel.dataset.words = w.custom ? w.label : '';
    syncRangeLine();

    _refreshSeries(); // the chart above the open breakdown view (#7857)
    _refreshOverview(); // the change against the period before, and cost by team (#7930)
    _refreshCalendarCost(); // Today and This month beside Total cost (#10521)
    _refreshCallMetrics(w, hoursAgo); // the calls view follows the range too, with the page's own refresh (#7719)
    syncEfficiency(sig); // Tokens per commit and Task time: the comparison on Coral Hub's page too (coral-hub #261001)
    importOnce('./analytics_limit_waits.js').then(m => m.showLimitWaits(document.getElementById('cost-limit-waits'), sig)).catch(e => console.error('[cost-dashboard] limit waits:', e)); // the Limit waits card (#21020)
    importOnce('./analytics_waste.js').then(m => m.showWaste(document.getElementById('cost-waste'), sig)).catch(e => console.error('[cost-dashboard] waste:', e)); // the Waste card (#21127)
    if (state.analyticsView === 'outside-calls') showOutside(sig); // the External API calls tab follows the range; no other view reads it (task #25552)
    importOnce('./analytics_servers.js').then(m => m.showByComputer(document.getElementById('cost-by-computer'), sinceParam + (_team() ? `${sinceParam ? '&' : '?'}team=${encodeURIComponent(_team())}` : ''), sig)).catch(e => console.error('[cost-dashboard] by computer:', e)); // this computer and each linked one (#16017): its own read, its own errors
    if (!isCloud()) showSpend(document.getElementById('cost-spend'), sig, document.getElementById('cost-task-time'), force); // tokens per commit and task time, one team (#7526, #7530): its own read, its own errors; Coral Hub's page has the comparison only (the spend route is not the Hub's)

    if (force) _taskLimit = TASK_PAGE; // a Refresh or another team starts the table at its first page again (#24405)
    const readServer = machineNow();
    try {
        const [summaryResp, taskResp, tsResp, teamResp, branchResp] = await Promise.all([
            _readTeam(`/api/token-usage/summary${sinceParam}`).catch(() => null),
            _readTaskCosts(sinceParam).catch(() => null), // one page of the range's tasks, with the totals and goals of all of them (#24405)
            _readTeam(`/api/token-usage/timeseries${tsParams}`).catch(() => null),
            _readTeam(`/api/token-usage/by-team${sinceParam}`).catch(() => null),
            _readTeam(`/api/token-usage/by-branch${sinceParam}`).catch(() => null),
        ]);

        if (isCloud()) { const grantee = !!summaryResp && summaryResp.status === 403; _ownerOnly(grantee); if (grantee) return; }
        const updateErrors = (await Promise.all([summaryResp, tsResp, teamResp, branchResp].filter(Boolean).map(r => responseUpdateError(r, readServer)))).filter(Boolean);
        if (readServer !== machineNow()) return;
        document.getElementById('cost-update-required')?.remove();
        if (updateErrors.length) {
            const line = document.createElement('p'); line.id = 'cost-update-required'; line.className = 'cost-note'; line.setAttribute('role', 'status');
            line.textContent = [...new Set(updateErrors.map(e => e.message))].join('. ');
            document.querySelector('#cost-page .cost-header')?.after(line);
        }
        if (summaryResp && summaryResp.ok) {
            const data = await summaryResp.json();
            const t = data.totals || {};
            _lastTotals = JSON.stringify(data.totals || null); // what the idle check compares against (task #24605)
            _paintTotals(t);
            const none = document.getElementById('cost-counts-note'); // nothing in this range: say what is counted, never a bare 0 (#10521)
            const nothing = !(t.num_requests > 0 || t.cost_usd > 0 || t.input_tokens > 0 || t.output_tokens > 0); // nothing at all: a total of money or tokens beside the note would contradict it
            if (none) { none.textContent = nothing ? COUNTS_NOTE : ''; if (nothing) delete none.dataset.empty; else none.dataset.empty = '1'; none.hidden = !nothing || state.analyticsView !== 'overview'; } // a read that arrives while another view is open leaves the Overview's note hidden (#10988) // data-empty: the view switcher (analytics_views.js) leaves a note with nothing to say hidden, as it un-hid it with the Overview (#10979)
            _flashLiveIndicator(); // the figures were read: say when
            _costTotal = t.cost_usd || 0;

            // By provider (#5120): the agent types' totals, from by_agent_type: the one source for them (by_model and by_thinking split them).
            _renderProviderTable(providerRows(data.by_agent_type));

            // One row per model id and agent type (#4589); a session that switched models is in each model's row.
            _renderModelTable(modelRows(data.by_model));

            // By thinking level (#4969, #5120): per provider and model, the levels the transcripts recorded, and the rest of each model's usage as "Not reported".
            _renderThinkingTable(thinkingRows(data.by_thinking));

            // Render per-agent (session) breakdown
            _renderAgentTable(agentRows(data.by_agent, state.liveSessions));
            document.getElementById('cost-totals-failed')?.remove();
        } else if (!updateErrors.length) {
            _totalsNotRead(summaryResp); // a summary that did not come is not a total of nothing: say so, never leave a $0.00 beside Today and This month (#24325)
        }

        // Render time-series chart and sparklines
        if (tsResp && tsResp.ok) {
            const data = await tsResp.json();
            const buckets = data.buckets || [];
            _renderSpendChart(buckets);
            _renderSparklines(buckets);
            _renderBurnRate(buckets, hoursAgo);
        }

        // Render team breakdown
        if (teamResp && teamResp.ok) {
            const data = await teamResp.json();
            noteBoardLabels(data.teams, 'board_name'); // the team's current name from the answer itself: a board this page has not met by another route shows its name, not its id (#10936)
            _renderTeamTable(_teamRows(data.teams));
            importOnce('./analytics_limit_waits.js').then(m => m.addTeams((data.teams || []).map(r => r.board_name))).catch(() => {}); // the Team select lists every team with spend, not only those with a limit wait
        }

        // Render branch breakdown
        if (branchResp && branchResp.ok) {
            const data = await branchResp.json();
            _renderBranchTable(data.branches || []);
        }

        if (taskResp) _showTaskCosts(taskResp);
    } catch (e) {
        console.error('[cost-dashboard] refresh error:', e);
    }
}

const TOTAL_FIGURES = ['cost-total-cost', 'cost-input-tokens', 'cost-output-tokens', 'cost-cache-read', 'cost-cache-write', 'cost-total-requests'];
/** The summary read failed (no answer, or an error status): the figures go to a dash and one line says so, so a failed load never reads as $0.00. */
function _totalsNotRead(resp) {
    TOTAL_FIGURES.forEach(id => _setText(id, '—'));
    _costTotal = 0;
    let line = document.getElementById('cost-totals-failed');
    if (!line) { line = document.createElement('p'); line.id = 'cost-totals-failed'; line.className = 'cost-note'; line.setAttribute('role', 'status'); document.querySelector('#cost-page .cost-header')?.after(line); }
    line.textContent = resp && resp.status ? `Could not load the totals (error ${resp.status}). Refresh to try again.` : 'Could not load the totals. Refresh to try again.';
}

export function _costTimeRangeChanged() {
    const sel = document.getElementById('cost-time-range');
    if (!sel) return;
    if (sel.value === 'custom') { _showCustom(true); _customChanged(); return; } // the two days are chosen first: the page reads once they make a range
    _showCustom(false);
    if (!P.setPeriod({ key: sel.value })) return;
    _periodChanged();
}

// ── The page bar's Period and Team (task #24395): one control of each on every view, kept in this browser ──
function _periodChanged() {
    syncRangeLine();
    _rangeChanged();
}
function _teamChanged() {
    P.saveTeam(_team());
    _rangeChanged();
}
/** The Period or the Team changed: the open view reads once for it (a tab its own read, one agent's page its reads), and the page's own reads with it; nothing else is asked. */
function _rangeChanged() {
    document.dispatchEvent(new CustomEvent('cost-period-change')); // the tabs drop what they read for the old range
    const v = state.analyticsView;
    if (TAB_VIEWS.has(v)) openTab(v);
    else if (v === 'agent-detail') agentDetail.refreshAgent();
    _refreshCostDashboard();
}
function _showCustom(on) {
    const box = document.getElementById('cost-custom-range');
    if (box) box.hidden = !on;
    document.querySelector('#cost-page .cost-header-actions')?.classList.toggle('cost-custom-on', on);
}
/** The From and To fields: a valid pair is the period at once (one read); an invalid one says why, on the field, and reads nothing. */
function _customChanged() {
    const from = document.getElementById('cost-from'), to = document.getElementById('cost-to');
    if (!from || !to) return;
    const latest = P.localDay(); // today: no day after it
    from.max = to.value && to.value < latest ? to.value : latest; to.max = latest; to.min = from.value || '';
    if (!to.value) to.value = latest; // To starts at today
    const problem = P.customProblem(from.value, to.value, latest);
    for (const f of [from, to]) { f.setCustomValidity(problem && (problem.startsWith('From') ? f === from : problem.startsWith('To') ? f === to : f === from) ? problem : ''); f.setAttribute('aria-invalid', String(!!f.validationMessage)); }
    if (problem) { if (from.value) from.reportValidity?.(); return; }
    const p = P.period();
    if (p.key === 'custom' && p.from === from.value && p.to === to.value) return;
    P.setPeriod({ key: 'custom', from: from.value, to: to.value });
    const sel = document.getElementById('cost-time-range'); if (sel) sel.dataset.words = P.periodLabel();
    _periodChanged();
}
/** The info icons written in the page's markup (task #24410): one listener for all of them opens the shared modal on the text their data-info-static names. */
function _bindStaticInfo() {
    const page = document.getElementById('cost-page');
    if (!page || page.dataset.infoBound) return;
    page.dataset.infoBound = '1';
    page.addEventListener('click', e => { const b = e.target.closest?.('[data-info-static]'); if (!b) return; importOnce('./analytics_info.js').then(m => m.openInfo(b.dataset.infoStatic)).catch(() => {}); });
}
function _bindPeriodBar() {
    for (const id of ['cost-from', 'cost-to']) document.getElementById(id)?.addEventListener('change', _customChanged);
}
/** The bar shows the period and team in this browser's store: a reload, or another tab of the page, keeps them. */
function _syncPeriodBar() {
    const p = P.period(), sel = document.getElementById('cost-time-range');
    if (sel && sel.value !== p.key) sel.value = p.key;
    if (sel) sel.dataset.words = p.key === 'custom' ? P.periodLabel(p) : '';
    if (p.key === 'custom') { const f = document.getElementById('cost-from'), t = document.getElementById('cost-to'); if (f) f.value = p.from; if (t) t.value = p.to; }
    _showCustom(p.key === 'custom');
    const team = document.getElementById('cost-team'), saved = P.storedTeam();
    if (team && saved && team.value !== saved) { if (![...team.options].some(o => o.value === saved)) team.append(new Option(keyLabel(saved), saved)); team.value = saved; }
    _syncExport();
    syncRangeLine();
}
/** Export CSV opens the chooser on the Overview; another view downloads its table at once, so it says no dialog (task #24395). Run on every view change, not only when the page opens. */
function _syncExport(view = _currentView()) {
    const exp = document.getElementById('cost-export');
    if (exp) { if (view && view !== 'overview') exp.removeAttribute('aria-haspopup'); else exp.setAttribute('aria-haspopup', 'dialog'); }
}

function _setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
}

// ── The tables are data_table (#7743) ────────────────────────────────────
// A table here is its columns and its rows: the component draws it, folds it under 40 rem (name first, then "label value" lines) and sorts it. What stays on this page: the rows' own filters (the header's
// filter button opens the choice list below), and each table's sort, kept across the refresh.
const _tables = {};
const _numCol = (key, label, get, show, extra) => ({ key, label, numeric: true, sort: 'number', firstDir: 'desc', sortValue: get, cell: r => show(get(r)), ...extra });
const _tokCol = (key, label, extra) => _numCol(key, label, r => r[key] || 0, compactFigure, extra);
const NO_CACHE_WRITE = new Set(['agy']); // a CLI that gives no cache-write number: its row says so, not 0 (task #24401)
const _cacheWriteCol = () => ({ ..._tokCol('cache_write_tokens', 'Cache write', { narrowHide: true }), cell: r => (!r.cache_write_tokens && NO_CACHE_WRITE.has(r.agent_type)) ? 'not reported' : compactFigure(r.cache_write_tokens || 0) });
const _cacheCols = () => [_tokCol('cache_read_tokens', 'Cache read', { narrowHide: true }), _cacheWriteCol()]; // the two that wait when the table's box is narrow
const PRICE_UNKNOWN = 'price unknown'; // tokens were used and no price is known for the model (an agy model with no price entry): not a spend of $0.00 (task #24401)
const _costCol = (rows = []) => { const digits = costDigits(rows.map(r => r.cost_usd || 0)); return _numCol('cost_usd', 'Cost', r => r.cost_usd || 0, c => c < 0 ? '-' + formatCost(-c, { zeroAsTwo: true, digits }) : formatCost(c, { zeroAsTwo: true, digits }), { foldFirst: true, cell: r => (!(r.cost_usd > 0) && (r.input_tokens || 0) + (r.output_tokens || 0) + (r.cache_read_tokens || 0) > 0) ? PRICE_UNKNOWN : (c => c < 0 ? '-' + formatCost(-c, { zeroAsTwo: true, digits }) : formatCost(c, { zeroAsTwo: true, digits }))(r.cost_usd || 0) }); }; // digits: two rows that round to the same cents show more (#10740); // the figure the page is opened for: on a phone it follows the name (#5056)
const _shareCol = () => _numCol('cost_pct', 'Share', r => r.cost_pct || 0, v => `${Math.round(v * 100)}%`, { foldFirst: true });
// Team's and branch's Share: the share of the whole table (not of the filtered rows), drawn as a bar with its figure.
const _shareBarCol = total => _numCol('cost_pct', 'Share', r => r.cost_usd || 0, () => '', { foldFirst: true, cell: r => {
    const pct = (((r.cost_usd || 0) / total) * 100).toFixed(1), wrap = document.createElement('div'), bar = document.createElement('div'), label = document.createElement('span');
    wrap.className = 'cost-share-bar-wrapper'; bar.className = 'cost-share-bar'; bar.style.width = `${Math.max(2, ((r.cost_usd || 0) / total) * 100)}%`; label.className = 'cost-share-label'; label.textContent = `${pct}%`;
    wrap.append(bar, label); return wrap;
} });
const _textCol = (table, key, label, get, extra) => ({ key, label, sort: true, sortValue: get, cell: get, tone: 'primary', filter: { label: `Filter ${label}, ${TABLE_TITLES[table]}`, active: () => _hasActiveFilter(table, key), open: btn => _openFilter(table, key, btn) }, ...extra });
// ── The breakdown views over time (#7857) ────────────────────────────────
// By provider, By model, By team and By agent each have a line per table row above the table. The table is the legend: a swatch before the first column's name (a button: it brings the line forward), a click on the
// row does the same, and under the table a line says whether the rows add up to where the chart ends. The chart reads /api/token-usage/timeseries?group_by=...
const SERIES_VIEWS = {
    provider: { group: 'provider', key: r => r.agent_type || 'unknown', rowKey: r => r.agent_type || 'unknown', name: r => r.agent_type || 'unknown' },
    model: { group: 'model', key: r => r.model_id || 'unknown', rowKey: r => `${r.model_id || 'unknown'}|${r.agent_type || ''}`, name: r => r.model || 'unknown' },
    team: { group: 'team', key: r => r.board_name || '(no team)', rowKey: r => r.board_name || '(no team)', name: r => (r.board_name ? keyLabel(r.board_name) : '(no team)') },
    agent: { group: 'agent', key: r => r.agent_name || '(unknown)', rowKey: r => r.session_id || `${r.agent_name}:${r.launched_at || r.first_seen}`, name: r => r.display_name || r.agent_name || 'Agent' },
};
const _currentView = () => document.getElementById('cost-dashboard-view')?.dataset.view || '';
const _period = () => P.period().key; // day, week, fortnight, month, quarter or custom (task #24395)
const _win = () => P.periodWindow();
/** A time-series read's range: a preset is the hours before now (since), a Custom range its own days (from and to). The chart's frame: from the start to now, or to the range's end when that is earlier. */
const _seriesRange = (w = _win(), nowMs = Date.now()) => (w.custom
    ? { q: P.fromTo(w), sinceMs: w.fromMs, untilMs: Math.min(w.toMs, nowMs) }
    : { q: `since=${encodeURIComponent(new Date(nowMs - w.hours * 3600000).toISOString())}`, sinceMs: nowMs - w.hours * 3600000, untilMs: nowMs });
const _noData = lead => noDataWords(series.longest(_period()), lead);

/** The sum of a figure over a view's rows (the unfiltered ones; only those with a key in `keys` when it is given), or null when its rows do not have it (By team has no Requests). */
function _rowsTotal(view, field, keys) {
    const v = SERIES_VIEWS[view], want = keys ? new Set(keys) : null;
    const rows = (_rawData[view] || []).filter(r => !want || want.has(v.key(r)));
    if (!rows.length || rows.some(r => r[field] == null)) return null;
    return rows.reduce((a, r) => a + (Number(r[field]) || 0), 0);
}

const _seriesDraws = {}; // view -> how many times its chart was drawn: a table's draw ends with the chart's, so a caller that draws the table asks this whether the chart was drawn already (#9450)
function _drawSeries(view) {
    const host = document.getElementById(`cost-series-${view}`);
    if (!host) return;
    _seriesDraws[view] = (_seriesDraws[view] || 0) + 1;
    series.drawPanel(host, view, { tableTotal: (f, keys) => _rowsTotal(view, f, keys), redraw: () => _refreshSwatches(view), phone: isPhoneLayout(), recheck: () => _recheckTotals(view) });
}

async function _refreshSeries(view = _currentView()) {
    const v = SERIES_VIEWS[view];
    if (!v) return;
    const host = document.getElementById(`cost-series-${view}`);
    if (!host) return;
    const w = _win(), { q, sinceMs, untilMs } = _seriesRange(w), interval = w.interval;
    const readServer = machineNow();
    try {
        const resp = await _readTeam(`/api/token-usage/timeseries?${q}&interval=${interval}&group_by=${v.group}`, { cache: 'no-store' });
        if (!resp.ok) throw await responseUpdateError(resp, readServer) || new Error('unavailable');
        if (readServer !== machineNow()) return;
        const data = await resp.json();
        series.setData(view, { buckets: data.buckets || [], interval, sinceMs, untilMs });
    } catch (e) { if (readServer !== machineNow()) return; series.setData(view, null, e.code === 'coral_too_old' ? e.message : 'There is no chart to show right now. The table below is complete.'); }
    const drawn = _seriesDraws[view] || 0;
    _rerender(view); // the table, whose draw ends with the chart's (and the swatches)
    if ((_seriesDraws[view] || 0) === drawn) _drawSeries(view); // no table was drawn (no rows, or a filter left none): the chart alone. One draw, not two: each reads the chart's width, a layout of the whole page (#9450: 70 of By agent's 270 ms of long tasks)
}

/** Paints a row's switch for its view's current lines: filled in its line's colour (pressed), filled grey when it is part of Other (not pressed), an empty ring when rows are chosen and this one is not. */
function _paintSwatch(btn, view, r) {
    const v = SERIES_VIEWS[view], color = series.swatchColor(view, v.key(r)), sw = btn.firstChild;
    sw.classList.toggle('cost-swatch-off', color === 'off'); sw.style.background = color === 'off' ? '' : color;
    btn.setAttribute('aria-pressed', String(series.hasLine(view, v.key(r))));
    btn.classList.toggle('cost-toggle-front', series.highlighted(view) === series.lineKeyOf(view, v.key(r)) && !!series.highlighted(view));
}
/** The switches of a view's table painted again, in place: a click does not rebuild the table, so the keyboard stays where it was. */
function _refreshSwatches(view) {
    const v = SERIES_VIEWS[view], box = document.getElementById(`cost-by-${view}`);
    if (!box) return;
    const byKey = new Map((_rawData[view] || []).map(r => [String(v.rowKey(r)), r]));
    for (const tr of box.querySelectorAll('tr.dt-row')) { const sw = tr.querySelector('.cost-toggle'), r = byKey.get(tr.dataset.key); if (sw && r) _paintSwatch(sw, view, r); }
}
const _highlight = (view, r) => { series.setHighlight(view, series.lineKeyOf(view, SERIES_VIEWS[view].key(r))); _drawSeries(view); _refreshSwatches(view); };
const _toggle = (view, r) => { series.toggleLine(view, SERIES_VIEWS[view].key(r)); _drawSeries(view); _refreshSwatches(view); };

/** A row's switch in the table's first column: its line's swatch, a button (aria-pressed): pressed and filled when the row has a line, a ring when it is left out. It is the only control of the row's line; a click on the
 *  row itself brings the line forward. */
function _swatched(view, cell) {
    return r => {
        const inner = cell(r);
        if (!series.swatchColor(view, SERIES_VIEWS[view].key(r))) return inner;
        const wrap = document.createElement('span'); wrap.className = 'cost-lead';
        const b = document.createElement('button'); b.type = 'button'; b.className = 'cost-toggle'; b.dataset.displayControl = 'chart-line'; /* a chart legend toggle in the name cell, not a row action: the table rules check (R9) reads this */ b.setAttribute('aria-label', `Show ${SERIES_VIEWS[view].name(r)}'s line`);
        b.append(document.createElement('i')); b.firstChild.className = 'cost-swatch'; b.firstChild.setAttribute('aria-hidden', 'true');
        b.addEventListener('click', () => _toggle(view, r));
        _paintSwatch(b, view, r);
        wrap.append(b, inner instanceof Node ? inner : document.createTextNode(String(inner == null ? '' : inner)));
        return wrap;
    };
}
const _seriesOpts = view => ({ open: r => _highlight(view, r), rowName: r => SERIES_VIEWS[view].name(r), rowKey: SERIES_VIEWS[view].rowKey });

// ── The Overview over time (#7930): the change against the period before, and cost by team stacked ──
const _CHANGE_CARDS = { input_tokens: 'input', output_tokens: 'output', cache_read_tokens: 'cache-read', cache_write_tokens: 'cache-write', num_requests: 'requests', cost_usd: 'cost' };

async function _refreshOverview() {
    if (_currentView() !== 'overview') return;
    const host = document.getElementById('cost-series-overview');
    if (!host) return;
    const w = _win(), { q, sinceMs, untilMs } = _seriesRange(w), interval = w.interval, span = w.custom ? w.toMs - w.fromMs : w.hours * 3600000, iso = ms => encodeURIComponent(new Date(ms).toISOString());
    const readServer = machineNow();
    const read = async url => { const resp = await _readTeam(url, { cache: 'no-store' }); if (!resp.ok) throw await responseUpdateError(resp, readServer) || new Error('unavailable'); return (await resp.json()).buckets || []; };
    try {
        const [now, byTeam, prior] = await Promise.all([
            read(`/api/token-usage/timeseries?${q}&interval=1d`),
            read(`/api/token-usage/timeseries?${q}&interval=${interval}&group_by=team`),
            read(`/api/token-usage/timeseries?since=${iso(sinceMs - span)}&until=${iso(sinceMs)}&interval=1d`), // the same length just before (a Custom range: its days before its first)
        ]);
        const word = w.custom ? (w.days === 1 ? 'the day before' : `the ${w.days} days before`) : series.priorWord(_period()), cur = series.bucketTotals(now), before = series.bucketTotals(prior);
        let compared = false;
        for (const [field, id] of Object.entries(_CHANGE_CARDS)) { const e = document.getElementById(`cost-change-${id}`), t = series.changeArrow(cur[field], before[field]); if (e) e.textContent = t; if (t) compared = true; } // a change shows its direction: \u25b2 or \u25bc before the percent (task #24410)
        _setCompare(compared ? `Change against ${word}` : ''); // said once here, not on each tile
        series.setData('overview', { buckets: byTeam, interval, sinceMs, untilMs });
    } catch (e) {
        if (readServer !== machineNow()) return;
        for (const id of Object.values(_CHANGE_CARDS)) { const e = document.getElementById(`cost-change-${id}`); if (e) e.textContent = ''; }
        _setCompare('');
        series.setData('overview', null, e.code === 'coral_too_old' ? e.message : 'There is no chart to show right now. The figures above are complete.');
    }
    series.drawOverviewPanel(host, { phone: isPhoneLayout() });
}

const showOutside = sig => importOnce('./analytics_outside_calls.js').then(m => m.showOutsideCalls(document.getElementById('cost-outside'), sig)).catch(e => console.error('[cost-dashboard] external API calls:', e)); // loaded when its tab opens (task #25552)
const TAB_VIEWS = new Set(['usage', 'tasks', 'operator', 'inbox-' + 'chat', 'comm', 'resource-queue']);
async function openTab(key, force = false) {
    const host = document.getElementById(`cost-${key}`);
    if (!host) return;
    try { const m = await importOnce('./analytics_tabs.js'); await m.showTab(key, host, force); } catch { host.textContent = 'This could not be loaded. Refresh the page to try again.'; }
}
document.addEventListener('cost-view-change', e => {
    _syncExport(e.detail);
    if (e.detail === 'outside-calls') { _setCompare(''); showOutside(_win().sig); return; }
    if (TAB_VIEWS.has(e.detail)) { openTab(e.detail); return; } // Usage, Operator interaction, Team communication: their own module and reads (#11222)
    if (e.detail !== 'overview') _setCompare(''); // the comparison is the Overview's: no other view says it
    if (SERIES_VIEWS[e.detail]) _refreshSeries(e.detail); else if (e.detail === 'overview') _refreshOverview();
});
let _resizeTimer = null;
window.addEventListener('resize', () => { clearTimeout(_resizeTimer); _resizeTimer = setTimeout(() => { for (const [name, d] of Object.entries(_drawn)) if (d.container.isConnected && d.phone !== isPhoneLayout()) _drawTable(d.container, name, d.columns, d.rows, d.empty, d.extra); if (_callsPhone !== null && _callsPhone !== isPhoneLayout()) _refreshCostDashboard(); const v = _currentView(); if (SERIES_VIEWS[v] && document.getElementById(`cost-series-${v}`)?.firstChild) _drawSeries(v); }, 150); });

let _callsPhone = null; // the calls table's layout when it was drawn: crossing the phone breakpoint reads it again (#9051)
const _drawn = {}; // table -> the arguments it was drawn with and whether it was drawn for a phone: crossing the phone breakpoint draws it again (#9051)
const PHONE_LEAD = { model: 'model', thinking: 'level' }; // the column By model and By thinking are about, kept on a phone beside Cost: the Provider column before it is only a filter (#8982)
const PAGE_ROWS = 50, _shown = {}; // table -> how many rows a paged table draws
/** The first n of rows in the order the table's sort puts them (a sort and a Show more then draw the rows the whole table would lead with). */
function _topRows(rows, columns, sort, n) {
    const c = columns.find(x => x.key === (sort && sort.key));
    if (!c) return rows.slice(0, n);
    const val = c.sortValue || (r => r[c.key]), dir = sort.dir === 'asc' ? 1 : -1;
    return rows.map((r, i) => [val(r), i, r]).sort((a, b) => { const x = a[0], y = b[0]; const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? '')); return d ? d * dir : a[1] - b[1]; }).slice(0, n).map(a => a[2]);
}
function _rowsMore(table, shown, total) {
    const bar = document.createElement('div'); bar.className = 'cost-task-more';
    const note = document.createElement('span'); note.className = 'cost-note'; note.textContent = `Showing ${shown.toLocaleString()} of ${total.toLocaleString()} agents`; bar.append(note);
    const more = document.createElement('button'); more.type = 'button'; more.className = 'btn'; more.textContent = `Show ${Math.min(PAGE_ROWS, total - shown).toLocaleString()} more`;
    more.addEventListener('click', () => { _shown[table] = shown + PAGE_ROWS; _rerender(table); });
    bar.append(more);
    return bar;
}

function _drawTable(container, table, columns, rows, empty, extra) {
    const st = _tables[table] || (_tables[table] = tableState());
    if (!st.sort) st.sort = { key: 'cost_usd', dir: 'desc' };
    _drawn[table] = { container, columns, rows, empty, extra, phone: isPhoneLayout() };
    if (!rows.length) { emptyState(container, empty || _noData(), 'empty-state'); return; }
    const paged = extra && extra.paged ? _topRows(rows, columns, st.sort, _shown[table] || PAGE_ROWS) : rows; // By agent: 5.2k nodes drawn for 300 rows (#24406): the first 50 by the table's own sort, Show more adds 50
    const t = dataTable({ rowModes: 'numeric', label: TABLE_TITLES[table], rowKey: r => rows.indexOf(r), state: st, fold: 'labeled', bare: true, scroll: true, ...phoneOneLine(columns.map((c, i) => (i > 1 && c.key !== 'details' && c.drop == null ? { ...c, drop: 100 - i } : c)), ['cost_usd'], PHONE_LEAD[table]), ...extra, rows: paged });
    const after = (extra && extra.after && extra.after()) || (extra && extra.paged && paged.length < rows.length ? _rowsMore(table, paged.length, rows.length) : null); // a note and Show more under the table (By task, #24405)
    container.replaceChildren(V.card(CARD_TITLES[table] || TABLE_TITLES[table], { info: null }, ...[t.el, after].filter(Boolean))); // the table in its own card under the chart, titled as the mock does (Agents)
    if (SERIES_VIEWS[table]) _drawSeries(table); // the line under the chart compares its total with these rows
}

function _renderProviderTable(rows) {
    const total = rows.reduce((n, r) => n + (r.cost_usd || 0), 0);
    rows.forEach(r => { r.cost_pct = total > 0 ? (r.cost_usd || 0) / total : 0; });
    _rawData.provider = rows;
    const container = document.getElementById('cost-by-provider');
    if (!container) return;
    const filtered = _applyColFilters(rows, 'provider', { agent_type: r => r.agent_type || '' });
    _drawTable(container, 'provider', [
        _textCol('provider', 'agent_type', 'Provider', r => r.agent_type || '', { cell: _swatched('provider', r => r.agent_type || '') }),
        _numCol('requests', 'Requests', r => r.requests || 0, String),
        _tokCol('input_tokens', 'New input tokens'), _tokCol('output_tokens', 'Output'), ..._cacheCols(),
        _costCol(rows), _shareCol(),
    ], filtered, null, _seriesOpts('provider'));
}

function _renderModelTable(rows) {
    const modelTotal = rows.reduce((n, r) => n + (r.cost_usd || 0), 0);
    rows.forEach(r => { r.cost_pct = modelTotal > 0 ? (r.cost_usd || 0) / modelTotal : 0; });
    _rawData.model = rows;
    const container = document.getElementById('cost-by-model');
    if (!container) return;
    const filtered = _applyColFilters(rows, 'model', { model: r => r.model || '', agent_type: r => r.agent_type || '' });
    _drawTable(container, 'model', [
        _textCol('model', 'agent_type', 'Provider', r => r.agent_type || '', { cell: _swatched('model', r => r.agent_type || '') }),
        _textCol('model', 'model', 'Model', r => r.model || '', { title: r => r.model_id || '' }),
        _numCol('requests', 'Requests', r => r.requests || 0, String),
        _tokCol('input_tokens', 'New input tokens'), _tokCol('output_tokens', 'Output'), ..._cacheCols(),
        _costCol(rows), _shareCol(),
    ], filtered, null, _seriesOpts('model'));
}


/** Usage by thinking level (#4969). "Not reported" is the usage whose turn recorded no level (a CLI that writes none, or from before it was tracked):
 *  never the level an agent was launched with. "Thinking" is the tokens the CLI reported for thinking, shown apart: it is not added to any total. */
function _renderThinkingTable(rows) {
    if (_team()) { // the levels are kept by hour, provider and model, with no team (#21111): a team's usage is not shown as all "Not reported"
        _rawData.thinking = [];
        const host = document.getElementById('cost-by-thinking');
        if (host) emptyState(host, 'Thinking levels are counted for the whole computer, not per team. Choose All teams to see them.', 'empty-state');
        return;
    }
    const total = rows.reduce((n, r) => n + (r.cost_usd || 0), 0);
    rows.forEach(r => { r.cost_pct = total > 0 ? (r.cost_usd || 0) / total : 0; });
    _rawData.thinking = rows;
    const container = document.getElementById('cost-by-thinking');
    if (!container) return;
    const filtered = _applyColFilters(rows, 'thinking', { agent_type: r => r.agent_type || '', model: r => r.model || '', level: r => r.level || '' }); // the three filter buttons of the headings (#5042: they opened nothing)
    _drawTable(container, 'thinking', [
        _textCol('thinking', 'agent_type', 'Provider', r => r.agent_type || ''),
        _textCol('thinking', 'model', 'Model', r => r.model || '', { sortValue: r => (r.model_id ? r.model : 'zzzz Not reported'), title: r => r.model_id || '' }), // after the named models when ascending
        _textCol('thinking', 'level', 'Thinking level', r => r.level || '', { sortValue: r => (r.level_key ? r.level : 'zzzz Not reported') }), // after the named levels when ascending (localeCompare puts '~' first)
        _numCol('requests', 'Calls', r => r.requests || 0, v => (v ? String(v) : '–')),
        _tokCol('input_tokens', 'New input tokens'), _tokCol('output_tokens', 'Output'), ..._cacheCols(),
        _numCol('thinking_tokens', 'Thinking', r => r.thinking_tokens, v => (v === null ? '–' : compactFigure(v)), { sortValue: r => r.thinking_tokens || 0 }),
        _costCol(rows), _shareCol(),
    ], filtered, null, { quiet: r => !r.level_key }); // the usage with no thinking level recorded (#4969) is not a level: quieter than the rows that are
}

function _renderAgentTable(rows) {
    _rawData.agent = rows;
    const container = document.getElementById('cost-by-agent');
    if (!container) return;
    const nameOf = r => r.display_name || r.agent_name || '';
    const filtered = _applyColFilters(rows, 'agent', { agent_name: nameOf, board_name: r => r.board_name || '', folder: r => r.folder || '' });
    const start = r => r.launched_at || r.first_seen, end = r => r.stopped_at || r.last_seen;
    const span = r => { const a = Date.parse(start(r)), b = end(r) ? Date.parse(end(r)) : Date.now(); return Number.isFinite(a) && Number.isFinite(b) ? b - a : -1; };
    // a name opens the live agent, or the ended one's history (the mouse over a row draws its cost over its turns)
    const nameCell = r => {
        const session = _findSession(r.session_id);
        const name = r.display_name || (session && session.display_name) || r.agent_name || r.session_id || '—';
        if (session) return dtLink(name, () => { window.switchNavTab('agents'); window.selectLiveSession(session.name, session.agent_type, session.session_id); });
        if (!r.session_id) return name;
        const wrap = document.createElement('span');
        wrap.append(dtLink(name, () => { window.switchNavTab('history'); window.selectHistorySession(r.session_id); }));
        if (r.is_live === false) wrap.append(document.createTextNode(' (ended)'));
        return wrap;
    };
    _drawTable(container, 'agent', [
        _textCol('agent', 'agent_name', 'Agent', nameOf, { cell: _swatched('agent', nameCell) }),
        _costCol(rows), // right after the name: eleven columns do not all fit a desktop page, and Cost is the figure the page is opened for (#7719)
        _textCol('agent', 'board_name', 'Team', r => r.board_name || '', { cell: r => (r.board_name ? keyLabel(r.board_name) : '—'), tone: 'secondary' }), // the key's label (#3536)
        _textCol('agent', 'folder', 'Folder', r => r.folder || '', { cell: r => r.folder || '—', title: r => r.working_dir || r.folder || '', tone: 'secondary', drop: 1 }), // Folder and Launched give way first: the mock's Agents card shows Agent, Cost, Team, Duration, Requests, Details (task #24410)
        { key: 'first_seen', label: 'Launched', sort: true, sortValue: r => start(r) || '', cell: r => _formatTime(start(r)), tone: 'secondary', drop: 2 },
        _numCol('duration', 'Duration', span, () => '', { cell: r => _formatDuration(start(r), end(r)) }),
        _numCol('requests', 'Requests', r => r.requests || 0, String),
        _numCol('context_pct', 'Context used', r => (r.context_pct == null ? -1 : r.context_pct), () => '', { cell: r => (r.context_pct == null ? '–' : `${r.context_pct}%`), title: r => (r.context_pct == null ? 'Only a running agent has a context used' : `${r.context_pct}% of its model\'s context window`) }), // a running agent's, next to its cost (#10272)
        _tokCol('input_tokens', 'New input tokens'), _tokCol('output_tokens', 'Output'), ..._cacheCols(),
        { key: 'details', label: 'Details', tone: 'secondary', cell: r => { const b = dtLink('Charts', () => agentDetail.openAgent(r, document.getElementById('cost-time-range')?.value || 'day')); b.setAttribute('aria-label', `Charts for ${r.display_name || r.agent_name || 'agent'}`); return b; } }, // one agent over the range (#7930)
    ], filtered, _noData(), { ..._seriesOpts('agent'), paged: true, onSort: () => { _shown.agent = PAGE_ROWS; _rerender('agent'); } });
}

// Cached tasks for click-to-detail
let _costTaskCache = [];

function _showCostTaskDetail(taskId) {
    const task = _costTaskCache.find(t => t.id === taskId);
    const board = task && task.board_id || state.selectedTeam;
    if (board) openTask(board, taskId); // the task's own page on its team's page (#7644)
}

/** Tasks claimed or finished in this range; unstamped tasks remain visible. Every projected cursor page is read. */
/** The page bar's Team select (#21037): "" is every team. The token-usage reads carry it as team=<board> (a team no row names answers empty, never everything); By team keeps its own read and shows the team's row. */
const _team = () => document.getElementById('cost-team')?.value || '';
const _withTeam = url => { const t = _team(); return t && !url.includes('/by-team') ? `${url}${url.includes('?') ? '&' : '?'}team=${encodeURIComponent(t)}` : url; };
const _readTeam = (url, opts) => readNow(_withTeam(url), opts);
const _teamRows = rows => (_team() ? (rows || []).filter(r => r.board_name === _team()) : rows || []);

/** The cost no task carries (an agent between tasks, chats, the Operator's own sessions): the page's total less what the tasks add up to, as a row of its own so the table's rows agree with Total cost (walk 80). */
function _untaskedRow(spent) {
    const left = _costTotal - spent; // spent: what the range's tasks add up to (the server's total over every task, not the page)
    // Over: a task that began before the range counts in full (its cost is not split by day), so the tasks can add up to more than the range's Total. A negative row says so and keeps the rows adding up to the Total, instead of hiding the rest (#17827).
    if (left <= -0.005) return { id: 0, untasked: true, title: 'Earlier spend of tasks begun before this range', cost_usd: left };
    return left >= 0.005 ? { id: 0, untasked: true, title: 'Not on a task', cost_usd: left } : null;
}

/** The first read and each refresh of the two tables: one page of the range's tasks and the goals of all of them (#24405). */
let _taskLimit = TASK_PAGE, _taskData = null, _taskSince = ''; // the rows asked for (Show more adds a page), the last answer, the range's query it was read for
const _taskFilters = () => ({ assigned_to: [...(_colFilters['task:assigned_to'] || [])], priority: [...(_colFilters['task:priority'] || [])] });
const _taskReadOpts = query => ({ query, filters: _taskFilters(), sort: (_tables.task && _tables.task.sort) || { key: 'cost_usd', dir: 'desc' }, limit: _taskLimit });
function _readTaskCosts(query) { _taskSince = query; return readTaskCosts(_readTeam, _taskReadOpts(query)); }
async function _refreshTaskTables() { try { _showTaskCosts(await _readTaskCosts(_taskSince)); } catch (e) { console.error('[cost-dashboard] tasks:', e); } }
function _showTaskCosts(data) {
    _taskData = data;
    const f = data.filters || {};
    _rawData.task = [...(f.assigned_to || []).map(a => ({ assigned_to: a, priority: '' })), ...(f.priority || []).map(p => ({ assigned_to: '', priority: p }))]; // the values each column filter offers: every one of the range, not of the page
    _renderTaskTable(data);
    _renderGoalTable(data);
}

function _renderTaskTable(data) {
    const container = document.getElementById('cost-by-task');
    if (!container) return;

    const tasks = data.tasks || [];
    _costTaskCache = tasks;
    const rest = _untaskedRow((data.totals && data.totals.cost_usd) || 0), shown = rest && !Object.values(_colFilters).some(f => f && f.size) ? _withRest(tasks, rest) : tasks; // a filtered table is a part of the tasks: no rest row beside it
    const STATUS = { completed: 'Done', in_progress: 'In progress', skipped: 'Skipped' };
    const span = t => { const a = Date.parse(t.claimed_at); if (!Number.isFinite(a)) return -1; const b = t.completed_at ? Date.parse(t.completed_at) : Date.now(); return b - a; };
    const st = _tables.task || (_tables.task = tableState());
    _drawTable(container, 'task', [
        { key: 'title', label: 'Task', primary: true, sort: true, sortValue: t => t.title || '', cell: t => t.title || '', width: 'grow' },
        _costCol(shown), // second, so a tablet keeps it: the last columns are the first to go (walk 80)
        { key: 'id', label: 'ID', sort: 'number', firstDir: 'desc', sortValue: t => t.id || 0, cell: t => (t.untasked ? '' : `#${t.id}`), tone: 'tertiary' },
        { key: 'status', label: 'Status', sort: true, sortValue: t => t.status || '', cell: t => (t.untasked ? '' : chip(STATUS[t.status] || 'Waiting', `status-${String(t.status || 'pending').replace('_', '-')}`)), tone: 'secondary' },
        _textCol('task', 'assigned_to', 'Agent', t => t.assigned_to || '', { cell: t => (t.untasked ? '' : avatar(t.assigned_to, t.assigned_to || '—')), tone: 'secondary' }),
        _textCol('task', 'priority', 'Priority', t => t.priority || 'medium', { cell: t => (t.untasked ? '' : tag(t.priority || 'medium')), tone: 'secondary', firstDir: 'asc' }),
        { key: 'claimed_at', label: 'Start time', sort: true, sortValue: t => t.claimed_at || '', cell: t => (t.claimed_at ? _formatTime(t.claimed_at) : '—'), tone: 'secondary' },
        _numCol('duration', 'Duration', span, () => '', { cell: t => (t.untasked ? '' : _formatDuration(t.claimed_at, t.completed_at)) }),
        _tokCol('input_tokens', 'New input tokens'), _tokCol('output_tokens', 'Output'), ..._cacheCols(),
    ], shown, 'No task costs in this range yet. They appear once an agent has worked on a board task.', {
        rowKey: t => t.id, open: t => { if (t.untasked) return; _showCostTaskDetail(t.id); }, rowName: t => t.title || '',
        onSort: (key, dir) => { st.sort = { key, dir }; _taskLimit = TASK_PAGE; _refreshTaskTables(); }, // the server sorts all the tasks of the range, not the page (#24405)
        after: () => _taskMore(data),
    });
}

/** The cost no task carries is one more row: under the cost sort it stands where its cost puts it among the page's rows (the largest cost is first, as it was when the page sorted every task), else at the end. */
function _withRest(tasks, rest) {
    const sort = (_tables.task && _tables.task.sort) || { key: 'cost_usd', dir: 'desc' };
    if (sort.key !== 'cost_usd') return [...tasks, rest];
    const at = tasks.findIndex(t => (sort.dir === 'asc' ? (t.cost_usd || 0) > rest.cost_usd : (t.cost_usd || 0) < rest.cost_usd));
    return at < 0 ? [...tasks, rest] : [...tasks.slice(0, at), rest, ...tasks.slice(at)];
}

/** Under By task: how many of the range's tasks are drawn, and Show more for the next page. */
function _taskMore(data) {
    const matching = data.matching || 0, shown = (data.tasks || []).length;
    if (!matching) return null;
    const bar = document.createElement('div');
    bar.className = 'cost-task-more';
    const note = document.createElement('span');
    note.className = 'cost-note';
    note.textContent = `Showing ${shown.toLocaleString()} of ${matching.toLocaleString()} tasks`;
    bar.append(note);
    if (data.has_more) {
        const more = document.createElement('button');
        more.type = 'button'; more.className = 'btn';
        more.textContent = `Show ${Math.min(TASK_PAGE, matching - shown).toLocaleString()} more`;
        more.addEventListener('click', () => { more.disabled = true; _taskLimit += TASK_PAGE; _refreshTaskTables(); });
        bar.append(more);
    }
    return bar;
}

/** By goal: the tasks' cost added up per goal, the tasks of no goal together, and the cost no task carries. */
/** The rows of By goal for the tasks of the range: the tasks' cost added up per goal, the tasks of no goal together, and the cost no task carries (the page's table and the Export CSV draw the same rows). */
function _goalRows(goals, rest) {
    const rows = (goals || []).map(g => ({ id: g.id || 0, title: g.id ? (g.title || `Goal ${g.id}`) : 'Tasks with no goal', tasks: g.tasks || 0, cost_usd: g.cost_usd || 0, input_tokens: g.input_tokens || 0, output_tokens: g.output_tokens || 0, cache_read_tokens: g.cache_read_tokens || 0, cache_write_tokens: g.cache_write_tokens || 0 })); // the server added the range's tasks up per goal (#24405)
    if (rest) rows.push({ id: -1, title: rest.title, tasks: 0, cost_usd: rest.cost_usd, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, untasked: true });
    return rows;
}

function _renderGoalTable(data) {
    const container = document.getElementById('cost-by-goal');
    if (!container) return;
    const rows = _goalRows(data.goals, _untaskedRow((data.totals && data.totals.cost_usd) || 0));
    _drawTable(container, 'goal', [
        { key: 'title', label: 'Goal', primary: true, sort: true, sortValue: g => g.title || '', cell: g => g.title, width: 'grow' },
        _costCol(rows),
        _numCol('tasks', 'Tasks', g => g.tasks, g => (g ? String(g) : '')),
        _tokCol('input_tokens', 'New input tokens'), _tokCol('output_tokens', 'Output'), ..._cacheCols(),
    ], rows, 'No goal costs in this range yet. They appear once an agent has worked on a board task.', { rowKey: g => g.id, rowName: g => g.title || '' });
}

/** Export CSV (#21021): the chooser; the file is built from the rows the By task and By goal tables draw now, for the page's range and the Team select (a team's tasks, with the cost no task carries of that team's own total). */
export async function _openCostExport() {
    const { openExportDialog, taskCsv, goalCsv } = await importOnce('./cost_export.js');
    const team = document.getElementById('cost-team')?.value || '';
    const model = async by => { // the whole range, not the page on screen: the task export reads every page of it (#24405)
        const data = by === 'goal' ? _taskData || { goals: [], totals: {} } : await readAllTaskCosts(_readTeam, { query: _taskSince, filters: _taskFilters() });
        const rest = _untaskedRow((data.totals && data.totals.cost_usd) || 0);
        return { csv: by === 'goal' ? goalCsv(_goalRows(data.goals, rest)) : taskCsv(data.tasks, rest) };
    };
    const view = _currentView() || 'overview', w = _win();
    if (view !== 'overview') { const { exportViewCsv } = await importOnce('./cost_export.js'); exportViewCsv({ view, title: document.getElementById('cost-view-title')?.textContent || view, period: w.custom ? `${P.period().from}_${P.period().to}` : _period(), team }); return; } // another view: the tables it shows, as they are (task #24395)
    openExportDialog({ period: w.custom ? `${P.period().from}_${P.period().to}` : _period(), words: w.custom ? w.label : '', team, model });
}

// ── Live Indicator ───────────────────────────────────────────

function _flashLiveIndicator() {
    const el = document.getElementById('cost-live-indicator');
    if (!el) return;
    el.classList.add('cost-live-flash');
    const at = document.getElementById('cost-live-text'); // the word says what happened, not that something is "live": when the figures were last read (#10740)
    if (at) at.textContent = `Updated ${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    setTimeout(() => el.classList.remove('cost-live-flash'), 1000);
}

// ── Cumulative Spend Chart ───────────────────────────────────

let _spendBuckets = [], _spendDrawnW = 0, _spendWatch = null, _spendEach = false; // _spendEach: the card shows each interval's spend, not the running total (task #24410)

/** The chart is drawn at the card's inside width, and again when that changes (the window, the sidebar): an svg drawn at a width measured once sat centred in a wider card, with an empty band beside it (#7712). */
function _watchSpendChart(container) {
    if (_spendWatch || typeof ResizeObserver !== 'function') return;
    _spendWatch = new ResizeObserver(() => { if (_spendBuckets.length >= 2 && _spendInnerWidth(container) !== _spendDrawnW) _renderSpendChart(_spendBuckets); });
    _spendWatch.observe(container);
}
function _spendInnerWidth(container) {
    const cs = getComputedStyle(container);
    return Math.max(0, Math.round(container.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0))); // 0 while the view is hidden (the padding alone is not a width)
}

let _costTotal = 0; // the page's Total cost, as the summary read it
function _renderSpendChart(buckets) {
    const container = document.getElementById('cost-spend-chart');
    if (!container) return;
    _spendBuckets = buckets;
    _watchSpendChart(container);

    if (buckets.length >= 2 && !buckets.some(b => (b.cumulative_cost || 0) > 0)) { emptyState(container, _noData('Nothing was spent in this range, so there is no line to draw.'), 'empty-state'); return; } // intervals but no spend: a flat line on an empty frame read as a broken chart (walk 51, #17152)
    if (buckets.length < 2) {
        const spent = _costTotal > 0 || (buckets[0]?.cumulative_cost || 0) > 0; // money was spent: it is all in one interval, so there is no line to draw, which is not "not enough data" (#10740)
        emptyState(container, spent ? 'All the spend so far is in one interval, so there is no line to draw yet. The total above is complete.' : _noData('Not enough data yet.'), 'empty-state'); // says what makes it appear (Beta Tester, #9955)
        return;
    }

    _spendDrawnW = _spendInnerWidth(container);
    const W = _spendDrawnW || 600; // hidden: a fallback, drawn again when the card has a width
    const H = 220;
    const PAD = { top: 12, right: 12, bottom: 28, left: 48 };
    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;

    const n = buckets.length;
    const hourly = n > 1 && Date.parse(buckets[1].bucket) - Date.parse(buckets[0].bucket) <= 3600000, each = _spendEach; // the card's switch (task #24410): Running total, or what each hour (day) cost
    const val = b => (each ? Number(b.cost_usd) || 0 : b.cumulative_cost || 0);
    const ax = series.moneyAxis(v => formatCost(v, { zeroAsTwo: true }), Math.max(...buckets.map(val)) || 1, 4), maxCost = ax.max; // round steps, short labels ($36, $1.2K): a label never outgrows the margin
    const slot = document.getElementById('cost-spend-show');
    if (slot) slot.replaceChildren(series.showSwitch('Spend over time shows', [['cum', 'Running total'], ['int', hourly ? 'Each hour' : 'Each day']], each ? 'int' : 'cum', k => { _spendEach = k === 'int'; _renderSpendChart(_spendBuckets); }));

    // Build polyline for the running total, or each interval's spend
    const points = buckets.map((b, i) => {
        const x = PAD.left + (i / (n - 1)) * plotW;
        const y = PAD.top + plotH - (val(b) / maxCost) * plotH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    // Area fill
    const areaPoints = [
        `${PAD.left.toFixed(1)},${(PAD.top + plotH).toFixed(1)}`,
        ...points,
        `${(PAD.left + plotW).toFixed(1)},${(PAD.top + plotH).toFixed(1)}`
    ];

    // Y-axis labels: five lines, as Cost by team beside it has (task #24410)
    const levels = ax.vals.map((v, g) => ({ v, t: ax.labels[g], y: PAD.top + plotH - (plotH * g) / 4 }));

    // X-axis labels (first, middle, last): a multi-day chart must distinguish dates, not repeat the same time.
    const span = Date.parse(buckets[n - 1].bucket) - Date.parse(buckets[0].bucket), multiDay = span > 86400000;
    const daily = buckets.every(b => /T00:00:00(\.0+)?Z$/.test(String(b.bucket))); // day buckets are UTC days: their date is the UTC one (#9511); hourly buckets are instants, dated in the browser's zone
    const formatBucketLabel = (b) => {
        try {
            const d = new Date(b);
            if (!multiDay && !daily && span >= 82800000) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); // a whole day: the same clock time at both ends needs its date (walk 80 #18)
            return multiDay ? d.toLocaleDateString(undefined, daily ? { month: 'short', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric' })
                : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        } catch { return ''; }
    };

    // The chart's text alternative: what it shows and where it ends (the tables below carry the detail) (#6432).
    const chartLabel = each ? `Spend ${hourly ? 'each hour' : 'each day'}: at most ${formatCost(Math.max(...buckets.map(val)), { zeroAsTwo: true })} in one of ${n} intervals` : `Cumulative spend: ${formatCost(buckets[buckets.length - 1].cumulative_cost || 0, { zeroAsTwo: true })} over ${n} intervals`;
    const svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="spend-chart-svg" role="img" aria-label="${escapeAttr(chartLabel)}">
        <!-- Grid lines -->
        ${levels.map(l => `<line class="cost-chart-grid" x1="${PAD.left}" y1="${l.y.toFixed(1)}" x2="${PAD.left + plotW}" y2="${l.y.toFixed(1)}" />`).join('')}
        <!-- Area + Line -->
        <polygon class="spend-area" points="${areaPoints.join(' ')}" />
        <polyline class="spend-line" points="${points.join(' ')}" />
        <!-- Dot on last point -->
        <circle class="spend-dot" cx="${points[points.length - 1].split(',')[0]}" cy="${points[points.length - 1].split(',')[1]}" r="3" />
        <!-- Y labels -->
        ${levels.map(l => `<text class="spend-label" x="${PAD.left - 8}" y="${(l.y + 4).toFixed(1)}" text-anchor="end">${l.v ? escapeAttr(l.t) : '$0'}</text>`).join('')}
        <!-- X labels -->
        <text class="spend-label" x="${PAD.left}" y="${H - 4}" text-anchor="start">${formatBucketLabel(buckets[0].bucket)}</text>
        <text class="spend-label" x="${PAD.left + plotW / 2}" y="${H - 4}" text-anchor="middle">${formatBucketLabel(buckets[Math.floor(n / 2)].bucket)}</text>
        <text class="spend-label" x="${PAD.left + plotW}" y="${H - 4}" text-anchor="end">${formatBucketLabel(buckets[n - 1].bucket)}</text>
    </svg>`;

    container.innerHTML = svg;
}

// ── Sparklines in Summary Cards ──────────────────────────────

function _renderMiniSparkline(containerId, values, color) {
    const container = document.getElementById(containerId);
    if (!container || values.length < 2) {
        if (container) container.innerHTML = '';
        return;
    }

    const W = 96, H = 26;
    const max = Math.max(...values) || 1;
    const n = values.length;

    const points = values.map((v, i) => {
        const x = (i / (n - 1)) * W;
        const y = H - (v / max) * (H - 2) - 1;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    container.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
        <polyline fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" points="${points.join(' ')}" />
    </svg>`;
}

function _cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function _renderSparklines(buckets) {
    if (buckets.length < 2) return;
    // Total cost's line alone (task #24410, the approved mock): the other tiles are a label, a figure and its change; one colour (--viz-1), a tile line is one metric alone (#15841)
    _renderMiniSparkline('cost-spark-cost', buckets.map(b => b.cumulative_cost), _cssVar('--viz-1'));
}

// ── Burn Rate ────────────────────────────────────────────────

export function _renderBurnRate(buckets, periodHours) {
    const el = document.getElementById('cost-burn-rate');
    if (!el || buckets.length === 0) return;
    const totalCost = buckets[buckets.length - 1].cumulative_cost || 0;
    if (totalCost === 0 || periodHours === 0) {
        el.textContent = '$0.00/hr';
        return;
    }
    const firstTime = new Date(buckets[0].bucket).getTime();
    const lastTime = new Date(buckets[buckets.length - 1].bucket).getTime();
    const rawHours = (lastTime - firstTime) / 3600000;
    if (rawHours < 1) { // retain main's short-data-span rule (walk 80 #17)
        el.textContent = formatCost(totalCost, { zeroAsTwo: true }) + ' so far';
        el.title = 'Less than an hour of data in this range, so there is no hourly rate yet';
        return;
    }
    const hours = Math.max(periodHours, 1); // the hours of the range chosen: five minutes of work in a day is a small rate, not the cost of the day read as one hour (#19191: $1.13/hr on a 24 h range)
    el.title = `${formatCost(totalCost, { zeroAsTwo: true })} over the ${hours === 1 ? 'hour' : `${hours} hours`} of this range`;
    el.textContent = totalCost === 0 ? '$0.00/hr' : formatCost(totalCost / hours, { zeroAsTwo: true }) + '/hr';
}

// ── Team Table ───────────────────────────────────────────────

function _renderTeamTable(teams) {
    _rawData.team = teams;
    const container = document.getElementById('cost-by-team');
    if (!container) return;
    const filtered = _applyColFilters(teams, 'team', { board_name: t => t.board_name || '(no team)' });
    const total = teams.reduce((n, t) => n + (t.cost_usd || 0), 0) || 1;
    _drawTable(container, 'team', [
        _textCol('team', 'board_name', 'Team', t => t.board_name || '', { cell: _swatched('team', t => (t.board_name ? keyLabel(t.board_name) : '(no team)')) }), // keyLabel is the team's name: the rows' board_label was handed to it when they arrived (#10936)
        _numCol('num_agents', 'Agents', t => t.num_agents || 0, String),
        _tokCol('input_tokens', 'New input tokens'), _tokCol('output_tokens', 'Output'), ..._cacheCols(),
        _costCol(teams), _shareBarCol(total),
    ], filtered, null, _seriesOpts('team'));
}

// ── Branch Table ────────────────────────────────────────────

/** A pull request's number, linked to it when the repository's address is known. */
function _prCell(prNumber, remoteURL) {
    if (!prNumber) return '—';
    if (!remoteURL) return `#${prNumber}`;
    let base = remoteURL.replace(/\.git$/, '');
    if (base.startsWith('git@')) {
        const parts = base.split(':');
        if (parts.length === 2) base = 'https://' + parts[0].slice(4) + '/' + parts[1];
    }
    const a = document.createElement('a'); a.href = `${base}/pull/${prNumber}`; a.target = '_blank'; a.rel = 'noopener'; a.textContent = `#${prNumber}`;
    return a;
}

function _renderBranchTable(branches) {
    _rawData.branch = branches;
    const container = document.getElementById('cost-by-branch');
    if (!container) return;
    const branchName = b => (b.repo_name && b.branch ? `${b.repo_name} : ${b.branch}` : b.branch) || '';
    const filtered = _applyColFilters(branches, 'branch', {
        branch: b => branchName(b) || '(unknown)',
        board_name: b => b.board_name || '(no team)',
    });
    const total = branches.reduce((n, b) => n + (b.cost_usd || 0), 0) || 1;
    _drawTable(container, 'branch', [
        _textCol('branch', 'branch', 'Branch', branchName, { cell: b => branchName(b) || '(unknown)' }),
        _textCol('branch', 'board_name', 'Team', b => b.board_name || '', { cell: b => (b.board_name ? keyLabel(b.board_name) : '—'), tone: 'secondary' }),
        _numCol('pr_number', 'PR', b => b.pr_number || 0, () => '', { cell: b => _prCell(b.pr_number, b.remote_url) }),
        _numCol('num_agents', 'Agents', b => b.num_agents || 0, String),
        _tokCol('input_tokens', 'New input tokens'), _tokCol('output_tokens', 'Output'), ..._cacheCols(),
        _costCol(branches), _shareBarCol(total),
    ], filtered);
}
