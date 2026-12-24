/* Keyboard areas (task #26358, the map of task #26355): the page is five areas, the top tabs, the left sidebar, the centre list, the centre item and the right sidebar, and the keyboard moves
 * inside one and between them. Lazy: shortcuts.js (the start path) loads this the first time a key of the map is pressed and hands it that key.
 *  - F6 / Shift+F6, and Ctrl+. / Ctrl+Shift+. (no Fn key on a Mac laptop: task #26357's MUST), go to the next / previous area from anywhere, a text box included; never in a terminal.
 *  - Inside an area: Up / Down (J / K), Home / End. Right or Enter goes in (to the next area), Left or Esc goes back to the area the keyboard came from.
 *    The top tabs and the right sidebar's tabs are a row: Left / Right move the ring and Enter opens (manual activation, so passing over a tab loads nothing); Down goes into the page.
 *    The lists that already move their own rows (the agent list, the folders, Needs you) keep doing it: this module only acts on a key nothing handled.
 *  - No key here fires while typing in a box or in a terminal, or with a dialog or menu open. Esc in an empty message box (the agent not working) goes back to the agent's row.
 *  - The marks (a thin line and the name along the area that has the keyboard, a ring on its row) show only after a key was used, never for the mouse; the first use shows a one-line hint.
 *  - The single-letter keys (J, K) can be turned off in the "?" list (WCAG 2.1.4): arrows, Enter, Esc and the area keys always work. */
import { loadStyles } from './lazy_styles.js';
import { browserLocal } from './safe_storage.js';
import { importOnce, loadedModule } from './import_once.js';
import { isTerminalToggleKey } from './terminal_leave_key.js';
const { rowKey, pendingKey, announce } = await importOnce('./kbd_actions.js');

const $ = id => document.getElementById(id);
const shown = e => !!e && e.getClientRects().length > 0;
const vis = (sel, root = document) => [...root.querySelectorAll(sel)].filter(e => shown(e) && !e.disabled && !e.hidden && !e.closest('[hidden]'));
const onMac = () => /Mac|iPhone|iPad/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');
const LETTERS_KEY = 'coral-letter-keys', HINT_KEY = 'coral-kbd-hint';
export const lettersOn = () => browserLocal.get(LETTERS_KEY) !== 'off';
export const setLetters = on => { browserLocal.set(LETTERS_KEY, on ? 'on' : 'off'); for (const b of document.querySelectorAll('[data-kbd-key]')) { if (on) b.setAttribute('aria-keyshortcuts', b.dataset.kbdKey); else b.removeAttribute('aria-keyshortcuts'); } };

const typing = t => !!t && t instanceof Element && !!t.closest('input:not([type="checkbox"]):not([type="radio"]):not([type="button"]), textarea, select, [contenteditable="true"], [contenteditable=""]');
const inTerminal = t => !!t && t instanceof Element && !!t.closest('.xterm, #terminal-container'); // the terminal's frame is the .xterm's parent, so it is not matched: Ctrl+] leaves the focus there and the keys work
/** Ctrl+] let go of the terminal (xterm blurred it): its frame shows the ring until the next key or focus. The focus stays off the frame, so Tab does not walk back into the terminal. */
export function markTerminalFrame(frame) {
    if (!frame) return;
    document.documentElement.dataset.kbd = '1'; frame.dataset.kbdRow = '1';
    announce('Left the terminal. Ctrl+Shift+. or F6 for the next area.');
    document.addEventListener('keydown', () => { delete frame.dataset.kbdRow; }, { once: true, capture: true });
}
const dialogOpen = () => [...document.querySelectorAll('.modal-overlay, [role="dialog"], .modal')].some(d => shown(d) && getComputedStyle(d).display !== 'none');
const inMenu = t => !!t && t instanceof Element && !!t.closest('[role="menu"], [role="listbox"], [role="dialog"], .modal, dialog');

const SIDE_LISTS = ['live-sessions-list', 'inbox-nav-list', 'automations-nav-list', 'skills-nav-list', 'queue-nav-list', 'docs-nav-list', 'cost-nav-list', 'history-sessions-list'];
const sideRoot = () => SIDE_LISTS.map($).find(e => e && shown(e)) || null;
const itemRoot = () => {
    const detail = vis('.inbox-item-body, .goals-detail-col, .inbox-detail-pane, #agentic-detail-pane, #wf-detail-container, #wf-run-detail-container')[0];
    return detail || (shown($('command-input')) ? $('command-pane') || $('command-input') : null);
};
const control = row => row.querySelector('.dt-primary') || [...row.querySelectorAll('button, a[href]')].find(b => !b.disabled && !b.classList.contains('dt-star') && shown(b)) || null;

/** Every row the agent list shows, top to bottom: team rows (their main button), folder headers, agent rows, and the asleep folds' toggles. A row missing here is a place Up and Down cannot reach: the keyboard stuck on an asleep agent under a collapsed team (task #26588). */
const LIST_STOPS = 'li.desktop-team-row > .desktop-team-line > .desktop-team-line1 > button:first-child, li.session-group-header, li.session-group-item[data-session-id], li.sleeping-summary-row:not(.sleep-gone-row) > button, li.teams-show-all.teams-asleep-row > button';
/** The five areas, in the order F6 walks them. root: the element the name and the line are drawn along; stops: what the keyboard lands on, in order; unit: the box the ring is drawn on. */
const AREAS = [
    { id: 'top', name: () => 'Top tabs', row: true, root: () => (shown($('nav-tab-agents')) ? document.querySelector('.top-nav-tabs') : null), stops: () => vis('.top-nav-tabs .top-nav-tab') },
    { id: 'side', name: () => (sideRoot()?.id === 'live-sessions-list' ? 'Agent list' : 'Folders'), root: sideRoot,
      stops: r => r.id === 'live-sessions-list' ? vis(LIST_STOPS, r) : vis('.view-list-item, li.session-item, #docs-nav-list button', r).filter(b => !b.classList.contains('sidebar-kebab-btn')) },
    { id: 'centre', name: () => (($('group-table-view')?.dataset.group || '').endsWith(':needs') ? 'Needs you list' : 'List'), root: () => (shown($('group-table-view')) ? $('group-table-view') : null),
      stops: r => [...r.querySelectorAll('.ir-row, tbody tr[data-key]')].filter(shown).map(r => r.matches('.ir-row') ? r : control(r)).filter(Boolean), unit: s => s.closest('.ir-row, tr') },
    { id: 'item', name: () => itemRoot()?.contains($('command-input')) ? 'Chat' : 'Item', root: itemRoot, stops: r => r.contains($('command-input')) ? (shown($('command-input')) && !$('command-input').disabled ? [$('command-input')] : []) : vis('button, a[href], input, select, textarea, [tabindex="0"]', r) },
    { id: 'right', name: () => 'Right sidebar', row: true, root: () => (shown($('agentic-state')) ? $('agentic-state') : null), stops: r => r.querySelector('.agentic-panel.active')?.contains(document.activeElement) ? vis('.ir-row, tbody tr[data-key] .dt-primary, button, a[href], [tabindex="0"]', r.querySelector('.agentic-panel.active')).filter(e => !e.closest('.ir-row') || e.matches('.ir-row')) : vis('.agentic-state-tabs .agentic-tab', r) },
];
const byId = id => AREAS.find(a => a.id === id);
const live = () => AREAS.filter(a => { const r = a.root(); return r && a.stops(r).length; });
const areaOf = t => t instanceof Element ? [byId('item'), ...AREAS.filter(a => a.id !== 'item')].find(a => { const r = a.root(); return r && r.contains(t); }) : null;
// Nested widgets own their arrow keys and roving focus. The shared area rows/tabs are managed here.
const privateComposite = t => {
    const widget = t instanceof Element && t.closest('[role="tree"], [role="listbox"], [role="grid"], [role="tablist"], [role="slider"], [role="spinbutton"], [role="combobox"]');
    return !!widget && widget !== areaOf(t)?.root() && !widget.matches('.ir-list, table.dt-table, .agentic-state-tabs, .top-nav-tabs');
};
const keyOf = s => s ? (s.dataset.sessionId || s.dataset.rowKey || s.dataset.key || s.closest?.('tr[data-key]')?.dataset.key || s.id || s.textContent.trim().slice(0, 40)) : '';

const memory = {}; // area id -> the stop's key the keyboard was last on
document.addEventListener('coral:agent-selected', () => { delete memory.side; }); // a clicked agent becomes the landing stop when Esc/F6 returns to the list (#26953 S2)
let current = null, cameFrom = [], mark = null, hintEl = null;

const isOpen = s => s.getAttribute('aria-current') === 'true' || s.getAttribute('aria-current') === 'page' || s.classList.contains('active') || s.getAttribute('aria-selected') === 'true';
function landing(a) {
    const r = a.root(), stops = r ? a.stops(r) : [];
    return stops.find(s => keyOf(s) && keyOf(s) === memory[a.id]) || stops.find(isOpen) || stops[0] || null;
}

/** Draw the area's line and name along its top. One fixed overlay, so it is the same on a table, a list and a pane. */
function paintMark() {
    if (!mark) { mark = document.createElement('div'); mark.id = 'kbd-area-mark'; mark.setAttribute('aria-hidden', 'true'); mark.appendChild(document.createElement('span')); document.body.appendChild(mark); }
    if (!document.documentElement.dataset.kbd) { if (!mark.hidden) mark.hidden = true; return; } // keyboard marks off: no layout read and no write, on every scroll of the page (task #28955)
    const r = current && current.root(), box = r && r.getBoundingClientRect();
    if (!box || !box.width || dialogOpen()) { if (!mark.hidden) mark.hidden = true; return; }
    mark.hidden = false;
    Object.assign(mark.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px` });
    mark.firstChild.textContent = current.name();
    mark.classList.toggle('kbd-inside', box.top < 24); // the name sits above the line, or inside the area when there is no room above (the top tabs)
}
function setArea(a) {
    if (a === current) return paintMark();
    current = a; paintMark();
}

function focusStop(a, s, { from } = {}) {
    if (!s) return false;
    document.documentElement.dataset.kbd = '1';
    if (from && cameFrom[cameFrom.length - 1] !== from) cameFrom.push(from);
    s.focus({ preventScroll: false });
    return document.activeElement === s || s.contains(document.activeElement);
}
function goArea(a, { from, via } = {}) {
    const s = landing(a);
    if (!s) return false;
    if (via === 'cycle') cameFrom.length = 0;
    return focusStop(a, s, { from });
}
function cycle(by) {
    const all = live(), at = all.indexOf(current && all.includes(current) ? current : areaOf(document.activeElement));
    const to = all[(at < 0 ? (by > 0 ? 0 : all.length - 1) : (at + by + all.length) % all.length)];
    if (to) goArea(to, { via: 'cycle' });
}
/** Into the next area (Right, Enter, or Down from the tabs): the next one that has anything, in the walk's order. */
function goIn(from) {
    const all = live(), at = AREAS.indexOf(from);
    const to = AREAS.slice(at + 1).find(a => all.includes(a));
    return to ? goArea(to, { from: from.id }) : false;
}
function goBack(from) {
    const id = cameFrom.pop(), to = id && byId(id), all = live();
    if (to && all.includes(to)) return goArea(to);
    const at = AREAS.indexOf(from), prev = AREAS.slice(0, at).reverse().find(a => all.includes(a));
    return prev ? goArea(prev) : false;
}
/** After Enter on a folder or a tab the page behind it redraws; go to the list once it has rows (a second at most). */
function goInWhenReady(from) {
    let n = 0;
    const tick = () => { if (goIn(from) || ++n > 60) return; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
}

function showHint() {
    if (browserLocal.get(HINT_KEY) === 'done' || hintEl) return;
    hintEl = document.createElement('div');
    hintEl.id = 'kbd-hint'; hintEl.setAttribute('role', 'status');
    document.body.appendChild(hintEl);
    const mac = onMac();
    const text = document.createElement('span'), words = document.createElement('span'), ok = document.createElement('button'), pair = 'Control and full stop, or F6,';
    text.className = 'kbd-hint-text'; text.setAttribute('aria-hidden', 'true'); text.textContent = `Keyboard: ↑ ↓ move · → or Enter go in · ← or Esc go back · Ctrl+. (or F6) next area · ? all keys`;
    words.className = 'sr-only'; requestAnimationFrame(() => { if (words.isConnected) words.textContent = `Keyboard: Up and Down arrows move. Right arrow or Enter goes in. Left arrow or Escape goes back. ${pair} goes to the next area. Question mark lists all keys.`; }); // a reader hears the arrows as words
    ok.type = 'button'; ok.className = 'btn btn-small kbd-hint-ok'; ok.textContent = 'Got it';
    hintEl.append(text, words, ok);
    hintEl.querySelector('button').addEventListener('click', hideHint);
    document.body.appendChild(hintEl);
}
function hideHint() {
    if (!hintEl) return false;
    hintEl.remove(); hintEl = null; browserLocal.set(HINT_KEY, 'done');
    return true;
}

const ROW_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', 'Escape']);
const stopsOf = a => { const r = a.root(); return r ? a.stops(r) : []; };

/** The terminal's input once it is built (a first visit builds it after the view opens): tried on each frame, up to `n` of them. */
const focusTerminalBox = n => { const box = document.querySelector('textarea[aria-label^="Terminal:"]'); if (box) box.focus(); else if (n) requestAnimationFrame(() => focusTerminalBox(n - 1)); };

/** One key. `e` is a keydown; returns whether this module took it. */
export function onKey(e) {
    if (isTerminalToggleKey(e) && !inTerminal(e.target)) setTimeout(() => { if (!$('capture-wrapper')?.classList.contains('chat-mode') && !dialogOpen()) focusTerminalBox(90); }); // Ctrl+` took the page into the terminal (shortcuts.js): the keys go to it, not to the hidden message box (Ctrl+] gives them back)
    if (e.__kbdSeen || (e.defaultPrevented && e.key !== 'F6') || e.isComposing || e.keyCode === 229) return false;
    e.__kbdSeen = true;
    const t = e.target;
    if (e.key === 'Escape' && document.getElementById('preview-pane')?.onArtifactEscape?.(e)) return true; // the preview closes before the area/tab beneath it
    if (pendingKey(e)) return true;
    if (inTerminal(t)) { // Ctrl+] let go of the terminal (xterm blurred it): its frame gets the focus and the ring
        if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.code === 'BracketRight') markTerminalFrame(t.closest('.xterm').parentElement);
        return false;
    }
    const pair = e.key === 'F6' && !e.ctrlKey && !e.metaKey && !e.altKey ? (e.shiftKey ? -1 : 1) : e.ctrlKey && !e.metaKey && !e.altKey && e.code === 'Period' ? (e.shiftKey ? -1 : 1) : 0; // Ctrl+, is Settings off a Mac, so the previous area is Ctrl+Shift+. everywhere
    if (pair) {
        if (dialogOpen() || (inMenu(t) && !typing(t))) return false;
        e.preventDefault(); cycle(pair); showHint(); return true;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key !== 'Escape' && typing(t)) return false; // ordinary typing does not inspect the page for dialogs
    if (dialogOpen() || inMenu(t)) return false; // the dialog/menu owns Escape, even while the first-use hint is showing
    if (e.key === 'Escape' && hintEl) { e.preventDefault(); hideHint(); return true; } // one press does one thing: it does not also go back
    if (/^(Arrow|Home$|End$)/.test(e.key) && privateComposite(t)) return false;
    if (typing(t)) {
        // Esc in an empty message box (the agent not working) goes back to the agent's row; a working agent is stopped first, as today
        if (e.key === 'Escape' && t.id === 'command-input' && !t.value && $('command-pane')?.dataset.stopNow !== 'true' && !e.shiftKey) {
            const side = byId('side'), s = landing(side);
            if (s) { e.preventDefault(); focusStop(side, s); return true; }
        }
        return false;
    }
    if (rowKey(e, { letters: lettersOn(), area: areaOf(t)?.id, onJump: () => goInWhenReady(byId('top')) })) return true;
    const letter = lettersOn() && !e.shiftKey && (e.key === 'j' || e.key === 'k') ? (e.key === 'j' ? 'ArrowDown' : 'ArrowUp') : '';
    const key = letter || e.key;
    if (!(letter || ROW_KEYS.has(e.key)) || (e.shiftKey && !letter)) return false;
    const a = areaOf(t);
    if (!a || a.id === 'item') return false;
    const stops = stopsOf(a);
    let at = stops.findIndex(s => s === t || s.contains(t));
    if (at < 0 && a.id === 'centre') { const row = t.closest('.ir-row, tr'); at = row ? stops.findIndex(s => (s.closest('.ir-row, tr') || s) === row) : -1; }
    if (at < 0) return false;
    memory[a.id] = keyOf(stops[at]);
    if (a.id === 'right' && !t.closest('.agentic-state-tabs') && (key === 'ArrowLeft' || key === 'Escape')) { e.preventDefault(); const tab = vis('.agentic-state-tabs .agentic-tab', a.root()).find(isOpen); tab?.focus(); return true; }
    const row = a.row && (a.id !== 'right' || !!t.closest('.agentic-state-tabs')), move = to => { e.preventDefault(); focusStop(a, stops[Math.max(0, Math.min(stops.length - 1, to))]); showHint(); return true; };
    const head = !row && stops[at].getAttribute?.('aria-expanded') != null && stops[at].classList.contains('session-group-header');
    switch (key) {
        case 'ArrowDown': if (row) { e.preventDefault(); const into = a.id === 'top' ? goIn(a) : intoPanel(); showHint(); return into || true; } return move(at + 1);
        case 'ArrowUp': return row ? false : move(at - 1);
        case 'Home': return move(0);
        case 'End': return move(stops.length - 1);
        case 'ArrowRight':
            if (row) return move(at + 1);
            if (head) { if (stops[at].getAttribute('aria-expanded') === 'false') { e.preventDefault(); stops[at].click(); } return true; }
            e.preventDefault(); showHint();
            if (a.id === 'side' && a.name() === 'Agent list') { stops[at].click(); return true; } // opens the agent: its message box takes the keyboard (task #25989)
            if (a.id === 'side') { stops[at].click(); goInWhenReady(a); return true; }
            return goIn(a) || true;
        case 'ArrowLeft':
            if (row) return move(at - 1);
            if (head && stops[at].getAttribute('aria-expanded') === 'true') { e.preventDefault(); stops[at].click(); return true; }
            e.preventDefault(); showHint(); goBack(a); return true;
        case 'Enter':
            if (t.matches('tr[data-key]')) { e.preventDefault(); control(t)?.click(); return true; }
            if (a.id === 'side' && a.name() !== 'Agent list' && !head) goInWhenReady(a); // the native click opens the folder; the keyboard follows it to the list
            return false; // the control itself opens (a native Enter, or the row's own handler)
        case 'Escape': e.preventDefault(); goBack(a); return true;
    }
    return false;
}
/** Down on the right sidebar's tab: into the open tab's page (its first control). */
function intoPanel() {
    const p = document.querySelector('#agentic-state .agentic-panel.active');
    const first = p && vis('a[href], button, [tabindex="0"], input', p)[0];
    if (!first) return false;
    first.focus();
    return true;
}

/** Opt into the keyboard composite when its focus enters, without changing pointer-only lists. */
function prepareComposite(a, target) {
    const root = a.root(); if (!root || a.id === 'top' || a.id === 'item' || privateComposite(target)) return;
    // A nested control/menu is not a row selection: preserve the row's Tab entry.
    if (inMenu(target) || root.id === 'live-sessions-list' && target.closest('button, a[href]')) return;
    if (root.id === 'live-sessions-list') {
        root.setAttribute('role', 'tree'); root.setAttribute('aria-label', 'Agent list');
        for (const list of root.querySelectorAll('ul')) list.setAttribute('role', 'group');
        for (const row of root.querySelectorAll(LIST_STOPS)) {
            row.setAttribute('role', 'treeitem'); row.setAttribute('aria-level', row.matches('.session-group-item') || row.closest('.folder-more-row, .sleeping-summary-row') ? '2' : '1');
        }
    } else if (a.id === 'side') {
        root.setAttribute('role', 'tree'); root.setAttribute('aria-label', 'Folders');
        for (const stop of stopsOf(a)) stop.setAttribute('role', 'treeitem');
    } else {
        for (const list of root.querySelectorAll('.ir-list, table.dt-table')) {
            list.setAttribute('role', 'grid');
            for (const row of list.querySelectorAll('.ir-row, tr[data-key]')) {
                row.setAttribute('role', 'row');
                const cells = row.querySelectorAll('[role="cell"]');
                if (cells.length) for (const cell of cells) cell.setAttribute('role', 'gridcell');
                else if (row.matches('.ir-row')) for (const cell of row.children) cell.setAttribute('role', 'gridcell');
            }
        }
    }
    if (lettersOn() && root.closest('#group-table-view[data-group$=":needs"]')) {
        const keys = [[/^(Approve|Allow|Accept)(:|$)/, 'A'], [/^(Deny|Request changes)(:|$)/, 'D'], [/^(Reply|Answer)(:|$)/, 'R'], [/^(Done|Dismiss)(:|$)/, 'E'], [/^(Star|Unstar|Save)(:|$)/, 'S']];
        for (const button of root.querySelectorAll('button')) { const label = button.getAttribute('aria-label') || button.textContent; const key = keys.find(([pattern]) => pattern.test(label)); if (key) { button.dataset.kbdKey = key[1]; button.setAttribute('aria-keyshortcuts', key[1]); } }
    }
    const stops = stopsOf(a), focused = stops.find(s => s === target || s.contains(target));
    for (const stop of stops) {
        // Buttons and links remain reachable by Tab; roving applies to the row itself.
        if (stop.matches('button, a[href], input, select, textarea') || privateComposite(stop)) continue;
        stop.tabIndex = stop === focused ? 0 : -1;
    }
    if (root.id === 'live-sessions-list') loadedModule('./desktop_teams.js')?.syncTeamStops(root); // the Teams view keeps one stop per team (task #27813)
}

let wired = false;
function wire() {
    if (wired) return; wired = true;
    loadStyles('kbd_areas.css');
    const leave = document.createElement('span'); leave.id = 'kbd-terminal-leave'; leave.className = 'sr-only'; leave.textContent = 'Ctrl+] to leave the terminal. Control Shift Enter also leaves it.';
    document.body.append(leave);
    const describeTerminal = () => { const box = document.querySelector('textarea[aria-label^="Terminal:"]'); if (box && !box.getAttribute('aria-describedby')?.split(' ').includes(leave.id)) box.setAttribute('aria-describedby', [box.getAttribute('aria-describedby'), leave.id].filter(Boolean).join(' ')); };
    document.addEventListener('focusin', e => { if (inTerminal(e.target)) describeTerminal(); });
    document.addEventListener('keydown', e => {
        const row = e.target instanceof Element && e.target.closest('li.session-group-item[data-session-id]');
        if (!row || !isTerminalToggleKey(e) || e.defaultPrevented || e.isComposing || row.getAttribute('aria-disabled') === 'true' || dialogOpen()) return;
        e.preventDefault();
        const { name, agentType, sessionId, server } = row.dataset;
        importOnce('./sessions.js').then(async m => { await m.selectLiveSession(name, agentType, sessionId, server); if ($('capture-wrapper')?.classList.contains('chat-mode')) document.querySelector('#chat-status-bar .chat-status-terminal')?.click(); else focusTerminalBox(90); }).catch(() => {});
    }, true);
    document.addEventListener('keydown', e => {
        if (e.isComposing || e.keyCode === 229) return;
        // A row confirmation and scoped search precede the lists' and old global keys.
        if (pendingKey(e) || (e.key === '/' && onKey(e))) e.stopImmediatePropagation();
    }, true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('keydown', e => { // a key that moves in an area, whoever handles it: the marks show and the first use says how the keys go
        if (/^(Arrow(Up|Down|Left|Right)|Home|End|F6)$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e.target) && !inTerminal(e.target) && (e.key === 'F6' || areaOf(e.target))) { document.documentElement.dataset.kbd = '1'; showHint(); }
    }, true);
    document.addEventListener('focusin', e => {
        const a = areaOf(e.target);
        for (const u of document.querySelectorAll('[data-kbd-row]')) u.removeAttribute('data-kbd-row');
        if (a) {
            prepareComposite(a, e.target);
            setArea(a);
            const stops = stopsOf(a), s = stops.find(x => x === e.target || x.contains(e.target));
            if (s) { (a.unit ? a.unit(s) : s)?.setAttribute('data-kbd-row', ''); memory[a.id] = keyOf(s); }
        } else if (!document.activeElement || document.activeElement === document.body) { current = null; paintMark(); }
    });
    document.addEventListener('focusout', e => { if (!e.relatedTarget) for (const u of document.querySelectorAll('[data-kbd-row]')) u.removeAttribute('data-kbd-row'); }); // focus left for nowhere (blur): no stale ring on a row
    for (const ev of ['pointerdown', 'touchstart']) document.addEventListener(ev, () => { delete document.documentElement.dataset.kbd; paintMark(); }, { passive: true });
    window.addEventListener('resize', paintMark);
    document.addEventListener('scroll', paintMark, { capture: true, passive: true });
}
wire();
