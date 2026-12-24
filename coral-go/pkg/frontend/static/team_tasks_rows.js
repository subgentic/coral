const { withRowModes } = await importOnce('./list_row_modes.js');
const modeRows = withRowModes([{key:'name',label:'Task',width:'minmax(12rem,2fr)'},{key:'goal',label:'Goal',width:'minmax(8rem,1fr)'},{key:'files',label:'Files',width:'64px'},'agent','status','updated','fold'], { ownHeader: true });
import { state } from './state.js';
/* The team page's Tasks list as rows of the shared library (task #22464, mock v4): a table at 1280 (Task, Goal, Files, Agent, Status, Updated; the goal column goes when the rows are grouped under goal heads), two-band
 * rows on a phone. A row selects (a check at 1280, a long press on a phone), and the selection bar is the one the data table draws (selection_bar.js). Lazy: team_tasks_page.js imports it. */
import { importOnce } from './import_once.js';
import { isCloud, inTeam, splitKey } from './server_base.js';
import { isPhoneLayout } from './phone_layout.js';
import { loadStyles } from './lazy_styles.js';
await loadStyles('team_tasks.css'); // the rows' own rules, wherever they are drawn: the team Tasks tab and a goal's (task #23710)
const { numbered } = await importOnce('./goal_task_words.js');
const { selectionBar } = await importOnce('./selection_bar.js');
const P = await importOnce('./people.js'); // who made each task and who acted last (task #25367): the mark in the owner slot and the second line
await loadStyles('people.css');
const R = await importOnce('./inbox_row.js');
const TV = await importOnce('./tasks_view.js');
const { statusWord } = await importOnce('./backlog_word.js');
const { groupBody, setFold, parts } = R;
const { needsReview } = await importOnce('./review_pool.js');

/* The state pills of a task list, one set wherever tasks are listed (the team Tasks tab and a goal's, task #23710): the strip's six, and two more in the compact select only (team mock v4). */
export const FILTERS = [['open', 'Open'], ['all', 'All'], ['queued', 'Queued'], ['active', 'In progress'], ['blocked', 'Blocked'], ['review', 'In review'], ['needs_review', 'Needs review'], ['done', 'Done']];
export const STRIP = ['open', 'all', 'active', 'review', 'blocked', 'done'], MORE = ['queued', 'needs_review'];
export const filterLabel = key => (FILTERS.find(f => f[0] === key) || [key, key])[1];
/** The pill a task is under (exclusive: Open is every one not Done). */
export const bucket = (t) => { const w = statusWord(t, t.review_requested); return { 'Queued': 'queued', 'Waiting': 'queued', 'Backlog': 'queued', 'In progress': 'active', 'Blocked': 'blocked', 'In review': 'review', 'Done': 'done' }[w] || 'queued'; };
/** Each pill's count over the rows read; totals { all, done }, when the list knows them beyond what was read, set All and Done (and so Open = All - Done). */
export function filterCounts(rows, totals = {}) {
    const c = { open: 0, all: 0, queued: 0, active: 0, blocked: 0, review: 0, needs_review: 0, done: 0 };
    for (const t of rows) { c.all++; c[bucket(t)]++; if (needsReview(t)) c.needs_review++; }
    if (totals.all != null) c.all = totals.all;
    if (totals.done != null) c.done = totals.done;
    c.open = c.all - c.done; // Open + Done = All: a task finished today is under Done (#10604)
    return c;
}
/** Whether task t is under pill key; justDone: the tasks that finished since the last read, kept in Open until the next (#17692). */
export const inFilter = (t, key, justDone) => key === 'all' || (key === 'needs_review' ? needsReview(t) : key === 'open' ? bucket(t) !== 'done' || !!(justDone && justDone.has(t.id)) : bucket(t) === key);
/** The pills option of the team toolbar for a task list: the strip, the select-only states, and onPick(key). */
export const filterPills = (current, c, onPick) => ({ label: 'Show tasks that are', current, items: STRIP.map(k => ({ key: k, label: filterLabel(k), count: c[k] })), selectOnly: MORE.map(k => ({ key: k, label: filterLabel(k), count: c[k] })), onPick });

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const STATE = { 'In progress': 'in_progress', 'In review': 'review_pending', Blocked: 'blocked', Waiting: 'parked', Queued: 'pending', Backlog: 'draft', Done: 'completed' };
const { isArchived } = await importOnce('./archived_teams.js');
const stateOf = (t) => { const w = statusWord(t, t.review_requested); return { word: w, key: STATE[w] || 'pending' }; };
const NO_GOAL_UNDER = 760; // list width (px) under which the Goal column is dropped
const keyOf = (t) => `t${t.id}`;
// the mock's paperclip (Material's attach_file), drawn here so the icon font's subset does not grow
const clip = () => { const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '14'); s.setAttribute('height', '14'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'ir-clip'); p.setAttribute('d', 'M16.5 6v11.5c0 2.21-1.79 4-4 4s-4-1.79-4-4V5c0-1.38 1.12-2.5 2.5-2.5s2.5 1.12 2.5 2.5v10.5c0 .55-.45 1-1 1s-1-.45-1-1V6H10v9.5c0 1.38 1.12 2.5 2.5 2.5s2.5-1.12 2.5-2.5V5c0-2.21-1.79-4-4-4S7 2.79 7 5v12.5c0 3.04 2.46 5.5 5.5 5.5s5.5-2.46 5.5-5.5V6h-1.5z'); p.setAttribute('fill', 'currentColor'); s.append(p); return s; };
const filesOf = (t) => (Number(t.artifact_count) > 0 && !isCloud() ? Number(t.artifact_count) : 0);
const sorters = (ctx) => ({ ...TV.taskSortValues(ctx), files: filesOf });
export const sortTasks = (rows, sort, ctx) => {
    if (!sort) return rows;
    const get = sorters(ctx)[sort.key], dir = sort.dir === 'desc' ? -1 : 1;
    return get ? [...rows].sort((a, b) => { const x = get(a), y = get(b); return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * dir; }) : rows;
};

/**
 * rows: the tasks to show, already filtered; o: { project, st (the table state), ctx (rowCtx), sort, onSort(key, dir), group (a function task -> { key, label } or null), collapsed (Set of group keys), onToggle(key),
 *   goalCount(goalKey) -> { done, total }, open(task), held (a function task -> { word, noOne } for a task that waits for its goal's start), bulk (the selection bar's actions), onSelect() (the selection changed: draw the bar), grouped, scoped (the rows of one goal, on its page: no Goal column or fact, task #23710) }.
 * Returns the list element.
 */
export function taskRows(rows, o) {
    const archived = isArchived(o.project) || (state.liveSessions || []).some(a => inTeam(a, o.project) && a.team_archived);
    const phone = o.phone ?? isPhoneLayout(), table = !phone, grouped = !!o.group, noGoal = grouped || !!o.scoped, st = o.st, byKey = new Map(rows.map(t => [keyOf(t), t]));
    for (const t of rows) st.rowCache.set(keyOf(t), t);
    for (const k of [...st.selected]) if (!byKey.has(k)) st.selected.delete(k); // a task that is gone is not selected
    const list = modeRows.rowList({ kind: 'task', label: `Tasks, ${rows.length}`, table, select: true, fold: grouped && table, cls: 'tasks-rows' });
    if (table) {
        // The Goal column goes when the list is too narrow for a 24-character Task and a 16-character Goal beside the short columns (about 1024 px of window); the Task keeps the room.
        const setCols = (narrow) => {
            const tracks = ['minmax(15rem, 2.4fr)', ...(noGoal || narrow ? [] : ['minmax(10rem, 1.3fr)']), '4.5rem', 'minmax(5rem, 8.5rem)', '114px', '62px', ...(grouped ? ['var(--ir-fold-cw)'] : [])];
            list.style.setProperty('--ir-cols', `var(--ir-sel-cw) ${tracks.join(' ')}`);
            if (!noGoal) list.style.setProperty('--ir-mode-template', `var(--ir-sel-cw) 20px minmax(13rem, 2.4fr) ${narrow ? '0px' : 'minmax(10rem, 1.3fr)'} ${narrow ? '4rem minmax(4rem, 8.5rem) 100px' : '4.5rem minmax(4.5rem, 8.5rem) 114px'} 62px 26px`); // Compact rows (the native row modes) place each cell in its column by index, so a dropped Goal keeps a zero track: the Task keeps its room and the list does not scroll sideways at 1024
            list.classList.toggle('tasks-no-goal', !noGoal && narrow);
        };
        setCols(false);
        if (!noGoal && typeof ResizeObserver === 'function') {
            let last = false;
            new ResizeObserver(() => { const w = list.clientWidth, no = w > 0 && w < NO_GOAL_UNDER; if (no !== last) { last = no; setCols(no); } }).observe(list);
        }
    }
    const all = () => ({ checked: rows.length > 0 && rows.every(t => st.selected.has(keyOf(t))), indeterminate: rows.some(t => st.selected.has(keyOf(t))) && !rows.every(t => st.selected.has(keyOf(t))) });
    const setSel = (t, on) => { on ? st.selected.add(keyOf(t)) : st.selected.delete(keyOf(t)); };
    const order = () => [...list.querySelectorAll('.ir-row[data-task-id]')].map(r => byKey.get(`t${r.dataset.taskId}`)).filter(Boolean);
    const sync = () => {
        for (const r of list.querySelectorAll('.ir-row')) { const k = r.dataset.rowKey, on = st.selected.has(k), box = r.querySelector('[data-ir-ctl=select]'); if (r.dataset.taskId) { r.classList.toggle('ir-selected', on); if (box) box.checked = on; } else if (r.dataset.goalKey && box) { const kids = rows.filter(t => o.group(t)?.key === r.dataset.goalKey); box.checked = kids.length > 0 && kids.every(t => st.selected.has(keyOf(t))); box.indeterminate = !box.checked && kids.some(t => st.selected.has(keyOf(t))); } }
        const head = list.querySelector('.ir-head [data-ir-ctl=selectall]'); if (head) { const a = all(); head.checked = a.checked; head.indeterminate = a.indeterminate; }
        if (!st.selected.size && st.mailSelect) { st.mailSelect = false; list.classList.remove('ir-selecting'); } // selecting began with a press and the last row was unselected: a tap opens a row again
        o.onSelect();
    };
    const pick = (t, on, e) => {
        if (e?.shiftKey && st.anchor != null) { const seq = order(), a = seq.findIndex(x => keyOf(x) === st.anchor), b = seq.findIndex(x => x === t); if (a >= 0 && b >= 0) for (let j = Math.min(a, b); j <= Math.max(a, b); j++) setSel(seq[j], on); else setSel(t, on); } else setSel(t, on);
        st.anchor = keyOf(t); sync();
    };
    if (table) list.append(modeRows.rowHeader({ columns: [{ key: 'name', label: 'Task', sort: true }, ...(noGoal ? [] : [{ key: 'goal', label: 'Goal', sort: true }]), { key: 'files', label: 'Files', sort: true, align: 'end' }, { key: 'agent', label: 'Agent', sort: true }, { key: 'status', label: 'Status', sort: true }, { key: 'updated', label: 'Updated', sort: true, align: 'end', firstDir: 'desc' }],
        sort: o.sort ? { ...o.sort, key: o.sort.key === 'task' ? 'name' : o.sort.key } : null, onSort: (key, dir) => o.onSort(key === 'name' ? 'task' : key, dir),
        select: { ...all(), label: 'Select all tasks', onChange: on => { for (const t of rows) setSel(t, on); st.anchor = null; sync(); } } }));
    const goalTitleOf = t => t.goal_title || o.ctx.goalTitleOf(t.goal_id);
    const goalLink = (t) => { if (!t.goal_id) return null; const l = document.createElement('button'); l.type = 'button'; l.className = 'ir-link'; l.dataset.goalLink = String(t.goal_id); numbered(l, 'goal', t.goal_id, goalTitleOf(t)); l.prepend(parts.goalFlag()); l.addEventListener('click', e => { e.stopPropagation(); o.ctx.openGoal?.(t.goal_id); }); return l; };
    const filesNode = (t) => { const n = filesOf(t); if (!n) return el('span', 'tasks-files-placeholder', '—'); const b = document.createElement('button'); b.type = 'button'; b.className = 'ir-files'; b.dataset.taskFiles = String(t.id); b.setAttribute('aria-label', `${n} ${n === 1 ? 'artifact' : 'artifacts'}, open`); b.append(clip(), el('span', null, String(n))); b.addEventListener('click', e => { e.stopPropagation(); o.openFiles(t); }); return b; };
    const taskModel = (t, child) => {
        const s = stateOf(t), wait = o.held?.(t), who = TV.doerOf(t) || wait?.noOne || '', n = filesOf(t), tone = (R.taskState(s.key) || { tone: 'neutral' }).tone;
        const agent = who ? { name: who } : null;
        const pp = P.rowPeople(t, splitKey(o.ctx.project).server); // a person's mark where the agent's round one stands; the second line says who made it and what the last one did
        const personMark = () => { const w = el('span', 'ir-person'); w.append(P.markNode(pp.last)); return w; };
        const m = { kind: 'task', kindLabel: 'Task', key: keyOf(t), id: t.id, state: s.key, cls: 'tasks-row', title: t.title, status: { text: archived && s.key === 'in_progress' ? 'Team archived' : s.word, tone: archived ? 'neutral' : tone }, time: { at: t.updated_at || t.created_at }, done: s.key === 'completed', data: { 'task-id': String(t.id) },
            open: { run: () => o.open(t) }, actions: [{ label: 'Open', title: `Open task #${t.id}`, primary: s.word === 'In review', run: () => o.open(t) }],
            select: { checked: st.selected.has(keyOf(t)), onChange: (on, e) => pick(t, on, e) } };
        if (wait) { m.status = { text: wait.word, tone: 'neutral' }; m.state = 'parked'; m.cls += ' tasks-held'; } // a task of a backlog goal waits for its start (#23898)
        const nobody = who && who === wait?.noOne ? () => el('span', 'ir-no-one', who) : null;
        if (table) m.cols = [...(noGoal ? [] : [{ key: 'goal', node: goalLink(t) || el('span', null, o.ctx.noGoal || 'No goal') }]), { key: 'files', align: 'end', node: filesNode(t) }, { key: 'agent', node: pp ? personMark() : nobody ? nobody() : agent ? parts.agentNode({ name: who }, true) : el('span', null, '—') }];
        else { m.agent = pp ? { node: personMark() } : agent ? { node: nobody ? nobody() : parts.agentNode({ name: who }, true) } : null; m.context = [!o.scoped && t.goal_id && { goal: { id: t.goal_id, title: goalTitleOf(t), run: () => o.ctx.openGoal?.(t.goal_id) } }, n && `${n} ${n === 1 ? 'file' : 'files'}`, ...(pp ? pp.segs : [])].filter(Boolean); }
        if (table && pp) m.context = pp.segs; // the table's name cell carries the same second line
        if (archived && s.key === 'in_progress') m.context = [...(m.context || []), 'Saved task state: In progress'];
        if (child) m.depth = 1;
        return m;
    };
    const place = (t, into, child) => { const { row } = modeRows.rowOf(taskModel(t, child), { table, phone }); into.append(row); importOnce('./glossary.js').then(async g => { const { glossaryContext } = await importOnce('./glossary_data.js'); const sp = glossaryContext(o.ctx.project); return g.decorateGlossary(row, { server: sp.server, board: sp.name }, { selector: '.ir-name' }); }).catch(() => {}); };
    if (!grouped) rows.forEach(t => place(t, list, false));
    else {
        const groups = new Map();
        for (const t of rows) { const g = o.group(t); if (!groups.has(g.key)) groups.set(g.key, { ...g, tasks: [] }); groups.get(g.key).tasks.push(t); }
        for (const g of groups.values()) {
            const open = !o.collapsed.has(g.key), id = `tasks-g-${g.key}`, c = o.goalCount(g.key);
            const head = modeRows.rowOf({ kind: 'goal', kindLabel: 'Goal', key: `g:${g.key}`, id: g.id || undefined, title: g.label, cls: 'tasks-goal', data: { 'goal-key': g.key }, progress: c.total ? c : null, fold: { open, controls: id, onToggle: v => o.onToggle(g.key, v) },
                open: g.id ? { run: () => o.ctx.openGoal?.(g.id) } : null,
                select: { checked: g.tasks.every(t => st.selected.has(keyOf(t))), indeterminate: g.tasks.some(t => st.selected.has(keyOf(t))) && !g.tasks.every(t => st.selected.has(keyOf(t))), label: `Select the tasks of ${g.label}`, onChange: on => { for (const t of g.tasks) setSel(t, on); st.anchor = null; sync(); } } }, { table, phone, span: 1 }).row;
            const body = groupBody(id, open, g.label, { table });
            for (const t of g.tasks) place(t, body, true);
            list.append(head, body);
        }
    }
    if (phone) pressToSelect(list, st, byKey, pick, () => { list.classList.add('ir-selecting'); });
    list.classList.toggle('ir-selecting', phone && st.selected.size > 0);
    return list;
}

// A touch screen selects a row by pressing and holding it, and a tap adds more; the tap that ends the press is not a tap on the row (#11671).
function pressToSelect(list, st, byKey, pick, start) {
    let timer = 0, from = null;
    const stop = () => { clearTimeout(timer); timer = 0; from = null; };
    list.addEventListener('pointerdown', e => {
        const row = e.target.closest?.('.ir-row[data-task-id]'); if (e.pointerType !== 'touch' || !row || e.target.closest('.ir-sel')) return;
        const hold = () => { timer = 0; const t = byKey.get(row.dataset.rowKey); if (!t) return; if (!list.classList.contains('ir-selecting')) { start(); st.mailSelect = true; } pick(t, true); navigator.vibrate?.(8);
            const mute = ev => { ev.stopPropagation(); ev.preventDefault(); document.removeEventListener('click', mute, true); }; document.addEventListener('click', mute, true); setTimeout(() => document.removeEventListener('click', mute, true), 800); };
        from = { x: e.clientX, y: e.clientY, at: e.timeStamp, hold }; timer = setTimeout(hold, 450);
    });
    list.addEventListener('pointerup', e => { if (timer && from && e.timeStamp - from.at >= 450) { clearTimeout(timer); from.hold(); } }); // a finger held 450 ms is a long press even when the timer is late: a loaded phone can run it after the lift (task #27505)
    list.addEventListener('pointermove', e => { if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 8) stop(); });
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) list.addEventListener(type, stop);
    list.addEventListener('contextmenu', e => { if (timer || list.classList.contains('ir-selecting')) e.preventDefault(); });
}

/** The bar for the selection: the one of data_table.js, driven by the same state. */
export function taskBar(st, sel, clear) {
    const bar = el('div', 'dt-bar'); bar.hidden = true;
    const live = el('span', 'sr-only'); live.setAttribute('role', 'status');
    return { bar, live, draw: selectionBar({ bar, live, sel, st, clear }) };
}
