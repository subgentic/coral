import { openNativeDialog } from './modal_chrome.js';
/* The backlog of goals in the dashboard (task #23898, the approved mock of task #23899): a goal in the proposed state is "Backlog" to a person. Its tasks are held until it is started. Here: the words,
 * Start goal (one click, then a line naming who was told), Move to backlog (refused while a task is in progress, naming the tasks and their agents) and the list's two sections.
 * Everything drawn is built with the DOM and textContent. */
import { importOnce } from './import_once.js';
import { OPERATOR_ID, showToast } from './utils.js';
import { boardFetch } from './server_base.js';
import { plural } from './format.js';
const { el } = await importOnce('./dom_el.js');
const { goalWrite } = await importOnce('./goal_write.js');
const { errorOf } = await importOnce('./goals_adapter.js');

export const isBacklog = goal => String(goal?.state || '').toLowerCase() === 'proposed';
const HELD_STATES = ['pending', 'blocked', 'draft', 'parked'];
/** Whether a task of a backlog goal waits for the start. */
export const isHeld = task => HELD_STATES.includes(String(task?.status || task?.state || '').toLowerCase());
export const heldCount = rollup => (Number(rollup?.queued) || 0) + (Number(rollup?.blocked) || 0);
export const heldText = rollup => (heldCount(rollup) ? `${heldCount(rollup)} held` : (Number(rollup?.done) || 0) ? 'None held' : 'No tasks');
export const WAITS = 'Waits for start';
export const NO_ONE = 'No one yet';
/** What a task row of a backlog goal says in place of its status, or null for a task that is not held. */
export const heldRow = task => (isHeld(task) ? { word: WAITS, noOne: task.assigned_to ? '' : NO_ONE } : null);
export const SECTION_NOTE = 'Tasks here are held until you start the goal.';
export const pageNote = n => n ? `This goal is in the backlog. Its ${plural(n, 'task is', 'tasks are')} held: the agents have not been told and cannot take them. Start the goal to release ${n === 1 ? 'it' : 'them'}.`
    : 'This goal is in the backlog. Its tasks are held until you start the goal.';

const andList = list => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
function told(move) {
    const orch = String(move?.orchestrator || ''), names = [];
    for (const o of move?.owners || []) if (o.assignee && o.assignee !== orch && !names.includes(o.assignee)) names.push(o.assignee);
    if (orch) names.push('the Orchestrator');
    return names.length ? andList(names) : '';
}
/** The line after a start, from the write's answer. */
export function startedLine(move) {
    const who = told(move), n = Number(move?.unassigned) || 0;
    return `Started.${who ? ` Told: ${who}.` : ' Nobody had to be told.'}${n ? ` ${plural(n, 'task has', 'tasks have')} no one yet and ${n === 1 ? 'is' : 'are'} in the team's queue.` : ''}`;
}
/** The line after a move to the backlog. */
export function movedLine(move) {
    const n = move?.held?.length || 0, who = told(move);
    return `Moved to the backlog. ${n ? `Its ${plural(n, 'open task is', 'open tasks are')} held.` : 'It has no open task.'}${who ? ` Told: ${who}${n ? ', so they do not start them' : ''}.` : ''}`;
}

// The line a start leaves at the top of the goal's page, for as long as this page of the dashboard lives.
const started = new Map();
const keyOf = (project, id) => JSON.stringify([project, Number(id)]);
export const startedNote = (project, id) => started.get(keyOf(project, id)) || '';

async function change(project, id, body) {
    const r = await goalWrite(project, 'goal_update', id, `/goals/${id}`, 'PATCH', { subscriber_id: OPERATOR_ID, ...body });
    if (r.ok) { const kept = await r.json(); document.dispatchEvent(new CustomEvent('coral:goals-changed')); return kept; } // the Goals lists on show read again
    let e = {};
    try { e = errorOf(await r.json()); } catch { /* the status stays */ }
    throw Object.assign(new Error(e.message || `HTTP ${r.status}`), { code: e.code });
}

/** Start a backlog goal: one click, no dialog. onStarted(line) runs before the page reads again; onOpen adds "Open goal" to the line. */
export async function startGoal(project, goal, { onStarted, onOpen } = {}) {
    try {
        const kept = await change(project, goal.id, { state: 'active' });
        const line = startedLine(kept.backlog);
        started.set(keyOf(project, goal.id), line.replace(/^Started\./, 'Started just now.'));
        showToast(line, false, 20000, onOpen ? { action: { label: 'Open goal', onClick: onOpen } } : {});
        await onStarted?.(line);
        return true;
    } catch (e) { showToast(`The goal was not started: ${e.message}`, true); return false; }
}

function dialog(cls, label, body, buttons, onClose) {
    const dlg = el('dialog', `dlg-confirm goals-dialog ${cls}`); dlg.setAttribute('aria-label', label);
    const actions = el('div', 'goals-actions');
    for (const b of buttons) { const n = el('button', b.cls || 'btn', b.label); n.type = 'button'; n.addEventListener('click', () => { dlg.close(); b.run?.(); }); actions.append(n); }
    dlg.append(...body, actions); const nativeClosed = () => { onClose?.(); };
    openNativeDialog({ dialog: dlg, backdrop: false, onClose: nativeClosed }); actions.lastChild.focus();
    return dlg;
}

async function underWay(project, id) {
    const rows = [], seen = new Set(); let cursor = '';
    do {
        const r = await boardFetch(project, `/tasks?goal=${encodeURIComponent(id)}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        if (!r.ok) throw Error(`HTTP ${r.status}`);
        const data = await r.json();
        rows.push(...(data.tasks || []).filter(t => ['in_progress', 'review_pending'].includes(t.status)));
        cursor = typeof data.next_cursor === 'string' && !seen.has(data.next_cursor) ? data.next_cursor : ''; seen.add(cursor);
    } while (cursor);
    return rows;
}

async function refused(project, goal, why, onClose) {
    let rows = [];
    try { rows = await underWay(project, goal.id); } catch { /* the server's sentence is shown instead */ }
    const note = el('div', 'goals-warning goal-backlog-refused'); note.setAttribute('role', 'alert');
    if (!rows.length) note.textContent = why;
    else {
        const reviewing = rows.some(t => t.status === 'review_pending');
        note.append(el('p', null, `This goal can't move to the backlog yet. ${rows.length} of its tasks ${rows.length === 1 ? 'is' : 'are'} in progress${reviewing ? ' or in review' : ''}:`));
        const ul = el('ul');
        for (const t of rows) ul.append(el('li', null, `task #${t.id} ${t.title} · ${t.assigned_to || NO_ONE}${t.status === 'review_pending' ? ' (in review)' : ''}`));
        note.append(ul, el('p', null, 'Wait until they finish, or stop them first.'));
    }
    dialog('goal-backlog-dialog', 'This goal cannot move to the backlog', [note], [{ label: 'OK', cls: 'btn btn-primary' }], onClose);
}

/** Move an active or blocked goal back to the backlog: at once when nothing of it is in progress, with Undo; else the refusal. onMoved() reads the page again. */
export async function moveToBacklog(project, goal, { onMoved, onClose } = {}) {
    const back = { state: goal.state === 'blocked' ? 'blocked' : 'active', ...(goal.state === 'blocked' ? { blocked_on: goal.blockedOn || goal.blocked_on || '' } : {}) };
    try {
        const kept = await change(project, goal.id, { state: 'proposed' });
        started.delete(keyOf(project, goal.id));
        await onMoved?.();
        const note = el('p', 'goals-note goal-backlog-moved', movedLine(kept.backlog)); note.setAttribute('role', 'status');
        dialog('goal-backlog-dialog', 'Moved to the backlog', [note], [
            { label: 'Undo', run: async () => { try { await change(project, goal.id, back); await onMoved?.(); showToast('Moved back out of the backlog'); } catch (e) { showToast(`Not undone: ${e.message}`, true); } } },
            { label: 'OK', cls: 'btn btn-primary' },
        ], onClose);
    } catch (e) {
        if (e.code === 'goal_work_under_way') return refused(project, goal, e.message, onClose);
        showToast(`Not moved to the backlog: ${e.message}`, true); onClose?.();
    }
}

/** A section head of the Goals list: "Active 38", or "Backlog 6" with its one-line note, which folds the section. */
export function sectionHead({ label, count, note = '', open = true, onToggle = null }) {
    const head = el(onToggle ? 'button' : 'div', `goal-section goal-section-${label.toLowerCase()}`);
    if (onToggle) { head.type = 'button'; head.setAttribute('aria-expanded', String(open)); head.addEventListener('click', () => { const next = head.getAttribute('aria-expanded') !== 'true'; head.setAttribute('aria-expanded', String(next)); onToggle(next); }); }
    head.append(el('b', null, label), el('span', 'goal-section-count', String(count)));
    if (note) head.append(el('span', 'goal-section-note', note));
    return head;
}
