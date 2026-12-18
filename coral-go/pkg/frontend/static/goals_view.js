import { responseUpdateError } from './server_base.js';
/* The local Goals view (#7113, UI/UX's #7091 design, layout A): the second face of a board's screen, beside Messages. A list on the left (filter chips, Waiting on you, one card per goal), the open goal
 * on the right (outcome, done when, the rollup, its tasks with Open task and Open the agent); on a phone the two are two screens with a back row. First cut: read, plus New goal.
 * The routes' JSON becomes the model in goals_adapter.js, the words come from goal_words.js; everything drawn here is built with the DOM and textContent (no text from a goal or a task is read as markup).
 * Lazy: message_board.js imports it when the Goals face is chosen. */
import { loadStyles } from './lazy_styles.js';
import { state } from './state.js';
import { boardFetch, splitKey, LOCAL_SERVER } from './server_base.js';
const { goalWrite, writeEach } = await importOnce('./goal_write.js'); // a goal close is previewed first when the Hub asks for it (#13503)
import { OPERATOR_ID, showToast } from './utils.js';
import { onGoalsSeq } from './goals_feed.js';
import { pollEvery } from './overload.js';
import { toGoalList, mergeGoalLists, errorOf, LIST_PATH } from './goals_adapter.js';
import { importOnce } from './import_once.js';
const { noteBack, putBack } = await importOnce('./back_place.js'); // the list's place for Back (task #26991)
const Toolbar = await importOnce('./team_toolbar.js'); // the one toolbar of the team tabs (#7717)
const DT = await importOnce('./data_table.js'); // the one table (#7743): the goal's column is its folded form
const { el } = DT;
const { goalTracker } = await importOnce('./goal_decisions.js');
const { keepPlace, letGo, dropWaiting } = await importOnce('./keep_place.js'); // the reader's place across a redraw (task #26990)
const { selectionBar } = await importOnce('./selection_bar.js');
const { rowList, rowOf } = await importOnce('./inbox_row.js');
const { operatorAsks, openAskDialog } = await importOnce('./operator_asks.js');

import * as W from './goal_words.js';
const { otherStatesText, otherStatesAction } = await importOnce('./goal_search_words.js'); // the words of a search the State hides matches of (task #26570)
const { mountGoal } = await importOnce('./goal_view.js');
await loadStyles('data_table_goals.css');
await loadStyles('phone_lists.css'); // the phone form of a team list: edge-to-edge rows, a one-line toolbar (#12230); not at start (page_weight)
await loadStyles('pictures.css'); // the picture rules load with this module, before anything draws (page_weight: not at start)
loadStyles('short_screen.css'); // what a short window needs (200% zoom, #15303)
let detail = null, detailHost = null, detailId = 0;
function clearDetail() { detail?.dispose(); detail = null; detailHost = null; detailId = 0; }

const DEFAULT_FILTER = 'active'; // the Goals tab opens on the goals in progress, not on every goal ever (#8517, the operator); a pill the person picks is kept while they are on the team
const model = { project: '', sig: '', goals: [], requireGoal: false, noGoalOpen: null, filter: DEFAULT_FILTER, openId: 0, loading: false, failed: '', asOf: '', creating: false, goalSearch: '' };
const PHONE = matchMedia('(max-width: 760px)'); // the team page's phone layout (team_page.css): a goal, its task list and a task are three screens
let root = null;
let layout = 'cards'; // 'cards': the board's Goals face (cards and the goal beside them); 'page': the team page's Goals tab (a table, and a goal's own page, #7453)
let hooks = {}; // the page's: openTask(task, goal), onCount(n)

const btn = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };
const clock = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const say = (t) => { const s = root && root.querySelector('.goals-status'); if (s) { s.textContent = ''; s.textContent = t; } }; // a status region: written once, announced once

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
    const r = await boardFetch(model.project, path);
    if (!r.ok) throw await failure(r);
    return r.json();
}

// Creation time is view metadata for the Age column; keep it out of the startup model bundle.
async function readGoalPage(path) {
    const data=await readJson(path), page=toGoalList(data), raw=Array.isArray(data)?data:Array.isArray(data?.goals)?data.goals:[];
    const dates=new Map(raw.map(g=>[Number(g.id),typeof (g.created_at??g.createdAt)==='string'?(g.created_at??g.createdAt):''])), asked=new Set(raw.filter(g=>/^intake:/.test(g.created_by)).map(g=>Number(g.id)));
    for(const g of page.goals){g.createdAt=dates.get(g.id)||'';g.fromAsk=asked.has(g.id);} // an ask posted to POST /api/intake started it: its page says which (task #24794), as goal_view's own read does
    return page;
}
/** Read the board's goals. A failed read keeps the last list on screen, marked "as of <time>". */
export async function loadGoals() {
    if (!model.project) return;
    const project = model.project;
    model.loading = !model.goals.length;
    if (model.loading) draw(); // "Loading goals…" only while there is nothing yet: a refresh does not redraw before it has an answer
    let same = false, focusOpened = false;
    try {
        const settingsRead = readJson('/settings').then(s => Boolean(s && s.require_goal), () => false); // the list does not say whether the board requires a goal: its settings do (#7253)
        let list = await readGoalPage(LIST_PATH);
        for (let n = 0; list.cursor && n < 40; n++) { // the route pages (200 at most): read on until there is no cursor (#7239)
            list = mergeGoalLists(list, await readGoalPage(`${LIST_PATH}&cursor=${encodeURIComponent(list.cursor)}`));
        }
        list.requireGoal = list.requireGoal || await settingsRead;
        if (project !== model.project) return;
        const sig = JSON.stringify([list.goals, list.requireGoal, list.noGoalOpen]);
        same = !model.failed && !!model.goals.length && sig === model.sig; // nothing changed: the page is left as it is (a redraw would take the keyboard's place)
        if (layout === 'page') hooks.onCount?.(list.goals.filter(x => x.state === 'active').length, list.goals.filter(x => W.isOpenGoal(x)).length); // the tab's number matches the default Active filter (#17625)
        if (!model.settled) { model.settled = true; if (model.filter === DEFAULT_FILTER && list.goals.some(g => W.isOpenGoal(g)) && !list.goals.some(g => String(g && g.state || '').toLowerCase() === 'active')) model.filter = 'all'; } // a team with no Active goal opens on All, not on 'No active goals' (#16692; only finished goals keep the Done group of #15364); a pill the person picks is still kept
        model.sig = sig; model.goals = list.goals; model.requireGoal = list.requireGoal; model.noGoalOpen = list.noGoalOpen; model.failed = ''; model.asOf = clock();
        if (model.wantOpen) { const want = model.wantOpen; model.wantOpen = 0; if (model.goals.some(g => g.id === want)) { model.openId = want; same = false; focusOpened = true; } else hooks.onMissing?.(want); }
        if (model.openId && !model.goals.some(g => g.id === model.openId)) { model.openId = 0; same = false; }
    } catch (e) {
        if (project !== model.project) return;
        model.failed = W.failedText(e && e.message); model.sig = '';
    }
    model.loading = false;
    if (!same) draw();
    if (focusOpened) focusDetail();
    if (model.openId) detail?.refreshTasks();
}

const goalById = (id) => model.goals.find(g => g.id === id);
/** Finished goals remain available through Done and All. */
const doneBelow = () => []; // Active means active only (#17625); finished goals are in Done or All.
// Active shows active goals only; the backlog is under All and Backlog (task #24446, the Operator).
const searched = g => { const q = model.goalSearch.trim().toLowerCase(); return !q || `${g.title || ''} ${g.outcome || ''}`.toLowerCase().includes(q); }; // the title and the outcome, as the Inbox's Goals search (task #26570: a done goal found by one outcome word)
const visible = () => model.goals.filter(g => W.keepsGoal(model.filter, g) && searched(g));
/** The goals a search matches in the states the filter hides, by state ({ done: 2, dropped: 1 }; task #26570): the line under the search says so, with one click to All. */
const otherStates = () => { const out = {}; if (!model.goalSearch.trim() || model.filter === 'all') return out; for (const g of model.goals) { const s = String(g.state || '').toLowerCase(); if (s !== model.filter && searched(g)) out[s] = (out[s] || 0) + 1; } return Object.fromEntries(W.FILTERS.filter(f => out[f]).map(f => [f, out[f]])); };
const showAllStates = () => { model.filter = 'all'; say(W.filterAnnouncement('all', model.goals.length)); drawList(); };

// ── drawing ──────────────────────────────────────────────────────────────

/** Focus goes to the detail as a whole when a goal opens (its name is read: the goal's title), not to a heading that cannot be typed in: no ring is drawn round words (#7404). */
function focusDetail() { root?.querySelector(layout === 'page' ? '.goal-main .goals-back, #goals-detail-title' : '.goals-detail-col')?.focus({ preventScroll: true }); } // a goal's page starts the keyboard at its way back, not its heading: no ring round plain words (#7404)

/** Redraw a column and give the keyboard its place back: the control that had focus (a chip by its filter, a card by its goal, anything else by its class and words) is found again in the new draw; when it is gone ("Show all" and "Try again" go when they work) focus goes to the pressed chip, never to the page. */
function keepFocus(col, redraw) {
    const a = document.activeElement;
    const held = a && col && col.contains(a) && a !== col ? { sortKey: a.classList.contains('ir-sort') ? a.dataset.irCtl : a.classList.contains('dt-sort') ? a.dataset.key : '', sortSelect: a.classList.contains('dt-sortbar-select'), sortDir: a.classList.contains('dt-sortbar-dir'), filter: a.dataset.filter, goal: a.dataset.goalId, id: a.id, row: a.closest('.ir-row[data-row-key]')?.dataset.rowKey || '', self: a.matches('.ir-row[data-row-key]'), ctl: a.dataset.irCtl || '', cls: a.className, text: a.textContent } : null;
    redraw();
    if (!held || (col.contains(document.activeElement) && document.activeElement !== col)) return; // the redraw kept the keyboard itself (a task row's check)
    const scope = held.row ? col.querySelector(`.ir-row[data-row-key="${CSS.escape(held.row)}"]`) : col; // a row's control is looked for in its own row, by its data-ir-ctl, else by class and text: never another row's (UI Accessibility on #27135, task #27167)
    const all = scope ? [...(scope !== col && scope.matches('button, [tabindex]') ? [scope] : []), ...scope.querySelectorAll('button, [tabindex]')] : []; // the row itself too, when it had the keyboard (the 'Tasks with no goal' row has no goal id: UI Accessibility on 571bc52f7d, task #27514)
    // A row that had the keyboard itself is its scope: its text is its count ('2 tasks have no goal'), which a redraw may change (UI Accessibility on 72259dfe71, task #27528)
    const same = held.sortKey ? col.querySelector(`.ir-sort[data-ir-ctl="${CSS.escape(held.sortKey)}"], .dt-sort[data-key="${CSS.escape(held.sortKey)}"]`) : held.sortSelect ? col.querySelector('.dt-sortbar-select') : held.sortDir ? col.querySelector('.dt-sortbar-dir') : held.filter ? (col.querySelector(`.goals-chip[data-filter="${CSS.escape(held.filter)}"]`) || col.querySelector(`.filter-menu [data-filter="${CSS.escape(held.filter)}"]`)?.closest('.filter-menu')?.querySelector('.filter-menu-btn')) : held.self ? scope : held.goal ? col.querySelector(`[data-goal-id="${CSS.escape(held.goal)}"]`) : held.id ? col.querySelector(`#${CSS.escape(held.id)}`) : (held.ctl && scope?.querySelector(`[data-ir-ctl="${CSS.escape(held.ctl)}"]`)) || all.find(e => e.className === held.cls && e.textContent === held.text);
    (same || col.querySelector('.goals-chip[aria-pressed="true"]') || col.querySelector('.filter-menu-btn') || (col.classList.contains('goals-detail-col') ? col : col.querySelector('#goals-detail-title')))?.focus({ preventScroll: true }); // gone because it worked: the pressed chip in the list, the goal's heading in the detail
}

const drawList = () => drawPage(); // the chips are above the list column: the keyboard is looked for in both

// ── the team page's Goals tab (#7453): a table of the goals; a goal's own page with its tasks as a table ────────────────

const doneOf = (rollup) => rollup.done, totalOf = (rollup) => W.allTasksOf(rollup);
let goalsTableState = DT.tableState();
let goalIntent = null;

let drawnOpen = 0; // the goal the last draw showed (0: the list)
function drawPage() {
    const body = root && root.querySelector('.goals-body'); if (!body) return;
    if (!model.openId || !goalById(model.openId)) clearDetail();
    const shown = model.openId && goalById(model.openId) ? model.openId : 0, turned = shown !== drawnOpen, drawNow = () => { if (shown === drawnOpen) keepFocus(body, () => (shown ? drawGoalPageRaw(body) : drawTableRaw(body))); }; // a draw that waited for a finger and finds another page open is spent (task #27062)
    drawnOpen = shown;
    if (!turned) keepPlace(root, drawNow); // goals that arrive or re-sort above the reader leave the row being read where it was, and wait for a held finger (task #26990)
    else { letGo(); dropWaiting(root); drawNow(); if (shown) for (let e = root; e; e = e.parentElement) if (e.scrollTop > 0) e.scrollTop = 0; if (shown && document.scrollingElement) document.scrollingElement.scrollTop = 0; } // a goal opens at its top, back link in view; the list's place is not held onto it (task #27062)
    root.classList.toggle('goals-open', !!model.openId && !!goalById(model.openId));
}

function goalBulkActions() {
    return [{ label: 'Close goals', danger: true,
        choose: { label: 'Close as', options: () => [{ value: 'done', label: 'Done' }, { value: 'dropped', label: 'Dropped' }], text: { label: 'Reason for closing', maxLength: 300 } },
        confirm: n => `Close ${n} goals? Any open tasks stay open.`, run: async (rows, keys, as, reason) => {
            if (model.bulkBusy || !reason) return; model.bulkBusy = true;
            const project = model.project, tableState = goalsTableState; let done = 0, failed = 0;
            const res = await writeEach(rows, async g => { const r = await goalWrite(project, 'goal_close', g.id, `/goals/${g.id}/close`, 'POST', { subscriber_id: OPERATOR_ID, state: as, reason }); if (r.ok) tableState.selected.delete(String(g.id)); return r; }, { say: t => showToast(t) });
            done = res.done; failed = res.failed; // with the Hub's preview: one goal at a time, about 10 a minute, and the Hub's limit stops it with its own line (#13503)
            model.bulkBusy = false; showToast(res.stopped || `Closed ${done} goals${failed ? `; ${failed} failed and remain selected` : ''}`, !!(res.stopped || failed));
            if (project === model.project) { await loadGoals(); root?.querySelector('#goals-search')?.focus({ preventScroll: true }); }
        } }];
}

/** A compact icon button with its name (a phone's New goal). */
function iconBtn(cls, icon, name, run) { const b = btn(`btn btn-primary btn-icon ${cls}`, '', run); const i = el('span', 'material-icons', icon); i.setAttribute('aria-hidden', 'true'); b.append(i); b.setAttribute('aria-label', name); b.title = name; return b; }

function drawTableRaw(col) {
    col.replaceChildren();
    const counts = W.filterCounts(model.goals);
    // The one toolbar line (#7717): the search field, the state pills (one compact select when they do not fit) and New goal at the right.
    const toolbar = Toolbar.build({
        id: 'goals-search', label: 'Search goals', placeholder: 'Search goals', value: model.goalSearch,
        onSearch: text => { model.goalSearch = text; drawList(); },
        pills: { label: 'Show goals that are', current: model.filter, items: W.FILTERS.map(f => ({ key: f, label: W.filterLabel(f), count: counts[f] })), onPick: f => { model.filter = f; say(W.filterAnnouncement(f, counts[f])); drawList(); } },
        action: PHONE.matches ? iconBtn('goals-new', 'add', 'New goal', () => openCreate()) : btn('btn btn-primary goals-new', 'New goal', () => openCreate()), // a phone: a compact + beside the search (#12230)
    });
    if (PHONE.matches) toolbar.classList.add('phone-list-bar');
    col.append(toolbar);
    if (model.requireGoal) { // a phone: one quiet line, the whole sentence on its tap-and-hold (#12230); elsewhere the sentence
        const note = el('p', 'goals-note goals-require');
        if (PHONE.matches) { const i = el('span', 'material-icons goals-note-icon', 'info'); i.setAttribute('aria-hidden', 'true'); note.append(i, ' Goal required here'); note.setAttribute('title', W.requireGoalNote); /* the whole sentence on the quiet line's tooltip; the line shows only "Goal required here" */ } else note.textContent = W.requireGoalNote;
        col.append(note);
    }
    if (state.hubConnected || window.__goalsHub) col.append(el('p', 'goals-note', W.otherBoardsNote));
    if (model.failed) {
        const f = el('div', 'goals-failed'); f.setAttribute('role', 'alert');
        f.append(el('span', null, `${model.failed}${model.goals.length ? ` (${W.asOfText(model.asOf)})` : ''}`), btn('btn btn-small', 'Retry', loadGoals));
        col.append(f);
    }
    if (model.loading) { col.append(el('p', 'goals-note', 'Loading goals…')); return; }
    if (!model.goals.length) { if (!model.failed) { const e = el('div', 'empty-state empty-state-tight'); e.append(el('p', 'empty-state-line', W.noGoalsText)); col.append(e); } return; }
    const shown = visible(), finished = doneBelow(), others = otherStates(), elsewhere = otherStatesText(model.filter, shown.length, others);
    if (!shown.length && !finished.length && !goalsTableState.selected.size) {
        const fe = W.filteredEmpty(model.filter, model.goals.length);
        const e = el('div', 'empty-state empty-state-tight'); e.append(el('p', 'empty-state-line', elsewhere || fe.text), btn('btn empty-state-action', elsewhere ? otherStatesAction(others) : fe.action, showAllStates));
        col.append(e);
        return;
    }
    if (elsewhere) { const m = el('p', 'goals-note goals-other-states', elsewhere + ' '); m.append(btn('btn btn-small', otherStatesAction(others), showAllStates)); col.append(m); } // the matches the State hides, above the ones it shows
    const sort = goalsTableState.sort ||= { key: 'updated', dir: 'desc' };
    const sortValue = g => sort.key === 'goal' ? g.title : sort.key === 'state' ? W.stateWord(g) : sort.key === 'progress' ? (totalOf(g.rollup) ? doneOf(g.rollup) / totalOf(g.rollup) : 0) : g.updatedAt;
    if (sort) shown.sort((a, b) => { const x = sortValue(a), y = sortValue(b); return (sort.dir === 'desc' ? -1 : 1) * (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })); });
    if (sort) finished.sort((a, b) => { const x = sortValue(a), y = sortValue(b); return (sort.dir === 'desc' ? -1 : 1) * (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })); });
    const st = goalsTableState;
    for (const g of model.goals) st.rowCache.set(String(g.id), g);
    for (const key of [...st.selected]) if (!model.goals.some(g => String(g.id) === key && W.isOpenGoal(g))) st.selected.delete(key);
    const bar = el('div', 'dt-bar'), live = el('span', 'sr-only'); live.setAttribute('aria-live', 'polite');
    const clear = () => { st.selected.clear(); st.confirming = -1; drawList(); };
    const drawBar = selectionBar({ bar, live, st, clear, sel: { actions: goalBulkActions(), ...(PHONE.matches ? { iconBar: true, clearLabel: 'Cancel' } : {}) } });
    const pick = (g, on, event) => {
        if (!W.isOpenGoal(g)) return;
        const key = String(g.id), order = shown.filter(W.isOpenGoal).map(g => String(g.id));
        if (event?.shiftKey && st.anchor != null && order.includes(st.anchor) && order.includes(key)) {
            const a = order.indexOf(st.anchor), b = order.indexOf(key);
            for (const id of order.slice(Math.min(a, b), Math.max(a, b) + 1)) on ? st.selected.add(id) : st.selected.delete(id);
        } else on ? st.selected.add(key) : st.selected.delete(key);
        st.anchor = key; drawList();
    };
    const selectable = shown.filter(W.isOpenGoal), all = selectable.length > 0 && selectable.every(g => st.selected.has(String(g.id)));
    const tracker = goalTracker({ goals: shown.map(g => ({ ...g, board_id: model.project, updated_at: g.updatedAt, created_at: g.createdAt, new_comments: g.newComments })),
        questions: g => operatorAsks().filter(a => a.board === splitKey(model.project).name && (a.server || LOCAL_SERVER) === splitKey(model.project).server && Number(a.goal_id) === g.id),
        openQuestion: a => a.answered ? importOnce('./activity_dialog.js').then(m => m.openThread({ ...a, team: model.project, item_id: a.id }, { openBoard: x => window.openTeamPage?.(x.team, { tab: 'messages', item: Number(x.item_id) }), openTask: x => window.openTeamPage?.(x.team, { tab: 'tasks', item: Number(x.task_id) }) })) : openAskDialog(a),
        teamPage: true, teamOf: () => splitKey(model.project).name, openTeam: () => {},
        openGoal: g => openGoal(g.id, true), openFile: (g, item, opener, files) => { goalIntent = { initialTab: 'artifacts', initialArtifact: item, initialFiles: files }; openGoal(g.id, true); },
        sort: { ...sort, key: { goal: 'name', state: 'status', updated: 'time' }[sort.key] || sort.key },
        onSort: (key, dir) => { st.sort = { key: { name: 'goal', status: 'state', time: 'updated' }[key] || key, dir }; drawList(); },
        selection: { all: { checked: all, indeterminate: !all && selectable.some(g => st.selected.has(String(g.id))), label: 'Select all goals', onChange: on => { for (const g of selectable) on ? st.selected.add(String(g.id)) : st.selected.delete(String(g.id)); st.anchor = null; drawList(); } },
            of: g => ({ checked: st.selected.has(String(g.id)), disabled: !W.isOpenGoal(g), label: `Select Goal #${g.id} ${g.title}`, onChange: (on, e) => pick(g, on, e) }) }
    });
    if (model.noGoalOpen > 0 && (model.filter === 'all' || model.filter === DEFAULT_FILTER)) {
        const nav = rowList({ kind: 'task', label: 'Tasks with no goal' }); nav.append(rowOf({ kind: 'task', key: 'no-goal', title: W.noGoalRowText(model.noGoalOpen), open: { run: () => window.openTeamPage?.(model.project, { tab: 'tasks', noGoal: true }) } }).row); tracker.append(nav);
    }
    col.append(tracker, live); drawBar(); Toolbar.mountSelection(toolbar, st.selected.size ? bar : null);

}

function drawGoalPageRaw(col) {
    const goal = goalById(model.openId);
    if (detail && detailHost === col && detailId === goal.id) { detail.update(goal); return; }
    clearDetail();
    detailHost = col; detailId = goal.id;
    detail = mountGoal(col, { team: model.project, id: goal.id, goal, back: closeGoal, refresh: loadGoals, status: say, ...goalIntent });
    goalIntent = null;
}

function draw() {
    if (!root) return;
    drawPage();
}

/** Open a goal (focus moves to its heading when asked: a person chose it) and read its tasks. */
/** Open a goal that may not be read yet (the Goal line of a task): now when the list has it, else when the next read does (#7253). */
export function openGoalWhenKnown(id) {
    if (model.goals.some(g => g.id === id)) { openGoal(id, true); return; }
    model.wantOpen = id;
    loadGoals();
}

export function openGoal(id, focus = false) {
    if (!model.openId && root) noteBack(`goals:${model.project}`, root.querySelector(`.goal-card[data-goal-id="${Number(id)}"], .goal-decision-head[data-goal-id="${Number(id)}"]`)); // opened from the list: Back or the arrow brings the reader to its row, in place (task #26991)
    model.openId = id;
    if (layout === 'page') hooks.onItem?.(id);
    draw();
    if (focus) focusDetail();
    detail?.refreshTasks();
}

export function closeGoal() {
    const id = model.openId;
    model.openId = 0;
    if (layout === 'page') hooks.onItem?.(0);
    draw();
    const focusRow = () => (root.querySelector(`.goal-card[data-goal-id="${id}"]`) || root.querySelector(`.goal-decision-head[data-goal-id="${id}"] .ir-name`))?.focus();
    if (!putBack(`goals:${model.project}`, root, focusRow)) focusRow(); // a goal gone from the list since: the old focus (task #27019)
}

/** The goal page's own id (0 on the list): the team page asks it to put the address and the Back button right. */
export const openGoalId = () => model.openId;

// ── New goal ─────────────────────────────────────────────────────────────

/** The New goal screen (goal_editor.js, #12724: the Writing room). From a team's Goals tab it creates on the open team; from the Inbox the caller says where: opts = { project, teams: [{ key, label }], onCreated(project) }. With more than one team the screen asks which (the one the caller named is chosen). */
export async function openCreate(opts = {}) {
    if (model.creating) return;
    model.creating = true;
    try {
        const { openGoalEditor } = await importOnce('./goal_editor.js'); // lazy: its sheet and code load when New goal is pressed
        openGoalEditor({
            project: opts.project || model.project, teams: opts.teams, openGoal: opts.openGoal,
            onCreated: async (project, told, backlog) => {
                if (opts.onCreated) { await opts.onCreated(project); return; }
                say(backlog ? 'Goal added to the backlog.' : told ? 'Goal created. The Orchestrator was told.' : 'Goal created. The Orchestrator will see it when it starts.');
                await loadGoals();
                root.querySelector('.goals-new')?.focus(); // the list was drawn again: focus goes back to the button that opened the screen
            },
            onClose: () => { model.creating = false; (root || document).querySelector('.goals-new')?.focus(); },
        });
    } catch (e) { model.creating = false; showToast('New goal could not be opened. Try again.'); }
}

// ── showing and hiding ───────────────────────────────────────────────────

/** Show the board's goals in `host` (the page's #mb-goals) and read them. */
export function showGoals(host, project, opts = {}) {
    if (project !== model.project) { clearDetail(); goalsTableState = DT.tableState(); Object.assign(model, { project, sig: '', goals: [], requireGoal: false, noGoalOpen: null, filter: DEFAULT_FILTER, settled: false, openId: 0, failed: '', asOf: '', loading: false }); }
    layout = 'page';
    hooks = opts.hooks || {};
    if (host.dataset.built !== 'page') { // the team page's Goals tab (#7453): the status line for a screen reader, and one body that is the table or a goal's page
        host.dataset.built = 'page';
        const page = el('div', 'goals-page goals-table-page');
        const status = el('div', 'goals-status sr-only'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
        page.append(status, el('div', 'goals-body'));
        host.replaceChildren(page);
    }
    root = host.querySelector('.goals-page');
    host.hidden = false;
    draw();
    loadGoals();
    watchGoals(host);
}

// The view keeps itself current (#7223): when this board's change counter moves in the /ws/coral frames, and when the window comes back to the front; the open goal and how many of its tasks were shown stay.
let _stop = null, _bound = false, _reading = false, _again = false;
const bareBoard = () => { const k = splitKey(model.project); return k.server === LOCAL_SERVER ? k.name : ''; };
function refresh() {
    if (!root || !root.isConnected || root.closest('[hidden]') || !model.project) return;
    if (_reading) { _again = true; return; } // one read at a time; a change that came meanwhile is read next
    _reading = true;
    loadGoals().finally(() => { _reading = false; if (_again) { _again = false; refresh(); } });
}
function watchGoals() {
    if (_stop) _stop();
    _stop = onGoalsSeq((board) => { if (board === bareBoard()) refresh(); });
    if (_bound) return;
    _bound = true;
    pollEvery(() => { if (root && root.isConnected && !root.closest('[hidden]')) draw(); }, 60000); // "just now" and the times on the cards move on by the minute, without a read
    pollEvery(refresh, 30000); // a slow safety read: a claim or a review of a linked task does not move the board's seq (QA's #7236), and a read that finds the same draws nothing
    window.addEventListener('focus', refresh);
    document.addEventListener('coral:goals-changed', refresh); // Start goal and Move to backlog (#23898)
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}
