/* The approved Goals decision ledger (#21846). Reads expanded and nearby visible goals;
 * existing board artifact records remain the authority for identity and decisions. */
import { boardFetch, serverFetch, splitKey } from './server_base.js';
import { loadStyles } from './lazy_styles.js';
import { importOnce } from './import_once.js';
import { markHidden } from './visible_marks.js';

import { pollEvery } from './overload.js';
import { browserLocal } from './safe_storage.js';
import { onArtifactsRev } from './artifacts_feed.js';
import { allTasksOf, stateWord, stateTone } from './goal_words.js';
const { operatorAsks, onOperatorAsksChanged } = await importOnce('./operator_asks.js');
const { el } = await importOnce('./dom_el.js');
const { moreMenu } = await importOnce('./more_menu.js');
const { groupItems, groupRow, taskModel } = await importOnce('./goal_ledger_rows.js');
const Backlog = await importOnce('./goal_backlog.js');
const { rowList, rowOf, swapRows, groupBody, setFold, rowHeader } = await importOnce('./inbox_row.js');
const LB = await importOnce('./list_base.js'); // the flat view's rows reused by key (task #25755, clean-up slice 6)
const DT = await importOnce('./data_table.js');
const { chip } = DT;
const { isPhoneLayout, PHONE_QUERY } = await importOnce('./phone_layout.js');

const { readGoalJSON } = await importOnce('./goal_view.js');
const { readableName, itemKey, managedHex } = await importOnce('./artifact_item.js');
const { fileContext } = await importOnce('./artifact_file_context.js');
await loadStyles('goal_decisions.css');
await loadStyles('goal_ledger.css');
await loadStyles('goal_toolbar.css');
const modes = { nestedAgentColumn: 'team', columns: [{ key: 'name', label: 'Goal', width: 'minmax(0,1fr)', sort: true }, { key: 'status', label: 'Status', width: 'minmax(4rem,8%)', sort: true }, { key: 'progress', label: 'Tasks', width: 'minmax(7.5rem,9%)', sort: true }, { key: 'review', label: 'To review', width: 'minmax(4.5rem,5%)' }, { key: 'team', label: 'Team', width: 'minmax(5rem,9%)' }, { key: 'age', label: 'Age', width: 'minmax(2.25rem,4%)', normal: false }, { key: 'updated', label: 'Updated', width: 'minmax(4.5rem,6%)', sort: true, firstDir: 'desc' }] };
const safe = t => markHidden(String(t || ''), { strict: true });
const button = (cls, text, run) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };
const entries = new Map(), folds = new Map();
// Each goal's reads and fold, kept for as long as the page lives, the goals of the list being drawn last (newest): a list of more than 200 goals (each computer sends up to 100 open and 100 finished,
// so a Hub with a remote team's computer passes it) dropped from a map of 200 the goals it was still drawing, and each came back with its default, the top two open (task #25297, the Operator:
// "I'm seeing the goals expand after a while"). A goal of the list is never dropped; the oldest of the others go once there are more than 200.
const KEPT = 200;
const keep = (map, key, make) => { const v = map.has(key) ? map.get(key) : make(); map.delete(key); map.set(key, v); return v; };
const trim = (map, drawn) => { while (map.size > Math.max(KEPT, drawn)) map.delete(map.keys().next().value); };
let backlogOpen = true; // the Backlog section, folded or not, for as long as this page lives
let flat = browserLocal.get('coral-goals-flat') === '1'; // a blocked store: the nested view
/** The toolbar's View (task #22888, the Operator: "use the filter button to show the filters"): its own menu, Nested (goal > task > files and questions) or Flat tasks (every task in one list), and
 * nothing else. The filters, the State menu and their count are behind the list bar's Filters button, as on every Inbox view. Built once; each new bar takes the same menu. */
const viewButtons = new Set();
const setFlat = on => { flat = on; browserLocal.set('coral-goals-flat', flat ? '1' : '0'); for (const x of viewButtons) if (x.isConnected) x.sync(); for (const tracker of mounts.values()) tracker.setView(); };
const VIEWS = [['nested', 'Nested', 'Nested (Goal > Task > Items)'], ['flat', 'Flat tasks', 'Flat ("Show tasks")']];
let viewMenu = null;
export function goalViewMenu() {
    if (!viewMenu) {
        viewMenu = moreMenu('inbox-goals-view', VIEWS.map(([v, short, long]) => ({ label: v === 'flat' ? short : long, pressed: false, run: () => setFlat(v === 'flat') })), { label: 'View', wrapClass: 'task-more goals-view-menu' });
        const b = viewMenu.querySelector('button'), items = [...viewMenu.querySelectorAll('[role=menuitemcheckbox]')];
        b.classList.add('goals-view-switch');
        viewMenu.sync = () => { const i = flat ? 1 : 0, [view, short, long] = VIEWS[i], w = el('b'); w.append(el('span', 'gv-short', short), el('span', 'gv-long', long));
            b.replaceChildren(el('span', 'gv-lead', 'View: '), w); b.dataset.view = view; b.setAttribute('aria-label', `View: ${short}`); items.forEach((it, k) => it.setAttribute('aria-checked', String(k === i))); };
        viewButtons.add(viewMenu);
    }
    viewMenu.sync(); return viewMenu;
}
const mounts = new Map(); // Inbox and team views can both retain their tracker.
let reading = 0, changeRevision = 0; const readQueue = [];
async function limitedRead(run) { if (reading < 3) reading++; else await new Promise(resolve => readQueue.push(resolve)); try { return await run(); } finally { const next = readQueue.shift(); if (next) next(); else reading--; } }
export function decisionState(a) {
    const tags = a.tags || [];
    if (tags.includes('approved') || a.review?.state === 'approved') return 'approved';
    if (tags.includes('changes requested')) return 'sentback';
    if (tags.includes('denied')) return 'denied';
    return tags.includes('for review') ? 'review' : 'shared';
}
export const decisionOrder = items => [...items].sort((a, b) => Number(a.task_id || 0) - Number(b.task_id || 0) || readableName(a).localeCompare(readableName(b), undefined, { numeric: true }) || itemKey(a).localeCompare(itemKey(b)));
export const decisionFiles = (items, item, team) => ({ goalItems: items, ...fileContext(items, item, { key: itemKey, options: a => ({ hex: managedHex(a), server: splitKey(team).server, board: splitKey(team).name, filename: readableName(a), mediaType: a.media_type }) }) });
function counts(items) {
    const c = { approved: 0, sentback: 0, review: 0, denied: 0, shared: 0 }; for (const a of items) c[decisionState(a)]++;
    return c;
}
// Structural changes rebuild the list; facts on the same ordered goals patch
// their existing cards before the Inbox compares its table signature.
export const goalTrackerShape = goals => goals.map(g => [g.board_id, g.id, Backlog.isBacklog(g)]);
// Whether two goals as read are the same (JSON's equality, field by field): an unchanged goal of a busy list is told apart without serializing it (task #28161).
export function sameGoal(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a);
    if (ka.length !== Object.keys(b).length) return false;
    return ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && sameGoal(a[k], b[k]));
}
const sameShape = (a, b) => a.length === b.length && a.every((g, i) => g.board_id === b[i].board_id && g.id === b[i].id && Backlog.isBacklog(g) === Backlog.isBacklog(b[i]));
export function updateGoalTracker(next) {
    const tracker = mounts.get(false);
    if (next.length <= 40 || !tracker?.root.isConnected) return false;
    next = [...next.filter(g => !Backlog.isBacklog(g)), ...next.filter(Backlog.isBacklog)];
    return tracker.update(next);
}
/** Source-qualified cache: a failed refresh keeps the prior records with an error. */
export function goalTracker({ goals, teamOf, openGoal, openTeam, openFile, closeGoal, questions = () => [], openQuestion = () => {}, dismissQuestion = null, teamPage = false, selection = null, sort = null, onSort = null, newGoal = () => {} }) {
    mounts.get(teamPage)?.dispose();
    if (!onSort && !sort) { try { const saved = JSON.parse(browserLocal.get('coral-goals-column-sort')); if (modes.columns.some(c => c.key === saved?.key && c.sort) && ['asc','desc'].includes(saved.dir)) sort = saved; } catch { /* newest first */ } }
    // The list has two sections when the backlog has goals in it (#23898): the goals the team works on, in the order asked for, and the backlog under them.
    const waiting = goals.filter(Backlog.isBacklog), working = goals.filter(g => !Backlog.isBacklog(g));
    goals = [...working, ...waiting];
    const inBacklog = waiting.length ? ` · ${waiting.length} in the backlog` : '';
    const viewFlat = () => !teamPage && flat;
    const root = el('div', `goal-decision-tracker${teamPage ? ' team-goals-tracker' : ''}`), refreshers = [], visibleReads = new Map();
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(items => { for (const item of items) if (item.isIntersecting && item.target.isConnected) { observer.unobserve(item.target); const run = visibleReads.get(item.target); visibleReads.delete(item.target); run?.(); } }, { rootMargin: '200px' }) : null;
    const cards = []; // each goal's key, paint and read, for the toolbar's expand-all / collapse-all
    const phoneQuery=matchMedia(PHONE_QUERY),relayout=()=>cards.forEach(c=>c.paint());phoneQuery.addEventListener?.('change',relayout);
    const tracker = { root, cards, teamPage, update: next => {
        if (!sameShape(goals, next)) return false;
        const active = goals.filter(g => g.state === 'active').length;
        goals = next; // the pending builder also takes the newest facts, without starting over
        cards.forEach((c, i) => { if (!sameGoal(c.g, goals[i]) || c.team !== teamOf(goals[i])) c.update(goals[i]); });
        if (active !== goals.filter(g => g.state === 'active').length) tracker.setView();
        return true;
    }, refresh: () => refreshers.forEach(run => run()), dispose: () => { observer?.disconnect();phoneQuery.removeEventListener?.('change',relayout); }, setView: () => { list.hidden = viewFlat(); flatList.hidden = !viewFlat(); summary.firstChild.textContent = `${goals.length} ${goals.length === 1 ? 'goal' : 'goals'}`; summary.lastChild.textContent = goals.length ? ` · ${goals.filter(g => g.state === 'active').length} active${inBacklog}` : ''; if (viewFlat()) { for (const c of cards) c.load(); tracker.paintFlat(); } } };
    mounts.set(teamPage, tracker);
    const summary = el('p', 'gl-summary'); summary.append(el('strong', null, `${goals.length} ${goals.length === 1 ? 'goal' : 'goals'}`), goals.length ? ` · ${goals.filter(g => g.state === 'active').length} active${inBacklog}` : ''); if (!teamPage) root.append(summary);
    const list = rowList({ kind: 'goal', label: `Goals, ${goals.length}`, fold: true, modes, select: !!selection, cls: 'goal-decision-list-rows' }), flatList = rowList({ kind: 'task', label: 'Tasks of the goals, flat', modes, cls: 'goal-decision-flat' });
    flatList.hidden = !viewFlat(); list.hidden = viewFlat(); root.append(list, flatList);
    let heading;
    const sortCards = () => {
        const value = c => sort?.key === 'name' ? c.g.title : sort?.key === 'status' ? stateWord(c.g) : sort?.key === 'progress' ? (allTasksOf(c.g.rollup) ? Number(c.g.rollup?.done || 0) / allTasksOf(c.g.rollup) : 0) : c.g.updated_at || c.g.updatedAt || '';
        for (const held of [false, true]) {
            const group = cards.filter(c => Backlog.isBacklog(c.g) === held).sort((a,b) => a.card.compareDocumentPosition(b.card) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1), ordered = [...group].sort((a,b) => { const x=value(a),y=value(b); return (sort?.dir === 'asc' ? 1 : -1) * (typeof x === 'number' ? x-y : String(x).localeCompare(String(y),undefined,{numeric:true})); });
            const slots = group.map(c => { const slot=document.createComment('goal order'); c.card.replaceWith(slot); return slot; });
            slots.forEach((slot,i) => slot.replaceWith(ordered[i].card));
        }
    };
    const header = () => rowHeader({ modes, columns: modes.columns, sort: sort ? {...sort,key:sort.key === 'time'?'updated':sort.key} : null, select: selection?.all, onSort: (key,dir) => {
        if (onSort) { onSort(key === 'updated'?'time':key,dir); return; }
        sort={key,dir};browserLocal.set('coral-goals-column-sort',JSON.stringify(sort));sortCards();const next=header();heading.replaceWith(next);heading=next;heading.querySelector(`[data-ir-ctl="sort:${key}"]`)?.focus({preventScroll:true});
    }});
    heading=header();list.append(heading);
    if (!goals.length && !teamPage) { const empty = el('div', 'empty-state'); empty.append(el('p', 'empty-state-line', 'No goals yet. A goal says what the team is for and when it is done; tasks belong to it.'), button('btn btn-primary', 'New goal', newGoal)); list.append(empty); }
    if (teamPage && selection) {
        list.classList.toggle('ir-selecting', goals.some(g => selection.of(g).checked));
        let timer = 0, origin = null;
        const stop = () => { clearTimeout(timer); timer = 0; origin = null; };
        list.addEventListener('pointerdown', e => {
            const row = e.target.closest('.goal-decision-head'), g = goals.find(g => String(g.id) === row?.dataset.goalId);
            if (e.pointerType !== 'touch' || !g || selection.of(g).disabled) return;
            const hold = () => { timer = 0; const mute = ev => { ev.preventDefault(); ev.stopPropagation(); document.removeEventListener('click', mute, true); }; document.addEventListener('click', mute, true); setTimeout(() => document.removeEventListener('click', mute, true), 800); selection.of(g).onChange(true, e); navigator.vibrate?.(8); };
            origin = { x: e.clientX, y: e.clientY, at: e.timeStamp, hold }; timer = setTimeout(hold, 450);
        });
        list.addEventListener('pointerup', e => { if (timer && origin && e.timeStamp - origin.at >= 450) { clearTimeout(timer); origin.hold(); } }); // a finger held 450 ms is a long press even when the timer is late: a loaded phone can run it after the lift (task #27505)
        list.addEventListener('pointermove', e => { if (origin && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 8) stop(); });
        for (const type of ['pointerup', 'pointercancel', 'pointerleave']) list.addEventListener(type, stop);
        // A selection redraw replaces this list before the touch ends: suppress that one click on its replacement too.
        list.addEventListener('contextmenu', e => { if (timer || list.classList.contains('ir-selecting')) e.preventDefault(); });
    }
    tracker.paintFlat = () => {
        if (!viewFlat()) return;
        const rows = [];
        const RANK = { in_progress: 0, review_pending: 1, blocked: 2, parked: 3, pending: 4, draft: 4, completed: 5, skipped: 6 }, at = x => Date.parse(x.updated_at || x.created_at || 0) || 0; // grouped by state (open ones first, Done, then Cancelled), the newest first inside a group
        for (const c of cards) { for (const t of c.st.tasks) rows.push({ t, c }); if (c.st.loaded && !c.st.tasks.length) rows.push({ t: null, c }); } // a goal with no task is a row too: a new goal shows in Flat tasks
        rows.sort((x, y) => (x.t ? RANK[x.t.status] ?? 4 : -1) - (y.t ? RANK[y.t.status] ?? 4 : -1) || at(y.t || y.c.g) - at(x.t || x.c.g));
        const goalOnly = rows.filter(r => !r.t).length;
        summary.firstChild.textContent = `${rows.length - goalOnly} ${rows.length - goalOnly === 1 ? 'task' : 'tasks'}`; summary.lastChild.textContent = ' · flat list: every row shows its team and goal';
        const loading = cards.some(c => c.st.busy || !c.st.loaded && !c.st.error), items = rows.map(({ t, c }) => ({ m: t ? c.flatModel(t) : c.goalModel(), c }));
        const build = ({ m, c }) => { const row = rowOf(m, { modes }).row; const sp = splitKey(c.g.board_id); importOnce('./glossary.js').then(g => g.decorateGlossary(row, { server: sp.server, board: sp.name }, { selector: '.ir-name,.ir-context' })).catch(() => {}); return row; };
        if (!items.length) { swapRows(flatList, [el('p', 'goal-decision-note', loading ? 'Loading…' : 'No tasks on these goals.')]); return; }
        LB.patchRows(flatList, items, { key: it => it.m.key, sig: it => LB.rowSig(it.m, { modes }), build, model: it => it.m }); // a goal's load paints this again: a row whose facts did not change keeps its node, its callbacks the new ones
    };
    let appendTo = list;
    function section(o) {
        const head = Backlog.sectionHead(o);
        appendTo.append(head);
    }
    function buildGoal(g, index) {
        const team = g.board_id, key = JSON.stringify([team, g.id]);
        keep(entries, key, () => ({ items: [], tasks: [], answered: [], at: 0, loaded: false, busy: false, error: '', cursor: '', waiters: [] }));
        const st = entries.get(key), card = el('section', 'goal-decision-card'); card.dataset.goalKey = key;
        keep(folds, key, () => !teamPage && index < 2); // a goal seen before keeps the fold it has; a new one: the top two open
        const body = el('div', 'goal-decision-body'), groupId = `ir-g-${String(team).replace(/[^\w-]/g, '_')}-${g.id}`;
        const open = opener => openGoal(g, 'tasks', opener);
        const start = () => Backlog.startGoal(team, g, { onStarted: () => { folds.set(key, true); }, onOpen: () => openGoal(g, 'tasks') });
        card.append(body);
        const backlog = Backlog.isBacklog(g);
        if (waiting.length && working.length && index === 0) section({ label: 'Active', count: working.length });
        if (backlog && index === working.length) section({ label: 'Backlog', count: waiting.length, note: Backlog.SECTION_NOTE, open: backlogOpen, onToggle: open => { backlogOpen = open; for (const c of list.querySelectorAll('.goal-backlog')) c.hidden = !open; } });
        if (backlog) { card.classList.add('goal-backlog'); card.hidden = !backlogOpen; }
        const fold = open => { folds.set(key, open); card.classList.toggle('is-collapsed', !open); card.querySelector('.goal-decision-head')?.setAttribute('aria-expanded', String(open)); if (open) load(false); }; // the library flips the group and the button in place (setFold): no redraw
        const teamModel = { text: safe(teamOf(g)), run: () => openTeam(g) };
        const asksOf = () => [...(st.answered || []), ...questions(g).filter(a => !(st.answered || []).some(b => b.id === a.id && b.board === a.board))];
        const subject = a => ({ team, stateOf: decisionState, openFile: (x, opener, files) => openFile(g, x, opener, files), openQuestion, dismissQuestion, fileContext: x => decisionFiles(st.items, x, team), ...a });
        const group = groupBody(groupId, folds.get(key), `Goal ${g.id}: ${safe(g.title)}`); group.classList.add('goal-decision-body'); // kept across paints: its rows are patched by key (task #25793)
        let decoratedHead = null;
        function paint(keepPlace = true) {
            const expanded = folds.get(key), stateLabel = safe(stateWord({ ...g, blockedOn: g.blockedOn || g.blocked_on })), asks = asksOf(), c = counts(st.items);
            const pending = asks.filter(a => !a.answered).length, waits = [pending ? `${pending} ${pending === 1 ? 'question' : 'questions'}` : '', ''].filter(Boolean).join(' · ');
            const stamps = [g.updated_at || g.updatedAt, ...st.tasks.map(t => t.updated_at), ...st.items.map(a => a.review?.at || a.created_at), ...asks.map(a => a.answered_at || a.at)].filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a));
            const total = allTasksOf(g.rollup || {}), tone = stateTone(g);
            const head = rowOf({ kind: 'goal', key: `g:${key}`, depth: 0, id: g.id, showId: false /* no number drawn, as a Needs you goal head (task #24522, the Operator: keep things consistent); the name still says Goal N */, inheritTeam: teamPage, select: selection?.of(g), title: safe(g.title), cls: `list-row gl-row gl-goal-row goal-decision-head${backlog ? ' goal-backlog-row' : ''}`, data: { 'goal-key': key, 'goal-id': String(g.id) },
                open: { run: opener => !teamPage && opener?.classList?.contains('ir-row') ? (() => { const next = !folds.get(key); setFold(head, next); fold(next); })() : open(opener), label: `Open Goal #${g.id} ${safe(g.title)}` } /* a click on the row's empty part folds it (#22230); the title and Open goal open it */, progress: total || teamPage || backlog ? { done: Number(g.rollup?.done) || 0, total } : undefined, team: teamModel, status: { text: safe(stateWord({ ...g, blockedOn: g.blockedOn || g.blocked_on })), tone },
                cols: [{ key: 'review', node: c.review ? (() => { const pill=el('span', 'chip ir-tone-blue'); pill.append(el('span', 'ir-mode-normal-text', `${c.review} to review`),el('span', 'ir-mode-compact-text', String(c.review))); pill.title=`${c.review} to review`;return pill; })() : el('span', 'ir-mode-compact-text', '—') }, { key: 'age', text: g.created_at ? `${Math.max(0, Math.floor((Date.now() - Date.parse(g.created_at)) / 86400000))} d` : '—' }],
                context: [...(g.new_comments > 0 ? [{ node: Object.assign(document.createElement('span'), { className: 'goal-new-comments', textContent: 'New comments' }) }] : []), ...(waits ? [{ strong: waits }] : []), ...(g.done_when || g.doneWhen ? [`Done when: ${safe(g.done_when || g.doneWhen)}`] : [])], agent: !teamPage && g.driver ? { name: safe(g.driver) } : undefined, time: (teamPage ? g.updated_at || g.updatedAt : stamps[0]) ? { at: teamPage ? g.updated_at || g.updatedAt : stamps[0] } : undefined,
                actions: [...(backlog ? [{ label: 'Start goal', primary: true, run: start }] : []), { label: 'Open', run: open }, { label: 'Add task', run: () => window.showCreateTaskModal?.({ project: team, goal_id: g.id, onCreated: () => load(false, true) }) }], more: [{ label: expanded ? 'Collapse goal' : 'Expand goal', run: () => { setFold(head, !folds.get(key)); fold(!folds.get(key)); } }, ...(['active', 'blocked'].includes(g.state) ? [{ label: 'Move to backlog', run: () => Backlog.moveToBacklog(team, g) }] : []), { label: 'Copy for an agent', run: () => importOnce('./agent_copy_button.js').then(m => m.copyForAgent('goal', `Goal #${g.id}: ${g.title}. Team ${team}. Run coral-board goal show ${g.id}.`)) }],
                fold: { open: expanded, controls: groupId, onToggle: fold, rowOpens: teamPage } }, { modes }).row;
            // Only nearby headings need render-time glossary measurement. Visiting
            // every off-screen heading forces layout after each decoration.
            if (decoratedHead) { observer?.unobserve(decoratedHead); visibleReads.delete(decoratedHead); }
            decoratedHead = head;
            const decorate = () => { if (!head.isConnected) return; const sp = splitKey(team); importOnce('./glossary.js').then(m => m.decorateGlossary(head, { server: sp.server, board: sp.name }, { selector: '.ir-name,.ir-context' })).catch(() => {}); };
            if (chunked && observer) { visibleReads.set(head, decorate); observer.observe(head); } else queueMicrotask(decorate);
            head.setAttribute('aria-label', `${head.getAttribute('aria-label')}. ${stateLabel}`);
            const tg = head.querySelector(':scope > .ir-side .ir-fold'); tg.classList.add('goal-decision-toggle'); tg.dataset.goalId = String(g.id); tg.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} goal ${g.id}: ${safe(g.title)}, ${stateLabel}`);
            { const nm = head.querySelector('.ir-name'), text = [...nm.childNodes].find(n => n.nodeType === 3); nm.classList.add('gl-goal-name'); nm.querySelector('.ir-mode-title')?.classList.add('goal-decision-title'); if (text) { const t = el('span', 'goal-decision-title'); t.textContent = text.textContent; text.replaceWith(t); } } /* the title alone keeps its hook; the id sits beside it */ { const chip = head.querySelector('.ir-status .chip'); /* in the side, or on a phone in the meta line (task #24522) */ chip?.classList.add('goal-decision-state', `goal-state-${g.state || 'unknown'}`); chip?.setAttribute('aria-label', stateLabel); if (chip) chip.title = stateLabel; }
            head.querySelector('.ir-mode-progress-words')?.replaceChildren(' tasks');
            head.querySelector('.ir-prog')?.setAttribute('aria-label', `${Number(g.rollup?.done) || 0} of ${total} done`);
            if (backlog) { const prog = head.querySelector('.ir-prog'); if (prog) { prog.classList.add('goal-held-count'); prog.replaceChildren(Backlog.heldText(g.rollup)); prog.setAttribute('aria-label', Backlog.heldText(g.rollup)); } }
            head.querySelector('.ir-id')?.classList.add('goal-decision-id'); head.querySelector('.ir-team')?.querySelector('a, button')?.classList.add('goal-decision-team'); head.querySelector('.ir-prog')?.classList.add('goal-decision-task-progress');
            const ctx = head.querySelector('.ir-context'); ctx?.classList.add('gl-goal-meta'); ctx?.querySelector('strong')?.classList.add('gl-waits');
            card.classList.toggle('is-collapsed', !expanded);
            group.hidden = !expanded;

            const nodes = [head, group];
            {
                if (backlog && isPhoneLayout()) { const go = button('btn btn-primary goals-start goal-start-inline', 'Start goal', start); head.querySelector(':scope > .ir-side')?.append(go); } // a phone has no hover bar: the button sits in the open goal's own row, 36 px as the mock draws it (task #23898)
                const taskIds = new Set(st.tasks.map(t => Number(t.id))), looseFiles = st.items.filter(a => !taskIds.has(Number(a.task_id))), looseAsks = asks.filter(a => !taskIds.has(Number(a.task_id)));
                const items = groupItems(st.tasks, looseFiles, looseAsks, subject({ goalTitle: g.title, files: st.items, questions: asks, held: backlog, modes }));
                LB.patchRows(group, items, { key: it => it.m.key, sig: it => LB.rowSig(it.m, { modes }), build: it => groupRow(it, { team, modes }), model: it => it.m }); // a goal's load paints this again: a row whose facts did not change keeps its node, its callbacks the new ones
                for (const n of [...group.children]) if (!n.classList.contains('ir-row')) n.remove(); // the notes and buttons below the rows are drawn fresh each paint, as before
                if (st.error) { const e = el('p', 'goal-decision-error', st.error); e.setAttribute('role', 'alert'); e.append(button('btn btn-small', 'Retry', () => load(false, true))); group.append(e); }
                if (!st.loaded) group.append(el('p', 'goal-decision-note', st.error ? 'Decisions are unavailable.' : 'Loading…'));
                else if (!st.tasks.length && !st.items.length && !asks.length) group.append(el('p', 'goal-decision-note', teamPage ? 'No tasks, review documents or questions on this goal.' : 'No tasks yet'));
                if (st.cursor) { const more = button('btn btn-small', st.busy ? 'Loading…' : 'Load more files', () => load(true)); more.disabled = st.busy; group.append(more); }
            }


            swapRows(card, nodes, { keepPlace });
            tracker.paintFlat?.();
        }
        const flatModel = t => {
            const asks = asksOf(), mine = a => Number(a.task_id) === Number(t.id), q = asks.filter(a => mine(a) && !a.answered).length, f = st.items.filter(a => mine(a) && decisionState(a) === 'review').length;
            return taskModel(t, { team, goalTitle: g.title, goalId: g.id, goalRun: open, teamNode: teamModel, depth: 0, held: backlog, context: [[q ? `${q} ${q === 1 ? 'question' : 'questions'}` : '', f ? `${f} ${f === 1 ? 'file' : 'files'}` : ''].filter(Boolean).join(' · ')] });
        };
        async function readTasks() {
            const rows = new Map(), seen = new Set(); let cursor = '';
            do {
                const data = await limitedRead(() => readGoalJSON(team, `/tasks?goal=${encodeURIComponent(g.id)}&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
                if (!Array.isArray(data.tasks)) throw Error('Tasks could not be read.');
                for (const t of data.tasks) rows.set(t.id, t);
                cursor = typeof data.next_cursor === 'string' ? data.next_cursor : '';
                if (cursor && seen.has(cursor)) throw Error('The task list could not be read completely. Retry.');
                seen.add(cursor);
            } while (cursor);
            return [...rows.values()];
        }
        async function readAnswered() {
            const source = splitKey(team), rows = new Map(), seen = new Set(); let cursor = '';
            do {
                const response = await limitedRead(() => serverFetch(source.server, `/api/operator-asks?board=${encodeURIComponent(source.name)}&goal=${encodeURIComponent(g.id)}&state=answered&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
                if (!response.ok) { const error = Error(`Answered questions could not be read (HTTP ${response.status}).`); error.status = response.status; throw error; }
                const data = await response.json();
                if (!Array.isArray(data.asks)) throw Error('Answered questions could not be read.');
                for (const a of data.asks) rows.set(a.id, { ...a, server: source.server, answered: true });
                cursor = typeof data.next_cursor === 'string' ? data.next_cursor : '';
                if (cursor && seen.has(cursor)) throw Error('Answered questions could not be read completely. Retry.');
                seen.add(cursor);
            } while (cursor);
            return [...rows.values()];
        }
        async function load(more, retry = false) {
            if ((!folds.get(key) && !viewFlat()) || (st.error && !retry)) return;
            if (st.busy) { st.waiters.push(() => { if (card.isConnected) paint(); }); return; }
            if ((!more && st.loaded && Date.now() - st.at < 30000)) return;
            const revision = changeRevision;
            st.busy = true;
            try { if (!more) { st.tasks = await readTasks(); st.answered = await readAnswered(); } const response = await limitedRead(() => boardFetch(team, `/artifacts?goal=${encodeURIComponent(g.id)}&tag=for%20review&tag=approved&tag=changes%20requested&tag=denied&versions=newest&sort=name&limit=50${more && st.cursor ? `&cursor=${encodeURIComponent(st.cursor)}` : ''}`)); if (response.status === 403 || response.status === 404) { st.items = []; st.tasks = []; st.answered = []; st.loaded = false; } if (!response.ok) throw Error(response.status === 403 ? 'Artifacts are only available to the account this computer is linked to.' : `Decisions could not be read (HTTP ${response.status}).`); const data = await response.json(); if (!Array.isArray(data.artifacts)) throw Error('Decisions could not be read.'); const merged = new Map((more ? st.items : []).map(a => [itemKey(a), a])); for (const a of data.artifacts) if (decisionState(a) !== 'shared') merged.set(itemKey(a), a); st.items = decisionOrder([...merged.values()]); st.cursor = typeof data.next_cursor === 'string' ? data.next_cursor : ''; st.loaded = true; st.at = Date.now(); st.error = ''; } catch (e) { if ([403, 404].includes(e.status)) { st.items = []; st.tasks = []; st.answered = []; st.loaded = false; } st.error = e.message || 'Decisions could not be read.'; } finally { st.busy = false; if (card.isConnected) paint(); for (const run of st.waiters.splice(0)) run(); if (revision !== changeRevision) { st.at = 0; if (mounts.get(teamPage) === tracker && root.isConnected && root.getClientRects().length) queueMicrotask(() => tracker.refresh()); } }
        }
        refreshers.push(() => { if (folds.get(key) || viewFlat()) load(false); }); cards.push({ key, g, card, paint, st, team: teamOf(g), update(next) { g = next; this.g = next; this.team = teamOf(g); paint(false); }, flatModel, goalModel: () => ({ kind: 'goal', key: `fg:${key}`, depth: 0, id: g.id, title: safe(g.title), cls: 'list-row gl-row gl-task gl-goal-only', data: { 'goal-id': String(g.id) }, open: { run: open }, team: teamModel, status: { text: safe(g.state ? g.state[0].toUpperCase() + g.state.slice(1) : 'Unknown'), tone: stateTone(g) }, agent: g.driver ? { name: safe(g.driver) } : undefined, time: (g.updated_at || g.updatedAt) ? { at: g.updated_at || g.updatedAt } : undefined, context: ['No tasks yet'], actions: [{ label: 'Open goal', run: open }] }), load: () => load(false) });
        visibleReads.set(card, () => load(false)); observer?.observe(card);
        paint(); appendTo.append(card); if (folds.get(key) || viewFlat()) queueMicrotask(() => { if (card.isConnected) load(false); });
    }
    // Large Inbox lists yield between small batches so input and first paint do
    // not wait for every off-screen goal's DOM. A replaced list stops its work.
    let next = 0;
    const chunked = !teamPage && goals.length > 40;
    if (chunked) root.setAttribute('aria-busy', 'true');
    const buildNext = () => {
        if (mounts.get(teamPage) !== tracker || (next > 0 && !root.isConnected)) return;
        const began = performance.now(), start = next;
        appendTo = chunked ? document.createDocumentFragment() : list;
        do { buildGoal(goals[next], next++); }
        while (next < goals.length && (!chunked || (next - start < 8 && (next - start < 4 || performance.now() - began < 24))));
        if (chunked) list.append(appendTo);
        if (next < goals.length) setTimeout(buildNext, 0);
        else { trim(entries, goals.length); trim(folds, goals.length); root.removeAttribute('aria-busy'); if (!onSort && sort) sortCards(); root.dispatchEvent(new CustomEvent('coral:goals-built')); }
    };
    if (goals.length) { if (chunked) setTimeout(buildNext, 0); else buildNext(); }
    else { trim(entries, 0); trim(folds, 0); }
    return root;
}
// Existing decisions notify every ledger. Invalidate rather than inventing local review state.
const refreshMounted = () => { for (const tracker of mounts.values()) if (tracker.root.isConnected && tracker.root.getClientRects().length) tracker.refresh(); };
pollEvery(refreshMounted, 30000);
function changed() { changeRevision++; for (const st of entries.values()) st.at = 0; refreshMounted(); }
onArtifactsRev(changed);
for (const type of ['coral:review-approved', 'coral:reviews-changed']) document.addEventListener(type, changed);

// A reply removes the open ask before the answered-history read: repaint from both authoritative lists.
let lastQuestions = JSON.stringify(operatorAsks());
onOperatorAsksChanged(() => { const next = JSON.stringify(operatorAsks()); if (next === lastQuestions) return; lastQuestions = next; changed(); });
