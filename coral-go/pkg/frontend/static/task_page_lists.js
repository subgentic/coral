/* The task page's lists of tasks (task #23711, goal #347): Blocked by and Follow-ups are rows of the shared library, drawn by the team Tasks list's own adapter (team_tasks_rows.js): the same columns,
 * sort, phone fact strip, status pills, selection bar and Open. A dependency's condition (unmet and why, what it requires, another team) is a badge beside its title, the rows' own place for such facts. Lazy: team_tasks_page.js imports it.
 * Every word is text: titles and reasons are written by agents. */
import { importOnce } from './import_once.js';
import { splitKey, identityKey, boardKeyName } from './server_base.js';
import { isPhoneLayout } from './phone_layout.js';
const TR = await importOnce('./team_tasks_rows.js');
const TB = await importOnce('./task_bulk.js');

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const STATUS = { completed: 'completed', in_progress: 'in_progress', skipped: 'skipped', blocked: 'blocked', draft: 'draft', review_pending: 'review_pending' };

/** A section of `rows` (task records: id, title, status, assigned_to, goal_id, updated_at) under `heading`, or null with none. o: { project, ctx, label, badgesOf(row) -> [{ text, tone }] beside the title, canSelect(row) -> false for a row the bulk actions must not touch, open(row) }. */
export function taskListSection(cls, heading, rows, o) {
    if (!rows.length) return null;
    const sec = el('div', cls), st = { selected: new Set(), rowCache: new Map(), sort: null, anchor: null, confirming: -1 };
    const head = el('h3', 'goals-sub', heading), body = el('div', 'task-page-list');
    const ctx = { goalTitleOf: id => o.ctx.goalTitleOf?.(id) || `Goal ${id}`, openGoal: id => window.openTeamPage?.(o.project, { tab: 'goals', item: id }), noGoal: 'No goal' };
    const tb = TR.taskBar(st, { contextKey: `${o.project}:${cls}`, actions: TB.taskBulkActions(o.project, () => { st.selected.clear(); o.ctx.onChanged?.(); }), ...(isPhoneLayout() ? { iconBar: true, clearLabel: 'Cancel' } : {}) }, () => { st.selected.clear(); st.anchor = null; st.confirming = -1; draw(); });
    function draw() {
        const phone = isPhoneLayout(), list = TR.taskRows(TR.sortTasks(rows, st.sort, ctx), { project: o.project, phone, st, ctx, sort: st.sort, badgesOf: o.badgesOf, canSelect: o.canSelect, onSort: (key, dir) => { st.sort = { key, dir }; draw(); }, onSelect: () => tb.draw(), open: t => o.open(t), openFiles: t => o.open(t) });
        list.setAttribute('aria-label', `${o.label}, ${rows.length}`);
        const bar = phone ? el('div', 'task-page-list-bar') : null; // a phone has no column heads: the team Tasks tab's Sort select
        if (bar) bar.append(TR.sortSelect(st.sort, picked => { st.sort = picked; draw(); }, `Sort ${o.label}`));
        body.replaceChildren(...(bar ? [bar] : []), tb.bar, list, tb.live); tb.draw();
    }
    draw(); sec.append(head, body);
    return sec;
}

/** Blocked by: the tasks this one waits for, each with its status; one on another team opens on that team's page. */
export function blockedBySection(task, ctx) {
    const deps = Array.isArray(task.blocked_by) ? task.blocked_by : [];
    const own = boardKeyName(ctx.project), other = d => !!d.board_id && d.board_id !== own; // keys, not labels
    const rows = deps.map(d => ({ _key: other(d) ? `t${d.board_id}:${Number(d.task_id)}` : '', id: Number(d.task_id), title: d.title || `Task ${Number(d.task_id)}`, status: d.satisfied === false && d.status !== 'completed' ? 'blocked' : STATUS[d.status] || 'pending', assigned_to: d.assigned_to || '', goal_id: d.goal_id || 0, updated_at: d.updated_at || '', _dep: d }));
    return taskListSection('team-task-blocked-by', 'Blocked by', rows, { project: ctx.project, ctx, label: `Blocked by, task ${task.id}`,
        canSelect: t => !other(t._dep), // another team's dependency is read-only here: the bulk actions act on this team's tasks (task_bulk.js), so it is opened on its own team's page
        badgesOf: t => { const d = t._dep; return [other(d) && { text: `On ${d.board_label || d.board_id}` }, d.satisfied === false && { text: d.blocked_reason ? `Unmet: ${d.blocked_reason}` : 'Unmet', tone: 'amber' }, d.condition && d.condition !== 'success' && { text: `Needs ${d.condition}` }, d.required_artifacts?.length && { text: `Requires ${d.required_artifacts.join(', ')}` }].filter(Boolean); },
        open: t => other(t._dep) ? window.openTeamPage?.(identityKey(splitKey(ctx.project).server, t._dep.board_id), { tab: 'tasks', item: t.id }) : ctx.openTask?.(t) });
}

/** Follow-ups: the tasks filed from this one, open and done. */
export function followUpsSection(task, ctx) {
    const list = Array.isArray(task.follow_ups) ? task.follow_ups : [];
    const open = list.filter(f => f.status !== 'completed' && f.status !== 'cancelled' && f.status !== 'skipped').length;
    return taskListSection('team-task-followups', `Follow-ups (${list.length}${open ? `, ${open} open` : ''})`, list.map(f => ({ id: f.id, title: f.title, status: f.status, assigned_to: f.assigned_to, goal_id: f.goal_id || 0, updated_at: f.updated_at || '' })),
        { project: ctx.project, ctx, label: `Follow-ups of task ${task.id}`, open: f => ctx.openTask?.(f) });
}
