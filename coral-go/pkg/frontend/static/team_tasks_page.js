/* The team page's Tasks tab and a task's page (#7453): the right panel's Tasks tab moves here. The tab is a table of the whole team's tasks (Task, State, Assigned to, Goal, Priority) under filter chips with counts; a row's title opens the
 * task's own page (state, who, goal as a link, priority, description, when it started and ended), with a back link to the Tasks list and a pinned bar. Everything drawn is built with the DOM and
 * textContent: titles, bodies and names are written by agents. The task's own actions (Edit, Complete, Cancel, Publish, Nudge) stay in the task dialog for now ("Task actions"): they move onto this page with the Tasks build. Lazy: team_page.js imports it. */
import { boardFetch, pathId, serverUrl, splitKey, inTeam, keyLabel } from './server_base.js';
import { browserLocal } from './safe_storage.js';
import { pollEvery } from './overload.js';
import { whenText } from './when_text.js';
import { importOnce } from './import_once.js';
const { numbered } = await importOnce('./goal_task_words.js');
const { stateChip, el } = await importOnce('./team_table.js'); // lazy: its failure is retried
const { statusWord, isBacklog } = await importOnce('./backlog_word.js'); // Backlog (#22048): lazy, the start bundle stays net zero
const DT = await importOnce('./data_table.js'); // the one table (#7743)
const { agentLink } = await importOnce('./agent_link.js'); // an agent's name is one shared helper (#12182)
const { agentCopyButton } = await importOnce('./agent_copy_button.js'); // the robot (#15063)
const TV = await importOnce('./tasks_view.js'); // the one Tasks view: the other lists are drawn by tasksTable
const TR = await importOnce('./team_tasks_rows.js'); // the team's Tasks list: rows of the shared library
const { keepPlace } = await importOnce('./keep_place.js'); // the reader's place across a redraw (task #26990)
const TB = await importOnce('./task_bulk.js'); // what the selection bar does to the selected tasks
const { toolbarToggle } = await importOnce('./toolbar_toggle.js');
const FM = await importOnce('./filter_menu.js'); // the one filter control (task #24554)
const P = await importOnce('./people.js'); // who made each task and who acted last (task #25367): the Person filter
const Toolbar = await importOnce('./team_toolbar.js'); // the one toolbar of the team tabs (#7717)
import { loadStyles } from './lazy_styles.js';
await loadStyles('team_tasks.css'); // the Tasks rows' few rules (task #22534); not at start (page_weight)
await loadStyles('phone_lists.css'); // the phone form of a team list (#12230); not at start (page_weight)
import { goalTitle, refreshGoalTitles, readGoal, readGoalChoices, noGoalLabel } from './task_goals.js';
import { statusClass } from './goal_words.js';
import { state } from './state.js';
const { jumpTarget } = await importOnce('./task_jump.js'); // lazy: its failure is retried (#14565)
const { linkArtifactRefsIn, linkedText } = await importOnce('./artifact_refs.js'); // a coral://artifacts/<hex> in a task's words is a link (#11416)
import { showToast } from './utils.js';
import { showConfirmModal } from './confirm_dialog.js';
import { foldWayBack } from './way_back.js';
await importOnce('./phone_detail_chrome.js');
const { taskPhrase } = await importOnce('./task_label.js');
const TF = await importOnce('./task_filters.js');
const { renderSafe } = await importOnce('./safe_markdown.js'); // the Inbox's renderer (DOM-built, no markup from text): a task reads the same on both pages
const { loadSafeMarkdown } = await importOnce('./vendor_loader.js');

const PAGE = 50;
const REREAD_PAGES = 5; // a refresh reads at most this many loaded pages again: a person who scrolled a big board to its end does not make 30 requests every 10 s (#9121); the pages beyond are dropped, Load more fetches them again
const { bucket, filterCounts, inFilter, filterPills, filterLabel } = TR; // the state pills, shared with a goal's Tasks tab (task #23710)
const PHONE = matchMedia('(max-width: 760px)'); // the team page's phone layout (team_page.css)
/** The empty page says what to do next: the New task button, and the team's Orchestrator when it has one (it makes the tasks the person asks for; #10371). */
function noTasksYet() {
    const orch = (state.liveSessions || []).some(s => inTeam(s, model.project) && /orchestrator/i.test(`${s.display_name || ''} ${s.board_job_title || ''}`));
    return `No tasks yet. Add one with New task${orch ? ', or tell the Orchestrator what you want' : ''}.`;
}
let phoneWatched = false, newTask = null, groupBtn = null; // one New task button, moved between the search row and the chips' row
const emptyQuery = () => ({ rows: [], phase: 0, cursor: '', total: null, doneTotal: 0, truncated: false, busy: false, error: '' });
// Hide completed (the old tab's toggle, same stored key): the Open chip, chosen until the person picks All; kept in this browser (#7453).
const HIDE_KEY = 'coral-hide-completed';
const newDt = () => { const d = DT.tableState(); d.sort = { key: 'updated', dir: 'desc' }; return d; }; // the Tasks list opens sorted by Updated, newest first (mock v4: Updated is the active head); a goal grouping keeps its goal order until the person picks a sort
const SORTS = [['updated', 'desc', 'Updated \u2193'], ['updated', 'asc', 'Updated \u2191'], ['task', 'asc', 'Task'], ['goal', 'asc', 'Goal'], ['agent', 'asc', 'Agent'], ['status', 'asc', 'Status']]; // a phone has no column heads: its Sort select (mock v4: "Sort: Updated \u2193")
const GROUP_KEY = 'coral-tasks-group'; // 'goal' groups the rows under goal heads; kept in this browser (mock v4: Group by, default None)
const startFilter = () => (browserLocal.get(HIDE_KEY) === 'false' ? 'all' : 'open');
const model = { person: '', group: browserLocal.get(GROUP_KEY) === 'goal' ? 'goal' : 'none', collapsed: new Set(), dt: newDt(), choices: null, project: '', filters: { ...TF.EMPTY }, q: emptyQuery(), seq: 0, moreLoaded: false, extraPages: 0, rows: [], cursor: '', totalOpen: null, totalDone: null, filter: startFilter(), loading: false, failed: '', loadingMore: false, moreFailed: '' };
let root = null, hooks = {};
const say = (t) => { const s = root && root.querySelector('.team-tasks-status'); if (s) { s.textContent = ''; s.textContent = t; } };
const btn = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };

async function readJson(path) {
    const r = await boardFetch(model.project, path);
    if (!r.ok) throw new Error(`${r.status}`);
    return r.json();
}

/** The description as the Inbox shows it (Markdown: bullets, not raw hyphens). The text is on screen as plain text first; the rendered DOM replaces it when the renderer is there, with the Inbox's link policy
 *  (an artifact link only when this server has it). A failure leaves the plain text, never markup. */
async function renderTaskText(host, text, project) {
    const { server, name } = splitKey(project);
    try {
        await loadSafeMarkdown().catch(() => {});
        let opts;
        try { const { artifactLinkPolicy } = await importOnce('./inbox_coral.js'); const policy = await artifactLinkPolicy(text, server); if (typeof policy === 'function') opts = { linkPolicy: policy }; } catch { /* links stay as the renderer's default has them */ }
        const { node, partial } = renderSafe(text, opts);
        if (partial || !host.isConnected) return; // the renderer did not load: the plain text stays; or the page was left
        node.classList.add('team-task-md'); linkArtifactRefsIn(node, { server });
        if (/(task|goal)\s+#\d/i.test(text)) (await importOnce('./chat_task_refs.js')).linkTaskRefs(node, name, server);
        if (host.isConnected) host.replaceWith(node);
    } catch { /* the plain text stays */ }
}

/** Read the first page: the first 50 open tasks (every open task when they fit, and then the first of the done ones); "Load more" continues the open tasks, then the done ones (#9121). A refresh reads again as many pages as were loaded. */
export async function loadTasks() {
    const project = model.project; if (!project) return;
    if (TF.isQuery(model.filters)) return loadQuery(); // a search, a filter or an order the default list does not have: the task query
    model.loading = !model.rows.length;
    if (model.loading) draw();
    try {
        const json = await readJson(`/tasks?limit=${PAGE}`);
        if (project !== model.project) return;
        let rows = Array.isArray(json && json.tasks) ? json.tasks : [];
        let cursor = typeof json.next_cursor === 'string' ? json.next_cursor : '';
        const depth = model.moreLoaded ? model.extraPages : 0, reread = Math.min(depth, REREAD_PAGES);
        for (let i = 0; i < reread && cursor; i++) { // the pages the person loaded are read again with the first, so an open task that finished does not stay open on screen
            const next = await readJson(`/tasks?limit=${PAGE}&cursor=${encodeURIComponent(cursor)}`);
            if (project !== model.project) return;
            const have = new Set(rows.map(t => t.id));
            rows = rows.concat((next.tasks || []).filter(t => !have.has(t.id)));
            cursor = typeof next.next_cursor === 'string' ? next.next_cursor : '';
        }
        if (depth > reread) model.extraPages = reread; // the pages beyond the cap are dropped (rows and cursor end at the last page read again): "Load more" fetches them again, and no stale row comes back (#9153)
        const wasOpen = new Set(model.rows.filter(t => bucket(t) !== 'done').map(t => t.id)); model.justDone = new Set(rows.filter(t => t.status === 'completed' && wasOpen.has(t.id)).map(t => t.id)); // a task that finished since the last read keeps its row in Open, marked Done, until the next read: Open's count leaves it out (#17692)
        model.rows = rows;
        (await importOnce('./inbox_row_tasks.js')).rememberTaskFacts(splitKey(project).server, rows);
        model.cursor = cursor;
        model.totalOpen = Number.isFinite(json.total_open) ? json.total_open : null;
        model.totalDone = Number.isFinite(json.total_completed) ? json.total_completed : null;
        model.failed = '';
        await refreshGoalTitles(project).catch(() => {});
        const shownOpen = TF.isQuery(model.filters) ? (model.totalOpen != null ? model.totalOpen : model.rows.filter(t => bucket(t) !== 'done').length) : counts().open; // the tab says what the list's Open says (#12248)
        state.teamTasksOpen = { team: String(project || ''), n: shownOpen }; // what the tab says too: the page's counts poll reads it (#12248)
        hooks.onCount?.(shownOpen);
    } catch (e) {
        if (project !== model.project) return;
        model.failed = `Tasks could not be read${e && e.message ? `: ${e.message}` : ''}`;
    }
    model.loading = false;
    draw();
}

async function loadMore() {
    if (TF.isQuery(model.filters)) return loadQuery({ append: true });
    if (!model.cursor || model.loadingMore) return;
    model.loadingMore = true; model.moreFailed = '';
    const before = model.rows.length;
    try {
        const json = await readJson(`/tasks?limit=${PAGE}&cursor=${encodeURIComponent(model.cursor)}`);
        const have = new Set(model.rows.map(t => t.id));
        model.rows = model.rows.concat((json.tasks || []).filter(t => !have.has(t.id)));
        model.cursor = typeof json.next_cursor === 'string' ? json.next_cursor : '';
        model.moreLoaded = true; model.extraPages++;
    } catch { model.moreFailed = 'More tasks could not be read.'; }
    model.loadingMore = false;
    draw();
    say(`${model.rows.length - before} more tasks`);
    const first = root && root.querySelectorAll('.ir-row[data-task-id]')[before];
    (first?.querySelector('.ir-name') || first)?.focus();
}

// ── search, filters and sort (#4744): with one on, the tasks come from the task query (the server matches every task of the board, not the loaded page); "Open first" is the open tasks, then the done ones ──

async function queryFetch(pairs) {
    const { server, name } = splitKey(model.project);
    const qs = new URLSearchParams(pairs.map(([k, v]) => [k, k === 'board' ? name : v])).toString();
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 20000);
    try {
        const r = await fetch(serverUrl(`/api/board/tasks?${qs}`, server), { signal: ctrl.signal });
        if (!r.ok) { const err = new Error(`task search failed: ${r.status}`); err.status = r.status; throw err; }
        return await r.json();
    } finally { clearTimeout(timer); }
}

async function loadQuery({ append = false, quiet = false } = {}) {
    const project = model.project, f = model.filters, ph = TF.phases(f), seq = ++model.seq;
    if (!append && !quiet) model.q = Object.assign(emptyQuery(), { busy: true }); else model.q.busy = true; // a quiet read (the refresh) keeps what is drawn until the answer replaces it
    model.q.error = ''; model.loading = !append && !quiet; model.loadingMore = append;
    if (!quiet) draw();
    const L = model.q;
    try {
        if (append) {
            let phase = L.phase;
            if (ph && phase === 0 && !L.cursor) phase = 1;
            const pairs = TF.toParams(f, project, { statuses: ph ? ph[phase] : null });
            if (phase === L.phase && L.cursor) pairs.push(['cursor', L.cursor]);
            const data = await queryFetch(pairs);
            if (seq !== model.seq) return;
            const seen = new Set(L.rows.map(t => t.id));
            L.rows = L.rows.concat((data.tasks || []).filter(t => !seen.has(t.id))); L.cursor = data.next_cursor || ''; L.phase = phase; L.truncated = L.truncated || !!data.truncated;
        } else if (ph) {
            const [open, done] = await Promise.all([queryFetch(TF.toParams(f, project, { statuses: ph[0] })), queryFetch(TF.toParams(f, project, { statuses: ph[1], limit: 1 }))]);
            if (seq !== model.seq) return;
            L.rows = open.tasks || []; L.cursor = open.next_cursor || ''; L.phase = 0; L.doneTotal = done.total ?? 0; L.total = (open.total ?? L.rows.length) + L.doneTotal; L.truncated = !!(open.truncated || done.truncated);
        } else {
            const data = await queryFetch(TF.toParams(f, project));
            if (seq !== model.seq) return;
            L.rows = data.tasks || []; L.cursor = data.next_cursor || ''; L.total = data.total ?? L.rows.length; L.truncated = !!data.truncated; L.phase = 0;
        }
        await refreshGoalTitles(project).catch(() => {});
    } catch (e) {
        if (seq !== model.seq) return;
        L.error = e && e.status === 400 ? 'This search can not be run. Change it and try again.' : 'Could not search the tasks. Try again.';
    } finally {
        if (seq === model.seq) { L.busy = false; model.loading = false; model.loadingMore = false; draw(); }
    }
}
const queryHasMore = () => !!model.q.cursor || (!!TF.phases(model.filters) && model.q.phase === 0 && model.q.doneTotal > 0);

let bar = null, barKey = '';
let filterBeforeSearch = null; // the pill the person had before a search started (#16743): restored when the search is cleared
function setFilters(next) {
    const hadQ = !!model.filters.q, hasQ = !!TF.clean(next).q;
    if (!hadQ && hasQ) { filterBeforeSearch = model.filter; model.filter = 'all'; }
    else if (hadQ && !hasQ && filterBeforeSearch != null) { model.filter = filterBeforeSearch; filterBeforeSearch = null; }
    model.filters = next;
    TF.saveFilters(model.project, next, browserLocal);
    hooks.onFilters?.(TF.toQuery(next)); // the address keeps them (#7782)
    loadTasks();
}
function ensureBar() {
    if (bar && barKey === model.project) return;
    barKey = model.project;
    bar = TV.tasksToolbar('team', setFilters, { onPanel: open => { try { browserLocal.set(`coral-list-bar-open:team-tasks:${model.project}`, open ? '1' : ''); } catch { /* the panel is shut next time */ } } });
    importOnce('./team_picker.js').then(m => m.enhanceTeamSelects(bar.node)); // the one team picker (task #26578)
    applyChoices();
    bar.setOpen(browserLocal.get(`coral-list-bar-open:team-tasks:${model.project}`) === '1');
}
// The Goal and Agent selects of the Filters panel (#7782): the goals of the board with their task counts (No goal first, the open goals, then the closed ones under their own heading) and the board's members. Read
// when the tab is shown and again when it is older than a minute; until then the selects offer only what the stored filters name.
const CHOICES_MS = 60000;
function applyChoices() {
    if (!bar) return;
    const c = model.choices, f = model.filters;
    const values = [TF.NO_GOAL], labels = { [TF.NO_GOAL]: c && c.noGoalOpen != null ? `${noGoalLabel} (${c.noGoalOpen})` : noGoalLabel }, groups = {}, names = new Map();
    if (c) for (const [list, group] of [[c.open, 'Open goals'], [c.closed, 'Closed goals']]) for (const g of list) { const v = String(g.id); values.push(v); labels[v] = `${g.title} (${g.tasks})`; groups[v] = group; names.set(g.id, g.title); }
    if (f.goal && !values.includes(f.goal)) { values.push(f.goal); labels[f.goal] = `Goal ${f.goal}`; } // a goal the stored filter names stays selectable until the goals are read
    TF.setGoalNames(names);
    bar.setOptions('goal', values, labels, groups);
    const agents = [...new Set([...(c ? c.members : []), ...rowsNow().map(t => t.assigned_to), f.assignee].filter(n => typeof n === 'string' && n))].sort();
    bar.setOptions('assignee', agents, {});
}
async function loadChoices() {
    const project = model.project;
    model.choicesAt = Date.now();
    try {
        const { fetchSubscribers } = await importOnce('./board_fetch.js');
        const [g, subs] = await Promise.all([readGoalChoices(project), fetchSubscribers(project).catch(() => [])]);
        if (project !== model.project || !g.ok) return;
        const list = Array.isArray(subs) ? subs : (subs && Array.isArray(subs.subscribers) ? subs.subscribers : []);
        model.choices = { ...g, members: list.map(s => s && s.subscriber_id).filter(n => typeof n === 'string' && n) };
        applyChoices(); draw();
    } catch { model.choicesAt = 0; /* the selects keep what they have; the next time the tab is shown reads again */ }
}
const rowsNow = () => (TF.isQuery(model.filters) ? model.q.rows : model.rows);

const counts = () => filterCounts(rowsNow(), TF.isQuery(model.filters) ? {} : { all: model.totalOpen != null && model.totalDone != null ? model.totalOpen + model.totalDone : null, done: model.totalDone });

function draw() { if (root) keepPlace(root, drawNow); } // new tasks arrive above the reader: the row being read stays put, and nothing moves under a finger (task #26990)
function drawNow() {
    const body = root && root.querySelector('.team-tasks-body'); if (!body) return;
    if (!phoneWatched) { phoneWatched = true; PHONE.addEventListener('change', () => draw()); }
    ensureBar();
    const a = document.activeElement;
    const held = a && body.contains(a) && !bar.node.contains(a) ? { filter: a.dataset.filter, task: a.dataset.taskId, cls: a.className, text: a.textContent } : null;
    for (const c of [...body.children]) if (c !== bar.node) c.remove();
    if (bar.node.parentElement !== body) body.prepend(bar.node);
    const query = TF.isQuery(model.filters), L = model.q, all = rowsNow(), failed = query ? L.error : model.failed;
    const c = counts();
    newTask = newTask || TV.newTaskButton();
    if (!newTask.querySelector('[aria-hidden]')) { const plus = document.createElement('span'); plus.setAttribute('aria-hidden', 'true'); plus.textContent = '+'; newTask.classList.add('tasks-new-btn'); newTask.replaceChildren(plus, ' Task'); } // "+ Task" at every width (mock v4); the plus is a glyph and the button's name stays New task (its aria-label, create_button_census)
    // The one toolbar line (#7717): the list bar's own row holds the search, the state pills (one compact select when they do not fit), the Filters icon and + Task at the right.
    // (the phone form of the toolbar is team_tasks.css: the state select keeps its words, mock v4; not phone_lists.css's icon-only select)
    Toolbar.adopt(bar.node.querySelector('.list-bar-search-row'), {
        pills: filterPills(model.filter, c, key => { model.filter = key; filterBeforeSearch = null; if (key === 'open' || key === 'all') browserLocal.set(HIDE_KEY, key === 'open' ? 'true' : 'false'); say(`${filterLabel(key)}: ${c[key]} tasks`); draw(); }),
        chips: TF.chips(model.filters).filter(c => c.key !== 'q').map(c => ({ label: c.label, aria: `Remove the filter: ${c.label}`, onRemove: () => { say(`Removed the filter: ${c.label}`); setFilters(TF.without(model.filters, c.key)); } })),
        action: newTask,
    });
    // No count line: the selected pill's number is the count of the table under it (it said every task read, 69, beside "Open 19"). Only a search that matched more than was read says so.
    if (query && L.total != null && L.total > all.length && all.length && !model.loading) body.append(el('p', 'goals-note team-count-line', `Showing ${all.length} of ${L.total}${L.truncated ? '+' : ''}`));
    if (failed) { const f = el('div', 'goals-failed'); f.setAttribute('role', 'alert'); f.append(el('span', null, failed), btn('btn btn-small', 'Retry', loadTasks)); body.append(f); }
    if (model.loading) body.append(el('p', 'goals-note', 'Loading tasks…'));
    else if (!all.length) { if (!failed) { const e = el('div', 'empty-state empty-state-tight'); const hasText = !!model.filters.q; e.append(el('p', 'empty-state-line', query && TF.isFiltered(model.filters) ? (hasText ? 'No tasks match this search.' : 'No tasks match these filters.') : noTasksYet())); if (query && TF.isFiltered(model.filters) && !hasText) e.append(btn('btn empty-state-action', 'Clear filters', () => setFilters(TF.EMPTY))); body.append(e); } }
    else {
        const peopleServer = splitKey(model.project).server;
        P.loadPeople(false, peopleServer); // at most once a minute; a new name redraws the list (coral:people)
        const behind = P.people(peopleServer).shared ? P.peopleIn(all, peopleServer) : [];
        if (model.person && !behind.some(b => b.person.key === model.person)) model.person = ''; // that person is not in this list now: everyone
        const shown = all.filter(t => inFilter(t, model.filter, model.justDone)).filter(t => P.isBehind(t, model.person));
        if (!shown.length) {
            const e = el('div', 'empty-state empty-state-tight'); e.append(el('p', 'empty-state-line', 'No tasks match this filter.'), btn('btn empty-state-action', 'Show all', () => { model.filter = 'all'; draw(); })); body.append(e);
        } else {
            const row = bar.node.querySelector('.list-bar-search-row');
            const phone = PHONE.matches, goalKey = t => String(t.goal_id || 0), grouped = !phone && model.group === 'goal' && shown.some(t => t.goal_id); // a phone has no Group by (mock v4)
            const ctx = rowCtx(), st = model.dt;
            const sortNow = grouped && !st.userSort ? null : st.sort;
            if (grouped && !st.userSort) shown.sort((a, b) => (Number(a.goal_id || 1e12) - Number(b.goal_id || 1e12)));
            const after = () => { st.selected.clear(); st.anchor = null; loadTasks(); };
            const tb = TR.taskBar(st, { contextKey: model.project, actions: TB.taskBulkActions(model.project, after), ...(phone ? { iconBar: true, clearLabel: 'Cancel' } : {}) }, () => { st.selected.clear(); st.anchor = null; st.confirming = -1; st.choices = null; draw(); });
            const mount = () => { tb.draw(); Toolbar.mountSelection(row, st.selected.size ? tb.bar : null); };
            const list = TR.taskRows(TR.sortTasks(shown, sortNow, ctx), { project: model.project, phone, st, ctx, sort: sortNow, onSort: (key, dir) => { st.sort = { key, dir }; st.userSort = true; draw(); }, onSelect: mount, open: task => hooks.openTask?.(task),
                openFiles: task => { hooks.openTask?.(task); importOnce('./task_artifacts_scroll.js', 'task files').then(m => m.scrollToTaskArtifacts(task.id)).catch(() => {}); },
                ...(grouped ? { group: task => ({ key: goalKey(task), id: task.goal_id || 0, label: task.goal_id ? goalTitle(model.project, task.goal_id) || `Goal ${task.goal_id}` : noGoalLabel }), collapsed: model.collapsed, onToggle: (key, open) => { open ? model.collapsed.delete(key) : model.collapsed.add(key); },
                    goalCount: key => { const mine = shown.filter(t => goalKey(t) === key); return { done: mine.filter(t => bucket(t) === 'done').length, total: mine.length }; } } : {}) });
            mount();
            row.querySelectorAll('.dt-select-toggle, .team-tb-group, .tasks-sort-select, .tasks-person-select').forEach(b => b.remove());
            if (behind.length >= 2) { // the Person filter (mock part 3): "Person: everyone", then each person behind a task in this list
                const items = [{ key: '', label: 'Everyone' }, ...behind.map(b => ({ key: b.person.key, label: b.person.name, count: b.n }))];
                newTask.before(FM.filterMenu('team-tasks-person', { name: 'Person', label: 'Filter by person', items: items.map(i => ({ ...i, key: i.key || 'all' })), current: model.person || 'all', onPick: v => { model.person = v === 'all' ? '' : v; draw(); }, wrapClass: 'tasks-person-select' }));
            }
            if (phone) { // mock v4's phone toolbar is one row: the state select, "Sort: Updated \u2193", + Task (no search, no Group by)
                const cur = `${(st.sort || {}).key}:${(st.sort || {}).dir}`; // the one filter control's make (task #24554): "Sort: Updated ↓", a menu, not a native select
                const pick = FM.filterMenu('team-tasks-sort', { name: 'Sort', label: 'Sort tasks', items: SORTS.map(([k, d, label]) => ({ key: `${k}:${d}`, label })), current: cur, onPick: v => { const [key, dir] = v.split(':'); st.sort = { key, dir }; st.userSort = true; draw(); }, wrapClass: 'tasks-sort-select' });
                newTask.before(pick);
            } else {
            groupBtn = groupBtn || toolbarToggle('Group by goal', model.group === 'goal', () => { model.group = model.group === 'goal' ? 'none' : 'goal'; browserLocal.set(GROUP_KEY, model.group); draw(); }, 'team-tb-group');
            groupBtn.classList.toggle('is-active', model.group === 'goal'); groupBtn.setAttribute('aria-pressed', String(model.group === 'goal')); newTask.before(groupBtn); }
            body.append(list, tb.live); // mock v4: phone cards keep the toolbar's side gutter
        }
        const openLeft = !query && !!model.cursor && model.totalOpen != null && model.rows.filter(t => bucket(t) !== 'done').length < model.totalOpen; // more open tasks than the pages loaded (#9121)
        if (query ? queryHasMore() : (model.cursor && (openLeft || model.filter === 'all' || model.filter === 'done'))) body.append(btn('btn goals-more', model.loadingMore ? 'Loading…' : (query ? 'Load more' : openLeft ? 'Load more open tasks' : 'Load more done tasks'), loadMore));
        if (model.moreFailed) { const f = el('div', 'goals-failed'); f.setAttribute('role', 'alert'); f.append(el('span', null, model.moreFailed)); body.append(f); }
    }
    bar.names([...new Set(all.map(t => t.assigned_to).filter(n => typeof n === 'string' && n))].sort().slice(0, 50)); // the names on screen, offered in the Agent field
    bar.set(model.filters, query ? { matched: L.total ?? all.length, all: L.total ?? all.length } : null);
    if (held) {
        const again = held.filter ? (body.querySelector(`.goals-chip[data-filter="${CSS.escape(held.filter)}"]`) || body.querySelector(`.filter-menu [data-filter="${CSS.escape(held.filter)}"]`)?.closest('.filter-menu')?.querySelector('.filter-menu-btn')) : held.task ? body.querySelector(`[data-task-id="${CSS.escape(held.task)}"]`) : [...body.querySelectorAll('button')].find(b => b.className === held.cls && b.textContent === held.text);
        (again || body.querySelector('.goals-chip[aria-pressed="true"]') || body.querySelector('.team-tb-filter > .filter-menu-btn'))?.focus({ preventScroll: true }); // a pick in the State menu (task #24554): focus goes back to its button
    }
}

const rowCtx = () => ({ goalLink: (id, run) => numbered(DT.link('', run), 'goal', id, goalTitle(model.project, id) || `Goal ${id}`), openTask: (t) => hooks.openTask?.(t), openGoal: (id) => hooks.openGoal?.(id), goalTitleOf: (id) => goalTitle(model.project, id) || `Goal ${id}`, noGoal: noGoalLabel });
const { doerOf, whoText, priorityWord } = TV; // the task's own page says the same words
const isDoneTask = (t) => t.status === 'completed';

/** Show the board's tasks in `host`. hooks: openTask(task), openGoal(id), onCount(openCount). */
// The tab keeps itself current (the old tab polled every 10 s): when the window comes back to the front, and on a slow read while it is on screen; a list the person paged further is left as it is.
let watching = false, reading = false;
function refresh() {
    if (!root || !root.isConnected || root.closest('[hidden]') || document.hidden || reading || !model.project) return;
    const query = TF.isQuery(model.filters);
    if ((query ? model.q.rows.length : model.rows.length) > PAGE * 2 || model.loading || model.loadingMore) return;
    reading = true;
    (query ? loadQuery({ quiet: true }) : loadTasks()).finally(() => { reading = false; });
}
function watch() {
    if (watching) return;
    watching = true;
    pollEvery(refresh, 15000);
    window.addEventListener('focus', refresh);
    document.addEventListener('coral:people', () => { if (model.project) draw(); }); // a name typed or a person new to this Coral: the marks and the Person filter follow
    document.addEventListener('coral:task-created', e => { // a task made from this page's New task is in the list at once, not at the next read
        if (!root || !root.isConnected || !model.project || (e.detail && e.detail.project !== model.project)) return;
        (TF.isQuery(model.filters) ? loadQuery({ quiet: true }) : loadTasks());
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}

export function showTasks(host, project, h = {}) {
    if (project !== model.project) { bar = null; Object.assign(model, { dt: newDt(), choices: null, project, filters: { ...TF.loadFilters(project, browserLocal), sort: 'open' }, q: emptyQuery(), rows: [], cursor: '', moreLoaded: false, extraPages: 0, totalOpen: null, totalDone: null, filter: startFilter(), loading: false, failed: '', loadingMore: false, moreFailed: '' }); if (TF.isQuery(model.filters)) model.filter = 'all'; }
    hooks = h;
    if (!model.choices || Date.now() - (model.choicesAt || 0) > CHOICES_MS) loadChoices();
    if (h.query) { model.filters = TF.fromQuery(h.query); if (TF.isQuery(model.filters)) model.filter = 'all'; } // an address with filters in it (a link): they are the view with every status shown, over what this browser kept (#16735)
    if (h.noGoal) { model.filters = TF.clean({ ...TF.EMPTY, goal: TF.NO_GOAL }); model.filter = 'open'; } // opened from the Goals table's "N tasks have no goal" row: exactly those tasks, the Goal filter's No goal, a chip that removes it (#7717, #7782)
    if (!host.dataset.built) {
        host.dataset.built = '1';
        const status = el('div', 'team-tasks-status sr-only'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
        host.replaceChildren(el('div', 'goals-page goals-table-page'));
        host.firstChild.append(status, el('div', 'team-tasks-body'));
    }
    root = host.firstChild;
    watch();
    draw();
    hooks.onFilters?.(TF.toQuery(model.filters)); // the address says what is on screen
    return loadTasks();
}

export function focusTaskRow(id) { const r = root && [...root.querySelectorAll('.ir-row[data-task-id]')].find(x => x.dataset.taskId === String(id)), b = r && (r.querySelector('.ir-name') || r); if (b) { b.focus(); return true; } return false; }

/** A task by id: the list's item when it is read, else the route's. */
export async function readTask(project, id, onMissing, onUnread) {
    const have = model.project === project ? model.rows.find(t => t.id === Number(id)) : null;
    // A read that throws or is answered 5xx is tried once more (#16403: a Windows runner's one dropped request left /tasks/77 with nothing on screen); only a 404 says the task is not there.
    let unread = false;
    for (let attempt = 0; attempt < 2; attempt++) try {
        unread = false;
        const r = await boardFetch(project, `/tasks/${pathId(id)}`);
        if (r.status >= 500 && attempt === 0) { await new Promise(res => setTimeout(res, 300)); continue; } // sleep-ok: one pause before the second read
        if (r.ok) {
            const task = await r.json();
            // A direct task mount has not loaded the team's list or its title cache.
            if (task.goal_id && !task.goal_title) {
                const goal = await readGoal(project, task.goal_id);
                if (goal?.title) task.goal_title = goal.title;
            }
            return task;
        }
        if (r.status === 404) onMissing?.(); // the task is not on this team (the address named one that is not there, #15295)
        if (r.status >= 500) unread = true;
        break;
    } catch { unread = true; if (attempt === 0) await new Promise(res => setTimeout(res, 300)); /* the list's item below */ } // sleep-ok: one pause before the second read
    if (unread && !have) onUnread?.(); // the read failed (not a 404) and the list has no copy: the caller says it could not be read (#16418)
    return have || null;
}

// ── a task's page ────────────────────────────────────────────────────────

function fact(dl, label, value) {
    if (value == null || value === '') return;
    dl.append(el('dt', null, label));
    const dd = el('dd'); if (value instanceof Node) dd.append(value); else dd.textContent = String(value);
    dl.append(dd);
}

/** Draw a task's page into `host`. ctx: { backLabel, onBack(), openGoal(id), project }. mode: 'view', 'edit' (the form), 'complete' (the completion form) or 'cancel' (the bar asks). */
/** "Follow-up of task #P: <title>" under a follow-up's state line (#7829): the parent's number at once (the task's own read carries workflow.parent_task_id), its title when the parent has been read; a link to the parent's page when the page can open one. */
function followUpOfLine(parentId, ctx) {
    const p = el('p', 'goals-note team-task-follow-up-of');
    const label = `#${parentId}`;
    const link = ctx.openTask ? el('button', 'team-link', label) : el('span', null, label);
    if (ctx.openTask) { link.type = 'button'; link.addEventListener('click', () => ctx.openTask({ id: parentId })); }
    p.append(document.createTextNode('Follow-up of task '), link);
    readTask(ctx.project, parentId).then(parent => { if (parent && parent.title && link.isConnected) link.textContent = `${label}: ${parent.title}`; }).catch(() => { /* the number alone */ });
    return p;
}

/** A task that cannot be read (deleted, or not this team's, #15198): the page says so and has its way back, not a blank panel. */
export function renderTaskGone(host, task, ctx) {
    host.replaceChildren(); host.setAttribute('aria-label', `Task ${task.id}`);
    const back = el('button', 'back-link goals-back'); back.type = 'button'; back.addEventListener('click', () => ctx.onBack());
    const arrow = el('span', 'goals-back-arrow', '←'); arrow.setAttribute('aria-hidden', 'true'); back.append(arrow, el('span', null, ` ${ctx.backLabel}`));
    const h = el('h2', 'goals-detail-title', `Task #${task.id} cannot be shown`); h.tabIndex = -1;
    host.append(el('div', 'goals-page team-task-page', ''));
    host.firstChild.append(back, h, el('p', 'goals-note', 'It may have been deleted, or it belongs to another team.')); h.focus();
}

export function renderTaskPage(host, task, ctx, mode = 'view') {
    host._taskConversation?.destroy({ keepDrafts: true });
    host._taskConversation = null;
    host.replaceChildren();
    host.setAttribute('aria-label', `Task ${task.id}`);
    const acts = { project: ctx.project, redraw: (t, m) => renderTaskPage(host, t || task, ctx, m), reload: (message) => reloadTask(host, task.id, ctx, message) };
    const back = el('button', 'back-link goals-back'); back.type = 'button'; back.hidden = !!ctx.hideBack;
    const arrow = el('span', 'goals-back-arrow', '←'); arrow.setAttribute('aria-hidden', 'true');
    back.append(arrow, el('span', null, ` ${ctx.backLabel}`));
    back.addEventListener('click', () => ctx.onBack());
    const page = el('div', 'goals-page goals-table-page team-task-page');
    const h = el('h2', 'goals-detail-title', taskPhrase(task.id, task.title, '')); h.tabIndex = -1; h.id = 'team-task-title';
    if (task.version > 1) { const edited = el('span', 'text-muted-sm', ` edited, v${task.version}`); h.append(edited); }
 const word = statusWord(task, task.review_requested || (task.workflow && task.workflow.completion_review));
    const line = el('div', 'goals-detail-line'); line.append(stateChip(word, statusClass(word)));
    // what a queued task waits on, until it is claimed (#10200): the tasks it depends on while any is open, else the agent it is for (#10222)
    const openBlockers = (Array.isArray(task.blocked_by) ? task.blocked_by : []).filter(d => d && d.satisfied === false).map(d => (d.board_id && ctx.project && d.board_id !== ctx.project ? `${keyLabel(String(d.board_id))} #${Number(d.task_id)}` : `#${Number(d.task_id)}`)); // a blocker on another board names it (#10287)
    if ((task.status === 'pending' || task.status === 'blocked') && openBlockers.length) line.append(el('span', 'text-muted-sm', ` Waiting on ${openBlockers.join(', ')}.`));
    else if (task.status === 'pending' && task.assigned_to && isBacklog(task)) line.append(el('span', 'text-muted-sm', ' In the backlog: the assignee claims it by number.'));
    else if (task.status === 'pending' && task.assigned_to) { const w = el('span', 'text-muted-sm', ' Waiting for '); w.append(agentLink(task.assigned_to, { board: task.board_id || task.project || '' }), ' to pick it up.'); line.append(w); } // the assignee opens its chat (#12182)
    line.append(agentCopyButton('task', () => `Task #${task.id} (${String(task.title || '').replace(/\s+/g, ' ').trim().slice(0, 80)}): run coral-board task detail ${task.id}`));
    if (ctx.teamLink) {
        const links = el('div', 'goal-back-row'), teamLink = el('a', 'btn btn-small goal-team-link inbox-team-link', 'Open on team page');
        teamLink.href = ctx.teamLink; teamLink.setAttribute('data-route', '');
        teamLink.setAttribute('aria-label', `Open task ${task.id} on its team page`);
        links.append(back, teamLink, h); page.append(links, line); // the title is in the row: a phone puts the way back beside it (foldWayBack below), the team link on the line under (team_page.css)
    } else page.append(back, h, line);
    page.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !e.defaultPrevented && !e.target.closest('input, textarea, select, [contenteditable="true"]')) { e.preventDefault(); e.stopPropagation(); ctx.onBack(); }
    });
    const parentId = task.workflow && Number(task.workflow.parent_task_id);
    if (parentId > 0) page.append(followUpOfLine(parentId, ctx)); // a follow-up says which task it is the follow-up of (#7829)
    const bar = el('div', 'goals-pinbar');
    let focus = ctx.focusTarget ? ctx.focusTarget() : ctx.teamLink ? back : h; // the Inbox's page opens on its Back link: a ring round the title's plain words is never drawn (#7404)
    if (mode === 'edit') {
        const loading = el('p', 'goals-note', 'Loading the task’s form…'); page.append(loading, bar);
        foldWayBack(page, '.goals-back', '.goals-detail-title');
    host.append(page);
        bar.append(btn('btn', 'Cancel', () => acts.redraw(task, 'view')));
        importOnce('./team_task_actions.js').then(async (A) => {
            const form = await A.editForm(task, acts);
            if (!loading.isConnected) return; // another page was shown meanwhile
            loading.replaceWith(form.node); form.mount();
            bar.append(btn('btn btn-primary', 'Save', () => form.save()));
            form.node.querySelector('#task-edit-title')?.focus();
        }).catch(() => { loading.textContent = 'The form could not be shown. Go back and try again.'; });
        h.focus({ preventScroll: true });
        return;
    }
    const facts = factsOf(task, ctx); page.append(facts);
    if (task.status === 'review_pending') importOnce('./task_review_size.js').then(m => m.showReviewSize(ctx.project, task, facts, acts.reload)).catch(() => {}); // the size guard's warning goes above the facts, only on a change over the limit (#21027)
 if (task.version) { const versions = el('div', 'task-version-slot'); page.append(versions); importOnce('./task_versions.js').then(m => m.taskVersionHistory(ctx.project, task, acts.reload)).then(section => { if (versions.isConnected) versions.append(section); }).catch(() => {}); }
    if (task.body) { const b = el('div', 'team-task-body'), doc = Object.assign(el('pre', 'team-task-text'), { textContent: task.body }); linkArtifactRefsIn(doc, { server: ctx && ctx.project ? splitKey(ctx.project).server : undefined }); b.append(el('h3', 'goals-sub', 'Description'), doc); page.append(b); renderTaskText(doc, task.body, ctx.project); }
    const stepsAfter = page.lastElementChild; // its history with a person per step goes here, on a shared Coral only (task #25366); no placeholder, so an unshared page's markup is as it was
    importOnce('./task_steps_view.js').then(m => m.taskStepsSection(ctx.project, task)).then(section => { if (!section || !stepsAfter || !stepsAfter.isConnected) return; stepsAfter.after(section); const dd = section.creatorHtml && [...facts.querySelectorAll('dt')].find(d => d.textContent === 'Created by'); if (dd && dd.nextElementSibling) dd.nextElementSibling.innerHTML = section.creatorHtml; }).catch(() => {});
    const linked = el('div', 'team-task-linked-slot'); // everything linked to the task, one flat list under the dialog's other sections (task #23861: no Blocked by, Follow-ups or Artifacts groups)
    Promise.all([importOnce('./task_detail_html.js'), importOnce('./task_list.js')]).then(([m, list]) => { // the dialog's other sections, escaped as it escaped them
        if (!page.isConnected) return;
        const extra = el('div', 'team-task-extra'); extra.innerHTML = m.taskExtraHtml(task, task.status === 'in_progress' ? list._liveCosts[task.id] : null); // the running cost of a task in progress
        if (extra.children.length) (linked.isConnected ? linked : bar).before(extra);
    }).catch(() => {});
    importOnce('./task_page_linked.js').then(m => m.linkedSection(task, { ...ctx, onChanged: () => acts.reload?.() })).then(section => { // none linked: no section
        if (!section || !page.isConnected) return; linked.append(section); bar.before(linked);
    }).catch(() => {});
    if (mode === 'view' && task.assigned_to === 'Operator') {
        const conversation = el('div', 'inbox-task-mount');
        page.append(conversation);
        Promise.all([importOnce('./inbox_panel.js'), importOnce('./inbox_coral.js')]).then(([I, C]) => {
            if (!conversation.isConnected) return;
            const row = { ...task, project: ctx.project };
            const adapter = { ...C.coralInboxAdapter, listTasks: async () => [row] };
            host._taskConversation = I.mountInbox(conversation, adapter, { region: false, only: { project: ctx.project, id: task.id }, conversationOnly: true, poll: pollEvery });
        }).catch(() => { if (conversation.isConnected) conversation.textContent = 'The conversation could not be shown. Reload the page and try again.'; });
    }
    if (mode === 'cancel') {
        page.append(bar);
        importOnce('./team_task_actions.js').then(A => bar.append(A.cancelConfirm(task, acts)));
    } else if (mode === 'complete') {
        importOnce('./team_task_actions.js').then(A => {
            const form = A.completeForm(task, acts);
            bar.before(form.node); form.focus();
            // Back and Escape leave the form; with something written they ask first, Keep focused, an empty form goes back at once (#10613, #10633)
            const leave = () => {
                if (!form.dirty()) { acts.redraw(task, 'view'); return; }
                showConfirmModal('Discard what you wrote?', 'What you wrote in this form is not saved.', () => acts.redraw(task, 'view'), () => form.focus(), { label: 'Discard', danger: true, cancelLabel: 'Keep' });
            };
            form.node.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); leave(); } });
            bar.append(btn('btn', 'Back', leave), ...(form.canSendBack ? [btn('btn', 'Changes', () => form.sendBack())] : []), btn('btn btn-primary', 'Complete', () => form.submit()));
        });
        page.append(bar);
        focus = null;
    } else {
        importOnce('./team_task_actions.js').then(A => { for (const b of A.taskButtons(task, acts)) bar.append(b); }); // More, then the primary last; the agent that has the task is the Assigned-to link (#9076)
        page.append(bar);
    }
    foldWayBack(page, '.goals-back', '.goals-detail-title');
    host.append(page);
    { const sp = splitKey(ctx.project); importOnce('./glossary.js').then(m => m.decorateGlossary(page, { server: sp.server, board: sp.name }, { opened: true, selector: '.goals-detail-title,.team-task-md,.team-task-text' })).catch(() => {}); }
    if (focus) focus.focus({ preventScroll: true });
}

/** The Assigned to cell with its Jump to agent button (#14565): the name, then the button that opens the agent's chat (the reviewer's for a task in review). It is always there when the task names someone and always jumps: an agent that sleeps or has ended opens on its own page, where it can be woken. A remote agent (Coral Hub) opens through its computer. Only a live row of this team gives a session id: a name with no live row (a reviewer that is not running, an assignee that ended) is opened by name on the team's computer, never with the author's or a stale task session hint (the UI Reviewer's MUST). */
function jumpCell(name, jump) {
    const cell = el('span', 'task-jump');
    cell.append(el('span', 'task-jump-name', name));
    const s = jump.session, reviewer = jump.kind === 'reviewer';
    const b = btn('btn task-jump-btn', 'Jump to agent', () => { window.switchNavTab?.('agents'); window.selectLiveSession?.(s ? s.name : jump.name, s?.agent_type, s ? s.session_id : '', s ? s.server : jump.server, { focusChat: true }); });
    const words = { running: '', asleep: ', asleep: wake it there', ended: ', not running: open it to wake it' }[jump.state];
    b.setAttribute('aria-label', `Jump to agent: ${jump.name}${reviewer ? ', the reviewer' : ''}${words}`);
    b.title = `Open ${jump.name}${reviewer ? ', who is reviewing it' : ''}${words}`;
    b._phoneJumpLabel = `${reviewer ? jump.name : name} ↗`;
    cell.append(b);
    if (reviewer) cell.append(el('span', 'task-jump-role', `Reviewer: ${jump.name}`));
    if (jump.state !== 'running') cell.append(el('span', 'task-jump-role', jump.state === 'asleep' ? 'Asleep' : 'Not running'));
    return cell;
}

/** The facts of a task's page: who, goal, priority, who made it and when. (What the dialog showed beyond them is under them, taskExtraHtml.) */
function factsOf(task, ctx) {
    const dl = el('dl', 'facts goals-facts');
    const doer = doerOf(task); // who did the work: for a done task the one who built it (the server's worked_by)
    const jump = jumpTarget(task, (state.liveSessions || []).filter(s => inTeam(s, ctx.project))); // Jump to agent (#14565): the agent that has it, or for a task in review its reviewer
    const name = doer || (isDoneTask(task) ? 'Nobody recorded' : 'Nobody yet');
    fact(dl, isDoneTask(task) ? 'Done by' : 'Assigned to', jump ? jumpCell(name, { ...jump, server: splitKey(ctx.project).server }) : name);
    if (task.goal_id) {
        const g = btn('team-link', (ctx.goalTitleOf && ctx.goalTitleOf(task.goal_id)) || task.goal_title || goalTitle(ctx.project, task.goal_id) || `Goal ${task.goal_id}`, () => ctx.openGoal(task.goal_id)); // a goal's page already knows the titles
        fact(dl, 'Goal', g);
    } else fact(dl, 'Goal', noGoalLabel);
    const priority = el('span', null, priorityWord(task.priority)); priority.title = `Claim priority: ${task.priority || 'none'}`; // the dialog's name for it
    fact(dl, 'Priority', priority);
    fact(dl, 'Created by', task.created_by);
    fact(dl, 'Created', whenText(task.created_at));
    if (task.claimed_at) fact(dl, 'Started', whenText(task.claimed_at));
    if (task.completed_at) fact(dl, 'Finished', whenText(task.completed_at));
    if (task.completed_by) fact(dl, task.status === 'skipped' ? 'Cancelled by' : 'Finished by', task.completed_by);
    if (task.workflow && task.workflow.outcome === 'failed') fact(dl, 'Outcome', 'Failed'); // the dialog's "Result: Failed"
    if (task.completion_message) { const r = el('span', null); r.append(linkedText(task.completion_message, { server: ctx && ctx.project ? splitKey(ctx.project).server : undefined })); fact(dl, 'Result', r); if (jump && jump.kind === 'agent' && jump.state === 'running') importOnce('./task_result_files.js').then(m => m.linkPaths(r, jump.session)).catch(Object); } // a path in it opens (#18200)
    else if (task.workflow && task.workflow.outcome === 'failed') fact(dl, 'Result details', 'No failure reason was provided.');
    return dl;
}

/** After an action: the task is read again, the lists behind the page are refreshed, the page shows the new state, the toast says what was done. */
async function reloadTask(host, id, ctx, message) {
    const fresh = await readTask(ctx.project, id);
    if (message) showToast(message);
    loadTasks().catch(() => {});
    if (ctx.onChanged) ctx.onChanged(); // a page in another view (a goal's) reads its own lists again
    importOnce('./task_list.js').then(m => m.loadBoardTasks(ctx.project)).catch(() => {}); // the agent panel's list
    if (fresh && host.isConnected) renderTaskPage(host, fresh, ctx, 'view');
}
