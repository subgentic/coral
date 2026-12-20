import { responseUpdateError } from './server_base.js';
// One goal's detail view, shared by the team Goals list and other page hosts.
import { loadStyles } from './lazy_styles.js';
import { openTask } from './task_navigation.js';
import { boardFetch, keyLabel, serverUrl, splitKey, LOCAL_SERVER } from './server_base.js';
const { goalWrite, offersOperatorChanges, operatorChangesNeedNewer, operatorChangesNote } = await importOnce('./goal_write.js'); // a goal close or update is previewed first when the Hub asks for it (#13503)
import { OPERATOR_ID, copyText, showToast } from './utils.js';
import { whenText } from './when_text.js';
import { toTaskPage, toGoal, errorOf } from './goals_adapter.js';
import { importOnce } from './import_once.js';
import { isPhoneLayout, PHONE_QUERY } from './phone_layout.js';
const { agentLink } = await importOnce('./agent_link.js'); // an agent's name is one shared helper (#12182)
const { agentCopyButton } = await importOnce('./agent_copy_button.js'); // the robot button (#15063)
const { agentCopyText } = await importOnce('./agent_doc_map.js');
import { foldWayBack } from './way_back.js';
await importOnce('./phone_detail_chrome.js');
import * as W from './goal_words.js';
const { otherStatesText, otherStatesAction } = await importOnce('./goal_search_words.js'); // the words of a search the State hides matches of (task #26570)
const C = await importOnce('./goal_closed_words.js'); // who closed a goal, and what Close and Reopen do (#15244): loads with the goal page
const { shortTitle } = await importOnce('./goal_short.js');
import { onGoalsSeq } from './goals_feed.js';
import { markHidden } from './visible_marks.js';
import { looksDone, hiddenList, hideGoalDone, quietEndsAt } from './goal_done.js';
import { pollEvery } from './overload.js';
/** What an active goal with every task done says on its page (#15166, walk 6): that it is, and when it reaches Needs you, after the quiet period (#12161). '' for any other goal. */
const doneNote = g => {
    if (!looksDone(g)) return '';
    const min = Math.ceil((quietEndsAt(g) - Date.now()) / 60000);
    return min > 0 ? `All tasks done: close this goal? It reaches Needs you in about ${min} min.` : 'All tasks done: close this goal?';
};
const { linkedText } = await importOnce('./artifact_refs.js');
const { renderGoalText } = await importOnce('./goal_text.js'); // the description is Markdown-lite (#12724)
const CHECKLIST = /^\s*[-*+]\s+\[[ xX]\]\s/m;
const pageRefs = (node, team, server) => { if (team && /(task|goal)\s+#\d/i.test(node.textContent)) importOnce('./chat_task_refs.js').then(m => m.linkTaskRefs(node, team, server)).catch(() => {}); };
const linkedDd = (text, server, checklist = true, team = '') => { // checklist: false where renderGoalText draws the words anyway (the description, #12724): two writers into one element would race
    const d = document.createElement('dd'); d.append(linkedText(text, { server })); pageRefs(d, team, server);
    if (checklist && CHECKLIST.test(String(text || ''))) { // a checklist is drawn as one (real, read-only checkboxes), the way a task's text is (#12770); other descriptions stay the plain text they were
        importOnce('./vendor_loader.js').then(v => v.loadSafeMarkdown()).then(() => importOnce('./safe_markdown.js')).then(async sm => { const { node } = sm.renderSafe(String(text), {}); if (!d.isConnected && !d.parentNode) return; (await importOnce('./artifact_refs.js')).linkArtifactRefsIn(node, { server }); d.replaceChildren(node); pageRefs(d, team, server); }).catch(() => {});
    }
    return d;
}; // a coral://artifacts/<hex> in a goal's words is a link (#11416)
const { openDetailPane, closeDetailPane } = await importOnce('./detail_pane.js'); // the one shared pane (#8914): a goal's task or artifact opens in it, beside the list
const Backlog = await importOnce('./goal_backlog.js');
const { moreMenu } = await importOnce('./more_menu.js'); // lazy: its failure is retried (the shared More menu, #13119)
const DT = await importOnce('./data_table.js');
const { el } = DT;
const [TR, Toolbar, TB, { parts }] = await Promise.all([importOnce('./team_tasks_rows.js'), importOnce('./team_toolbar.js'), importOnce('./task_bulk.js'), importOnce('./inbox_row.js')]); // the Tasks tab is the team Tasks tab's shared rows and toolbar, scoped to the goal (task #23710)
await loadStyles('pictures.css'); // the picture rules load with this module, before anything draws (page_weight: not at start)
await loadStyles('goal_close.css'); // the Close dialog's phone card (not at start: page_weight, #15163)
await loadStyles('goal_page.css'); // the page's own few rules (#15166)
const { bindStartupWaits } = await importOnce('./team_startup_waits.js');
const PAGE = 50;
const SORTS = [['updated', 'desc', 'Updated \u2193'], ['updated', 'asc', 'Updated \u2191'], ['task', 'asc', 'Task'], ['agent', 'asc', 'Agent'], ['status', 'asc', 'Status']]; // a phone's Sort select, as on the team Tasks tab

/** Mount one goal; each mount owns its task pages, search and phone screen. */
/** Shared JSON reader for this goal's page and its expanded ledger contents. */
export async function readGoalJSON(project, path, failure = r => new Error(`Goal contents could not be read (HTTP ${r.status}).`)) {
    const response = await boardFetch(project, path);
    if (!response.ok) throw Object.assign(await failure(response), { status: response.status });
    const data = await response.json();
    if (path.startsWith('/tasks?') && Array.isArray(data.tasks)) (await importOnce('./inbox_row_tasks.js')).rememberTaskFacts(splitKey(project).server, data.tasks);
    return data;
}

export function mountGoal(host, { team, id, back, onTask, goal, refresh, status, teamLink, focusOnOpen = true, backLabel = 'Goals', initialTab = 'tasks', initialArtifact = null, initialFiles = {}, initialComments = null }) { // focusOnOpen: false where the page opens in place and the heading should not take the focus (the Inbox, #8681)
    const root = host;
    const model = { project: team, openId: id, tasks: new Map(), followUps: new Map(), followKey: new Map(), taskSearch: '', tab: ['tasks', 'artifacts', 'comments'].includes(initialTab) ? initialTab : 'tasks', creating: false };
    let current = goal, uncommittedBox = null;
    let disposed = false, stopStartupWaits = null;
    const goalById = gid => current?.id === gid ? current : null;
    const doneOf = rollup => rollup.done, totalOf = rollup => W.allTasksOf(rollup);
    const closeGoal = () => back();
    const drawPage = () => { if (!disposed && current) drawGoalPageRaw(root); };
    const layoutQuery = matchMedia(PHONE_QUERY), onLayout = () => drawDetail(); layoutQuery.addEventListener?.('change', onLayout); // the header and rows follow the layout when the window crosses the breakpoint (a rotated phone, a viewport that settles after the first draw): it had stayed the desktop's, Add task 32 px (task #26347)
    const drawDetail = () => drawWhenMenuClosed(); // every draw that is data arriving (the tasks, more tasks, a count) waits for an open header menu, not only a goal update (#14892 follow-up, goal_operator_dialogs)
    const focusDetail = () => (root.querySelector('.goal-main .goals-back') || root.querySelector('.goals-back') || root.querySelector('#goals-detail-title'))?.focus({ preventScroll: true }); // the keyboard starts at the way back, not at the heading: no ring round plain words (#7404)
    const loadGoals = () => refresh ? refresh() : reload();
    const btn = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };
    const say = text => status?.(text);

    /** An Error carrying the route's code and sentence (or the status when the answer is not JSON). */
    async function failure(r) {
        if (r.status === 409) {
            const update = await responseUpdateError(r, splitKey(model.project).server);
            if (update) return update;
        }
        let e = { code: '', message: '' };
        try { e = errorOf(await r.json()); } catch { /* the status stays */ }
        return Object.assign(new Error(e.message || `${r.status}`), { code: e.code });
    }

    async function readJson(path) {
        return readGoalJSON(model.project, path, failure);
    }

    async function loadTasks(id) {
        try {
            const before = model.tasks.get(id);
            const want = before && before.rows ? before.shown : PAGE; // a refresh covers as many rows as were shown: the route answers a page of 50 and a cursor, so it reads pages until it has them (QA's #7196)
            let page = toTaskPage(await readJson(`/tasks?goal=${encodeURIComponent(id)}`));
            let rows = page.rows, cursor = page.cursor;
            for (let n = 0; cursor && rows.length < want && n < 40; n++) {
                page = toTaskPage(await readJson(`/tasks?goal=${encodeURIComponent(id)}&cursor=${encodeURIComponent(cursor)}`));
                rows = rows.concat(page.rows); cursor = page.cursor;
            }
            const sig = JSON.stringify([rows.map(r => [r.id, r.title, r.assignee, r.state, r.statusLine, r.sessionId]), cursor]);
            if (before && before.rows && before.sig === sig && !before.moreFailed) return; // the same tasks: nothing to draw again
            model.tasks.set(id, { rows, cursor, sig, shown: before && before.rows ? Math.max(before.shown, PAGE) : PAGE, moreFailed: '' }); // a refresh keeps how many were shown (#7142)
        } catch (e) {
            model.tasks.set(id, { failed: String((e && e.message) || '') });
        }
        if (!disposed && model.openId === id) drawDetail();
    }

    /** Show the next page of a goal's tasks: from the rows already read, and from the route's cursor when it has sent one. */
    async function showMoreTasks(id) {
        const t = model.tasks.get(id); if (!t || !t.rows) return;
        const before = t.shown;
        if (t.shown >= t.rows.length && t.cursor) {
            try {
                const page = toTaskPage(await readJson(`/tasks?goal=${encodeURIComponent(id)}&cursor=${encodeURIComponent(t.cursor)}`));
                t.rows = t.rows.concat(page.rows); t.cursor = page.cursor; t.moreFailed = '';
            } catch (e) { t.moreFailed = W.failedText(String((e && e.message) || '')).replace('Goals', 'More tasks'); drawDetail(); return; }
        }
        t.shown = Math.min(t.rows.length, t.shown + PAGE);
        drawDetail();
        say(W.tasksShownText(t.shown, taskTotal(goalById(id), t)));
        const first = root.querySelectorAll('.goal-list .ir-row[data-task-id] .ir-name')[before]; // focus goes to the first task that was not there before
        if (first) first.focus();
    }

    /** How many tasks the goal has: the rollup's count (the route's own numbers), at least the rows read. */
    const taskTotal = (goal, t) => Math.max(t.rows.length, goal ? goal.rollup.done + goal.rollup.active + goal.rollup.blocked + goal.rollup.queued : 0);

    function stateChip(goal) {
        const c = DT.chip(W.stateWord(goal), `goal-state-${goal.state || 'unknown'}`); c.classList.remove('dt-chip');
        return c;
    }

    function backButton(text, onClick) {
        const b = btn('back-link goals-back', null, onClick);
        const arrow = el('span', 'goals-back-arrow', '←'); arrow.setAttribute('aria-hidden', 'true');
        b.append(arrow, el('span', null, ` ${text}`));
        return b;
    }

    // ── a goal's page: its details beside its tasks (#7665) ──────────────────────────────────────────────────────────────────
    // The goal's details are the main pane; its tasks are a column of their own at the right (search, Open then Done, a state chip and who did the work on each row); a task picked from the column is the #7644 task page in the
    // main pane, with a way back to the goal. On a phone the goal, its list and a task are three screens (model.screen).

    const whoOf = (t) => t.workedBy || (isDone(t) && t.raw && t.raw.completed_by) || t.assignee; // who did the work: the author of a reviewed task, not the orchestrator it was handed to
    const isDone = (t) => W.taskStateWord(t.state) === 'Done';

    /** The rollup and the rows are read separately: while they disagree (the rollup is fresh, the rows are the last read) the page says it is updating, so two moments are never drawn as one (UI/UX, #7513). */
    function rowsAgree(g) {
        const tasks = model.tasks.get(g.id), total = totalOf(g.rollup);
        return !tasks || tasks.rows === undefined || !!tasks.cursor || (tasks.rows.length === total && tasks.rows.filter(isDone).length === g.rollup.done);
    }

    function drawGoalMain(main, g) {
        main.append(backButton(backLabel, () => closeGoal())); // says where it goes: the Inbox passes the screen it was opened from (#8861)
        const row = el('div', 'goal-back-row goal-detail-head'); // the header: the way back, the team link, the actions at the right (#11823), and under them the title
        row.append(main.querySelector('.goals-back'));
        // Add task and Close goal (Reopen for a closed one), at the top right of the page's header
        const acts = el('div', 'goal-head-actions');
        // The header keeps two buttons and a More menu with the rest, at every width (#13119 on a phone, the Operator: "very cluttered"; #15832 on desktop too; the same rule as the task page's bar, #9076). Before: the primary was Close goal for a goal that looks done
        // and for a closed one Reopen, otherwise Add task; Copy for an agent is in the menu too, not wedged into the driver line.
        const phone = isPhoneLayout();
        const sp = splitKey(model.project);
        const act = [];  // { key, cls, label, aria, title, run, primary }
        const backToAction = () => (acts.querySelector('.task-more-btn') || main.querySelector('.goals-back'))?.focus(); // a dialog closes: focus goes back to what opened it, the More toggle (its items are in the menu, #15832)
        act.push({ key: 'add', cls: 'btn goals-add-task', label: 'Add task', run: () => { (window.showCreateTaskModal || (() => {}))({ project: model.project, goal_id: g.id, onCreated: loadGoals }); } });
        // A goal that looks done has its item in Needs you with Close goal, Not yet and Dismiss; its page offers the first two too (#12248): Not yet hides the item until a task is added
        if (looksDone(g) && sp.server === LOCAL_SERVER && !hiddenList().some(e => e === `${sp.name}|${g.id}|${W.allTasksOf(g.rollup)}` || e === `${sp.name}|${g.id}|*`)) {
            act.push({ key: 'notyet', cls: 'btn goals-not-yet', label: 'Not yet', aria: `Not yet: ${g.title}`, title: 'Hide this goal\'s item from Needs you until a task is added', run: async () => {
                const ny = acts.querySelector('.goals-not-yet'); if (ny) ny.disabled = true;
                try {
                    const undo = await hideGoalDone(sp.name, g, 'not-yet');
                    if (ny) ny.remove(); // the item is gone from Needs you, so the choice is too; Undo puts both back
                    showToast('Hidden from Needs you until a task is added', false, 30000, { action: { label: 'Undo', onClick: async () => { try { await undo(); loadGoals(); } catch { /* it stays hidden */ } } } });
                } catch (e) { if (ny) ny.disabled = false; showToast(`Not saved: ${e && e.message ? e.message : 'try again'}`, true); }
            } });
        }
        if (W.isOpenGoal(g) && offersOperatorChanges(sp.server)) act.push({ key: 'edit', cls: 'btn goals-edit', label: 'Edit goal', aria: `Edit goal: ${g.title}`, title: 'Change the title, the description or the done-when; the team reads the change on its board', run: () => importOnce('./goal_editor.js').then(m => m.openGoalEditor({ project: model.project, edit: g, onClose: () => backToAction('.goals-edit'), onSaved: () => loadGoals() })) });
        if (W.isOpenGoal(g) && offersOperatorChanges(sp.server)) { // the Operator's own two changes (#12693): on this computer, and through a Hub (coral-hub's or our own) on a goal's computer that reports a Coral with the routes (#13517; hidden through a Hub before that, #13515)
            act.push({ key: 'driver', cls: 'btn goals-change-driver', label: 'Change driver', aria: `Change driver: ${g.title}`, run: () => importOnce('./goal_operator_dialogs.js').then(m => m.openChangeDriver({ project: model.project, goal: g, onClose: () => backToAction('.goals-change-driver'),
                onDone: async driver => { say(driver ? `Driver changed to ${driver}` : 'Driver cleared'); showToast(driver ? `Driver changed to ${driver}` : 'Driver cleared'); await loadGoals(); } })) });
            act.push({ key: 'move', cls: 'btn goals-move', label: 'Move to another team', aria: `Move to another team: ${g.title}`, run: () => importOnce('./goal_operator_dialogs.js').then(m => m.openMoveGoal({ project: model.project, goal: g, openTasks: W.openTasksOf(g.rollup), onClose: () => backToAction('.goals-move'),
                onMoved: async (out, label) => { showToast(`Goal given to ${label} as goal #${out.goal.id}`); closeGoal(); await loadGoals(); } })) });
        }
        const backlog = Backlog.isBacklog(g);
        if (backlog) act.push({ key: 'start', cls: 'btn btn-primary goals-start', label: 'Start goal', aria: `Start goal: ${g.title}`, run: () => Backlog.startGoal(model.project, g, { onStarted: async () => { await loadGoals(); focusDetail(); } }) });
        if (['active', 'blocked'].includes(g.state)) act.push({ key: 'backlog', cls: 'btn goals-to-backlog', label: 'Move to backlog', aria: `Move to backlog: ${g.title}`, run: () => Backlog.moveToBacklog(model.project, g, { onMoved: loadGoals, onClose: () => backToAction() }) });
        if (W.isOpenGoal(g)) act.push({ key: 'close', cls: 'btn btn-primary goals-close', label: backlog ? 'Close goal' : 'Mark done', aria: `${backlog ? 'Close goal' : 'Mark done'}: ${g.title}`, run: () => openClose(g) }); // named for its goal (#15166: the button says Mark done, as the task asks; its dialog is still the Close dialog)
        else if (W.isClosedGoal(g)) act.push({ key: 'reopen', cls: 'btn goals-reopen', label: 'Reopen', run: () => reopenGoal(g) });
        if (W.isOpenGoal(g) && !(g.rollup && g.rollup.done > 0) && !act.some(a => a.key === 'notyet')) { // nothing done and the goal does not look done: the commonest next step is Add task, not Mark done (#16636, walk 27 F8)
            for (const a of act) { if (a.key === 'close') a.cls = 'btn goals-close'; if (a.key === 'add') a.cls = 'btn btn-primary goals-add-task'; }
        }
        const makeBtn = a => { const b = btn(a.cls, a.label, a.run); if (a.aria) b.setAttribute('aria-label', a.aria); if (a.title) b.title = a.title; if (a.key === 'add') { b.replaceChildren(el('span', 'goal-add-words', a.label), el('span', 'goal-phone-add', '+ Task')); } return b; };
        // One header at every width (#15832, design G1): Add task and Mark done (Reopen for a closed goal) are the buttons, Mark done the one blue; the rest is in More (the way to the team page, Not yet, Edit goal, Change driver, Move to another team; on a phone Copy for an agent too).
        if (backlog) for (const a of act) { if (a.key === 'add') a.cls = 'btn goals-add-task'; } // Start goal is the one blue button of a backlog goal (#23898)
        for (const k of backlog ? ['start', 'add'] : ['add', 'close', 'reopen']) { const a = act.find(x => x.key === k); if (a) acts.append(makeBtn(a)); }
        const menuItems = [];
        for (const k of backlog ? ['start'] : ['close', 'reopen']) { const a = act.find(x => x.key === k); if (a) menuItems.push({ ...a, cls: a.cls + ' goal-phone-action' }); }
        if (teamLink) menuItems.push({ key: 'team', cls: 'goal-team-link', href: teamLink, label: 'Open on team page', aria: `Open ${keyLabel(team)} on team page`, run: () => importOnce('./task_goals.js').then(m => m.openGoalOnTeamPage(team, id)) });
        for (const k of ['notyet', 'edit', 'driver', 'move', 'backlog', ...(backlog ? ['close'] : [])]) { const a = act.find(x => x.key === k); if (a) menuItems.push(a); }
        if (phone) menuItems.push({ key: 'copy', cls: 'goal-copy-agent', label: 'Copy for an agent', title: 'Copies a line to paste to an agent: it runs coral-board goal brief for this goal', run: () => { copyText(agentCopyText('goal', W.agentBriefLine(g))).then(ok => showToast(ok ? 'Copied: paste it to an agent' : 'Could not copy', !ok)); } });
        if (menuItems.length) {
            const more = moreMenu(`goal-more-${g.id}`, menuItems.map(a => ({ href: a.href, label: a.label, title: a.title, ariaLabel: a.aria, className: a.cls.replace(/^btn( btn-primary)? ?/, ''), run: a.run })), { label: 'More goal actions' });
            for (const item of more.querySelectorAll('.goal-phone-action')) item.hidden = innerWidth >= 640;
            const toggle = more.querySelector('.task-more-btn'); toggle.setAttribute('aria-label', 'More goal actions');
            const icon = el('span', 'goal-more-phone', '⋯'); icon.setAttribute('aria-hidden', 'true');
            toggle.replaceChildren(el('span', 'goal-more-words', 'More'), icon); acts.append(more);
        }
        row.append(acts); main.append(row);
        if (W.isOpenGoal(g) && operatorChangesNeedNewer(sp.server)) { const note = el('p', 'goals-note goals-ops-note', operatorChangesNote()); note.setAttribute('role', 'note'); main.append(note); } // an older computer behind a Hub: the two buttons are hidden, and the page says why (#13517)
        const h = el('h2', 'goals-detail-title', shortTitle(g.title)); h.dataset.goalId = String(g.id); h.tabIndex = -1; if (phone) { row.classList.add('goal-head-phone'); } h.id = 'goals-detail-title';
        h.replaceChildren(el('span', 'goal-title-words', shortTitle(g.title))); h.dataset.phoneTitle = `Goal #${g.id}`;
        row.append(h); main.append(el('p', 'goal-phone-name', g.title)); if (g.title && shortTitle(g.title) !== g.title.trim()) { const full = el('p', 'goals-note goal-title-words', g.title); row.after(full); } // the heading is the short name; the whole title is the line under it (#15245)
        // the title is in the header row: a phone puts the back beside it and the link and actions under (team_page.css), as on the task page
        foldWayBack(main, '.goals-back', '.goals-detail-title');
        const line = el('div', 'goals-detail-line'); line.append(stateChip(g), el('span', 'chip chip-tag goals-detail-team', keyLabel(model.project))); // the owning team beside the state (walk 2; the review desk's head already says it)
        if (g.release) line.append(el('span', 'chip chip-tag goals-detail-release', `Release ${g.release}`)); // the goal's planned release, read-only: it is set with coral-board goal update --target-release
        const meta = W.driverLine(g.driver, whenText(g.updatedAt)); if (meta) { const m = el('span', 'goal-card-meta'); const d = String(g.driver || '').trim(); if (d) { m.append('Driver: ', agentLink(d, { board: model.project }), meta.slice(`Driver: ${d}`.length)); } else m.textContent = meta; line.append(m); } // the driver opens its chat (#12182)
        // A small robot button at the end of the detail line (#11004, #15063): copies a line to paste to an agent, which then runs `coral-board goal brief` to read the goal's open tasks and artifacts, and the docs section to read
        const copyBtn = agentCopyButton('goal', () => W.agentBriefLine(g), { className: 'goal-copy-agent' }); // the robot: copies the goal's line and where in the docs to read (#15063)
        if (!phone) line.append(copyBtn); // on a phone it is in the header's More menu (#13119)
        main.append(line);
        if (g.fromAsk && sp.server === LOCAL_SERVER) { const ask = el('div', 'goal-ask-line'); ask.hidden = true; main.append(ask); importOnce('./goal_from_ask.js').then(m => { if (!disposed) m.paintFromAsk(splitKey(model.project).name, g.id, ask); }).catch(() => {}); } // "From the ask linear ENG-812, playbook feature" and Open the ask (task #24794)
        const heldNote = backlog ? Backlog.pageNote(Backlog.heldCount(g.rollup)) : g.state === 'active' ? Backlog.startedNote(model.project, g.id) : '';
        if (heldNote) { const note = el('p', `goals-note goal-backlog-note${backlog ? '' : ' goal-started-note'}`, heldNote); note.setAttribute('role', 'note'); main.append(note); }
        const startup = el('div'); main.append(startup); stopStartupWaits?.(); stopStartupWaits = bindStartupWaits(startup, model.project);
        const closedLine = C.closedByLine(g); // who closed it, so a goal an agent closed is not mistaken for one the person closed (#15244)
        if (closedLine) { const c = el('p', `goals-note goals-closed-by${g.closedBy && g.closedBy !== 'Operator' ? ' goals-closed-by-agent' : ''}`, closedLine); c.setAttribute('role', 'note'); main.append(c); }
        const doneWords = doneNote(g);
        if (doneWords && !W.isClosedGoal(g)) { const note = el('p', 'goals-note goal-done-note', doneWords); if (W.isOpenGoal(g)) { const mark = btn('btn btn-small goal-done-mark', 'Mark done', () => openClose(g)); mark.setAttribute('aria-label', `Mark done: ${g.title}, all its tasks are done`); note.append(' ', mark); } main.append(note); } // an active goal with every task done says so, and when it reaches Needs you (#15166)
        if ((looksDone(g) || (W.isClosedGoal(g) && C.closedRecently(g))) && sp.server === LOCAL_SERVER) { if (!uncommittedBox) { uncommittedBox = el('div', 'team-uncommitted goal-uncommitted'); uncommittedBox.hidden = true; } main.append(uncommittedBox); importOnce('./team_uncommitted.js').then(m => { if (!disposed) m.refreshUncommitted(sp.name, uncommittedBox); }).catch(() => {}); } // Keep the last drawn box while the refresh answers, including across page redraws (#20167). The refresh's sequence guard keeps older replies out.
        if (g.movedOpen) main.append(el('p', 'goals-note', `${g.movedOpen} moved task${g.movedOpen === 1 ? ' is' : 's are'} unfinished or cannot be checked here. Check “Done when” before closing this goal.`));
        const waitNote = el('p', 'goals-note goal-reviews-waiting'); waitNote.hidden = true; main.append(waitNote); // files for review on this goal that were never answered (Beta #11837 G): said while any wait, whatever the goal's state
        paintWaiting(g, waitNote);
        if (W.isOpenGoal(g) && offersOperatorChanges(sp.server)) { const asleep = el('p', 'goals-note goal-asleep-note'); asleep.hidden = true; main.append(asleep); importOnce('./goal_wake.js').then(m => { if (!disposed) m.paintAsleep(model.project, asleep); }).catch(() => {}); } // the team's Orchestrator is asleep: say so, with Wake (task #22812)
        if (g.outcome || g.doneWhen || g.images.length) {
            const dl = el('dl', 'facts goals-facts');
            if (g.outcome) { // the outcome field, which the New goal screen's writing fills (#11653): plain words at once, then the same words as Markdown-lite (#12724); both look artifact names up on the goal's own computer (#12583)
                const server = splitKey(model.project).server, dd = linkedDd(g.outcome, server, false, splitKey(model.project).name); dl.append(el('dt', null, 'Description'), dd);
                renderGoalText(g.outcome, { server, team: splitKey(model.project).name }).then(node => { if (dd.isConnected) dd.replaceChildren(node); }).catch(() => { /* the plain words stay */ });
            }
            if (g.doneWhen) dl.append(el('dt', null, 'Done when'), linkedDd(g.doneWhen, splitKey(model.project).server, true, splitKey(model.project).name));
            main.append(dl);
            if (g.images.length) main.append(goalPictures(g));
        }
        const openLeft = g.rollup.active + g.rollup.blocked + g.rollup.queued;
        if ((g.state === 'done' || g.state === 'dropped') && openLeft) main.append(el('p', 'goals-note goals-closed-open', W.closedWithOpenText(openLeft)));
        const total = totalOf(g.rollup);
        if (total) { const tone = W.stateTone(g); main.append(parts.progress(doneOf(g.rollup), total, tone === 'neutral' ? '' : tone)); } // the goal rows' progress line ("443/451 tasks done" over its bar, in the goal state's tone as the rows draw it, task #23710); a closed goal's open tasks are the note above
        main.append(el('p', 'goals-note goals-updating', rowsAgree(g) ? '' : 'Updating…')); // the column says it too, and is aria-busy
        main.append(drawTabs(g)); // the Tasks | Artifacts strip and the list under the goal's details (#8914)
        { const sp = splitKey(model.project); importOnce('./glossary.js').then(m => m.decorateGlossary(main, { server: sp.server, board: sp.name }, { opened: true, selector: '.goals-detail-title,.goals-facts dd' })).catch(() => {}); }
        return h;
    }

    const focusHeading = (sel) => requestAnimationFrame(() => root && root.querySelector(sel)?.focus({ preventScroll: true }));

    /** A goal's row as the board's task record the columns read. */
    function taskOf(t) {
        const raw = t.raw || {};
        return { ...raw, id: t.id, title: t.title, status: raw.status || t.state, worked_by: t.workedBy || raw.worked_by, assigned_to: raw.assigned_to ?? t.assignee };
    }

    // ── the goal's lists and its preview (#8914, Goal #73: the Operator's goal screen) ─────
    // Left: the goal's details, then one Tasks | Artifacts strip over one-line rows; right: the clicked task or artifact in the shared detail pane (one at a time; nothing opens by itself, and the list has the
    // whole width until one does). On a narrow screen the pane covers the list with a Back. The pane's element lives across drawings, so what is open stays open while the page is drawn again.
    const previewEl = el('aside', 'pane pane-aside detail-pane goal-detail-pane'); previewEl.hidden = true; previewEl.setAttribute('aria-label', 'Details'); // named, as the team page's own Details pane is (#9117)
    const preview = { key: '', rowKey: '' };
    let clearArtifactReview = () => {};
    const artifacts = { id: 0, host: null, api: null, total: null };
    const comments = { id: 0, host: null, api: null, open: null }; // the Comments tab (#11955): one mount for the goal on show, as the Artifacts list has
    const splitEl = () => root.querySelector('.goal-split');

    function markPreviewRow() {
        const selected = (!previewEl.hidden && previewEl.dataset.goalArtifactKey) || preview.rowKey;
        for (const tr of root.querySelectorAll('.goal-list tr[data-key], .goal-list [data-file-key], .goal-list .ir-row, .goal-artifacts-list .ir-row[data-key]')) { if (selected && (tr.dataset.key || tr.dataset.fileKey || tr.dataset.rowKey) === selected) tr.setAttribute('aria-current', 'true'); else tr.removeAttribute('aria-current'); }
    }
    function closePreview(restoreFocus = false) { if (!previewEl.hidden) closeDetailPane({ restoreFocus }); }
    /** What closing the pane does: the list has the whole width again, the row is no longer current, and the keyboard is back on the row that opened it (#8830). */
    const paneClosed = opener => () => {
        clearArtifactReview();
        const rowKey = preview.rowKey; preview.key = ''; preview.rowKey = '';
        splitEl()?.classList.remove('goal-split-open'); markPreviewRow(); queueMicrotask(namePane); // the pane is put away after this runs
        (opener && opener.isConnected ? opener : root.querySelector(`.goal-list tr[data-key="${CSS.escape(rowKey)}"] .dt-primary, .goal-list .ir-row[data-row-key="${CSS.escape(rowKey)}"] .ir-name`))?.focus?.({ preventScroll: true });
    };
    // The pane is named for what it shows, and where it is the whole screen (a narrow one) it is a dialog, not a region beside the list (#8952).
    const narrowQuery = typeof matchMedia === 'function' ? matchMedia('(max-width: 900px)') : null;
    function namePane() {
        previewEl.setAttribute('aria-labelledby', 'detail-pane-title'); previewEl.removeAttribute('aria-label');
        if (previewEl.hidden) { previewEl.removeAttribute('role'); return; }
        if (narrowQuery && narrowQuery.matches && !(initialTab === 'artifacts' && model.tab === 'artifacts')) { previewEl.setAttribute('role', 'dialog'); }
        else previewEl.setAttribute('role', 'complementary');
    }
    narrowQuery?.addEventListener?.('change', namePane);
    function opened(opener, key) {
        namePane();
        const tr = opener && opener.closest && opener.closest('tr, [data-file-key], .ir-row');
        preview.key = key; preview.rowKey = tr ? tr.dataset.key || tr.dataset.fileKey || tr.dataset.rowKey || '' : '';
        splitEl()?.classList.add('goal-split-open'); markPreviewRow();
        if (initialTab === 'artifacts' && model.tab === 'artifacts' && narrowQuery?.matches) previewEl.scrollIntoView({ block: 'start' });
    }
    function openPreviewTask(task, opener) {
        clearArtifactReview();
        const g = goalById(model.openId);
        const shown = openDetailPane({
            key: `task:${task.id}`, opener, host: previewEl, onClose: paneClosed(opener),
            title: `#${task.id} ${task.title}`, backLabel: 'Tasks', focusClose: true, resizable: true,
            body: (body, { isStale }) => importOnce('./task_preview.js').then(m => m.mountTaskPreview(body, { project: model.project, taskId: task.id }, { current: () => !isStale(), title: () => {}, close: () => closePreview(true) })),
            actions: [{ label: 'Open task page', primary: true, run: () => (onTask ? onTask(task, g) : openTask(model.project, task.id, null, { from: g && g.title })) }],
        });
        if (shown) opened(opener, `task:${task.id}`);
    }
    function openPreviewArtifact(item, opener, files) {
        importOnce('./goal_artifacts.js').then(m => {
            if (disposed) return;
            clearArtifactReview = () => m.disposeGoalArtifactReview(previewEl);
            const shown = m.openArtifactInPane(item, { files, team: model.project, host: previewEl, opener, backLabel: 'Artifacts', onClose: paneClosed(opener) });
            if (shown) opened(opener, `artifact:${item.id || item.uri || item.name}`);
        }).catch(() => {});
    }

    /** The Artifacts tab's count: read once for the goal on show, again when its tasks change. */
    async function countArtifacts(gid, force = false) {
        if (!force && artifacts.id === gid && artifacts.total != null) return;
        const m = await importOnce('./goal_artifacts.js').catch(() => null);
        if (!m || disposed) return;
        const n = await m.countGoalArtifacts(model.project, gid);
        if (disposed || model.openId !== gid) return;
        artifacts.total = n;
        const label = root.querySelector('#goal-tab-artifacts .goal-tab-count'); if (label) label.textContent = ` ${n}`;
    }

    /** The server counts a goal's open follow-ups where one goal is read (never in the list): read it again when the goal's tasks change, and say it above the tasks (#7816). */
    function readFollowUps(g) {
        const key = JSON.stringify([g.id, g.rollup, g.updatedAt]);
        if (model.followKey.get(g.id) === key) return;
        model.followKey.set(g.id, key);
        const project = model.project;
        readJson(`/goals/${g.id}`).then(one => {
            if (disposed || project !== model.project) return;
            const n = Number(one && one.follow_ups_open) || 0;
            if (n === (model.followUps.get(g.id) || 0)) return;
            model.followUps.set(g.id, n);
            if (model.openId === g.id) drawDetail();
        }).catch(() => { model.followKey.delete(g.id); }); // a failed read is tried again at the next drawing; the count is not made up
    }

    function tasksList(list, g) {
        readFollowUps(g);
        const fu = model.followUps.get(g.id) || 0;
        if (fu) list.append(el('p', 'goals-note goal-followups', W.followUpsOpenText(fu)));
        const tasks = model.tasks.get(g.id);
        if (!rowsAgree(g)) list.setAttribute('aria-busy', 'true');
        if (!tasks) { list.append(el('p', 'goals-note', 'Loading tasks\u2026')); return; }
        if (tasks.failed !== undefined) { const f = el('div', 'goals-failed'); f.setAttribute('role', 'alert'); f.append(el('span', null, W.failedText(tasks.failed).replace('Goals', 'Tasks')), btn('btn btn-small', 'Retry', () => loadTasks(g.id))); list.append(f); return; }
        if (!tasks.rows.length) { list.append(el('p', 'goals-note', 'No tasks yet.' + (g.madeByOrchestrator ? ' The Orchestrator made this goal and has not planned it.' : g.toldAt ? ` The Orchestrator was told ${whenText(g.toldAt)} and has not planned it.` : ' Nobody has been told about this goal.'))); return; } // who has the goal, said where the person looks (#11880)
        // The team Tasks tab's rows and toolbar, scoped to this goal (task #23710): the search, the team's state pills (Open, All, In progress, In review, Blocked, Done; Queued and Needs review in the select), a sort by any column head (a phone's Sort select), a row's check and the selection bar
        const v = viewOf(g.id), st = v.st, phone = isPhoneLayout(), q = v.q.trim().toLowerCase(), done = t => t.status === 'completed';
        const read = tasks.rows.slice(0, tasks.shown).map(taskOf), rows = [...read.filter(t => !done(t)), ...read.filter(done).sort((a, b) => b.id - a.id)]; // unsorted: the open tasks, then the newest done
        const shown = rows.filter(t => TR.inFilter(t, v.filter) && (!q || String(t.title || '').toLowerCase().includes(q) || `#${t.id}` === q || String(t.id) === q));
        const count = TR.filterCounts(rows, { all: taskTotal(g, tasks), done: g.rollup.done }); // All and Done from the goal's rollup (more than the pages read), the other states from the rows read, as the team tab counts
        const bar = Toolbar.build({ id: `goal-tasks-search-${g.id}`, label: `Search the tasks of ${g.title}`, placeholder: 'Search tasks', value: v.q, onSearch: text => { v.q = text; drawPage(); },
            pills: TR.filterPills(v.filter, count, key => { v.filter = key; drawPage(); }) });
        bar.classList.add('goal-tasks-bar');
        if (phone) {
            const pick = el('select', 'field list-bar-select tasks-sort-select'), cur = `${st.sort?.key}:${st.sort?.dir}`; pick.setAttribute('aria-label', 'Sort tasks');
            for (const [k, d, label] of SORTS) { const o = el('option', null, `Sort: ${label}`); o.value = `${k}:${d}`; o.selected = `${k}:${d}` === cur; pick.append(o); }
            pick.addEventListener('change', () => { const [key, dir] = pick.value.split(':'); st.sort = { key, dir }; drawPage(); });
            bar.append(pick);
        }
        list.append(bar);
        // A search the state pill hides matches of says so, with one click to All that keeps the words (task #26570): "No open task matches. 2 done tasks match. Show them"
        const others = {}; if (q && v.filter !== 'all') for (const t of rows) if (!TR.inFilter(t, v.filter) && (String(t.title || '').toLowerCase().includes(q) || `#${t.id}` === q || String(t.id) === q)) { const k = TR.filterLabel(TR.bucket(t)).toLowerCase(); others[k] = (others[k] || 0) + 1; }
        const elsewhere = otherStatesText(TR.filterLabel(v.filter).toLowerCase(), shown.length, others, 'task'), showOthers = () => { v.filter = 'all'; drawPage(); };
        if (!shown.length) { const e = el('div', 'empty-state empty-state-tight'); e.append(el('p', 'empty-state-line', elsewhere || (q ? 'No tasks match this search.' : 'No tasks match this filter.')), elsewhere ? btn('btn empty-state-action', otherStatesAction(others), showOthers) : btn('btn empty-state-action', 'Show all', () => { v.filter = 'all'; v.q = ''; drawPage(); })); list.append(e); }
        else {
            if (elsewhere) { const m = el('p', 'goals-note goals-other-states', elsewhere + ' '); m.append(btn('btn btn-small', otherStatesAction(others), showOthers)); list.append(m); }
            const ctx = { goalTitleOf: gid => (goalById(gid) || {}).title || `Goal ${gid}`, openGoal: () => {}, noGoal: '' };
            const tb = TR.taskBar(st, { contextKey: `${model.project}:goal:${g.id}`, actions: TB.taskBulkActions(model.project, () => { st.selected.clear(); st.anchor = null; loadTasks(g.id); }), ...(phone ? { iconBar: true, clearLabel: 'Cancel' } : {}) }, () => { st.selected.clear(); st.anchor = null; st.confirming = -1; st.choices = null; drawPage(); });
            const rowsEl = TR.taskRows(TR.sortTasks(shown, st.sort, ctx), { project: model.project, phone, st, ctx, scoped: true, held: Backlog.isBacklog(g) ? Backlog.heldRow : null, sort: st.sort, onSort: (key, dir) => { st.sort = { key, dir }; drawPage(); },
                onSelect: () => { tb.draw(); Toolbar.mountSelection(bar, st.selected.size ? tb.bar : null); },
                open: task => openPreviewTask(task, rowsEl.querySelector(`.ir-row[data-task-id="${task.id}"] .ir-name`)), openFiles: task => openPreviewTask(task, rowsEl.querySelector(`.ir-row[data-task-id="${task.id}"] .ir-name`)) });
            rowsEl.setAttribute('aria-label', `Tasks of ${g.title}, ${shown.length}`);
            tb.draw(); Toolbar.mountSelection(bar, st.selected.size ? tb.bar : null);
            list.append(rowsEl, tb.live);
        }
        const total = taskTotal(g, tasks), left = Math.max(tasks.rows.length - tasks.shown, 0) || (tasks.cursor ? Math.max(total - tasks.shown, 1) : 0);
        if (left) list.append(btn('btn goals-more', W.showMoreText(left, PAGE), () => showMoreTasks(g.id)));
        if (tasks.moreFailed) { const f = el('div', 'goals-failed'); f.setAttribute('role', 'alert'); f.append(el('span', null, tasks.moreFailed)); list.append(f); }
    }
    const taskViews = new Map(); // a goal's Tasks tab: its pill, search, sort and selection, kept across drawings
    const viewOf = gid => { if (!taskViews.has(gid)) taskViews.set(gid, { filter: 'open', q: '', st: { ...DT.tableState(), sort: { key: 'updated', dir: 'desc' } } }); /* the team Tasks tab's defaults: Open, newest first */ return taskViews.get(gid); };

    /** The Artifacts list: one mount for the goal on show, its node moved into each drawing, so what is loaded stays while the page is drawn again. */
    function artifactsList(list, g) {
        if (artifacts.id !== g.id) {
            artifacts.api?.destroy(); artifacts.api = null; artifacts.total = null;
            const outer = artifacts.host = el('div', 'goal-artifacts-host'); artifacts.id = g.id;
            const host = el('div', 'goal-artifacts-list'); outer.append(host); // the list redraws its own host; its Add files button (#15317) sits in its own bar (#23709)
            // the shared Artifacts table of the team page, pinned to this goal and grouped by task (task #23709): one file list for every page; a file opens in this page's own review pane
            Promise.all([importOnce('./team_artifacts_page.js'), importOnce('./goal_decisions.js')]).then(([page, Decisions]) => {
                if (disposed || artifacts.host !== outer) return;
                const files = page.createArtifactsList({ goalId: g.id }), approved = e => { if (e.detail?.team === model.project) files.loadArtifacts({ keep: true }); };
                document.addEventListener('coral:review-approved', approved);
                artifacts.api = { refresh: () => files.loadArtifacts({ keep: true }), destroy: () => { document.removeEventListener('coral:review-approved', approved); files.destroy(); host.replaceChildren(); } };
                let firstPaint = true, teamTotal; // a phone's review desk opened on a file: the pane is brought into view once the list is drawn (as the old list did)
                files.showArtifacts(host, model.project, { onShown: n => { if (!firstPaint || !n) return; firstPaint = false; const pane = host.closest('.goal-split')?.querySelector('.goal-detail-pane:not([hidden])'); if (pane?.dataset.goalArtifactKey && host.closest('.goal-review-desk') && matchMedia('(max-width: 900px)').matches) requestAnimationFrame(() => { if (!disposed) pane.scrollIntoView({ block: 'start' }); }); }, emptyText: () => 'No artifacts yet. An agent shares a file when it finishes a task with one.', emptyExtra: async status => { // the team has files, none on a task of this goal (an upload made with no task, or another goal's): say so and where they are (#15244, walk 12 M7)
                    if (teamTotal === undefined) { teamTotal = 0; try { const r = await boardFetch(model.project, '/artifacts?limit=1'); if (r.ok) { const d = await r.json(); teamTotal = Number.isFinite(Number(d.total)) ? Number(d.total) : (d.artifacts || []).length; } } catch { /* the plain line stays */ } }
                    if (disposed || !status.isConnected || !(teamTotal > 0) || status.classList.contains('goal-artifacts-elsewhere')) return;
                    status.classList.add('goal-artifacts-elsewhere'); status.append(` This team has ${teamTotal} ${teamTotal === 1 ? 'file' : 'files'} in all. `);
                    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-quiet btn-small'; b.textContent = 'Open all Artifacts';
                    b.addEventListener('click', async () => { await (await importOnce('./inbox_tab.js')).openInboxFolder('artifacts'); });
                    status.append(b);
                }, openFile: (item, opener, items) => openPreviewArtifact(item, opener, Decisions.decisionFiles(Decisions.decisionOrder(items), item, model.project)) });
            }).catch(() => {});
        }
        list.append(artifacts.host);
    }

    /** The Comments list: the goal's threads as shared rows (task #23710), mounted once for the goal on show (its search and pill survive the page being drawn again); a row, and + Comment, open the comment panel in the pane. */
    function commentsList(list, g) {
        if (comments.id !== g.id) {
            comments.api?.destroy(); comments.api = null; comments.open = null;
            const host = comments.host = el('div', 'goal-comments-host'); comments.id = g.id;
            const onCount = n => { comments.open = n; const c = root.querySelector('#goal-tab-comments .goal-tab-count'); if (c) c.textContent = ` ${n}`; };
            importOnce('./goal_comment_rows.js').then(m => { if (!disposed && comments.host === host) comments.api = m.mountGoalCommentRows(host, { team: model.project, goalId: g.id, onCount, onOpen: (t, opener) => openPreviewComment(g, t, opener, onCount), onCompose: opener => openPreviewComment(g, null, opener, onCount) }); }).catch(() => {});
        }
        list.append(comments.host);
    }
    /** A thread (or, with none, a new comment on the goal) in the shared pane: the goal's comment panel, opened on that thread. Closing it reads the rows again (a reply or a Resolve shows at once). */
    function openPreviewComment(g, t, opener, onCount) {
        clearArtifactReview();
        let panel = null;
        const close = paneClosed(opener);
        const shown = openDetailPane({
            key: `comment:${t ? t.c.id : 'new'}`, opener, host: previewEl, onClose: () => { panel?.destroy(); panel = null; comments.api?.refresh(); close(); },
            title: t ? `Comment by ${t.who}` : 'Comment on this goal', backLabel: 'Comments', focusClose: true, resizable: true,
            body: (body, { isStale }) => importOnce('./goal_comments.js').then(m => { if (isStale()) return; panel = m.mountGoalComments(body, { team: model.project, goalId: g.id, onCount }); if (t) panel.showThread(t.c.id); else panel.compose(); }),
        });
        if (shown) opened(opener, `comment:${t ? t.c.id : 'new'}`);
    }

    function drawTabs(g) {
        const wrap = el('div', 'goal-lists');
        const strip = el('div', 'tabs goal-tabs'); strip.setAttribute('role', 'tablist'); strip.setAttribute('aria-label', `The tasks, artifacts and comments of ${g.title}`);
        const tabs = [['tasks', 'Tasks', totalOf(g.rollup)], ['artifacts', 'Artifacts', artifacts.total], ['comments', 'Comments', comments.id === g.id && comments.open != null ? comments.open : initialComments]];
        if (!tabs.some(t => t[0] === model.tab)) model.tab = 'tasks';
        for (const [key, label, n] of tabs) {
            const b = btn('tab goal-tab', null, () => { if (model.tab === key) return; model.tab = key; closePreview(false); drawPage(); root.querySelector(`#goal-tab-${key}`)?.focus({ preventScroll: true }); });
            b.id = `goal-tab-${key}`; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(model.tab === key)); b.setAttribute('aria-controls', 'goal-list'); b.tabIndex = model.tab === key ? 0 : -1;
            b.append(el('span', 'goal-tab-label', label), el('span', 'tab-count goal-tab-count', n == null ? '' : ` ${n}`));
            if (key === 'comments' && g.newComments > 0) { const mark = el('span', 'chip chip-tag goal-tab-news', 'New'); mark.setAttribute('aria-label', 'New comments'); b.append(mark); } // agents replied in the Operator's thread and it is not opened (#12073): opening the tab reads the list, which marks it seen
            b.addEventListener('keydown', e => { if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return; e.preventDefault(); const i = tabs.findIndex(t => t[0] === key), next = (e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs[tabs.length - 1] : tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length])[0]; model.tab = next; closePreview(false); drawPage(); root.querySelector(`#goal-tab-${next}`)?.focus({ preventScroll: true }); });
            strip.append(b);
        }
        const list = el('div', 'goal-list'); list.id = 'goal-list'; list.setAttribute('role', 'tabpanel'); list.setAttribute('aria-labelledby', `goal-tab-${model.tab}`);
        if (model.tab === 'artifacts') artifactsList(list, g); else if (model.tab === 'comments') commentsList(list, g); else tasksList(list, g);
        wrap.append(strip, list);
        countArtifacts(g.id);
        return wrap;
    }

    /** Where the goal page is scrolled, read before it is drawn again: the goal's own column (a wide window; a new node each drawing, so it is given back its position) and every scrolling box around the page (a phone; the nodes stay).
     * restore(main) puts both back once the page has its content; a panel that fills in later (the Artifacts list mounts after its tab is drawn) is waited for, until the box is tall enough, the person scrolls or two seconds pass. */
    let stopRestore = null; // the restore still waiting for a panel to fill: a page drawn again, or a person's own scroll, ends it
    function scrollPlace(col) {
        if (stopRestore) stopRestore();
        const mainTop = col.querySelector('.goal-main')?.scrollTop || 0, boxes = [];
        for (let e = col; e; e = e.parentElement) if (e.scrollTop > 0) boxes.push([e, e.scrollTop]);
        const se = document.scrollingElement;
        if (se && se.scrollTop > 0 && !boxes.some(([e]) => e === se)) boxes.push([se, se.scrollTop]);
        return {
            restore(main) {
                const targets = boxes.slice();
                if (mainTop) targets.push([main, mainTop]);
                const put = () => { let pending = false; for (const [e, top] of targets) { if (e.scrollTop !== top) e.scrollTop = top; if (e.scrollTop < top - 1) pending = true; } return pending; };
                if (!put() || typeof ResizeObserver !== 'function') return;
                let done = false;
                const ro = new ResizeObserver(() => { if (!put()) stop(); });
                const stop = () => { if (done) return; done = true; if (stopRestore === stop) stopRestore = null; ro.disconnect(); clearTimeout(timer); for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) window.removeEventListener(ev, stop, true); };
                const timer = setTimeout(stop, 2000);
                stopRestore = stop;
                for (const ev of ['wheel', 'touchstart', 'keydown', 'pointerdown']) window.addEventListener(ev, stop, { capture: true, passive: true });
                ro.observe(main);
            },
        };
    }

    /** The pictures a goal was made with, under its description, in the order sent: each is the image itself (its name for a screen reader) and opens whole in a new tab. */
    function goalPictures(g) {
        const ul = el('ul', 'goal-pics'); ul.setAttribute('aria-label', 'Pictures of this goal');
        const server = splitKey(model.project).server;
        for (const p of g.images) {
            const li = el('li', 'goal-pic'), a = el('a', 'goal-pic-link'); a.href = serverUrl(`/api/artifacts/${p.hex}?v=2`, server); a.target = '_blank'; a.rel = 'noopener';
            const img = el('img', 'goal-pic-img'); img.src = a.href; img.alt = p.name || 'Picture of the goal'; img.loading = 'lazy'; img.decoding = 'async';
            a.append(img); li.append(a); ul.append(li);
        }
        return ul;
    }

    function rowControl(col) {
        const a = document.activeElement; if (!a || a === col || !col.contains(a)) return null;
        const key = a.closest('.ir-row[data-row-key]')?.dataset.rowKey, ctl = a.dataset.irCtl;
        if (!key && !ctl) return null;
        const own = ctl ? `[data-ir-ctl="${CSS.escape(ctl)}"]` : a.classList.contains('ir-row') ? '' : a.classList.contains('ir-name') ? '.ir-name' : null;
        if (own === null) return null;
        return () => { const scope = key ? col.querySelector(`.ir-row[data-row-key="${CSS.escape(key)}"]`) : col; (own ? scope?.querySelector(own) : scope)?.focus({ preventScroll: true }); };
    }

    function drawGoalPageRaw(col) {
        const g = goalById(model.openId);
        const keep = document.activeElement && document.activeElement.id === 'goals-detail-title', keepBack = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('goals-back') && col.contains(document.activeElement);
        const keepMore = !!(document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('task-more-btn') && col.contains(document.activeElement) && document.activeElement.closest('.goal-head-actions')); // Escape from the header's More menu leaves the keyboard on its button: a redraw that waited for the menu keeps it there
        const splitScroll = col.querySelector('.goal-review-desk')?.scrollTop || 0;
        const place = scrollPlace(col); // the person's place (#11646): the page is drawn again for a tab, and the box that scrolled it is a new one
        const refocus = rowControl(col); // a task row's check or name: the new row's same control gets the keyboard back
        col.replaceChildren();
        const split = el('div', 'goal-split'); split.dataset.goal = String(g.id); split.classList.toggle('goal-split-open', !previewEl.hidden);
        const main = el('div', 'goal-main');
        split.append(main, previewEl);
        let h;
        if (initialTab === 'artifacts' && model.tab === 'artifacts') {
            split.classList.add('goal-review-desk');
            const head = el('header', 'goal-review-desk-head'); head.append(backButton(backLabel, () => closeGoal()));
            const title = el('div', 'goal-review-desk-title'); h = el('h2', 'goals-detail-title', `Goal #${g.id} · ${markHidden(g.title, { strict: true })}`); h.id = 'goals-detail-title'; h.tabIndex = -1;
            title.append(h, el('span', 'chip chip-tag', keyLabel(team)), stateChip(g)); head.append(title);
            const done = el('p', 'goal-review-desk-done'); done.append(el('strong', null, 'Done when: '), g.doneWhen || 'Not specified'); head.append(done);
            const lists = drawTabs(g), tabs = lists.querySelector('.goal-tabs'); head.append(tabs); main.append(lists); col.append(head, split);
        } else { col.append(split); h = drawGoalMain(main, g); }
        markPreviewRow();
        if (split.classList.contains('goal-review-desk')) split.scrollTop = splitScroll;
        place.restore(main);
        refocus?.();
        if (keep) h.focus();
        else if (keepBack) col.querySelector('.goals-back')?.focus({ preventScroll: true });
        else if (keepMore) main.querySelector('.goal-head-actions .task-more-btn')?.focus({ preventScroll: true });
    }

    // ── closing and reopening (#7272, UI/UX's #7270) ─────

    /** The files for review on this goal that no one has decided (still in Needs you, read ones too): D and G of Beta #11837, a goal can be closed or read Done with its files never answered. */
    /** The files for review on this goal that no one has decided (read ones too: read is not decided): D and G of Beta #11837, a goal can be closed or read Done with its files never answered. One request round for this goal's own team, kept 30 seconds per goal (#11913: it was a scan of every team on each page open). */
    const reviewsByGoal = new Map();
    async function waitingReviews(g) {
        const kept = reviewsByGoal.get(g.id);
        if (kept && Date.now() - kept.at < 30000) return kept.list;
        const R = await importOnce('./inbox_reviews.js');
        const list = await R.reviewsOfGoal(model.project, g.id);
        reviewsByGoal.set(g.id, { at: Date.now(), list });
        return list;
    }
    /** The line on the goal page about files waiting for review. The answer is kept per goal, so a redraw fills the line at once; the page is drawn again often, so the line on screen when a read ends is the one filled in. */
    function fillWaiting(g, list, note) {
        if (!note) return;
        note.replaceChildren();
        if (!list.length) { note.hidden = true; return; }
        note.append(document.createTextNode(`${W.waitingReviewsLine(list.length)} `), btn('btn btn-small goal-reviews-link', 'Review them', () => showNeeds(g)));
        note.hidden = false;
    }
    function paintWaiting(g, note) {
        const kept = reviewsByGoal.get(g.id);
        if (kept) fillWaiting(g, kept.list, note);
        waitingReviews(g).then(list => fillWaiting(g, list, root.querySelector('.goal-reviews-waiting'))).catch(() => {});
    }
    async function showNeeds(g) {
        window.switchNavTab?.('hub-inbox');
        const T = await importOnce('./inbox_tab.js');
        await T.selectInboxTab('needs');
        (await importOnce('./inbox_sidebar.js')).showNeedsForGoal(g.title);
    }

    async function reopenGoal(g) {
        try {
            const r = await goalWrite(model.project, 'goal_update', g.id, `/goals/${g.id}`, 'PATCH', { subscriber_id: OPERATOR_ID, state: 'active' });
            if (!r.ok) throw await failure(r);
            say(C.reopenedText); showToast(C.reopenedText);
            await loadGoals();
        } catch (ex) { say(`Not reopened: ${W.errorWords(ex && ex.code, ex && ex.message)}`); }
        focusDetail();
    }

    /** A goal closed as done is the moment what the team learned is fresh (#18034): one toast offers Distill knowledge, one click; it spends model usage, so it says so and never starts by itself. */
    function offerDistill() {
        const team = model.project;
        showToast('Goal closed. Distill what the team learned? It uses your Claude plan.', false, 20000, { action: { label: 'Distill knowledge', onClick: async () => {
            try { const { startDistill } = await importOnce('./knowledge_distill.js'); await startDistill(team); showToast('Distilling the team’s knowledge…'); }
            catch (e) { showToast(`Could not start: ${e && e.message ? e.message : 'no answer'}`, true); }
        } } });
    }

    /** The Close dialog: a real dialog (focus trapped, Escape closes), described by the open-tasks warning when there is one. `preset` chooses Done (the all-done strip). */
    function openClose(g, preset) {
        if (model.creating) return;
        model.creating = true;
        const open = W.openTasksOf(g.rollup), total = W.allTasksOf(g.rollup);
        const dlg = document.createElement('dialog'); dlg.className = 'dlg-confirm goals-dialog goals-close-dialog'; dlg.setAttribute('aria-labelledby', 'goals-close-title');
        const form = el('form', 'goals-form'); form.noValidate = true;
        const title = el('h3', null, W.closeTitle); title.id = 'goals-close-title';
        const parts = [title, el('p', 'goals-close-goal', g.title)];
        if (open) {
            const warn = el('div', 'goals-warning'); warn.id = 'goals-close-warning';
            const w = W.closeWarning(g.rollup); warn.append(el('strong', null, w.head), document.createTextNode(w.text));
            dlg.setAttribute('aria-describedby', warn.id); parts.push(warn);
        }
        parts.push(el('p', 'goals-note goals-close-effect', C.closeEffectText));
        const choose = preset || (open === 0 && total > 0 ? 'done' : ''); // with tasks open nothing is chosen for the person: one Enter must not drop the goal (#10717)
        const fs = el('fieldset', 'goals-radios'); fs.append(el('legend', null, 'Close it as'));
        const radio = (value, label) => { const l = el('label', 'goals-radio'); const r = el('input'); r.type = 'radio'; r.name = 'goal-close-state'; r.value = value; r.checked = choose === value; l.append(r, el('span', null, label)); return l; };
        fs.append(radio('done', W.closeDoneLabel), radio('dropped', W.closeDroppedLabel));
        const reason = el('input'); reason.type = 'text'; reason.maxLength = 300; reason.autocomplete = 'off'; reason.id = 'goal-close-reason';
        const hint = el('span', 'goals-note', W.closeReasonHint); hint.id = 'goal-close-hint'; reason.setAttribute('aria-describedby', hint.id);
        const rl = el('label', 'goals-field'); rl.append(el('span', null, W.closeReasonLabel), reason, hint);
        const err = el('p', 'goals-field-error'); err.setAttribute('role', 'alert'); err.id = 'goal-close-error';
        const go = btn('btn btn-primary', 'Close goal'); go.type = 'submit'; go.disabled = !choose;
        fs.addEventListener('change', () => { go.disabled = false; });
        const actions = el('div', 'goals-actions'); actions.append(btn('btn', 'Cancel', () => dlg.close()), go);
        form.append(...parts, fs, rl, err, actions);
        dlg.append(form); document.body.append(dlg);
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            err.textContent = '';
            if (!form.querySelector('input[name="goal-close-state"]:checked')) return;
            go.disabled = true;
            const as = form.querySelector('input[name="goal-close-state"]:checked')?.value === 'dropped' ? 'dropped' : 'done';
            const why = reason.value.trim() || W.closeReasonDefault(as); // the server needs one line; a person is not made to write it
            try {
                const { paintInboxAction } = await importOnce('./inbox_action_feedback.js');
                await paintInboxAction(); // let the disabled submit button paint before preparing the write
                const r = await goalWrite(model.project, 'goal_close', g.id, `/goals/${g.id}/close`, 'POST', { subscriber_id: OPERATOR_ID, reason: why, state: as });
                if (!r.ok) throw await failure(r);
                dlg.close();
                say(W.closedAsText(as, open));
                if (as === 'done') offerDistill();
                await loadGoals();
                focusDetail();
            } catch (ex) {
                if (ex && ex.code === 'goal_already_closed') { dlg.close(); say(W.alreadyClosedText); await loadGoals(); return; }
                err.textContent = `The goal was not closed: ${W.errorWords(ex && ex.code, ex && ex.message)}`; go.disabled = false;
            }
        });
        dlg.addEventListener('close', () => { model.creating = false; dlg.remove(); (innerWidth < 640 ? root.querySelector('.goal-head-actions .task-more-btn') : root.querySelector('.goals-close') || root.querySelector('.goals-detail-col'))?.focus(); });
        dlg.showModal(); (form.querySelector('input[name="goal-close-state"]:checked') || form.querySelector('input[name="goal-close-state"]')).focus();
        waitingReviews(g).then(list => { if (!list.length || !dlg.isConnected) return; const w = el('div', 'goals-warning goals-reviews-warning'); w.append(el('strong', null, W.waitingReviewsHead(list.length)), document.createTextNode(` ${W.waitingReviewsStay(list.length)}`)); form.insertBefore(w, fs); }).catch(() => {}); // not drawn when the Inbox's list cannot be read
    }


    // A goal that changes under the person (a poll, a task landing) draws the page again; with the header's More menu OPEN that tore the menu down, dropped the keyboard to the page and let the next Escape leave the goal (#14892).
    // The draw waits until the menu closes, once, with the newest data (a menu is open for seconds; the data is a poll old at worst). A tab's own draw is the person's action and is not held.
    let waitingForMenu = false;
    const drawWhenMenuClosed = () => {
        const open = root.querySelector('.goal-head-actions .task-more-btn[aria-expanded="true"]');
        if (!open) { drawPage(); return; }
        if (waitingForMenu) return;
        waitingForMenu = true;
        const mo = new MutationObserver(() => { if (disposed || !open.isConnected || open.getAttribute('aria-expanded') !== 'true') { mo.disconnect(); waitingForMenu = false; if (!disposed) drawPage(); } });
        mo.observe(open, { attributes: true, attributeFilter: ['aria-expanded'] });
    };
    let firstArtifact = initialArtifact;
    const update = g => { const again = current && current.id === g.id && JSON.stringify(current.rollup) !== JSON.stringify(g.rollup); current = g; drawWhenMenuClosed(); if (firstArtifact) { const item = firstArtifact; firstArtifact = null; openPreviewArtifact(item, null, initialFiles); } if (again) { artifacts.api?.refresh(); countArtifacts(g.id, true); } }; // the tasks moved: their files may have
    let reading = false, again = false, signature = '', first = true;
    async function reload() {
        if (disposed) return;
        if (reading) { again = true; return; }
        reading = true;
        try {
            const json = await readJson(`/goals/${id}`);
            if (disposed) return;
            const raw = json.goal || json, g = toGoal(raw);
            if (g) g.fromAsk = /^intake:/.test(raw?.created_by); // an ask posted to POST /api/intake started it: the page says which (task #24794)
            if (!g || g.id !== id) throw new Error('That goal was not found');
            const next = JSON.stringify(g);
            if (next !== signature) { signature = next; update(g); }
            if (first) { first = false; if (focusOnOpen) focusDetail(); }
            await loadTasks(id);
        } catch (e) {
            if (disposed) return;
            const problem = el('div', 'goals-failed'); problem.setAttribute('role', 'alert');
            problem.append(el('span', null, W.failedText(e.message)), btn('btn btn-small', 'Retry', reload));
            if (!current) { root.replaceChildren(backButton(backLabel, back), problem); }
            else { root.querySelector(':scope > .goals-failed')?.remove(); root.prepend(problem); }
        } finally { reading = false; if (again && !disposed) { again = false; reload(); } }
    }
    const visibleRefresh = () => { if (!disposed && root.isConnected && root.getClientRects().length) reload(); };
    let stop = null, timer = null;
    if (goal) update(goal);
    else {
        root.replaceChildren(backButton(backLabel, back), el('p', 'goals-note', 'Loading goal…'));
        reload();
        stop = onGoalsSeq(board => { if (board === team) visibleRefresh(); });
        timer = pollEvery(visibleRefresh, 30000);
        window.addEventListener('focus', visibleRefresh);
    }
    return { update, openClose: (g, preset) => openClose(g, preset), refreshTasks: () => loadTasks(id), dispose: () => {
        disposed = true; clearArtifactReview(); stopStartupWaits?.(); narrowQuery?.removeEventListener?.('change', namePane); layoutQuery.removeEventListener?.('change', onLayout); if (!previewEl.hidden) closeDetailPane(); artifacts.api?.destroy(); comments.api?.destroy(); stop?.(); if (timer) clearInterval(timer); window.removeEventListener('focus', visibleRefresh);
    }, focus: focusDetail };
}
