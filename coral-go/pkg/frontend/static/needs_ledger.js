const { beginInboxAction, restoreInboxAction, askFeedbackKey } = await importOnce('./inbox_action_feedback.js');
const { withRowModes } = await importOnce('./list_row_modes.js');
const modeRows = withRowModes(['name','status','team','agent','updated','fold'], { newColumn: true }); // Compact: New in its own column (task #24523); only Needs you's rows are New, so only it gives New a column (task #24609: an empty 44 px track widened team Tasks' State)
/* #22094: the approved Needs you list. Existing owners supply every action;
 * this view only groups, lays out and selects the rows already read by Inbox. Its rows are the shared row (inbox_row.js, goal #347, task #22404). */
import { el, foldRow } from './dom_el.js';
import { markHidden } from './visible_marks.js';
import { versionLineOf } from './utils.js';
import { importOnce } from './import_once.js';
const { requestHint } = await importOnce('./auth_request_notice.js');
const { toolbarToggle } = await importOnce('./toolbar_toggle.js');
const P = await importOnce('./people.js'); // who made the goal and the tasks (task #25389)
const { moreMenu: sharedMenu } = await importOnce('./more_menu.js');
import { isPhoneLayout } from './phone_layout.js';
import { liveAgentOf } from './agent_live.js';
const [{ groupBody, setFold, swapRows, taskState, rebind, rowTime }, { taskFacts }] = await Promise.all([importOnce('./inbox_row.js'), importOnce('./inbox_row_tasks.js')]);
import { loadStyles } from './lazy_styles.js';
await loadStyles('needs_ledger.css');
const { seenAt } = await importOnce('./wait_first_seen.js');
const folds = new Map(), openStories = new Set(); // openStories: `${team}#${task}` whose story is shown under its task row (#14444, kept across redraws)
let groupBodyId = 0;
/* A redraw in place (task #27105: 230 questions, a new one every 2 s): needsLedger({ reuse }) draws into the list already on the page. A row whose new markup is what it was built
 * with keeps its node, takes the new model (its callbacks are the new ones) and never leaves the page, so only new and changed rows are laid out (a whole new list was 97 ms of
 * layout, read again at once by the fold buttons). built: each row's markup when it was made; a goal's group keeps its id, so its head's markup is the same. */
/* inputs: what each row was made from (task #27239). A row whose model, layout and time words are what its row on the page was made from is that row: it is not made again only to be
 * compared (at 390, 345 rows made for each new question were half of a ~700 ms task under a stress run's x4). Callbacks are not part of it (rebind gives the row this draw's); a node in the model
 * is its markup. A row whose inputs changed is made and compared as before (built). Whether the row's agent is running is an input (QA Reviewer 2, task #27239 round 1): the agent circle
 * opens the running session's chat (markAgent), so a start, a wake or a restart under a new session makes the row again. */
const inputs = new WeakMap();
function inputOf(m, more) {
    const doc = document.documentElement, mm = q => !!globalThis.matchMedia?.(q).matches;
    try { const live = m.agent?.name && !m.agent.run ? liveAgentOf(m.agent.name, { board: m.agent.board, session: m.agent.session })?.session_id || '' : '';
        return JSON.stringify([m, more, live, isPhoneLayout(), mm('(pointer: coarse)'), mm('(hover: none)'), doc.getAttribute('data-row-size'), m.time?.at ? rowTime(m.time.at) : ''], (k, v) => typeof v === 'function' ? undefined : v instanceof Node ? (v.outerHTML ?? v.textContent) : v); } catch { return null; }
}
const built = new WeakMap(), bodyIds = new Map(), glossed = new WeakMap(), stories = new WeakMap(); // stories: a task head's story under it
const bodyIdOf = key => { let id = bodyIds.get(key); if (!id) { if (bodyIds.size >= 2000) bodyIds.clear(); bodyIds.set(key, id = `needs-goal-body-${++groupBodyId}`); } return id; };
/** A row's or head's glossary words, drawn again only when what they are read for changed (a row kept from the draw before may have been drawn before its team was known). */
function gloss(node, ctx, selector) { const k = `${ctx.server}|${ctx.board}`; if (glossed.get(node) === k) return; glossed.set(node, k); importOnce('./glossary.js').then(g => g.decorateGlossary(node, ctx, { selector })).catch(() => {}); }
/** Puts kids in parent in this order, moving only what is out of place: a kept row stays where it is (a node taken out and put back is laid out again). */
function place(parent, kids) { const want = new Set(kids); for (const c of [...parent.childNodes]) if (!want.has(c)) c.remove(); let at = parent.firstChild; for (const k of kids) { if (k === at) at = at.nextSibling; else { delete k.dataset?.laid; parent.insertBefore(k, at); } } } // a row put back is drawn in full before it is skipped again (markLaid): one read at once would see a guessed height
/** Marks the rows drawn in full once (a frame after they are put on the page), so needs_ledger.css skips them while out of view with their real height kept (task #27563). A row skipped
 *  is not drawn again when the page around it changes, so its height and colours would stay as they were: a new width, Row size, theme or text size (rowLook) draws every row in full again
 *  and marks it again (the gate's inbox_goal_compact_children and needs_group_head_muted saw the old ones). */
const laying = new WeakMap(), laidWidth = new WeakMap();
function markLaid(root) { // each call waits its own frames, so a change made while an earlier wait runs is drawn in full before any row is marked; and past the colour transitions of a row's buttons
    // (base.css eases them over 0.15 s): a row skipped mid-transition keeps the colour it had then until it is in view again (needs_group_head_muted read a task title still in the dark theme's grey)
    const turn = {}; laying.set(root, turn);
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => { if (laying.get(root) !== turn) return; laying.delete(root); for (const r of root.querySelectorAll('.ir-row:not([data-laid])')) r.dataset.laid = ''; }, 400)));
}
function relay(root) { for (const r of root.querySelectorAll('.ir-row[data-laid]')) delete r.dataset.laid; markLaid(root); }
/** What on html and body changes how a row looks: the theme, Row size, large text, and html's own style (a theme's colours, the text size) less what a phone's viewport writes
 *  there whenever its keyboard opens or its URL bar moves (mobile.js): that changes no row, and clearing the marks on it drew every row in full again (task #27612). */
const VIEWPORT_VAR = /^--(visual-viewport-|vv-d[xy]$|top-bar-height$)/;
function rowLook() {
    const html = document.documentElement, st = html.style, own = [];
    for (let i = 0; i < st.length; i++) if (!VIEWPORT_VAR.test(st[i])) own.push(`${st[i]}:${st.getPropertyValue(st[i])}`);
    return [html.dataset.theme, html.dataset.rowSize, document.body.classList.contains('large-text'), own.join(';')].join('|');
}
let lastLook = rowLook();
const relayAll = () => { const look = rowLook(); if (look === lastLook) return; lastLook = look; for (const root of document.querySelectorAll('.needs-ledger')) relay(root); };
new MutationObserver(relayAll).observe(document.documentElement, { attributes: true, attributeFilter: ['data-row-size', 'data-theme', 'style'] });
new MutationObserver(relayAll).observe(document.body, { attributes: true, attributeFilter: ['class'] });
const keepFold = (key, open) => { if (!folds.has(key) && folds.size >= 500) folds.delete(folds.keys().next().value); folds.set(key, open); };
const safe = s => markHidden(String(s || ''), { strict: true });
const button = (label, cls, run) => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', e => { e.stopPropagation(); run(e); }); return b; };
const icon = (name, label) => { const i = el('span', 'material-icons nl-icon', name); if (label) { i.setAttribute('role', 'img'); i.setAttribute('aria-label', label); } else i.setAttribute('aria-hidden', 'true'); return i; };
const timeOf = r => Date.parse(r.waiting_since || r.operatorAsk?.at || r.review?.created_at || seenAt(r) || '') || 0; // seenAt: an agent's request that came with no start time, from when this browser first saw it (task #26175)
const question = r => !!r.operatorAsk || r.waiting_kind === 'ask' || r.waiting_kind === 'question' || /^Wants to know:/i.test(r.waiting_summary || '');
const permission = r => r.waiting_kind === 'permission' && !question(r);
// Keep the gesture outside individual ledger nodes: a refresh can replace them between press and lift.
let goalPress = null, lastGoalTap = -Infinity, rejectedGoalTap = -Infinity, goalTapAt = null;
const goalControl = node => node?.closest?.('[data-ledger-group]');
const warmReviewViewer = e => { if (e.target.closest?.('.nl-file')) importOnce('./artifact_viewer.js').catch(() => {}); };
document.addEventListener('pointerover', warmReviewViewer, { passive: true });
document.addEventListener('pointerdown', warmReviewViewer, { passive: true });
document.addEventListener('pointerdown', e => {
    const b = goalControl(e.target);
    goalPress = b && e.button === 0 && e.isPrimary !== false ? { key: b.dataset.ledgerGroup, x: e.clientX, y: e.clientY } : null;
}, true);
document.addEventListener('pointercancel', () => { if (goalPress) rejectedGoalTap = performance.now(); goalPress = null; }, true);
document.addEventListener('pointerup', e => {
    const pressed = goalPress; goalPress = null;
    if (!pressed) return;
    const b = goalControl(document.elementFromPoint(e.clientX, e.clientY));
    if (e.button !== 0 || e.isPrimary === false || !b || b.dataset.ledgerGroup !== pressed.key || Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 12) { rejectedGoalTap = e.timeStamp; return; }
    lastGoalTap = e.timeStamp; goalTapAt = { x: e.clientX, y: e.clientY };
    b.click();
}, true);
document.addEventListener('click', e => {
    const trailing = e.detail > 0 && e.timeStamp - lastGoalTap < 600 && goalTapAt && Math.hypot(e.clientX - goalTapAt.x, e.clientY - goalTapAt.y) <= 12; // the tap's own click, wherever it lands: a fold that shrinks the list can slide another row's control under the finger (task #23894)
    if (trailing || goalControl(e.target) && e.detail > 0 && (e.timeStamp - lastGoalTap < 600 || e.timeStamp - rejectedGoalTap < 600)) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
export function needsGroupButton(value, change, { modes = [['goal', 'Goal'], ['none', 'None']], id = 'needs-group-by', cls = 'nl-visible-group', tintWhenGrouped = false } = {}) { // Activity's is the same button with its own modes (Day, Goal, Goal & task: task #22405, mock v4)
    if (modes.length === 2) {
        const box = el('span', `task-more ${cls}`), b = toolbarToggle('Group by goal', value === 'goal', on => change(on ? 'goal' : 'none'), 'task-more-btn'); b.id = id; phoneWords(b, 'Group', on => (on ? 'Goal' : 'None')); box.append(b); return box;
    }
    const box = sharedMenu(id, modes.map(([mode, label]) => ({ label, pressed: value === mode, run: () => change(mode) })), { label: 'Group by', wrapClass: `task-more ${cls}` });
    const b = box.querySelector('button'); b.replaceChildren(document.createTextNode('Group by: '), el('b', '', (modes.find(m => m[0] === value) || modes[modes.length - 1])[1]), icon('expand_more')); b.setAttribute('aria-label', b.textContent.replace('expand_more', '').trim());
    if (tintWhenGrouped) b.classList.toggle('is-active', value !== 'none'); // Needs you only: tinted while grouped, as mock v4's Group by: Goal (Gemini NEEDS-MUST-6); Activity's stays plain, as its mock draws
    return box;
}
/** Show tasks: On or Off, beside Group by when grouped (goal #347, task #22404; the mock v4's "Show tasks: On"). */
export function needsTasksButton(on, change) {
    const box = el('span', 'task-more nl-visible-group nl-show-tasks'), b = toolbarToggle('Show tasks', on, change, 'task-more-btn'); b.id = 'needs-show-tasks'; phoneWords(b, 'Tasks', v => (v ? 'On' : 'Off')); box.append(b); return box;
}
/** A phone's toggle says what its chip says, "Group: Goal" or "Tasks: On" (task #25098, the v2.1.31 phone walk L5: a team page said "Group by goal / Show tasks" where the Inbox's chips said "Group: Goal / Tasks: On").
 *  Its spoken name stays the toggle's own ("Group by goal", pressed or not); a computer keeps the words as they are. */
function phoneWords(b, word, valueOf) {
    if (!isPhoneLayout()) return;
    b.setAttribute('aria-label', b.textContent);
    const paint = () => b.replaceChildren(el('span', 'nl-phone-chip-key', `${word}: `), valueOf(b.getAttribute('aria-pressed') === 'true'));
    paint(); b.addEventListener('click', paint);
}
/** A phone's chip for one active filter of Needs you: its words, cut once, and an x that takes the filter off (task #23413). The ledger's chip row and the filtered result's card both draw it. */
export function needsFilterChip(f) { const label = safe(f.label), b = button('', 'btn btn-small nl-filter-chip', f.clear); b.append(el('span', 'nl-filter-chip-text', label), icon('close')); b.setAttribute('aria-label', `Remove filter ${label}`); return b; }
const OPEN = '[data-ir-ctl=open]'; let held = null; // a ledger row's Open: its agent's name, or its file (#22291, QA2's SHOULD on task #22238: never the row's first button, which may be Select)
/** Needs you was left for another folder: its next drawing is a fresh open, and no row it had the keyboard on takes it back (#12319, needs_opener_spent; task #22535). */
export function forgetNeedsFocus() { held = null; }
/** The phone header's count. The ledger writes it, and Needs you writes it again while an empty state stands in for the ledger (filters that match nothing): both from this, so
 *  the header keeps one wording and one number (task #27166). cfg.phoneCount: a tab whose rows wait on others says what waits on the Operator (task #23162); filtered: the
 *  counts of every item. */
export function phoneCountText(cfg, rows, unread = () => false) {
    const notices = Math.max(0, Number(cfg.notices) || 0);
    return cfg.loading ? 'Loading…' : cfg.phoneCount?.() ?? (cfg.counts ? `${(cfg.filterChips || []).length && rows.length < cfg.counts.all ? `${rows.length} of ` : ''}${cfg.counts.all}${cfg.more ? '+' : ''} · ${cfg.counts.unread} unread` : `${rows.length + notices}${cfg.more ? '+' : ''} · ${rows.filter(unread).length + notices} unread`);
}
export function needsLedger(cfg) {
    const { rows, state, keyOf, about, unread, name, actions, open, agentLink, goalLink, taskLink, bulkActions, eligible } = cfg;
    const shape = JSON.stringify([!!cfg.grouped, !!cfg.showTasks, !!cfg.oldestFirst, isPhoneLayout()]), reuse = cfg.reuse?.isConnected && cfg.reuse.dataset.nlShape === shape ? cfg.reuse : null; // the same kind of list only
    const root = reuse || el('section', 'needs-ledger'); root.dataset.nlShape = shape; root.setAttribute('aria-label', 'Needs you'); root.classList.toggle('nl-tools-open', !!state.toolsOpen);
    const prior = new Map(), used = new Set(); if (reuse) for (const n of reuse.querySelectorAll('.ir-row[data-row-key]')) { const k = n.dataset.rowKey; if (!prior.has(k)) prior.set(k, []); prior.get(k).push(n); } // two teams' task #5 share a key
    /** The row on the page with this key, when node (just built) is what it was built as: it takes the new model and its box joins this draw's checks. */
    /** The row on the page made from these same inputs (inputOf): it takes the new model, and its box joins this draw's checks. */
    const same = (key, sig, m, items) => { const old = sig && prior.get(key)?.find(o => !used.has(o) && inputs.get(o) === sig); if (!old) return null; used.add(old); rebind(old, m); const box = old.querySelector('[data-ir-ctl=select]'); if (box && items) checks.push({ input: box, items }); return old; };
    const kept = (node, m, items) => { const sig = node.outerHTML, old = prior.get(node.dataset.rowKey)?.find(o => !used.has(o) && built.get(o) === sig); if (old) { used.add(old); rebind(old, m); const box = old.querySelector('[data-ir-ctl=select]'); if (box && items) checks.push({ input: box, items }); return old; } built.set(node, sig); return null; };
    const summary = reuse?.querySelector(':scope > .nl-summary') || el('div', 'nl-summary'), lists = reuse?.querySelector(':scope > .nl-lists') || el('div', 'nl-lists');
    // a control of the header found again after it is drawn anew: the select-all box, the Select/Cancel toggle (one button), or a bar button by its words (task #27166)
    const headKey = t => (t.matches('input') ? { sel: 'input.nl-check' } : t.classList.contains('nl-selection-mode') ? { sel: '.nl-selection-mode' } : { text: t.textContent });
    const headFind = k => (k.sel ? summary.querySelector(k.sel) : [...summary.querySelectorAll('button')].find(x => x.textContent === k.text));
    if (reuse) { const was = reuse.querySelector(':scope > .nl-phone-chips'), now = phoneChips(), fold = was?.querySelector(':scope > .inbox-fold-all'); if (fold) now.append(fold); was?.replaceWith(now); } /* a phone's Collapse all sits in its chips (inbox_fold_all.js): it moves with them, or its page puts it back at once and reads the layout inside this draw (task #27239) */ else root.append(summary, phoneChips(), lists);
    function phoneChips() { // a phone's Group by and Show tasks, said under its header as mock v4 draws them (task #22459): read-only, a tap opens the toolbar at that control
        const box = el('div', 'nl-phone-chips'), chip = (word, value, sel) => { const b = button('', 'btn btn-small nl-phone-chip', () => { if (!root.classList.contains('nl-tools-open')) document.getElementById('top-phone-bar')?.querySelector('.nl-phone-summary')?._toggleTools?.(); requestAnimationFrame(() => document.querySelector(`${sel} button`)?.focus()); }); b.append(el('span', 'nl-phone-chip-key', `${word}: `), value); b.setAttribute('aria-label', `${word}: ${value}. Show the search and filters`); return b; };
        box.append(chip('Group', cfg.groupLabel || (cfg.grouped ? 'Goal' : 'None'), '.nl-visible-group:not(.nl-show-tasks)')); if (cfg.grouped && !cfg.groupHeads) box.append(chip('Tasks', cfg.showTasks ? 'On' : 'Off', '.nl-show-tasks'));
        for (const f of cfg.filterChips || []) box.append(needsFilterChip(f)); // an active filter always shows, with its own way off (task #23413: a goal page's Review them left one on, unseen)
        return box;
    }
    if (!reuse) new ResizeObserver(() => { const seps = [...root.querySelectorAll('.nl-sep')], ends = seps.map(sep => { const next = sep.nextElementSibling; return !!next && next.getBoundingClientRect().top >= sep.getBoundingClientRect().bottom - 1; }); seps.forEach((sep, i) => sep.classList.toggle('nl-sep-end', ends[i])); }).observe(root); // a part that drops to the next line (a 44 px task link at 390) leaves no dot at the end of the line above (task #22344, 'Pilot Lead ·'); hidden, not removed, so the line never reflows
    { const was = held; // the keyboard was on a row when the list is drawn again (an agent stopped waiting, a question changed): if the redraw left it on the page, it goes back to that control of the row, its Open, or the row that took its place (#10560, the table's rule, kept on the ledger: #22291)
        if (was) queueMicrotask(() => { const a = document.activeElement; if (!root.isConnected || was.el.isConnected || (a && a !== document.body && a.isConnected)) return; if (was.head) { headFind(was.head)?.focus({ preventScroll: true }); return; } /* the header's own control: the counts settling draws the list again (task #27166) */ const rows = [...root.querySelectorAll('.nl-row')], same = rows.find(n => n.dataset.needsKey === was.key), r = same || rows[Math.min(was.at, rows.length - 1)]; ((same && [...same.querySelectorAll(`.${CSS.escape(was.el.classList[0] || 'x')}`)].find(n => JSON.stringify(n.dataset) === was.data)) || r?.querySelector(OPEN) || r)?.focus({ preventScroll: true }); }); }
    if (!reuse) root.addEventListener('focusin', e => { const r = e.target.closest('.nl-row'); held = r ? { el: e.target, key: r.dataset.needsKey, data: JSON.stringify(e.target.dataset), at: [...root.querySelectorAll('.nl-row')].indexOf(r) } : summary.contains(e.target) && e.target !== summary ? { el: e.target, head: headKey(e.target) } : null; });
    if (!reuse) root.addEventListener('focusout', e => { if (e.relatedTarget) { if (!root.contains(e.relatedTarget)) held = null; } else queueMicrotask(() => { if (e.target.isConnected && !e.target.disabled && held?.el === e.target) held = null; }); }); // moved away, or clicked away; a control taken out (its blur comes before it goes) or disabled by its own press keeps the record
    const phoneHeader = document.getElementById('top-phone-bar'), phoneSummary = phoneHeader?.querySelector('.nl-phone-summary') || el('span', 'nl-phone-summary'); if (phoneSummary.parentElement !== phoneHeader) phoneHeader?.append(phoneSummary);
    let selecting = state.select || state.selected.size > 0;
    const checks = [], groups = [], controllers = []; let listEl = null;
    const here = new Set(rows.map(keyOf)); for (const key of state.rowCache?.keys() || []) if (!here.has(key) && !state.selected.has(key)) state.rowCache.delete(key);
    for (const row of rows) state.rowCache?.set(keyOf(row), row);
    const chosen = () => rows.filter(r => state.selected.has(keyOf(r)));
    const api = { el: root, state, foldState: () => controllers.length ? controllers.every(c => !c.body.hidden) : null, setAll: open => { for (const c of controllers) c.set(open); cfg.onFoldChange?.(); }, selection: () => new Set(state.selected), clear: () => { state.selected.clear(); selecting = false; sync(); } };
    function checkbox(items, label) {
        const hit = el('label', 'nl-check-hit'), input = el('input', 'check nl-check'); input.type = 'checkbox'; input.setAttribute('aria-label', label); hit.append(input);
        input.addEventListener('click', e => {
            if (items.length !== 1) return;
            const key = keyOf(items[0]), visible = [...root.querySelectorAll('.nl-row')].filter(n => n.getClientRects().length).map(n => n.dataset.needsKey), from = visible.indexOf(state.anchor), to = visible.indexOf(key);
            if (e.shiftKey && from >= 0 && to >= 0) for (const k of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) { const row = state.rowCache?.get(k); if (row && eligible(row)) (input.checked ? state.selected.add(k) : state.selected.delete(k)); }
            state.anchor = key;
        });
        input.addEventListener('change', () => { for (const r of items.filter(eligible)) (input.checked ? state.selected.add(keyOf(r)) : state.selected.delete(keyOf(r))); sync(); });
        hit.addEventListener('click', e => e.stopPropagation()); checks.push({ input, items }); return hit;
    }
    async function keepPlace(run) { // a bar action takes its rows (and the bar) out: the keyboard goes to the row beside the last one it took, not to the page
        const keys = new Set(chosen().map(keyOf)), shown = [...root.querySelectorAll('.nl-row')].filter(n => n.getClientRects().length), at = shown.map(n => keys.has(n.dataset.needsKey)), last = at.lastIndexOf(true);
        const near = last < 0 ? '' : (shown.slice(last + 1).find(n => !keys.has(n.dataset.needsKey)) || [...shown.slice(0, last)].reverse().find(n => !keys.has(n.dataset.needsKey)))?.dataset.needsKey || '';
        await run();
        let placed = false; // the rows leave as the action is sent (#28607), so the list is drawn again before this runs and may have given the keyboard to a row of its own: the first time, the neighbour takes it
        for (let k = 0; near && k < 60; k++) { const a = document.activeElement, n = document.querySelector(`.nl-row[data-needs-key="${CSS.escape(near)}"]`); if (n && (!a || a === document.body || !a.isConnected || !placed && a !== n && a.closest('.nl-row'))) { n.focus({ preventScroll: true }); placed = true; } await new Promise(r => requestAnimationFrame(r)); }
    }
    function sync() {
        const selected = chosen(); root.classList.toggle('nl-has-selection', !!selected.length); root.classList.toggle('nl-selection-active', selecting || !!selected.length); state.select = selecting;
        for (const { input, items } of checks) { const available = items.filter(eligible), n = available.filter(r => state.selected.has(keyOf(r))).length; input.checked = n > 0 && n === available.length; input.indeterminate = n > 0 && n < available.length; input.disabled = !available.length; }
        root.querySelectorAll('[data-needs-key]').forEach(n => n.classList.toggle('nl-is-selected', state.selected.has(n.dataset.needsKey)));
        listEl?.classList.toggle('ir-selecting', phoneSelecting()); // a phone's Select mode: the boxes show and a tap on a row picks it (inbox_row.css)
        const phoneFocus = phoneSummary.contains(document.activeElement) ? (document.activeElement.classList.contains('nl-phone-count') ? '.nl-phone-count' : document.activeElement.classList.contains('nl-phone-select') && !(selecting || selected.length) ? '.nl-phone-more-btn' : '.nl-phone-select') : '';
        phoneSummary._toggleTools = () => { state.toolsOpen = root.classList.toggle('nl-tools-open'); phoneSummary.querySelector('.nl-phone-count')?.setAttribute('aria-expanded', String(state.toolsOpen)); };
        phoneSummary._select = () => { if (selecting || state.selected.size) api.clear(); else { selecting = true; sync(); } };
        const phoneTitle = phoneSummary.querySelector('.nl-phone-title') || el('strong', 'nl-phone-title', 'Needs you');
        const notices = Math.max(0, Number(cfg.notices) || 0); // access and device notices: drawn as cards above the list, counted by the badge
        const phoneCount = phoneSummary.querySelector('.nl-phone-count') || button('', 'btn btn-quiet nl-phone-count', () => phoneSummary._toggleTools());
        const phoneSelect = phoneSummary.querySelector('.nl-phone-select') || button('', 'btn btn-quiet nl-phone-select', () => phoneSummary._select());
        phoneCount.textContent = phoneCountText(cfg, rows, unread); // cfg.phoneCount: a tab whose rows wait on others says what waits on the Operator (task #23162); filtered: the counts of every item, as the badge says (task #23413), and how many of them the filters list, '1 of 2' (task #23496) // '+' while files for review are still to read: a lower bound (#16619)
        phoneSelect.textContent = selecting || selected.length ? 'Cancel' : 'Select';
        phoneSelect.hidden = !(selecting || selected.length); // the bar says Cancel while a selection is open; at rest Select is in the ⋯ menu (task #26221, the approved phone report's proposal #3)
        if (!phoneTitle.isConnected || !phoneCount.isConnected || !phoneSelect.isConnected) phoneSummary.replaceChildren(phoneTitle, phoneCount, phoneSelect);
        if (phoneHeader) { // ⋯ after search at the bar's right edge: the occasional Select leaves the bar (task #26221)
            let more = phoneHeader.querySelector(':scope > .nl-phone-more');
            if (!more) {
                more = sharedMenu('nl-phone-more-btn', [{ label: 'Select', className: 'nl-phone-select-item', run: () => phoneSummary._select() }], { label: 'Needs you', wrapClass: 'nl-phone-more', menuClass: 'nl-phone-more-menu', restoreFocus: true });
                const t = more.querySelector('.task-more-btn'); t.className = 'btn btn-quiet btn-icon nl-phone-more-btn'; t.setAttribute('aria-label', 'More: Select'); t.title = 'More';
                const i = el('span', 'material-icons', 'more_horiz'); i.setAttribute('aria-hidden', 'true'); t.replaceChildren(i);
                phoneHeader.append(more);
            }
            more.hidden = !phoneSelect.hidden;
        }
        phoneSummary.querySelector('.nl-phone-count')?.setAttribute('aria-label', 'Show Needs you search and filters');
        if (phoneFocus) (phoneHeader || phoneSummary).querySelector(phoneFocus)?.focus({ preventScroll: true }); // Cancel ended the selection: the keyboard goes to the ⋯ that holds Select again
        // the keyboard on the header's select-all box or one of its buttons stays there when the header is drawn again (the counts settling: task #27166)
        const had = document.activeElement, fromHead = summary.contains(had) && had !== summary ? headKey(had) : null;
        summary.replaceChildren(checkboxTop, el('strong', '', selected.length ? `${selected.length} selected` : cfg.loading && !cfg.phoneCount ? 'Loading…' : `${rows.length + notices}${cfg.more ? '+' : ''} ${rows.length + notices === 1 && !cfg.more ? 'item' : 'items'}`)); // the notice cards above the list (cfg.notices) are items waiting on the person too: the head says the number the badge says (task #26981)
        if (!selected.length) { if (!cfg.loading || cfg.phoneCount) summary.append(el('span', 'nl-summary-new', `· ${rows.filter(unread).length + notices} unread`)); const select = button(selecting ? 'Cancel' : 'Select', 'btn btn-small btn-quiet nl-selection-mode', () => { if (selecting) api.clear(); else { selecting = true; sync(); } }); summary.append(select); }
        else {
            for (const label of ['Dismiss', 'Mark read', ...(selected.every(s => s.review || s.goalDone) ? ['Mark unread'] : []), ...(selected.every(s => s.goalDone) ? ['Mark done', 'Not yet'] : [])]) { const action = bulkActions.find(a => a.label === label); if (!action) continue; const b = button(label === 'Mark read' ? 'Mark as read' : label, 'btn btn-small', () => keepPlace(() => action.run(chosen()))); b.disabled = !!action.disabled?.(selected) || !!action.hidden?.(selected); if (b.disabled) b.title = action.why?.(selected) || 'Not available for these items'; summary.append(b); }
            summary.append(button('Clear', 'btn btn-small btn-quiet', api.clear));
        }
        if (fromHead && document.activeElement !== had) (had.isConnected ? had : headFind(fromHead))?.focus({ preventScroll: true });
    }
    const checkboxTop = checkbox(rows, 'Select all items');
    const phoneSelecting = () => isPhoneLayout() && (selecting || state.selected.size > 0);
    // A phone's Select mode makes the whole row the checkbox target, before a file's name, an answer or a menu can run (kept from the old rows).
    // the list's own listeners are added once, on a new list, and run this draw's code (root._nl): a list drawn in place keeps the first draw's listeners
    root._nl = {};
    root._nl.tap = e => {
        const r = e.target.closest?.('.ir-row'); if (!r || !phoneSelecting() || e.target.closest('input,label')) return;
        e.preventDefault(); e.stopImmediatePropagation();
        const c = checks.find(x => r.contains(x.input) && x.input?.closest('.ir-row') === r); if (!c || c.input.disabled) return; pick(c.items, !c.input.checked);
    };
    if (!reuse) root.addEventListener('click', e => root._nl.tap(e), { capture: true });
    // ── rows: the shared row (goal #347, task #22404; spec v5 section 12, mock v4). Every row is rowOf's; the list's own listeners run them (inbox_row.js). The old hooks stay as classes. ──
    const at = r => r.waiting_since || r.operatorAsk?.at || r.review?.created_at || seenAt(r) || '';
    let shift = false; root._nl.shift = e => { if (e.target.matches?.('input[data-ir-ctl=select]')) shift = e.shiftKey; }; if (!reuse) root.addEventListener('click', e => root._nl.shift(e), true); // the change event has no shiftKey: the click before it does
    function pick(items, on) {
        const key = items.length === 1 ? keyOf(items[0]) : '', visible = [...root.querySelectorAll('.nl-row[data-needs-key]')].filter(n => n.getClientRects().length).map(n => n.dataset.needsKey), from = visible.indexOf(state.anchor), to = visible.indexOf(key);
        if (key && shift && from >= 0 && to >= 0) for (const k of visible.slice(Math.min(from, to), Math.max(from, to) + 1)) { const row = state.rowCache?.get(k); if (row && eligible(row)) (on ? state.selected.add(k) : state.selected.delete(k)); }
        for (const r of items.filter(eligible)) (on ? state.selected.add(keyOf(r)) : state.selected.delete(keyOf(r)));
        if (key) state.anchor = key; shift = false; sync();
    }
    const selectOf = (items, label) => ({ checked: false, label, onChange: on => pick(items, on) });
    const agentOf = row => { const r = cfg.agentRef?.(row); return r?.name ? r : null; };
    const statusOf = (row, isQ, isP, fresh) => row.review && !cfg.decidedFile(row) ? { text: 'To review', tone: 'blue' } : isQ || isP ? { text: 'Waiting', tone: 'amber' } : row.waiting_kind === 'proposal' || row.waiting_kind === 'skill_review' ? { text: 'To approve', tone: 'blue' } : row.goalDone ? { text: 'Goal looks done', tone: 'green' } : row.waiting_kind === 'run' ? { text: 'Run failed', tone: 'red' } : fresh ? { text: 'New', tone: 'blue' } : null;
    function alias(row, m, fresh) { // the hooks the Needs you suites and owners read (spec 12: "Keeps nl-row, data-needs-key, nl-group-toggle"); no style hangs on them
        const q = s => row.querySelector(s), add = (s, c) => q(s)?.classList.add(c);
        add(':scope > .ir-main', 'nl-body'); add(':scope > .ir-side', 'nl-side'); add('.ir-title', 'nl-title'); add('.ir-context', 'nl-meta'); add('.ir-time', 'nl-when'); add('.ir-ver', 'nl-version'); add('.ir-hover', 'nl-hover-actions'); add('.ir-more', 'nl-more-toggle');
        if (fresh) add('.ir-status > .chip', 'nl-new');
        if (m.file) { add('.ir-name', 'nl-file-open'); add('.ir-hover > .btn-icon[aria-label^="Save for later"]', 'nl-save-later'); }
        const box = q('[data-ir-ctl=select]'); if (box) { box.classList.add('check', 'nl-check'); if (!box.parentElement.matches('label')) { const hit = document.createElement('label'); hit.className = 'nl-check-hit nl-row-hit'; box.replaceWith(hit); hit.append(box); } } /* the box sits in a label: on a touch screen the label is its 44 px target (needs_select_phone, touch_needs_tablet) */
        return box;
    }
    function rowNode(row, depth, ctx) {
        // Only the dialog loads scope and offers a decision. Keep this a normal question row.
        const auth = requestHint(row.operatorAsk);
        const a = about(row), isQuestion = question(row), isPermission = permission(row), file = !!row.review, key = keyOf(row), fresh = !!unread(row), wait = cfg.agentWait?.(row) || null, ask = isQuestion && !wait && !!row.operatorAsk && !cfg.askInRow?.(row); // wait: a row on Waiting on an agent (task #23162); ask: a question to the Operator (a check's or an automation's approval keeps its row: its script and card are read before Approve), one row as tall as a file's: its options, reply box and words past the first line are in the question it opens (task #27128)
        const words = safe(cfg.words(row)).replace(/^\s*@Operator\s*:?\s*/i, ''), lines = words.split('\n').filter(Boolean);
        const title = auth ? `Authorization request #${auth}` : wait?.title ? safe(wait.title).replace(/^\s*@Operator\s*:?\s*/i, '') : file ? safe(/^plan-goal-\d+\.md$/i.test(row.review.name || '') ? a.goalTitle || 'Plan' : row.review.name) : isPermission ? `${safe(name(row))} asked for permission` : isQuestion ? lines[0] || 'Question' : safe(name(row));
        // a goal's plan card says the goal, not its file name, or 'Plan' when it serves none (#19273, kept from the table, #22206); a prompt says who asks and its command is L3 (mock v4)
        const context = [], extra = el('div', 'nl-body-extra');
        const command = words.replace(/^Wants to (?:run|edit a file outside its folder):\s*/i, '').trim();
        if (isPermission && command) context.push({ node: el('code', 'nl-command', command) });
        if (file) { const note = cfg.fileQuestion(row), said = note && safe(note); if (said && cfg.linkQuestion && /coral:\/\/artifacts\/[0-9a-f]{64}/i.test(said)) { const line = el('span', 'nl-file-question', cfg.quoteFileQuestion(row) ? `“${said}”` : said); cfg.linkQuestion(row, line); context.push({ node: line }); } /* a coral://artifacts reference is a link that opens that file (#15338) */ else if (said) context.push(cfg.quoteFileQuestion(row) ? { quote: said } : said); }
        if (wait) { if (wait.line.childNodes.length) context.push({ node: wait.line }); if (wait.ask) extra.append(wait.ask); } /* "You asked: …" under a sent-back file, the row's full width */ // "Waiting on X · Awake": the agent named once, with its state
        else if (!file && !isPermission && !row.hooksGroup) { const link = agentLink(row); /* a team's hooks card (task #27971) names its agents in its body: one agent's link would open only the first */ /* a file row says its uploader elsewhere: the chain was if (file) ... else if, kept with the wait line between (task #23162) */ if (link?.textContent.trim()) { const b = el('strong'); b.append(link); context.push({ node: b }); } }
        if ((ctx.flat || ctx.goal) && a.goalId) context.push({ node: goalLink(a) });
        if (a.taskId && (ctx.flat || !ctx.underTask)) context.push({ node: taskLink(a) });
        const contextNote = wait ? wait.note : cfg.contextNote(row); if (contextNote) context.push(safe(contextNote));
        const holds = cfg.blocks?.(row); if (holds) context.push({ node: el('span', /^Last task of goal/.test(holds) ? 'nl-blocks nl-blocks-closes' : 'nl-blocks', holds) }); // what waits on the row and the goal it closes, a plain item of its context line (Fable, task #23262; the card's line was #11442)
        if (file) { const draft = cfg.fileDraft?.(row); if (draft) extra.append(el('div', 'nl-meta nl-draft', draft)); const said = cfg.fileCommented?.(row); if (said) for (const n of said) { const line = el('div', 'nl-meta'); line.append(n); extra.append(line); } } // comments not sent, and a file you commented on that its agent has not answered (#20735, #22262)
        const whole = file || auth ? null : cfg.questionExtra?.(row); // a question's, or a terminal dialog's line the server cut (walk 5, task #23400): Show all reads it whole
        if (!file && !isQuestion && !isPermission && words && words.trim() !== title.trim() && !whole?.querySelector?.('.inbox-ask-whole')) { extra.append(el('div', 'nl-other-text', words)); } /* a click on its words opens the row: the row library passes a body's empty clicks to the row (task #24162) */

        if (isQuestion && lines.length > 1 && !ask) { const box = el('div', 'nl-question-box'); cfg.questionBox(box, row, lines.slice(1).join('\n')); extra.append(box); }
        if (whole) extra.append(whole); // opened, the whole words take the cut line's place: said once
        let actionNode = file || auth ? null : actions(row), answerOnly = null;
        const extras = [{ label: file ? 'Open file' : isPermission ? 'Open terminal' : isQuestion ? 'Open question' : 'Open', run: c => isPermission ? cfg.openTerminal(row) : open(row, c?.closest?.('.nl-row')), ...(ask ? { ariaLabel: `Answer the question of ${safe(name(row))}` } : {}) }];
        if (actionNode instanceof Node) {
            actionNode.classList.add('nl-actions');
            for (const b of actionNode.querySelectorAll('button')) {
                if (b.textContent.trim() === 'Dismiss') { extras.push({ label: 'Dismiss', run: () => b.click() }); b.hidden = true; }
                else if (b.getAttribute('role') === 'menuitem' && b.closest('.inbox-row-more')) extras.push({ label: b.textContent.trim(), run: () => b.click() }); // the row's own menu is hidden here: its other items, an agent question's Answered in chat (#19355), go in the row's More
                if (isQuestion && ['Answer', 'Custom answer'].includes(b.textContent.trim())) b.textContent = 'Write an answer';
            }
            const shown = [...actionNode.querySelectorAll('button')].filter(b => !b.hidden && !b.closest('.inbox-row-more'));
            if (isQuestion && shown.length === 1 && shown[0].textContent.trim() === 'Write an answer' && !actionNode.classList.contains('inbox-yesno-actions')) { answerOnly = shown[0]; answerOnly.textContent = 'Answer'; actionNode.classList.add('nl-answer-only'); } // A plain question offers Answer at rest, like onboarding.
            if (isQuestion) actionNode.addEventListener('click', e => { const b = e.target.closest('button'); if (['Write an answer', 'Answer'].includes(b?.textContent.trim())) cfg.readQuestion(row); }, { capture: true });
            if (ask) { const reply = shown.find(b => /^(Write an answer|Answer)$/.test(b.textContent.trim())), said = actionNode.querySelector('.inbox-review-error'), keep = el('div', 'nl-actions nl-answer-only'); keep.addEventListener('click', () => cfg.readQuestion(row), { capture: true });
                if (reply && (isPhoneLayout() || matchMedia('(hover: none)').matches)) { reply.textContent = 'Answer'; keep.append(reply); } if (said?.textContent) keep.append(said); answerOnly = keep.firstChild === reply ? reply : null; actionNode = keep.firstChild ? keep : null; } // a phone or a touch screen keeps Answer as the row's pill; a mouse has it in the row's hover, and a failed Dismiss still says why
        } else actionNode = null;
        if (file) { const dismiss = bulkActions.find(x => x.label === 'Dismiss'); if (dismiss && !dismiss.hidden?.([row]) && !dismiss.disabled?.([row])) extras.push({ label: 'Dismiss', run: () => dismiss.run([row]) }); }
        extras.push(...(cfg.secondaryActions?.(row) || []).map(entry => ({ ...entry, run: opener => entry.run(opener) })));
        const all = [...new Map(extras.map(entry => [entry.label, entry])).values()];
        const inBody = new Set(actionNode ? [actionNode.querySelector('.inbox-remove-wait') && 'Remove from Needs you', actionNode.querySelector('.inbox-open-agent') && (isPermission ? 'Open terminal' : 'Open')].filter(Boolean) : []); // a still-waiting card says each step once (#22175)
        let hover, more;
        if (auth) {
            hover = isPhoneLayout() ? [] : [{ label: 'Review', run: () => openRow(row) }];
            more = [];
        } else if (file) {
            const save = cfg.saveLater?.(row), able = l => { const x = bulkActions.find(b => b.label === l); return x && !x.hidden?.([row]) && !x.disabled?.([row]) ? x : null; }, read = fresh ? able('Mark read') : able('Mark unread');
            hover = [...(save ? [{ label: 'Save for later', icon: 'bookmark', run: () => saveFile(row, save) }] : []), ...(read ? [{ label: fresh ? 'Mark read' : 'Mark unread', icon: fresh ? 'mailread' : 'mailunread', run: () => read.run([row]) }] : []), ...all.filter(x => x.label === 'Dismiss').map(x => ({ ...x, icon: 'dismiss' }))]; // Gmail's marks: icons with the words in the name and tooltip (task #27668)
            more = [...(cfg.decideFile?.(row) || []), ...all.filter(x => x.label === 'Open file' || x.label === 'Dismiss')]; // and the file's decisions, Approve and Request changes, as its review view has them (task #26694)
        } else {
            const SHORT = { 'Answered in chat': 'In chat', 'Open terminal': 'Terminal', 'Open question': 'Answer' }; // the mock's hover words; the ⋯ keeps the whole name
            const pickOf = isPermission ? ['Open terminal', 'Dismiss'] : isQuestion ? [...(ask ? ['Open question'] : []), 'Answered in chat', 'Dismiss', 'Remove from Needs you'] : null;
            hover = [...all.filter(x => (!pickOf || pickOf.includes(x.label)) && !inBody.has(x.label)).sort((x, y) => (pickOf ? pickOf.indexOf(x.label) - pickOf.indexOf(y.label) : 0)).map(x => ({ ...x, label: SHORT[x.label] || x.label, title: x.label }))];
            if (isPhoneLayout()) hover = hover.filter(h => !all.some(x => x.label === h.title)); // a phone's ⋯ lists the hover actions too: there each step is listed once, by its whole name
            more = all; // at a mouse the ⋯ names each step in full beside the hover's short words
        }
        if (wait) { // the agent's own steps: Wake or Start agent first; on a phone that one stays on the row (a 44 px button), the rest are in its More
            const phone = isPhoneLayout();
            hover = phone ? [] : [...(wait.wake ? [wait.wake] : []), ...wait.actions];
            more = [...(phone ? wait.actions.filter(x => x.label !== 'Open file') : []), ...wait.more]; // a phone's More has Open already (the row's own)
            if (phone && wait.wake) { actionNode = { actions: [wait.wake] }; answerOnly = null; }
            else actionNode = null;
        }
        if (isPhoneLayout() && (auth || (file && !wait && !actionNode && !cfg.decidedFile(row)))) { // a phone's file row says Review at the right of its strip, a 28 px pill (task #26221, proposal #3); a mouse opens the row as before
            const review = el('button', 'btn btn-small nl-review-inline', 'Review'); review.type = 'button'; review.setAttribute('aria-label', `Review ${title}`); review.addEventListener('click', e => { e.stopPropagation(); openRow(row); });
            actionNode = el('div', 'nl-actions nl-review-only'); actionNode.append(review);
        }
        const inline = !!(answerOnly || actionNode?.classList?.contains('nl-review-only')); // one compact action beside the strip, not a block of its own (task #26221)
        const m = { kind: file ? 'item' : isPermission ? 'permission' : isQuestion ? 'question' : 'item', foldable: isPermission || (isQuestion && !ask && !wait && (row.operatorAsk?.buttons || []).some(b => /^approve-(check|automation|queue-address)$/.test(b.action))), /* only an approval keeps its hover bar apart: a plain question's choices line holds it as before */ key, depth, title, cls: `nl-row${inline ? ' nl-inline-act' : ''}${isQuestion ? ' nl-question' : ''}${isPermission ? ' nl-permission' : ''}${file ? ' nl-file' : ''}${wait ? ' nl-waiting-agent' : ''}`, data: { 'needs-key': key, ...(file && cfg.fileCommented?.(row) ? { commented: '' } : {}) },
            select: selectOf([row], `Select ${safe(file ? title : name(row))}`), open: { run: n => openRow(row, n) }, context,
            body: extra.childNodes.length ? extra : undefined, choices: actionNode || undefined, status: (wait ? wait.chip : statusOf(row, isQuestion, isPermission, fresh)) || undefined, unread: fresh, seen: !fresh && !row.waitItem, // seen but not answered: the row stays, dimmed (task #27631)
             time: at(row) ? { at: at(row) } : undefined, actions: hover, more };
        m.kindTone = ['proposal', 'goal_done'].includes(row.waiting_kind) || row.goalDone || /^plan-goal-\d+\.md$/i.test(row.review?.name || '') ? 'purple' : row.waiting_kind === 'run' ? 'red' : file ? 'blue' : isQuestion || isPermission ? 'amber' : 'neutral';
        if (wait?.kindLabel) m.kindLabel = wait.kindLabel; // an answered ask's icon is named for what the row is (#20067 row 14)
        if (file) { m.file = /image\//.test(row.review.media_type || '') ? 'image' : /html/.test(row.review.media_type || '') ? 'html' : 'doc'; const v = Number(row.review.version) || Number((/^version (\d+)/.exec(row.review.version_line || '') || [])[1]) || 0; const line = versionLineOf(row.review); if (line || v > 1) m.version = v ? `version ${v}` : line.replace(/^(version \d+) of .*$/, '$1'); } // mock v4: "version N" beside the name, never the name again (Gemini NEEDS-MUST-3)
        else if (!isPermission && !isQuestion) { m.icon = cfg.kindIcon(row); m.kindLabel = (m.icon instanceof Element && m.icon.getAttribute('aria-label')) || 'Item'; m.icon?.removeAttribute?.('aria-label'); m.icon?.removeAttribute?.('role'); } // a proposal is "To approve", a sign-in "Sign in": the kind cell says it once, never "File"
        const team = cfg.teamRef?.(row); if (team) { m.team = { ...team, sub: 'tasks' }; if (!ctx.flat && a.team === ctx.team) { m.inheritTeam = true; m.compactTeam = true; } } /* Needs you: the team link opens the team's Tasks (task #24129); under its own team's goal only Compact shows it (task #24523) */ // R1: shown on a flat row, or under a goal of another team (spec 3)
        const agent = agentOf(row); if (agent) m.agent = agent;
        const review = file ? row.review.reviewKey || `${row.review.team}:${row.review.id}` : '', askKey = row.operatorAsk ? askFeedbackKey(row.operatorAsk) : '', sig = inputOf(m, [fresh, review, askKey]);
        const kept0 = same(key, sig, m, [row]); if (kept0) { gloss(kept0, { server: cfg.server(row), board: about(row).team }, '.ir-name,.ir-quote-line,.ir-body'); return kept0; } // made from what it is made from now: the row on the page, not made again
        const node = modeRows.rowOf(m).row, box = alias(node, m, fresh);
        if (isPermission || (isQuestion && !ask && !wait && (row.operatorAsk?.buttons || []).some(b => /^approve-(check|automation|queue-address)$/.test(b.action)) && node.querySelector('.nl-question-box, .ir-choices'))) foldRow(node, node.querySelector('.nl-body-extra') || node, node.querySelector('.nl-meta') || node.querySelector('.nl-body') || node, `needs/${key}`); if ((row.operatorAsk?.buttons || []).some(b => /^approve-(check|automation|queue-address)$/.test(b.action))) node.classList.add('autoc-ask'); if ((row.operatorAsk?.buttons || []).some(b => b.action === 'approve-automation')) node.classList.add('autoc-auto'); // every row is one compact line closed: a permission's command and buttons, a question's body show once it is opened (task #28842)
        if (file) node.dataset.inboxReview = review;
        if (askKey) node.dataset.inboxAsk = askKey;
        const old = kept(node, m, [row]); if (sig) inputs.set(old || node, sig); gloss(old || node, { server: cfg.server(row), board: about(row).team }, '.ir-name,.ir-quote-line,.ir-body'); if (old) return old; // the same row: the one on the page stays, with its glossary words and any action under way
        checks.push({ input: box, items: [row] });
        restoreInboxAction(node);
        if (file) cfg.dragFile?.(node, row); // a file row dragged onto Saved is saved (#11641)
        return node;
    }
    function taskNode(server, a, kids, facts, team) { // Show tasks On: a task grouping header over its items; status from taskFacts (#24906)
        const t = facts.get(a.taskId), s = taskState(t?.status), newest = ordered(kids)[0], m = { kind: 'task', key: `task:${server}:${a.taskId}`, depth: 1, id: a.taskId, title: safe(t?.title || a.taskTitle || 'Task'), shortTitle: true, state: t?.status, cls: 'nl-task ir-force-compact', inheritTeam: true,
            open: { run: () => cfg.openTask?.(a) }, status: s ? { text: s.text, tone: s.tone } : undefined, time: at(newest) ? { at: at(newest) } : undefined, actions: [{ label: 'Open task', run: () => cfg.openTask?.(a) }] };
        const pp = t ? P.rowPeople(t, server && server !== 'local' ? server : undefined) : null; if (pp) { m.context = pp.segs; m.agent = { node: P.markNode(pp.last) }; m.cls = 'nl-task'; /* the second line is drawn, not the compact one-liner */ } // who made the task and what the last one did, the mark in the right column (task #25389, mock part 3)
        // Task grouping headers show only icon, name, status and time (#24906).
        // Their team is inherited from the goal; assignee remains in the task detail.
        const sk = `${a.team}#${a.taskId}`; let story = el('div', 'nl-story'); story.hidden = !openStories.has(sk); story.style.setProperty('--ir-depth', String(m.depth)); // its text starts where the task's title does (nl-story in needs_ledger.css)
        const fill = () => importOnce('./thread_story.js').then(({ storyNode }) => { if (!story.childNodes.length && !story.hidden) story.append(storyNode(a.team, a.taskId, { last: 3 })); });
        if (a.team && a.taskId) m.actions.push({ label: 'Story', title: 'Show or hide the task\u2019s story', run: ctl => { const on = story.hidden; if (on) openStories.add(sk); else openStories.delete(sk); story.hidden = !on; ctl?.setAttribute?.('aria-pressed', String(on)); if (on) fill(); } });
        const made = modeRows.rowOf(m).row; alias(made, m, false); // task rows group items; only the items participate in selection (#24906)
        const old = kept(made, m, null), node = old || made; gloss(node, { server, board: a.team }, '.ir-name');
        if (old && stories.get(old)) { story = stories.get(old); return { node, story }; } // the same head stays with its story (its Story button runs this draw's code, on the story kept)
        stories.set(node, story);
        if (!story.hidden) { fill(); for (const b of node.querySelectorAll('.ir-hover button')) if (b.textContent.trim() === 'Story') b.setAttribute('aria-pressed', 'true'); }
        return { node, story };
    }
    const openRow = (row, n) => { if (row.review) keepPlaceAfterViewer(row); open(row, n); };
    /** A file decided in the viewer leaves the list: when the viewer closes on a list without it, the list is where it was and the keyboard is on its neighbour (the next row, or the one before
     *  at the end), not on the page (#11558, the table's keepPlace, kept on the ledger: #22206). A file closed undecided keeps its row, and the viewer gives the keyboard back to it as before. */
    function keepPlaceAfterViewer(row) {
        const key = keyOf(row), at = k => document.querySelector(`.nl-row[data-needs-key="${CSS.escape(k)}"]`), node = at(key), shown = [...root.querySelectorAll('.nl-row')].filter(n => n.getClientRects().length), i = shown.indexOf(node), near = i < 0 ? '' : (shown[i + 1] || shown[i - 1])?.dataset.needsKey || '';
        if (!node || !near) return;
        const spots = [document.scrollingElement]; for (let e = node.parentElement; e; e = e.parentElement) if (e.scrollTop > 0) spots.push(e);
        const tops = spots.map(e => e.scrollTop);
        let buildTimeout;
        let viewer = document.getElementById('artifact-viewer'); // built on the first file opened: until then, watched for on the page
        const watch = new MutationObserver(async () => {
            if (!viewer) { viewer = document.getElementById('artifact-viewer'); if (viewer) { clearTimeout(buildTimeout); watch.disconnect(); watch.observe(viewer, { attributes: true, attributeFilter: ['hidden'] }); } return; }
            if (!viewer.hidden) return; watch.disconnect();
            let placed = false;
            for (let k = 0; k < 90 && viewer.hidden; k++) { // the row goes when its decision lands, and the list may draw more than once as the reviews settle; a file opened again ends it
                if (!at(key)) {
                    const a = document.activeElement, n = at(near), first = !placed; // the first time: the keyboard is put on the neighbour even if the closing viewer gave it to another row of the list (a list drawn again since)
                    if (first) { placed = true; spots.forEach((e, j) => { e.scrollTop = tops[j]; }); }
                    if (n && (!a || a === document.body || !a.isConnected || first && a !== n && a.closest('.nl-row'))) { n.focus({ preventScroll: true }); const b = n.getBoundingClientRect(); if (b.bottom < 0 || b.top > innerHeight) n.scrollIntoView({ block: 'nearest' }); }
                }
                await new Promise(r => requestAnimationFrame(r));
            }
        });
        if (viewer) watch.observe(viewer, { attributes: true, attributeFilter: ['hidden'] }); else { watch.observe(document.body, { childList: true }); buildTimeout = setTimeout(() => watch.disconnect(), 10000); }
    }
    function saveFile(row, save) { // the row leaves for Saved: the filled bookmark until it goes, then the keyboard on its neighbour (the button it was on is gone)
        const key = keyOf(row), node = root.querySelector(`.nl-row[data-needs-key="${CSS.escape(key)}"]`), shown = [...root.querySelectorAll('.nl-row')].filter(n => n.getClientRects().length), i = shown.indexOf(node), near = i < 0 ? '' : (shown[i + 1] || shown[i - 1])?.dataset.needsKey || '';
        const mark = node?.querySelector('.nl-save-later'), had = node?.contains(document.activeElement); if (node?.classList.contains('nl-saving')) return Promise.resolve();
        const feedback = beginInboxAction(node, `Saving for later: ${row.review.name}…`, { leave: false, native: !!mark?.getClientRects().length }); // A visible bookmark supplies feedback without losing focus; a phone menu needs the row status.
        node?.classList.add('nl-saving'); if (mark) { mark.setAttribute('aria-disabled', 'true'); mark.querySelector('svg')?.setAttribute('fill', 'currentColor'); } // aria-disabled, not disabled: the keyboard stays on it, so the row keeps showing the filled bookmark until it goes
        return Promise.resolve().then(save).then(async () => {
            feedback.done();
            for (let k = 0; k < 90 && node?.isConnected; k++) await new Promise(r => requestAnimationFrame(r));
            for (let k = 0; near && had && k < 60; k++) { // the list may redraw more than once as the reviews settle: put the keyboard back each time it is left on nothing
                const a = document.activeElement; if (!a || a === document.body || !a.isConnected) document.querySelector(`.nl-row[data-needs-key="${CSS.escape(near)}"]`)?.focus({ preventScroll: true });
                await new Promise(r => requestAnimationFrame(r)); }
        }, error => { feedback.fail(error); node?.classList.remove('nl-saving'); if (mark?.isConnected) { mark.removeAttribute('aria-disabled'); mark.querySelector('svg')?.setAttribute('fill', 'none'); } });
    }
    // Keep the selected order within each unread/read section. The agent tab
    // still uses longest waiting first. Sort whole goals and tasks with their rows.
    // Retain the position of a just-read row until this view's order resets.
    // Only the sort uses this snapshot. Markers and counts use live unread state.
    const freshRows = new Set(cfg.oldestFirst ? [] : rows.filter(row => unread(row) || state.unreadOrder?.has(keyOf(row))));
    state.unreadOrder = new Set([...freshRows].map(keyOf));
    const hasFresh = group => group.rows.some(row => freshRows.has(row));
    const unreadFirst = (a, b) => Number(hasFresh(b)) - Number(hasFresh(a));
    const late = cfg.oldestFirst ? -1 : 1; // Waiting on an agent: longest waiting first, as its line says (#20017, task #23162); every other list newest first
    const newest = list => { const ts = list.map(timeOf).filter(Boolean); return ts.length ? (late > 0 ? Math.max(...ts) : Math.min(...ts)) : 0; }, // a group's newest row, or on Waiting on an agent its longest waiting (review #23215: the old -max(0, -t) made every group 0)
          ordered = list => [...list].sort((a, b) => Number(freshRows.has(b)) - Number(freshRows.has(a)) || late * (timeOf(b) - timeOf(a)) || (a.welcome && b.welcome ? rows.indexOf(a) - rows.indexOf(b) : timeOf(a) ? keyOf(a).localeCompare(keyOf(b)) : 0)); // keep integ's stable untimed order and explicit welcome ordering
    // ── the list: one rowList; grouped, a goal head folds its rows (prompts sit under their goal, no subheads, newest first; spec 8). The list's own keys move between rows. ──
    const list = listEl = (reuse && lists.querySelector(':scope > .nl-list')) || modeRows.rowList({ label: 'Needs you', select: true, fold: !!cfg.grouped, cls: 'nl-list' }); if (list.parentNode !== lists) lists.append(list);
    const nodes = [];
    if (!cfg.grouped) for (const row of ordered(rows)) nodes.push(rowNode(row, 0, { flat: true }));
    else {
        const own = cfg.groupHeads?.(rows); // a view's own heads (Waiting on an agent grouped by Agent, task #23162): [{ key, rows, head: { title, line, wake, actions, more, team } }], in their order
        if (own) groups.push(...own.map(g => ({ ...g, a: {} })).sort((a, b) => late * (newest(b.rows) - newest(a.rows)))); // a view's heads in the list's order: longest waiting first on Waiting on an agent (review #23215)
        else { const byGoal = new Map(); for (const row of rows) { const a = about(row), key = a.goalId ? JSON.stringify([a.team, a.goalId]) : `loose:${keyOf(row)}`; if (!byGoal.has(key)) byGoal.set(key, { key, a, rows: [], loose: !a.goalId }); byGoal.get(key).rows.push(row); }
            // an item with no goal is a row of its own among the goals, not a "Not tied to a goal" group after them (task #23894, the Operator: a new item sank under days-old goals): goals and loose items newest first, a goal by its newest item
            groups.push(...[...byGoal.values()].sort((a, b) => unreadFirst(a, b) || late * (newest(b.rows) - newest(a.rows)) || a.key.localeCompare(b.key))); }
        const tasksOn = !!cfg.showTasks, facts = new Map(); // Show tasks: one read a computer for the tasks shown (inbox_row_tasks.js, spec 11)
        if (tasksOn) { const ids = new Map(); for (const row of rows) { const a = about(row); if (a.goalId && a.taskId) { const sv = cfg.server(row); if (!ids.has(sv)) ids.set(sv, new Set()); ids.get(sv).add(a.taskId); } } for (const [sv, set] of ids) facts.set(sv, taskFacts(sv, [...set], cfg.onTasks || (() => {}))); }
        for (const g of groups) {
            if (g.loose) { nodes.push(rowNode(g.rows[0], 0, { flat: true })); continue; } // a loose item: a top-level row that names its own team, as a flat list's row does
            const goal = !!g.a.goalId, n = k => g.rows.filter(k).length, waitKind = r => cfg.agentWaitKind?.(r) || '', sb = n(r => waitKind(r) === 'review'), aa = n(r => waitKind(r) === 'answered_ask'), cs = n(r => waitKind(r) === 'comment_sent'), qs = n(question), ps = n(permission), fs = n(r => !!r.review) - sb, os = g.rows.length - qs - ps - fs - sb - aa - cs; // Waiting on an agent counts its own kinds (task #23162)
            if (!folds.has(g.key) && hasFresh(g)) keepFold(g.key, true);
            const openNow = !!cfg.searching || (folds.has(g.key) ? folds.get(g.key) : qs + ps > 0 || groups.filter(x => !x.loose).length === 1), bodyId = bodyIdOf(g.key), gf = goal ? cfg.goalFacts?.(g.a) : null, label = g.head ? `Waiting on ${g.head.title}` : `Goal #${g.a.goalId} ${safe(g.a.goalTitle || 'Goal')}`;
            const counts = [ps && `${ps} ${ps === 1 ? 'permission' : 'permissions'}`, qs && `${qs} ${qs === 1 ? 'question' : 'questions'}`, fs && `${fs} to review`, /* the count only, never the file names (#23857) */ g.rows.some(unread) && `${g.rows.filter(unread).length} unread`, sb && `${sb} sent back`, aa && `${aa} answered ${aa === 1 ? 'ask' : 'asks'}`, cs && `${cs} comment${cs === 1 ? '' : 's'} sent`, os && `${os} other ${os === 1 ? 'item' : 'items'}`].filter(Boolean).join(' · ');
            const word = String(gf?.state || '').toLowerCase(), newestRow = ordered(g.rows)[0];
            const m = { kind: goal ? 'goal' : 'direct', kindLabel: goal ? undefined : 'Group', /* an item with no goal is its own row (task #23894); Coral makes no Getting started head (task #24471) */ key: `goal:${g.key}`, shortTitle: goal, /* no #N on a goal's head in Inbox views (#23846) */ /* a long goal title shows its short form on Needs you only (task #23491) */ title: safe(g.a.goalTitle || 'Goal'), cls: `nl-group-head nl-head${goal ? ' nl-goal' : ''}`, data: { 'ledger-head': g.key },
                /* no checkbox on a goal's head (task #24167, the Operator: a goal row should not be selectable): its items keep theirs, Select all counts only items, and the empty box column keeps the flag in line with the items' icons */ unread: g.rows.some(unread), context: [{ strong: counts }], modeNote: counts,
                status: word === 'blocked' ? { text: 'Blocked', tone: 'amber' } : gf ? { text: 'Active', tone: 'blue' } : undefined, time: at(newestRow) ? { at: at(newestRow) } : undefined,
                fold: { open: openNow, controls: bodyId, onToggle: open => { keepFold(g.key, open); cfg.onFoldChange?.(); } } }; // no task progress on Needs you (spec 8)
            if (g.head) { // an agent's head: its name, its state, Wake or Start agent once; its rows do not say "Waiting on X" again (mock v3, #20147)
                const h = g.head, phone = isPhoneLayout(); Object.assign(m, { kind: 'agent', kindLabel: 'Agent', icon: 'person', title: h.title, cls: 'nl-group-head nl-agent-head', select: selectOf(g.rows, `Select ${h.title}`), context: [...(h.line ? [{ node: h.line }] : []), { strong: counts }], status: undefined });
                m.actions = phone ? [] : h.actions; m.more = [...(phone ? h.actions : []), ...h.more]; if (h.wake) m.choices = { actions: [h.wake] }; /* Wake or Start shows at rest at both widths (Fable, task #23162 round 1) */ if (h.team) m.team = h.team;
            }
            else if (goal) { const run = () => cfg.openGoal(g.a); m.open = { run: () => head.querySelector('[data-ir-ctl=fold]').click(), menu: false }; m.actions = isPhoneLayout() ? [] : [{ label: 'Open goal', run }]; m.more = isPhoneLayout() ? [{ label: 'Open goal', run }] : []; /* Open goal is the hover bar's button at a mouse and the row menu's on a phone, not a link in the line (#23846) */ const team = cfg.teamRef?.(g.rows[0]); if (team) m.team = team; if (gf?.driver) m.agent = { name: safe(gf.driver), board: g.a.team }; const gp = gf ? P.rowPeople(gf, (() => { const sv = cfg.server(g.rows[0]); return sv && sv !== 'local' ? sv : undefined; })()) : null; if (gp) { m.context = isPhoneLayout() ? [...gp.segs] : [...gp.segs, ...m.context]; m.agent = { node: P.markNode(gp.last) }; m.cls += ' nl-goal-people'; } /* on a phone the goal head drops its count (mock c504dec0, task #26221) and keeps only who made it (Orchestrator 12-13) */ /* who made the goal, grey, and the mark in the right column (task #25389, mock part 3) */ }
            const made = modeRows.rowOf(m).row, check = alias(made, m, false);
            const titleToggle = made.querySelector('[data-ir-ctl=open]'); if (titleToggle) titleToggle.dataset.ledgerGroup = g.key;
            const toggle = made.querySelector('[data-ir-ctl=fold]'); toggle.classList.add('nl-group-toggle', 'nl-group-chevron'); toggle.dataset.ledgerGroup = g.key; // the old head's hooks (#22094): its fold is the goal's toggle
            const syncTitle = () => titleToggle.setAttribute('aria-expanded', toggle.getAttribute('aria-expanded') || 'false'); if (goal && titleToggle) { titleToggle.setAttribute('aria-controls', bodyId); syncTitle(); }
            const kept0 = kept(made, m, check ? g.rows : null), head = kept0 || made; // the same head on the page stays (its fold, its glossary words)
            if (goal) gloss(head, { server: cfg.server(g.rows[0]), board: g.a.team }, '.ir-name,.ir-context'); if (!kept0) { if (check) checks.push({ input: check, items: g.rows }); if (goal && titleToggle) new MutationObserver(syncTitle).observe(toggle, { attributes: true, attributeFilter: ['aria-expanded'] }); } // a goal's title folds it (m.open), so it says open or shut too: a phone shows no chevron (task #26221, mock c504dec0)
            const was = reuse?.querySelector(`#${CSS.escape(bodyId)}`), body = was && was.hidden === !openNow && was.getAttribute('aria-label') === label ? was : groupBody(bodyId, openNow, label); body.classList.add('nl-group-body');
            const kids = []; // the group's rows, put in place once they are all built
            const ctx = { team: goal ? g.a.team : g.head?.teamKey, flat: false, goal: !!g.head }; // under an agent's head a row names its own goal (review #23215) // a row says its team unless its goal head says it
            if (tasksOn && goal) { // task rows over their items, a task by its newest item; items with no task beside them
                const units = new Map(); for (const row of g.rows) { const a = about(row), k = a.taskId ? `t${a.taskId}` : `r${keyOf(row)}`; if (!units.has(k)) units.set(k, { a, rows: [] }); units.get(k).rows.push(row); }
                for (const u of [...units.values()].sort((x, y) => unreadFirst(x, y) || late * (newest(y.rows) - newest(x.rows)))) {
                    if (!u.a.taskId) { kids.push(rowNode(u.rows[0], 1, ctx)); continue; }
                    const sv = cfg.server(u.rows[0]); { const t = taskNode(sv, u.a, u.rows, facts.get(sv) || new Map(), g.a.team); kids.push(t.node, t.story); }
                    for (const row of ordered(u.rows)) kids.push(rowNode(row, 2, { ...ctx, underTask: true }));
                }
            } else for (const row of ordered(g.rows)) kids.push(rowNode(row, 1, ctx));
            place(body, kids);
            controllers.push({ body, set: open => { keepFold(g.key, open); setFold(head, open); } });
            nodes.push(head, body);
        }
    }
    if (reuse) place(list, [...[...list.children].filter(n => n.classList.contains('ir-head')), ...nodes]); else swapRows(list, nodes); // in place: the focus and the place stay on the rows that stay
    markLaid(root);
    if (!reuse) new ResizeObserver(([e]) => { const w = Math.round(e.contentRect.width), was = laidWidth.get(root); laidWidth.set(root, w); if (was !== undefined && was !== w) relay(root); }).observe(root);
    root._nl.key = e => { if (e.key === 'Escape' && !e.defaultPrevented && state.selected.size && !e.target.closest('input:not(.check),textarea,details[open]')) { e.preventDefault(); api.clear(); } }; if (!reuse) root.addEventListener('keydown', e => root._nl.key(e));
    api.setLoading = loading => {
        if (cfg.loading === loading) return;
        cfg.loading = loading;
        sync();
    };
    api.sync = sync; sync(); return api;
}
