/* The agent list grouped by status (#21466, the Operator's approved mock, concept mocks v3 idea 4): Needs you, Working, Idle and Done today (folded), the newest update first inside each group.
 * The group heading carries the status shape, so a row here has no dot of its own. Team and Task are the default for a new viewer (#22104); Status is none ticked, Team the orchestrator-folded view (group_cards.js), and the
 * choice is remembered per viewer. On a phone the list is short: every agent that needs you, two that are working, and one line that counts the rest ("2 more working · 3 idle · 6 done today").
 * Loaded when the list draws (render.js asks for it), so the first paint carries none of these bytes; its rules are in the start sheet (css/status_groups.css, last before forced-colors), paid for by the theme editor's sheet going lazy. */
import { browserLocal } from './safe_storage.js';
import { registerActions, tokenOf, textOf } from './actions.js';
import { redrawLiveList, liveListEl } from './list_hooks.js';
import { escapeHtml, escapeAttr } from './utils.js';
import { sessionTeamKey, sessionServer, normServer } from './server_base.js';
import { importOnce, loadedModule } from './import_once.js';
import { sessionStateInfo } from './session_state.js';
import { DISPLAY_PANEL_OPEN } from './display_panel.js';
import { getListFilters } from './agent_filter.js';
import { loadStyles } from './lazy_styles.js';
import { isRowLineShown, inView } from './session_rows.js';
import { state } from './state.js';
import { isPhoneLayout } from './phone_layout.js';
const { taskLabel } = await importOnce('./task_label.js');
// Pinned agents (task #23895): pins.js is fetched only when there is a pin to draw (the pinned_agents setting is not empty), or when a row menu opens (kebab_keys.js) or Pin is chosen: a fresh install never requests it (task #23991).
let pinsLoad = null; // one redraw when pins.js arrives, not one per row asked (task #27259); cleared on a failed load so a later render asks again
const pinsMod = () => { const v = state.settings.pinned_agents; if (!v || v === '[]') return null; const m = loadedModule('./pins.js'); if (!m) pinsLoad ||= importOnce('./pins.js').then(redrawLiveList, () => { pinsLoad = null; }); return m; };
const pinnedIds = team => pinsMod()?.pinnedIds(team) || [];
const isPinned = s => !!pinsMod()?.isPinned(s);
const groupByStyles = () => loadStyles('group_by.css'); // the Group by boxes and the task split: a request of their own the first time the Display panel opens or a task split draws, not at start (#21685)

const KEYS = { server: 'coral-group-computer', team: 'coral-group-team', task: 'coral-group-task' }; // 'true' / 'false' per box; one not set = the old choices (below) if the browser made one, else the default (DEFAULTS)
const LEGACY = { server: ['coral-group-by-server', 'true'], team: ['coral-agent-grouping', 'team'] }; // what a browser chose before the three boxes
const DEFAULTS = { server: false, team: true, task: true }; // a viewer with no choice saved opens on Team and Task (Operator 11-28, #22104)
const FOLD = 'coral-status-folded'; // JSON: the groups the person opened or folded by hand
const DAY = 86400;
const SHAPE = { needs: 'st-needs', working: 'st-working', idle: 'st-idle', done: 'st-done' };
const WORKERS_MIN = 4; // a team folds its workers under the orchestrator from this many
const GROUPS = [['needs', 'Needs you'], ['working', 'Working'], ['idle', 'Idle'], ['done', 'Done today']];

const read = (k, d) => { try { return browserLocal.get(k) ?? d; } catch { return d; } };
const write = (k, v) => { try { browserLocal.set(k, v); } catch { /* per-viewer only */ } };

/** Group by (#21685, the Operator's approved mock v4): three check boxes in the agent list's Display panel, above the count: Computer, Team, Task. Ticked ones nest in that order (computer, then team,
 *  then task); none ticked is the Status view. Only the desktop sidebar offers grouping. The phone sheet keeps its filters and Show options (#28179).
 *  They replace the Status | Team select (#21683) and the Display panel's "Group by computer" switch. */
const BOXES = [['server', 'Computer'], ['team', 'Team'], ['task', 'Task']];
function mountGroupBy(e) {
    if (e && e.type === DISPLAY_PANEL_OPEN) groupByStyles(); // the panel is opening: the boxes are about to show
    const id = 'agent-list-bar';
    const menu = document.querySelector(`#${id} .list-bar-menu`);
    if (!menu) return;
    let box = menu.querySelector('fieldset[data-group-by]');
    if (!box) {
        box = document.createElement('fieldset'); box.className = 'list-bar-groupby'; box.setAttribute('data-group-by', '');
        const legend = document.createElement('legend'); legend.className = 'list-bar-field-label'; legend.textContent = 'Group by'; box.append(legend);
        for (const [k, label] of BOXES) {
            const row = document.createElement('label'), input = document.createElement('input');
            row.className = 'list-bar-check'; input.type = 'checkbox'; input.id = `${id}-group-${k}`; input.dataset.box = k;
            input.addEventListener('change', () => { write(KEYS[k], String(input.checked)); syncBoxes(); redrawLiveList(); });
            row.append(input, document.createTextNode(label)); box.append(row);
        }
        menu.insertBefore(box, menu.querySelector('.list-bar-count'));
    }
    syncBoxes();
}
const syncBoxes = () => { const g = groupBy(); for (const input of document.querySelectorAll('fieldset[data-group-by] input[data-box]')) if (input.checked !== g[input.dataset.box]) input.checked = g[input.dataset.box]; };
document.addEventListener(DISPLAY_PANEL_OPEN, mountGroupBy);

/** Which boxes are ticked: { server (the Computer box), team, task }. A box the viewer ticked or unticked keeps that; a browser that chose Status, Team or Group by computer before the boxes keeps
 *  that choice (Task off); a viewer with neither opens on Team and Task (#22104). */
export function groupBy() {
    const choseBefore = Object.values(LEGACY).some(([k]) => read(k, null) !== null);
    const on = k => { const v = read(KEYS[k], null); if (v !== null) return v === 'true'; if (!choseBefore) return DEFAULTS[k]; const old = LEGACY[k]; return !!old && read(old[0], null) === old[1]; };
    return { server: on('server'), team: on('team'), task: on('task') };
}

const foldedMap = () => { try { return JSON.parse(read(FOLD, '{}')) || {}; } catch { return {}; } };
const isFolded = key => (key in foldedMap() ? !!foldedMap()[key] : key === 'done' || key.startsWith('w:') || key.startsWith('d:') || key.startsWith('m:')); // Done today, a team's workers and a phone's short lists are folded until opened

/** The group an agent is in (an archived one is Done). */
export function groupOf(s) {
    if (s.archived) return 'done';
    const info = sessionStateInfo(s);
    if (info.attention) return 'needs';
    return info.key === 'working' ? 'working' : 'idle';
}

/** An archived agent that was active in the last day (the Done today group). */
export const doneToday = s => !!s.archived && age(s) < DAY;
const age = s => (s.staleness_seconds === null || s.staleness_seconds === undefined ? Infinity : s.staleness_seconds);
const longAgo = sec => (sec === Infinity ? '' : sec < 60 ? 'now' : sec < 3600 ? `${Math.floor(sec / 60)} min` : sec < DAY ? `${Math.floor(sec / 3600)} h` : `${Math.floor(sec / DAY)} d`);

/** A row of the list: the shared agent row, its time said as the mock does ("6 min"), with no drag (the order is the time) and no dot (the heading is the status). */
function rowHtml(s, renderRow) {
    return startupLine(renderRow(s, '__status__', false, false, ''), s)
        .replace(/(<span class="session-time"[^>]*>)[^<]*/, `$1${escapeHtml(longAgo(age(s)))}`)
        .replace('draggable="true"', 'draggable="false"')
        .replace('data-group="__status__"', `data-group="__status__"${groupOf(s) === 'needs' ? ' data-need="1"' : ''}`); // under "Needs you" the "Needs input" chip says it twice
}

function headHtml(key, label, n, folded) {
    return `<li class="status-head" data-status="${escapeAttr(key)}"><button type="button" class="btn btn-quiet status-head-toggle" data-on-click="status-fold" data-group="${escapeAttr(key)}" aria-expanded="${escapeAttr(String(!folded))}">`
        + `<span class="status-caret" aria-hidden="true"></span><span class="status-shape ${escapeAttr(SHAPE[key])}" aria-hidden="true"></span><span class="status-name">${escapeHtml(label)}</span><span class="session-group-count">${Number(n)}</span></button></li>`;
}

/** The list as markup. sessions: every agent to draw, archived ones included (they are the Done today group when they were active in the last day); renderRow: _renderSessionItem. */
export function renderStatusGroups(sessions, renderRow) {
    const by = { needs: [], working: [], idle: [], done: [] };
    for (const s of sessions) {
        const g = groupOf(s);
        by[g].push(s);
    }
    for (const g of Object.values(by)) g.sort((a, b) => age(a) - age(b)); // the newest update first: an agent that comes back with output moves up
    let html = '';
    for (const [key, label] of GROUPS) {
        if (!by[key].length) continue;
        const folded = isFolded(key);
        html += headHtml(key, label, by[key].filter(s => s.archived || inView(s)).length, folded) + (folded ? '' : by[key].map(s => withTaskLine(rowHtml(s, renderRow), s)).join(''));
    }
    return html;
}

registerActions({
    'status-fold': (el, event) => { event.stopPropagation(); const k = String(el.dataset.group || ''); if (!k) return; const m = foldedMap(); m[k] = !isFolded(k); write(FOLD, JSON.stringify(m)); redrawLiveList(); },
    // The orchestrator row (#22045): selected, it folds or opens its workers; not yet selected, it opens the agent as any row does (render.js's session-open).
    // On a phone it always opens the agent (task #24570): the list and the chat are never on screen together, so the agent opened last stays selected after Back and a tap only folded the workers.
    'status-orch-open': (el, event) => {
        if (el.classList.contains('active') && !isPhoneLayout()) { event.stopPropagation(); const k = String(el.dataset.fold || ''), m = foldedMap(); m[k] = !isFolded(k); write(FOLD, JSON.stringify(m)); redrawLiveList(); return; }
        const name = textOf(el.dataset.name), type = tokenOf(el.dataset.agentType);
        if (name && type) window.selectLiveSession(name, type, textOf(el.dataset.sessionId) || '', textOf(el.dataset.server) || '', { pointer: !!event && event.detail > 0, focusChat: !!event && event.detail === 0 });
    },
    'agent-pin': (el, event) => { event.stopPropagation(); window.closeSidebarKebabs(); const sid = textOf(el.dataset.sessionId), server = normServer(el.dataset.server), s = (state.liveSessions || []).find(x => x.session_id === sid && sessionServer(x) === server); if (s) importOnce('./pins.js').then(m => m.togglePin(s)); }, // Pin / Unpin in a row's menu (task #23895)
    'row-task-open': (el, event) => { event.stopPropagation(); importOnce('./task_navigation.js').then(m => m.openTask(el.dataset.board, el.dataset.task, el)); }, // the row's #N (#22105): opens the task, never the agent
});

/** The Task box (#21685): an agent is On a task when the board's task data names it the assignee of an open task (the live row's board_task: in progress, else the oldest queued, which says "queued"). */
const hasTask = s => !!(s.board_task && s.board_task.id);
const SPLIT = [['on', 'On a task'], ['no', 'No task']];

/** A row's task line and its "queued" tag (#22105, the approved sidebar mock v2): under the name, the task's #N (the one link: it opens the task) and its title, cut at the row's edge;
 *  a task not started yet is a quiet "queued" tag at the right, before the time. */
const ROW_END = /\s*(?:<div class="session-meta-line">(?:(?!<\/div>)[\s\S])*<\/div>\s*)?<\/div>\s*<div class="session-tooltip">/; // the quiet meta line (Needs you, auto; #28605) stays the last line: a task or startup line goes before it // the end of a row's info column: a second line goes before it (a function replacer: a $& in a title or a question is text)
/** The startup trust question is the row's second line, where a task line sits (task #22179: task #22105 dropped it with the hidden preview line). Here, not in session_rows.js: this module loads lazily (start JS net zero). */
const startupLine = (html, s) => (s.waiting_kind === 'startup' && s.waiting_for_input && !s.sleeping && s.waiting_summary ? html.replace(ROW_END, m => `<span class="session-startup-line">${escapeHtml(s.waiting_summary)}</span>` + m) : html);
export function withTaskLine(html, s) {
    if (!hasTask(s) || !isRowLineShown('task')) return html; // Show task (task #22337): the line is the box's, in every grouping; the Task box only splits
    importOnce('./chat_ref_preview.js').catch(() => {}); // the chat's task preview card, on hover and keyboard focus (task #23893)
    // A pending task is not the agent's state: its working/question signal wins (#27972).
    const t = s.board_task, id = Number(t.id), queued = t.status === 'pending' && !s.working && !s.waiting_for_input, lab = taskLabel(id, t.title);
    return html.replace('<span class="session-name-spacer"></span>', `<span class="session-name-spacer"></span>${queued ? `<span class="status-queued" title="Task #${Number(id)} is queued: not started yet">queued</span>` : ''}`)
        .replace(ROW_END, m => `<span class="session-task-line"><button type="button" class="task-id-link" role="link" data-on-click="row-task-open" data-board="${escapeAttr(sessionTeamKey(s) || '')}" data-task="${Number(lab.target)}" aria-label="Open task #${Number(lab.target)}" data-ref-preview data-kind="task" data-id="${Number(lab.target)}" data-team="${escapeAttr(sessionTeamKey(s) || '')}" data-server="local">${escapeHtml(lab.before + lab.head)}</button>${escapeHtml(lab.review ? lab.tail : String(t.title || ''))}</span>${queued ? '<span class="status-queued task-line-queued">queued</span>' : ''}` + m); // inside the row's info column, after its last line; a phone card shows "queued" at the end of this line, not on the name's (task #24652, agent_rows.css)
}
/** A pinned agent's row (task #23895): the shared row with a small pin mark after its name; it stays under the orchestrator whatever its status, so it has no status heading of its own. */
const PIN_MARK = '<svg class="row-pin-mark" role="img" aria-label="Pinned" width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><title>Pinned</title><path d="M9.5 2.5l4 4-2 .5-2.5 2.5.5 3-1 1-2.5-2.5L3 13.5 2.5 13l3-3.5L3 7l1-1 3 .5L9.5 4z"/></svg>';
// On phone the name carries a decorative pin. Only the separate button beside the time unpins.
const PHONE_PIN = '<svg class="phone-pin-mark" aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M9.5 2.5l4 4-2 .5-2.5 2.5.5 3-1 1-2.5-2.5L3 13.5 2.5 13l3-3.5L3 7l1-1 3 .5L9.5 4z"/></svg>';
export function pinMark(html, s) {
    const mark = isPhoneLayout() ? PHONE_PIN : '';
    return html.replace('<span class="session-name-spacer"></span>', () => mark + `<button type="button" class="row-pin-action" data-on-click="agent-pin" data-server="${escapeAttr(sessionServer(s))}" data-session-id="${escapeAttr(s.session_id)}" aria-label="${escapeAttr('Unpin ' + (s.display_name || s.name))}" title="Unpin">${PIN_MARK}</button><span class="session-name-spacer"></span>`).replace(/<li /, '<li data-pinned="1" ');
}
/** A subgroup's heading (On a task, No task): a caret, the name and the count, folded by hand like the Status groups. */
/** where: the team's name, so a heading says which team it is in ("On a task 2 in atlas-team"), as its Sleeping heading does (task #27817, beta report M6: two open teams read alike). */
const subHead = (key, label, n, folded, where = '') => `<li class="status-sub" data-status="${escapeAttr(key)}"><button type="button" class="btn btn-quiet status-head-toggle" data-on-click="status-fold" data-group="${escapeAttr(key)}" aria-expanded="${escapeAttr(String(!folded))}"${where ? ` aria-label="${escapeAttr(label + ' ' + Number(n) + ' in ' + where)}"` : ''}><span class="status-caret" aria-hidden="true"></span><span class="status-name">${escapeHtml(label)}</span><span class="session-group-count">${Number(n)}</span></button></li>`;
/** The agent open in the main pane (task #26402): its row is drawn whatever folds it (a group, the workers, the sleeping line, its team), so an agent reached by a jump (search, a link, the URL) is always in the list. */
export const openId = () => (state.currentSession && state.currentSession.type === 'live' && !state.selectedTeam && !state.atWelcome ? state.currentSession.session_id : null);
const isOpen = s => !!s && s.session_id === openId();
/** The Task box inside one scope (a team, a computer, the whole list): On a task, then No task, each with its rows. rows(list) draws agents as that scope always does.
 *  asleep(list), a team's: its asleep members leave the groups and are drawn after them as the team draws them without the Task box (rows up to three, then "N sleeping agents"), so a team
 *  with both groups folded still shows them (task #26402); without it (the whole list, a computer) they stay in their group, last (#22105). A folded group still draws the open agent's row. */
function taskSplit(list, scope, rows, asleep = null, where = '') {
    groupByStyles();
    const last = l => [...l.filter(s => !s.sleeping), ...l.filter(s => s.sleeping)];
    const own = asleep ? list.filter(inView) : list, napping = asleep ? list.filter(s => !inView(s)) : [];
    const by = { on: last(own.filter(hasTask)), no: last(own.filter(s => !hasTask(s))) };
    let html = '';
    for (const [k, label] of SPLIT) {
        if (!by[k].length) continue;
        const key = `t:${scope}:${k}`, folded = isFolded(key), drawn = folded ? by[k].filter(isOpen) : by[k];
        html += subHead(key, label, by[k].filter(inView).length, folded, where) + (drawn.length ? rows(drawn).replace(/<li /g, '<li data-in="1" ') : '');
    }
    return html + (napping.length ? asleep(napping) : '');
}
/** After a draw, the open agent's row is brought into the list's view once each time another agent opens (a jump lands below the fold; a click on a row is already in view: nothing moves). */
let revealed = null;
const revealOpen = () => requestAnimationFrame(() => { const id = openId(); if (!id || id === revealed) return; const row = [...document.querySelectorAll('.session-group-item.list-row-current')].find(e => e.getClientRects().length); if (!row) return; revealed = id; row.scrollIntoView({ block: 'nearest' }); });

/** What the list draws when Team is not ticked: { h, a } (a: the archived ones left for the Archived section), or null when it is (render.js draws the teams, and teamList below splits each by task).
 *  wrap(agents, draw) puts a header per computer around draw's view when Computer is ticked (render.js). The view is the Status groups, or On a task / No task with the Task box. */
// A search box's hint is "Search" when its full hint would be cut (a 288 px sidebar at 1024 showed "Search ager", task #22155; the phone's box at 390 "Search agents and message", task #22179); its aria-label keeps the full name.
const fitSeen = new WeakSet();
function mountSearchFit() {
    for (const i of document.querySelectorAll('#agent-search-input, .mobile-search-input')) {
        if (fitSeen.has(i) || typeof ResizeObserver !== 'function') continue;
        fitSeen.add(i);
        const ctx = document.createElement('canvas').getContext('2d'), full = i.placeholder;
        new ResizeObserver(() => { const cs = getComputedStyle(i, '::placeholder'), box = getComputedStyle(i); ctx.font = cs.font || box.font; const room = i.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight), p = !room || room >= ctx.measureText(full).width ? full : 'Search'; if (i.placeholder !== p) i.placeholder = p; }).observe(i);
    }
}
let arch = []; // the archived agents of the last draw (a team's "done today" row reads them)
/** The agent list's Group and filter is an icon (the Operator 18:31Z, task #22208): its name says the grouping and the State, Team and Computer filters.
 * lay() calls it on every draw; a filter can hide every agent, and then render.js returns before lay(), so it also runs as this module loads
 * and after any change or click (a filter, a box, a chip's remove, Clear). It lives here, in a lazy module, so start JS stays net zero. */
export function nameButton() {
    const g = groupBy(), groups = BOXES.filter(([k]) => g[k]).map(([, l]) => l).join(', ');
    const f = getListFilters(), n = [f.state, f.board, f.machine].filter(Boolean).length;
    for (const b of document.querySelectorAll('.sidebar-groupby-btn')) {
        // Both phone buttons control a filter panel without the desktop grouping choices.
        const on = b.getAttribute('aria-controls') === 'mobile-display-panel' ? '' : groups;
        const name = 'Group and filter' + (on || n ? ': ' : '') + [on && 'grouped by ' + on, n && `${n} filter${n === 1 ? '' : 's'} on`].filter(Boolean).join(', ');
        if (b.getAttribute('aria-label') !== name) b.setAttribute('aria-label', name);
    }
}
for (const t of ['change', 'click']) document.addEventListener(t, () => setTimeout(nameButton)); // after the bar's own handlers have set the filters
nameButton();

export function lay(regular, archived, renderRow, wrap) {
    const list = liveListEl(), back = list && hold(list); if (back) queueMicrotask(back); // render.js puts the new list in right after this, in the same turn (#27081)
    arch = archived;
    mountGroupBy();
    mountSearchFit();
    nameButton();
    const g = groupBy();
    if (g.server || g.team || g.task) groupByStyles(); // a grouped view is drawing: its sheet (none ticked: only the bundle's)
    revealOpen();
    if (g.team) return null;
    const all = [...regular, ...archived.filter(doneToday)];
    const rows = list => list.map(s => withTaskLine(rowHtml(s, renderRow), s)).join('');
    const pinnedRows = list => list.map(s => pinMark(withTaskLine(rowHtml(s, renderRow), s), s)).join('').replace(/<li /g, '<li data-in="1" '); // task #23895: the pinned agents follow the orchestrators, in the order they were pinned
    const view = own => { if (!g.task) return renderStatusGroups(own, renderRow); const pins = own.filter(s => !isOrch(s) && !s.archived && isPinned(s)).sort((a, b) => pinnedIds(sessionTeamKey(a)).indexOf(a.session_id) - pinnedIds(sessionTeamKey(b)).indexOf(b.session_id)); return rows(own.filter(isOrch)) + pinnedRows(pins) + taskSplit(own.filter(s => !isOrch(s) && !pins.includes(s)).sort((a, b) => age(a) - age(b)), '*', rows); }; // the Task box without Team: the orchestrators are the first rows of the list (or of their computer), above the split and in neither group
    return { h: wrap(all, view), a: archived.filter(s => !doneToday(s)) };
}

/** Draw()'s rows with each agent's task line: the markup is split per row (each starts at its <li) and the ones with a task get theirs. */
const eachRow = (html, list, f) => { const by = new Map(list.map(s => [escapeAttr(s.session_id || ''), s])); return html.split(/(?=<li )/).map(c => { const m = c.match(/data-session-id="([^"]*)"/), s = m && by.get(m[1]); return s ? f(c, s) : c; }).join(''); };

/** The Team view's orchestrator card (the mock's "under the orchestrator"): the orchestrator's row, which opens or closes its workers when clicked while selected (#22045, was a "5 workers" button, #21686); folded, the line under it says "3 working · 1 needs you · 1 ready";
 * open, the workers follow and end with "6 done today", which opens the team's archived workers. saved: the team's agents in their saved order; draw: draws some of them as the card always did; row: draws one agent's row (an archived agent has no place in draw's lists).
 * A small team (under WORKERS_MIN workers) is drawn whole. */
const isOrch = s => /orchestrator/i.test(s.display_name || s.board_job_title || '');
/** Plain terminals (task #27669) are not agents: they leave On a task / No task / Sleeping and are their own Terminals group, last. An asleep or archived one (its shell is gone; Coral never sleeps a terminal) is not listed. */
export const isTerminal = s => s?.agent_type === 'terminal';
/** where: the team's name, given only by the Teams view (desktop_teams.js), so its headings name their team for a screen reader (task #27817, M6); the Agents view's headings stay as they were. */
export function terminalGroup(list, scope, rows, where = '') {
    const t = list.filter(s => isTerminal(s) && !s.sleeping && !s.archived);
    if (!t.length) return '';
    const key = `t:${scope}:term`, folded = isFolded(key), drawn = folded ? t.filter(isOpen) : t;
    return subHead(key, 'Terminals', t.length, folded, where) + (drawn.length ? rows(drawn).replace(/<li /g, '<li data-in="1" ') : '');
}
export function teamList(saved, board, drawList, row, where = '', isLead = isOrch) {
    if (saved.some(isTerminal)) { const agents = saved.filter(s => !isTerminal(s)); return (agents.length ? teamList(agents, board, drawList, row, where, isLead) : '') + terminalGroup(saved, board, l => l.map(row).join(''), where); }
    // a folded "N sleeping agents" line (more than three asleep, session_rows.js) keeps the open agent's row under it (task #26402): one reached by a jump is in the list
    const drawRows = l => { const nap = l.filter(s => !inView(s)), o = nap.find(isOpen); return drawList(l) + (o && nap.length > 3 && read(`coral-sleeping-expanded:${board}`, '') !== 'true' ? drawList([o]) : ''); };
    const task = groupBy().task, draw = l => eachRow(drawRows(l), l, (h, s) => withTaskLine(startupLine(h, s), s)); // a team's rows get the startup question too, and with Show task their task line
    const ordered = [...saved.filter(isLead), ...saved.filter(s => !isLead(s))]; // the saved order, the orchestrator first
    const [orch, ...others] = ordered;
    // Pinned agents (task #23895): right under the orchestrator, above every group, in the order they were pinned, whatever their status (asleep ones too; an archived one is not in this list).
    const pinned = isLead(orch) ? pinnedIds(sessionTeamKey(orch)).map(id => others.find(s => s.session_id === id && !s.archived)).filter(Boolean) : [];
    const rest = pinned.length ? others.filter(s => !pinned.includes(s)) : others, all = [orch, ...pinned, ...rest];
    const drawPinned = () => { const h = pinned.map(s => pinMark(withTaskLine(startupLine(row(s), s), s), s)).join(''); return task ? h.replace(/<li /g, '<li data-in="1" ') : h; }; // each pinned agent is its own row, an asleep one too (it is not folded into a sleeping line)
    const workers = rest.filter(s => !s.sleeping), asleep = rest.filter(s => s.sleeping); // sleeping ones keep the list's own "N sleeping" row
    revealOpen();
    const split = list => taskSplit(list, board, draw, draw, where); // the Task box: the team's awake workers split On a task / No task, its asleep ones after them (task #26402)
    const openRow = () => { const o = rest.find(isOpen); return o ? draw([o]) : ''; }; // folded workers keep the open agent's row (task #26402)
    if (task && !isLead(orch)) return split(saved);
    if (!task && (!isLead(orch) || workers.length < WORKERS_MIN)) return pinned.length ? draw([orch]) + drawPinned() + draw(rest) : draw(all);
    const fold = workers.length >= WORKERS_MIN; // a small team has no fold button (with the Task box its workers are split under the orchestrator all the same)
    const key = 'w:' + board, folded = task ? !!foldedMap()[key] : isFolded(key), // with the Task box the split is the point: the workers start open (the button still folds them)
         n = g => workers.filter(s => groupOf(s) === g).length;
    const sum = [`${n('working')} working`, n('needs') ? `<span class="status-shape st-needs" aria-hidden="true"></span>${Number(n('needs'))} needs you` : '', `${n('idle')} ready`].filter(x => x && !x.startsWith('0 ')).join(' · ');
    let html = draw([orch]); // the orchestrator is the team's first row, whatever the grouping (with the Task box it is in neither split group)
    const phone = isPhoneLayout(); // a phone's orchestrator row opens the agent like any row (task #24570): the workers' line under it folds and opens them, so it stays while they are open
    if (fold && !phone) { const end = html.indexOf('>') + 1; html = html.slice(0, end).replace(/( aria-label="[^"]*)"/, `$1, ${Number(workers.length)} workers" aria-expanded="${escapeAttr(String(!folded))}"`).replace(' data-on-click="session-open"', ` data-on-click="status-orch-open" data-fold="${escapeAttr(key)}"`) + html.slice(end); } // no fold button (#22045): a click (or Enter) on the row once it is selected opens or closes its workers; the first click selects it
    html += drawPinned(); // under the orchestrator, folded or not
    const sumLabel = phone ? `${Number(workers.length)} workers: ${sum.replace(/<[^>]*>/g, '')}` : '';
    const sumAria = phone ? ` aria-label="${escapeAttr(sumLabel)}"` : '';
    const sumCaret = open => (phone ? `<span class="${escapeAttr(open ? 'status-caret open' : 'status-caret')}" aria-hidden="true"></span>` : '');
    const sumLine = open => `<li class="status-workers-sum"><button type="button" class="row-btn" data-on-click="status-fold" data-group="${escapeAttr(key)}" aria-expanded="${escapeAttr(String(open))}"${sumAria}>${sumCaret(open)}${sum}</button></li>`;
    if (fold && phone && !folded) html += sumLine(true); // a phone: the line folds the open workers (its row opens the agent, task #24570)
    if (task && !(fold && folded)) return html + split(rest);
    if (folded) return html + sumLine(false) + openRow(); // the line opens the workers as the selected row does, by click or key; folded, the team's sleeping line waits with them (the Operator, task #22409)
    const done = arch.filter(x => x.board_project === board && doneToday(x)), dkey = 'd:' + board, dOpen = !isFolded(dkey);
    html += draw(workers);
    if (done.length) html += `<li class="status-workers-done"><button type="button" class="btn btn-quiet status-head-toggle" data-on-click="status-fold" data-group="${escapeAttr(dkey)}" aria-expanded="${escapeAttr(String(dOpen))}"><span class="status-shape st-done" aria-hidden="true"></span><span class="status-name">${Number(done.length)} done today</span></button></li>` + (dOpen ? done.map(row).join('') : '');
    return html + draw(asleep);
}

// A browser that opens with Task ticked (the one box whose rows need the sheet; Computer and Team draw with the start sheet) holds this module (so the list's first grouped draw) until the sheet is in: no unstyled first frame (#21784). With none ticked there is nothing to wait for and the start has the bundle's sheet only.
await Promise.all([loadStyles('agent_rows.css'), groupBy().task && groupByStyles()]); // the agent rows' look (#22105) is in its own sheet, loaded before the list's first draw: no start byte, no unstyled first frame
mountSearchFit(); // the box is there before the first draw, and an empty list never draws one: its hint fits too (papercuts 13)

// Desktop Teams loads with the list, outside the startup bundle.
importOnce('./desktop_teams.js').then(redrawLiveList);

export function renderTeams(rows) { return loadedModule('./desktop_teams.js')?.syncDesktopTeams(rows); }

// Task #27081: a team that sleeps above the row being read takes its rows out and the list does not scroll, so every row below jumped (469 px on a phone). A redraw of the list takes a hold first
// (lay below, and desktop_teams.js) and lets it put the row back. The row is the one under a resting mouse; with none, the list moves as most rows on screen moved, so one team re-sorting to the top does not take the list with it.
const HELD = '.session-group-item[data-session-id],.board-card-header[data-group-name],.desktop-team-row';
const heldRows = list => [...list.querySelectorAll(HELD)].filter(r => r.getClientRects().length).map(r => [r.dataset.sessionId ?? r.dataset.groupName ?? r.querySelector('[data-team]')?.dataset.team, r.getBoundingClientRect().top, r]);
export function hold(list) {
    if (/^(click|key|change|input|pointer|mouse|touch)/.test(window.event?.type)) return null; // a person's own expand, filter or view change: what they acted on stays where it is, the rows below are what moves
    let box = list;
    while (box && !(box.scrollTop > 0)) box = box.parentElement;
    if (!box) return null; // at the top there is nothing above to lose
    const top = box === document.scrollingElement ? 0 : box.getBoundingClientRect().top;
    const seen = heldRows(list).filter(([, t]) => t >= top - 0.5 && t < top + box.clientHeight);
    const pointed = matchMedia('(hover: hover)').matches && seen.find(([, , r]) => r.matches(':hover')); // a touch screen's :hover sticks to the last tap
    return () => {
        const now = new Map(heldRows(list)), moves = new Map();
        for (const [k, t] of pointed && now.has(pointed[0]) ? [pointed] : seen) if (now.has(k)) { const d = Math.round(now.get(k) - t); moves.set(d, (moves.get(d) || 0) + 1); }
        const [move] = [...moves].sort((a, b) => b[1] - a[1])[0] || [0];
        if (move) box.scrollTop += move;
    };
}
