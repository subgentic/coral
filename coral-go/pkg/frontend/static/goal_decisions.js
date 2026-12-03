/* The approved Goals decision ledger (#21846). Reads expanded and nearby visible goals;
 * existing board artifact records remain the authority for identity and decisions. */
import { boardFetch, serverFetch, splitKey } from './server_base.js';
import { loadStyles } from './lazy_styles.js';
import { importOnce } from './import_once.js';
import { markHidden } from './visible_marks.js';

import { whenText } from './when_text.js';
import { pollEvery } from './overload.js';
import { browserLocal } from './safe_storage.js';
import { onArtifactsRev } from './artifacts_feed.js';
import { allTasksOf, stateWord, stateTone } from './goal_words.js';
const { taskPhrase } = await importOnce('./task_label.js');
const { operatorAsks, onOperatorAsksChanged } = await importOnce('./operator_asks.js');
const { needsReviewAttention } = await importOnce('./inbox_review_state.js');
const { el } = await importOnce('./dom_el.js');
const { moreMenu } = await importOnce('./more_menu.js');
const { taskRows, subjectRows, taskModel } = await importOnce('./goal_ledger_rows.js');
const Backlog = await importOnce('./goal_backlog.js');
const { rowList, rowOf, swapRows, goalBrief, groupBody, setFold, rowHeader } = await importOnce('./inbox_row.js');
const DT = await importOnce('./data_table.js');
const { avatar, chip } = DT;
const { isPhoneLayout } = await importOnce('./phone_layout.js');

const { readGoalJSON } = await importOnce('./goal_view.js');
const { foldAllButton } = await importOnce('./fold_all_button.js');
const { agentLink, liveAgentOf } = await importOnce('./agent_link.js');
const { readableName, itemKey, managedHex } = await importOnce('./artifact_item.js');
const { fileContext } = await importOnce('./artifact_file_context.js');
await loadStyles('goal_decisions.css');
await loadStyles('goal_ledger.css');
const Compact = await importOnce('./goal_compact.js');
await loadStyles('goal_compact.css');
const safe = t => markHidden(String(t || ''), { strict: true });
const button = (cls, text, run) => { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', run); return b; };
const entries = new Map(), folds = new Map(), foldButtons = new Set();
let backlogOpen = true; // the Backlog section, folded or not, for as long as this page lives
const cardsOf = () => mounted?.cards || [];
let flat = browserLocal.get('coral-goals-flat') === '1'; // a blocked store: the nested view
const allOpen = () => (cardsOf().length ? cardsOf().every(c => folds.get(c.key)) : null); // the goals' own state for the toolbar's expand-all / collapse-all (#22056)
const syncFoldButtons = () => { for (const b of foldButtons) { if (b.isConnected) b.dataset.live = '1'; else if (b.dataset.live) { foldButtons.delete(b); continue; } b.sync(); } };
/** The toolbar's expand-all / collapse-all for the goals on the page. */
export function goalFoldButton() {
    const b = foldAllButton('goals', { isOpen: allOpen, setAll: open => { for (const c of cardsOf()) { folds.set(c.key, open); c.paint(); if (open) c.load(); } syncFoldButtons(); } });
    const label = el('span', 'fold-all-label'), sync = b.sync; b.classList.remove('btn-quiet', 'btn-icon'); b.classList.add('btn-small'); b.append(label);
    b.sync = () => { sync(); label.textContent = b.getAttribute('aria-label').startsWith('Collapse') ? 'Collapse all' : 'Expand all'; b.hidden = b.hidden || flat; }; // mock v4: a bordered control with its words; nothing folds in Flat tasks, so it is hidden there
    b.classList.add('goals-fold-all'); foldButtons.add(b); b.sync();
    return b;
}
/** The toolbar's View (task #22888, the Operator: "use the filter button to show the filters"): its own menu, Nested (goal > task > files and questions) or Flat tasks (every task in one list), and
 * nothing else. The filters, the State menu and their count are behind the list bar's Filters button, as on every Inbox view. Built once; each new bar takes the same menu. */
const viewButtons = new Set();
const setFlat = on => { flat = on; browserLocal.set('coral-goals-flat', flat ? '1' : '0'); for (const x of viewButtons) if (x.isConnected) x.sync(); syncFoldButtons(); if (mounted) mounted.setView(); };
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
let mounted = null, reading = 0, changeRevision = 0; const readQueue = [];
async function limitedRead(run) { if (reading < 3) reading++; else await new Promise(resolve => readQueue.push(resolve)); try { return await run(); } finally { const next = readQueue.shift(); if (next) next(); else reading--; } }
export function decisionState(a) {
    const tags = a.tags || [];
    if (tags.includes('approved') || a.review?.state === 'approved') return 'approved';
    if (tags.includes('changes requested')) return 'sentback';
    if (tags.includes('denied')) return 'denied';
    return tags.includes('for review') ? 'review' : 'shared';
}
const classes = { approved: 'is-approved', sentback: 'is-sentback', denied: 'is-denied', review: 'is-review', shared: 'is-shared' };
const words = { approved: 'Approved', sentback: 'Sent back', denied: 'Denied', review: 'To review', shared: 'Shared' };
export const decisionOrder = items => [...items].sort((a, b) => Number(a.task_id || 0) - Number(b.task_id || 0) || readableName(a).localeCompare(readableName(b), undefined, { numeric: true }) || itemKey(a).localeCompare(itemKey(b)));
export const decisionFiles = (items, item, team) => ({ goalItems: items, ...fileContext(items, item, { key: itemKey, options: a => ({ hex: managedHex(a), server: splitKey(team).server, board: splitKey(team).name, filename: readableName(a), mediaType: a.media_type }) }) });
/** Keep the shared agent navigation and identity while displaying only its icon. */
function agentIcon(who, team, session = '') {
    const opts = { board: team, session }, person = avatar(who, safe(who), opts);
    const link = agentLink(who, opts), icon = person.querySelector('.dt-avatar');
    link.replaceChildren(...(icon ? [icon] : []));
    link.classList.add('goal-decision-agent-icon');
    if (link.tagName !== 'BUTTON') { link.setAttribute('role', 'img'); link.setAttribute('aria-label', safe(who)); }
    return link;
}
/** Keyboard row links and agent buttons are separate controls; nothing is built from HTML. */
export function decisionList(items, { team, onOpen, headings = true }) {
    const list = el('ul', 'goal-decision-list'), ordered = decisionOrder(items), tasks = new Set(ordered.map(a => a.task_id)); let previous;
    for (const a of ordered) {
        if (headings && tasks.size > 1 && previous !== a.task_id) { const sub = el('li', 'goal-decision-subhead', a.task_id ? taskPhrase(a.task_id, safe(a.task_title)) : 'No task'); list.append(sub); previous = a.task_id; }
        const status = decisionState(a), li = el('li', `list-row goal-decision-row ${classes[status]}`); if (status === 'review' && needsReviewAttention(a)) li.classList.add('is-unread'); li.dataset.fileKey = itemKey(a); li.dataset.artifactId = itemKey(a);
        const mark = el('span', 'goal-decision-mark', status === 'approved' ? '✓' : status === 'sentback' ? '↺' : '•'); mark.setAttribute('aria-hidden', 'true');
        const tile = el('span', 'goal-decision-type', /markdown/.test(a.media_type || '') || /\.md$/i.test(a.name) ? 'M↓' : '↗'); tile.setAttribute('aria-hidden', 'true');
        const open = () => onOpen(a, li.querySelector('.goal-decision-name'), decisionFiles(ordered, a, team));
        const name = button('goal-decision-name', readableName(a), open); name.title = readableName(a);
        const question = el('span', 'goal-decision-question', status === 'sentback' && a.review_note ? `Sent back: “${safe(a.review_note)}”` : [status === 'approved' ? 'Approved' : status === 'sentback' ? 'Sent back' : '', safe(a.review_question || '')].filter(Boolean).join(' · ')); question.title = question.textContent;
        const who = a.produced_by || a.uploaded_by || a.uploader || '', agent = el('span', 'goal-decision-agent');
        if (who) { agent.append(agentIcon(who, team, a.session_id || '')); const live = liveAgentOf(who, { board: team, session: a.session_id || '' }); if (status === 'sentback' && live) { const liveState = safe(live.status || ''); if (liveState) agent.append(el('span', 'goal-decision-live', ` · ${liveState}`)); } }
        const chip = el('span', `chip goal-decision-chip ${classes[status]}`, words[status]);
        const last = ['review', 'shared'].includes(status) ? button('goal-decision-open', 'Open ↗', open) : el('time', 'goal-decision-time', whenText(a.review?.at || a.created_at));
        li.append(mark, tile, name, question, agent, chip, last);
        li.addEventListener('click', e => { if (!e.target.closest('button,a')) open(); });
        list.append(li);
    }
    return list;
}
function counts(items) {
    const c = { approved: 0, sentback: 0, review: 0, denied: 0, shared: 0 }; for (const a of items) c[decisionState(a)]++;
    return c;
}
/** Source-qualified cache: a failed refresh keeps the prior records with an error. */
export function goalTracker({ goals, teamOf, openGoal, openTeam, openFile, closeGoal, questions = () => [], openQuestion = () => {}, dismissQuestion = null, teamPage = false, selection = null, sort = null, onSort = () => {}, newGoal = () => {} }) {
    mounted?.dispose();
    // The list has two sections when the backlog has goals in it (#23898): the goals the team works on, in the order asked for, and the backlog under them.
    const waiting = goals.filter(Backlog.isBacklog), working = goals.filter(g => !Backlog.isBacklog(g));
    goals = [...working, ...waiting];
    const inBacklog = waiting.length ? ` · ${waiting.length} in the backlog` : '';
    const viewFlat = () => !teamPage && flat, table = teamPage && !isPhoneLayout();
    const root = el('div', `goal-decision-tracker${teamPage ? ' team-goals-tracker' : ' goals-compact'}`), refreshers = [], visibleReads = new Map();
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(items => { for (const item of items) if (item.isIntersecting && item.target.isConnected) { observer.unobserve(item.target); visibleReads.get(item.target)?.(); } }, { rootMargin: '200px' }) : null;
    const cards = []; // each goal's key, paint and read, for the toolbar's expand-all / collapse-all
    mounted = { root, cards, refresh: () => refreshers.forEach(run => run()), dispose: () => observer?.disconnect(), setView: () => { list.hidden = viewFlat(); flatList.hidden = !viewFlat(); summary.firstChild.textContent = `${goals.length} ${goals.length === 1 ? 'goal' : 'goals'}`; summary.lastChild.textContent = goals.length ? ` · ${goals.filter(g => g.state === 'active').length} active${inBacklog}` : ''; if (viewFlat()) { for (const c of cards) c.load(); mounted.paintFlat(); } } };
    const summary = el('p', 'gl-summary'); summary.append(el('strong', null, `${goals.length} ${goals.length === 1 ? 'goal' : 'goals'}`), goals.length ? ` · ${goals.filter(g => g.state === 'active').length} active${inBacklog}` : ''); if (!teamPage) root.append(summary);
    const list = rowList({ kind: 'goal', label: `Goals, ${goals.length}`, fold: true, table, select: !!selection, cls: 'goal-decision-list-rows' }), flatList = rowList({ kind: 'task', label: 'Tasks of the goals, flat', cls: 'goal-decision-flat' });
    flatList.hidden = !viewFlat(); list.hidden = viewFlat(); root.append(list, flatList);
    if (!teamPage) list.append(Compact.compactHeader());
    if (!goals.length && !teamPage) { const empty = el('div', 'empty-state'); empty.append(el('p', 'empty-state-line', 'No goals yet. A goal says what the team is for and when it is done; tasks belong to it.'), button('btn btn-primary', 'New goal', newGoal)); list.append(empty); }
    if (table) {
        list.style.setProperty('--ir-cols', 'var(--ir-sel-cw) minmax(12rem,1fr) minmax(10rem,13rem) 100px 76px var(--ir-fold-cw)');
        list.append(rowHeader({ columns: [{ key: 'name', label: 'Goal', sort: true }, { key: 'progress', label: 'Progress', sort: true }, { key: 'status', label: 'Status', sort: true }, { key: 'time', label: 'Updated', sort: true, firstDir: 'desc', align: 'end' }, { key: 'fold', label: 'Expand goal', hideLabel: true }], sort, onSort, select: selection?.all }));
    }
    if (teamPage && selection && !table) {
        list.classList.toggle('ir-selecting', goals.some(g => selection.of(g).checked));
        let timer = 0, origin = null;
        const stop = () => { clearTimeout(timer); timer = 0; origin = null; };
        list.addEventListener('pointerdown', e => {
            const row = e.target.closest('.goal-decision-head'), g = goals.find(g => String(g.id) === row?.dataset.goalId);
            if (e.pointerType !== 'touch' || !g || selection.of(g).disabled) return;
            origin = { x: e.clientX, y: e.clientY };
            timer = setTimeout(() => { const mute = ev => { ev.preventDefault(); ev.stopPropagation(); document.removeEventListener('click', mute, true); }; document.addEventListener('click', mute, true); setTimeout(() => document.removeEventListener('click', mute, true), 800); selection.of(g).onChange(true, e); navigator.vibrate?.(8); }, 450);
        });
        list.addEventListener('pointermove', e => { if (origin && Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 8) stop(); });
        for (const type of ['pointerup', 'pointercancel', 'pointerleave']) list.addEventListener(type, stop);
        // A selection redraw replaces this list before the touch ends: suppress that one click on its replacement too.
        list.addEventListener('contextmenu', e => { if (timer || list.classList.contains('ir-selecting')) e.preventDefault(); });
    }
    mounted.paintFlat = () => {
        if (!viewFlat()) return;
        const rows = [];
        const RANK = { in_progress: 0, review_pending: 1, blocked: 2, parked: 3, pending: 4, draft: 4, completed: 5, skipped: 6 }, at = x => Date.parse(x.updated_at || x.created_at || 0) || 0; // grouped by state (open ones first, Done, then Cancelled), the newest first inside a group
        for (const c of cards) { for (const t of c.st.tasks) rows.push({ t, c }); if (c.st.loaded && !c.st.tasks.length) rows.push({ t: null, c }); } // a goal with no task is a row too: a new goal shows in Flat tasks
        rows.sort((x, y) => (x.t ? RANK[x.t.status] ?? 4 : -1) - (y.t ? RANK[y.t.status] ?? 4 : -1) || at(y.t || y.c.g) - at(x.t || x.c.g));
        const goalOnly = rows.filter(r => !r.t).length;
        summary.firstChild.textContent = `${rows.length - goalOnly} ${rows.length - goalOnly === 1 ? 'task' : 'tasks'}`; summary.lastChild.textContent = ' · flat list: every row shows its team and goal';
        const loading = cards.some(c => c.st.busy || !c.st.loaded && !c.st.error), nodes = rows.map(({ t, c }) => rowOf(t ? c.flatModel(t) : c.goalModel()).row);
        if (!nodes.length) nodes.push(el('p', 'goal-decision-note', loading ? 'Loading…' : 'No tasks on these goals.'));
        swapRows(flatList, nodes);
    };
    function section(o) {
        const head = Backlog.sectionHead(o);
        if (!table) { list.append(head); return; }
        const group = el('div'), line = el('div'), cell = el('div'); group.setAttribute('role', 'rowgroup'); line.setAttribute('role', 'row'); cell.setAttribute('role', 'cell'); cell.setAttribute('aria-colspan', selection ? '6' : '5');
        cell.append(head); line.append(cell); group.append(line); list.append(group);
    }
    for (const [index, g] of goals.entries()) {
        const team = g.board_id, key = JSON.stringify([team, g.id]);
        if (!entries.has(key)) { if (entries.size >= 200) entries.delete(entries.keys().next().value); entries.set(key, { items: [], tasks: [], answered: [], at: 0, loaded: false, busy: false, error: '', cursor: '', waiters: [] }); }
        const st = entries.get(key), card = el('section', 'goal-decision-card'); card.dataset.goalKey = key; if (table) card.setAttribute('role', 'rowgroup');
        if (!folds.has(key)) { if (folds.size >= 200) folds.delete(folds.keys().next().value); folds.set(key, !teamPage && index < 2); }
        const body = el('div', 'goal-decision-body'), groupId = `ir-g-${String(team).replace(/[^\w-]/g, '_')}-${g.id}`;
        const open = opener => openGoal(g, 'tasks', opener);
        const start = () => Backlog.startGoal(team, g, { onStarted: () => { folds.set(key, true); }, onOpen: () => openGoal(g, 'tasks') });
        card.append(body);
        const backlog = Backlog.isBacklog(g);
        if (waiting.length && working.length && index === 0) section({ label: 'Active', count: working.length });
        if (backlog && index === working.length) section({ label: 'Backlog', count: waiting.length, note: Backlog.SECTION_NOTE, open: backlogOpen, onToggle: open => { backlogOpen = open; for (const c of list.querySelectorAll('.goal-backlog')) c.hidden = !open; } });
        if (backlog) { card.classList.add('goal-backlog'); card.hidden = !backlogOpen; }
        list.append(card);
        const fold = open => { folds.set(key, open); card.classList.toggle('is-collapsed', !open); card.querySelector('.goal-decision-head')?.setAttribute('aria-expanded', String(open)); if (open) load(false); syncFoldButtons(); }; // the library flips the group and the button in place (setFold): no redraw
        const teamModel = { text: safe(teamOf(g)), run: () => openTeam(g) };
        const asksOf = () => [...(st.answered || []), ...questions(g).filter(a => !(st.answered || []).some(b => b.id === a.id && b.board === a.board))];
        const subject = a => ({ team, stateOf: decisionState, openFile: (x, opener, files) => openFile(g, x, opener, files), openQuestion, dismissQuestion, fileContext: x => decisionFiles(st.items, x, team), ...a });
        function paint() {
            const expanded = folds.get(key), stateLabel = safe(stateWord({ ...g, blockedOn: g.blockedOn || g.blocked_on })), asks = asksOf(), c = counts(st.items);
            const pending = asks.filter(a => !a.answered).length, waits = [pending ? `${pending} ${pending === 1 ? 'question' : 'questions'}` : '', c.review ? `${c.review} to review` : ''].filter(Boolean).join(' · ');
            const stamps = [g.updated_at || g.updatedAt, ...st.tasks.map(t => t.updated_at), ...st.items.map(a => a.review?.at || a.created_at), ...asks.map(a => a.answered_at || a.at)].filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a));
            const total = allTasksOf(g.rollup || {}), tone = stateTone(g);
            const head = rowOf({ kind: 'goal', key: `g:${key}`, depth: 0, id: g.id, inheritTeam: teamPage, select: selection?.of(g), title: safe(g.title), cls: `list-row gl-row gl-goal-row goal-decision-head${backlog ? ' goal-backlog-row' : ''}`, data: { 'goal-key': key, 'goal-id': String(g.id) },
                open: { run: opener => !teamPage && opener?.classList?.contains('ir-row') ? (() => { const next = !folds.get(key); setFold(head, next); fold(next); })() : open(opener), label: `Open Goal #${g.id} ${safe(g.title)}` } /* a click on the row's empty part folds it (#22230); the title and Open goal open it */, progress: total || teamPage || backlog ? { done: Number(g.rollup?.done) || 0, total, tone: tone === 'neutral' ? '' : tone } : undefined, team: teamModel, status: { text: safe(stateWord({ ...g, blockedOn: g.blockedOn || g.blocked_on })), tone },
                context: [...(g.new_comments > 0 ? [{ node: Object.assign(document.createElement('span'), { className: 'goal-new-comments', textContent: 'New comments' }) }] : []), ...(waits ? [{ strong: waits }] : [])], agent: !teamPage && g.driver ? { name: safe(g.driver) } : undefined, time: (teamPage ? g.updated_at || g.updatedAt : stamps[0]) ? { at: teamPage ? g.updated_at || g.updatedAt : stamps[0] } : undefined,
                actions: [...(backlog ? [{ label: 'Start goal', primary: true, run: start }] : []), { label: 'Open goal', run: open }], more: [...(['active', 'blocked'].includes(g.state) ? [{ label: 'Move to backlog', run: () => Backlog.moveToBacklog(team, g) }] : []), { label: 'Copy for an agent', run: () => importOnce('./agent_copy_button.js').then(m => m.copyForAgent('goal', `Goal #${g.id}: ${g.title}. Team ${team}. Run coral-board goal show ${g.id}.`)) }],
                fold: { open: expanded, controls: groupId, onToggle: fold, rowOpens: teamPage } }, { table }).row;
            if (table) { head.querySelector(".ir-team")?.remove(); head.querySelector(".ir-agent")?.remove(); const progress = head.querySelector(".ir-prog"); progress?.setAttribute("role", "cell"); progress?.setAttribute("data-col", "progress"); }
            if (teamPage) { const status = head.querySelector('.ir-status'), progress = head.querySelector('.ir-prog'); if (status && progress) status.after(progress); }
            head.setAttribute('aria-label', `${head.getAttribute('aria-label')}. ${stateLabel}`);
            const tg = head.querySelector(':scope > .ir-side .ir-fold'); tg.classList.add('goal-decision-toggle'); tg.dataset.goalId = String(g.id); tg.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} goal ${g.id}: ${safe(g.title)}, ${stateLabel}`);
            { const nm = head.querySelector('.ir-name'), text = [...nm.childNodes].find(n => n.nodeType === 3); nm.classList.add('gl-goal-name'); if (text) { const t = el('span', 'goal-decision-title'); t.textContent = text.textContent; text.replaceWith(t); } } /* the title alone keeps its hook; the id sits beside it */ { const chip = head.querySelector('.ir-side .ir-status .chip'); chip?.classList.add('goal-decision-state', `goal-state-${g.state || 'unknown'}`); chip?.setAttribute('aria-label', stateLabel); if (chip) chip.title = stateLabel; }
            head.querySelector('.ir-prog')?.setAttribute('aria-label', `${Number(g.rollup?.done) || 0} of ${total} done`);
            if (backlog) { const prog = head.querySelector('.ir-prog'); if (prog) { prog.classList.add('goal-held-count'); prog.replaceChildren(Backlog.heldText(g.rollup)); prog.setAttribute('aria-label', Backlog.heldText(g.rollup)); } }
            head.querySelector('.ir-id').classList.add('goal-decision-id'); head.querySelector('.ir-team')?.querySelector('a, button')?.classList.add('goal-decision-team'); head.querySelector('.ir-prog')?.classList.add('goal-decision-task-progress');
            const ctx = head.querySelector('.ir-context'); ctx?.classList.add('gl-goal-meta'); ctx?.querySelector('strong')?.classList.add('gl-waits');
            card.classList.toggle('is-collapsed', !expanded);
            const group = groupBody(groupId, expanded, `Goal ${g.id}: ${safe(g.title)}`); group.classList.add('goal-decision-body');
            if (!teamPage) Compact.compactRow(head, { goal: g, reviews: c.review, start: backlog ? start : null });
            const nodes = [head, group];
            {
                if (backlog && !table && isPhoneLayout()) { const bar = el('div', 'goal-backlog-start'); bar.append(button('btn btn-primary goals-start', 'Start goal', start)); group.append(bar); } // a phone has no hover bar: the button is on the open row (#23898)
                group.append(goalBrief(safe(g.done_when || g.doneWhen || 'Not specified'), 1));
                group.append(...taskRows(st.tasks, subject({ goalTitle: g.title, files: st.items, questions: asks, held: backlog })));
                const taskIds = new Set(st.tasks.map(t => Number(t.id))), looseFiles = st.items.filter(a => !taskIds.has(Number(a.task_id))), looseAsks = asks.filter(a => !taskIds.has(Number(a.task_id)));
                group.append(...subjectRows(looseFiles, looseAsks, subject({})));
                if (st.error) { const e = el('p', 'goal-decision-error', st.error); e.setAttribute('role', 'alert'); e.append(button('btn btn-small', 'Retry', () => load(false, true))); group.append(e); }
                if (!st.loaded) group.append(el('p', 'goal-decision-note', st.error ? 'Decisions are unavailable.' : 'Loading…'));
                else if (!st.tasks.length && !st.items.length && !asks.length) group.append(el('p', 'goal-decision-note', teamPage ? 'No tasks, review documents or questions on this goal.' : 'No tasks yet'));
                if (st.cursor) { const more = button('btn btn-small', st.busy ? 'Loading…' : 'Load more files', () => load(true)); more.disabled = st.busy; group.append(more); }
            }
            if (!teamPage) Compact.compactChildren(group);
            if (table) { const cell = el('div'); cell.setAttribute('role', 'cell'); cell.setAttribute('aria-colspan', selection ? '6' : '5'); cell.append(...group.childNodes); group.setAttribute('role', 'row'); group.append(cell); }
            swapRows(card, nodes);
            mounted?.paintFlat?.();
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
            try { if (!more) { st.tasks = await readTasks(); st.answered = await readAnswered(); } const response = await limitedRead(() => boardFetch(team, `/artifacts?goal=${encodeURIComponent(g.id)}&tag=for%20review&tag=approved&tag=changes%20requested&tag=denied&versions=newest&sort=name&limit=50${more && st.cursor ? `&cursor=${encodeURIComponent(st.cursor)}` : ''}`)); if (response.status === 403 || response.status === 404) { st.items = []; st.tasks = []; st.answered = []; st.loaded = false; } if (!response.ok) throw Error(response.status === 403 ? 'Artifacts are only available to the account this computer is linked to.' : `Decisions could not be read (HTTP ${response.status}).`); const data = await response.json(); if (!Array.isArray(data.artifacts)) throw Error('Decisions could not be read.'); const merged = new Map((more ? st.items : []).map(a => [itemKey(a), a])); for (const a of data.artifacts) if (decisionState(a) !== 'shared') merged.set(itemKey(a), a); st.items = decisionOrder([...merged.values()]); st.cursor = typeof data.next_cursor === 'string' ? data.next_cursor : ''; st.loaded = true; st.at = Date.now(); st.error = ''; } catch (e) { if ([403, 404].includes(e.status)) { st.items = []; st.tasks = []; st.answered = []; st.loaded = false; } st.error = e.message || 'Decisions could not be read.'; } finally { st.busy = false; if (card.isConnected) paint(); for (const run of st.waiters.splice(0)) run(); if (revision !== changeRevision) { st.at = 0; if (mounted?.root.isConnected && mounted.root.getClientRects().length) queueMicrotask(() => mounted?.refresh()); } }
        }
        refreshers.push(() => { if (folds.get(key) || viewFlat()) load(false); }); cards.push({ key, g, paint, st, flatModel, goalModel: () => ({ kind: 'goal', key: `fg:${key}`, depth: 0, id: g.id, title: safe(g.title), cls: 'list-row gl-row gl-task gl-goal-only', data: { 'goal-id': String(g.id) }, open: { run: open }, team: teamModel, status: { text: safe(g.state ? g.state[0].toUpperCase() + g.state.slice(1) : 'Unknown'), tone: stateTone(g) }, agent: g.driver ? { name: safe(g.driver) } : undefined, time: (g.updated_at || g.updatedAt) ? { at: g.updated_at || g.updatedAt } : undefined, context: ['No tasks yet'], actions: [{ label: 'Open goal', run: open }] }), load: () => load(false) });
        visibleReads.set(card, () => load(false)); observer?.observe(card);
        paint(); if (folds.get(key) || viewFlat()) queueMicrotask(() => { if (card.isConnected) load(false); });
    }
    syncFoldButtons();
    return root;
}
// Existing decisions notify every ledger. Invalidate rather than inventing local review state.
pollEvery(() => { if (mounted?.root.isConnected && mounted.root.getClientRects().length) mounted.refresh(); }, 30000);
function changed() { changeRevision++; for (const st of entries.values()) st.at = 0; if (mounted?.root.isConnected && mounted.root.getClientRects().length) mounted.refresh(); }
onArtifactsRev(changed);
for (const type of ['coral:review-approved', 'coral:reviews-changed']) document.addEventListener(type, changed);

// A reply removes the open ask before the answered-history read: repaint from both authoritative lists.
let lastQuestions = JSON.stringify(operatorAsks());
onOperatorAsksChanged(() => { const next = JSON.stringify(operatorAsks()); if (next === lastQuestions) return; lastQuestions = next; changed(); });
