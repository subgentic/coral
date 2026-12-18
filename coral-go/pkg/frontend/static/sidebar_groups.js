/* The groups of a sidebar list that is not the Agents one (#7443), and the table a group's name opens in the centre.
 *
 * A group header is a chevron, the group's name and a count. The chevron only folds the group; the name opens the whole group in the centre as a table (a real table: column
 * headers, the first column the button that opens the item, a dash for an empty cell). The item's page says "← <group>" to go back to the table (backLinkHtml). The Agents list's teams already do
 * this (a team's name opens the team, its chevron folds: group_cards.js); this is the same header for the tabs that have groups of their own (Chats by day, Jobs by state).
 *
 * A tab registers a source: { keys(): the group keys as drawn, defaultFolded(): the keys folded until the reader chooses (optional), redraw(): draws the list again, table(key): { title, rows, node, signature }, isEmpty(): whether the tab's centre is
 * its empty page, showList() and empty(): back to the tab's own page }. A table may also carry { extra: { action, label, icon, title } }, one action button in its head; { chips: [{ action, data, label, count, pressed }], chipsLabel } filter chips above it; { empty: { line, hint } } for the line it is replaced by when it has no row; and { note } a line under it. Each source supplies its shared data_table node and a signature of its displayed rows. */
import { browserLocal } from './safe_storage.js';
import { clearPhonePageName } from './phone_bar.js';
import { escapeHtml, escapeAttr, showView } from './utils.js';
import { onViewShown } from './view_switch.js';
import { registerActions, textOf } from './actions.js';
import { setHidden, setTitle, setAttr, setData } from './dom_write.js';
import { isPhoneLayout } from './phone_layout.js';
import { importOnce } from './import_once.js';

const sources = new Map();
const TAB_NAME = { 'hub-inbox': 'Inbox', history: 'Chats', workflows: 'Workflows', automations: 'Automations', docs: 'Docs' }; // what a phone's way back from a table is named for (#7734)
const LAZY_SOURCES = { 'hub-inbox': './inbox_sidebar.js' }; // the module that registers a source this file may be asked to open before it has loaded
const LANDING = '*'; // the key of the page that lists every group (a source with landing: true)
const KEY = kind => `coral-sidebar-groups-${kind}`;

export const hooks = { wipe: (h, s) => { h.innerHTML = s; } }; // inbox_sidebar swaps in a wipe that keeps a loaded Hub page attached (#17584)
export function registerGroupSource(kind, source) { sources.set(kind, source); }

export { foldWayBack } from './way_back.js';

function folded(kind) {
    const raw = browserLocal.get(KEY(kind));
    if (raw == null) return (sources.get(kind)?.defaultFolded?.() || []); // nothing chosen yet: the groups the tab folds for a first-time reader (Docs: For developers, #11401); once folded or opened by hand the choice is kept
    try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function isGroupFolded(kind, key) { return folded(kind).includes(key); }

/** Open a group that is folded, without drawing: a topic that is opened (a link, a route, a table row) must be in a list that shows it (#11401). */
export function unfoldGroup(kind, key) { const keys = folded(kind); if (keys.includes(key)) setFolded(kind, keys.filter(k => k !== key)); }

function setFolded(kind, keys) { browserLocal.set(KEY(kind), JSON.stringify(keys)); }

function toggleGroupFold(kind, key) {
    const keys = folded(kind), at = keys.indexOf(key);
    if (at >= 0) keys.splice(at, 1); else keys.push(key);
    setFolded(kind, keys);
    sources.get(kind)?.redraw();
}

/** Fold every group of the tab, or open them all (the header's one toggle); when they are all folded already it opens them. */
export function toggleAllGroupFolds(kind) {
    const src = sources.get(kind);
    if (!src) return;
    const keys = src.keys();
    const all = keys.length > 0 && keys.every(k => isGroupFolded(kind, k));
    setFolded(kind, all ? [] : keys);
    src.redraw();
}

const CHEVRON = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';

/** The header row of a group, the shape of a team's in the Agents list. */
export function groupHeaderHtml(kind, key, label, count) {
    const isFolded = isGroupFolded(kind, key);
    const chevronName = `${isFolded ? 'Expand' : 'Collapse'} ${label}`;
    const attrs = `data-kind="${escapeAttr(kind)}" data-group="${escapeAttr(key)}"`;
    return `<li class="session-group-header sgroup-header" data-group-name="${escapeAttr(kind + ':' + key)}" data-on-click="sgroup-open" ${attrs} data-on-keydown="sgroup-key" role="button" tabindex="0" aria-label="${escapeAttr('Open ' + label + ' as a table')}">`
        + `<button type="button" class="group-chevron" data-on-click="sgroup-chevron" ${attrs} aria-expanded="${escapeAttr(isFolded ? 'false' : 'true')}" aria-label="${escapeAttr(chevronName)}" title="${escapeAttr(chevronName)}">${CHEVRON}</button>`
        + `<div class="group-header-text"><div class="group-name-line"><span class="group-name-text">${escapeHtml(label)}</span><span class="session-group-count">${Number(count)}</span></div></div></li>`;
}

/** The header's Collapse / Expand toggle of a tab: there while the list has groups, and says (name, icon) what it does next. */
export function syncPaneGroupToggle(kind) {
    const src = sources.get(kind);
    const btn = document.querySelector(`.sidebar-header[data-header="${kind}"] [data-group-toggle]`);
    if (!src || !btn) return;
    const keys = src.keys();
    const allFolded = keys.length > 0 && keys.every(k => isGroupFolded(kind, k));
    const label = allFolded ? 'Expand all groups' : 'Collapse all groups';
    setHidden(btn, keys.length === 0);
    setTitle(btn, label); setAttr(btn, 'aria-label', label);
    setData(btn, 'next', allFolded ? 'expand' : 'collapse');
}

// ── The table in the centre ──────────────────────────────────────────────

let open = null;     // { kind, key }: the table on screen

/** The filter chips above a table (the Inbox's Saved: Open and Done, with counts), the same way. */
const CHIP_ACTION_ATTR = { 'inbox-saved-chip': 'data-on-click="inbox-saved-chip"' };

/** The one action a table may carry in its head (Docs: "Copy docs line for agents"), as the literal attribute: a source names one of these. */
const EXTRA_ACTION_ATTR = { 'docs-copy-agent-line': 'data-on-click="docs-copy-agent-line"', 'wf-build-agent': 'data-on-click="wf-build-agent"' };
function extraHtml(x) {
    if (!x || !EXTRA_ACTION_ATTR[x.action]) return '';
    return `<button type="button" class="btn btn-small group-table-extra" ${EXTRA_ACTION_ATTR[x.action]} title="${escapeAttr(x.title || '')}"><span class="material-icons" aria-hidden="true">${escapeHtml(x.icon || '')}</span> ${escapeHtml(x.label)}</button>`;
}

/** The data-* attributes of a row's button, from the names the source wrote and the values it was given. */
function dataAttrs(data) { return Object.entries(data || {}).map(([k, v]) => `data-${escapeAttr(k)}="${escapeAttr(v)}"`).join(' '); }

/** The page toolbar's create actions (#7723), as the literal attribute: a source names one of these. */
const TOOLBAR_ACTION_ATTR = { 'wf-create': 'data-on-click="wf-create"', 'job-new': 'data-on-click="job-new"', 'wf-build-agent': 'data-on-click="wf-build-agent"' };
/** An empty page's first choices (#9297): each a title and a sentence, the whole card one button; a source names one of the page's create actions. */
function startCardsHtml(cards) {
    const cs = (cards || []).filter(c => TOOLBAR_ACTION_ATTR[c.action]);
    return cs.length ? `<div class="start-cards">${cs.map(c => `<button type="button" class="start-card" ${TOOLBAR_ACTION_ATTR[c.action]}><span class="start-card-title">${escapeHtml(c.title)}</span><span class="start-card-text">${escapeHtml(c.text)}</span></button>`).join('')}</div>` : '';
}
const MORE_SVG = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';

/** The page's one toolbar line (#7723, the team tabs' toolbar): the search field (the sidebar's own search, shown here and kept the same: typing in it types in the sidebar's), the chips of the first table
 *  (the Inbox's Saved: Open and Done), a More icon when the tab has a second way to create, and the tab's create action at the right. `bar` is the source's toolbar(): { search: { id, label },
 *  action: { name, label }, menu: { noun, items: [{ name, label }] } }. */
function toolbarHtml(bar, first) {
    const input = document.getElementById(bar.search.id);
    const value = input ? input.value : '';
    const label = (input && input.getAttribute('aria-label')) || bar.search.label; // the sidebar's field says what it searches in the open group (the Inbox: "Search saved messages"): the page's says the same
    const hint = (input && input.placeholder) || label;
    let html = `<div class="list-bar-search-wrap"><input type="search" class="field field-clear list-bar-search gt-search" id="gt-search" data-on-input="sgroup-search" data-search="${escapeAttr(bar.search.id)}" placeholder="${escapeAttr(hint)}" aria-label="${escapeAttr(label)}" value="${escapeAttr(value)}" maxlength="200" autocomplete="off" spellcheck="false"></div>`;
    html += chipsHtml(first);
    const items = bar.menu ? bar.menu.items.filter(i => TOOLBAR_ACTION_ATTR[i.name]) : [];
    if (items.length) {
        const label = `More ${bar.menu.noun} actions`;
        html += `<span class="list-bar-more gt-menu"><button type="button" class="btn btn-quiet btn-icon sidebar-collapse-btn list-bar-more-btn" id="gt-more" data-on-click="gt-menu-toggle" title="${escapeAttr(label)}" aria-label="${escapeAttr(label)}" aria-haspopup="menu" aria-expanded="false" aria-controls="gt-more-menu">${MORE_SVG}</button>`
            + `<div class="menu team-more-menu list-bar-more-menu" id="gt-more-menu" role="menu" aria-label="${escapeAttr(label)}" hidden>${items.map(i => `<button type="button" class="menu-item" role="menuitem" ${TOOLBAR_ACTION_ATTR[i.name]}>${escapeHtml(i.label)}</button>`).join('')}</div></span>`;
    }
    if (bar.action && TOOLBAR_ACTION_ATTR[bar.action.name]) html += `<button type="button" class="btn btn-primary team-tb-action" ${TOOLBAR_ACTION_ATTR[bar.action.name]}>${escapeHtml(bar.action.label)}</button>`;
    return `<div class="toolbar list-bar-search-row team-toolbar-row gt-toolbar">${html}</div>`;
}

function chipsHtml(t) {
    if (!t.chips || !t.chips.length) return '';
    return `<div class="group-table-chips" role="group" aria-label="${escapeAttr(t.chipsLabel || 'Show')}">${t.chips.filter(c => CHIP_ACTION_ATTR[c.action]).map(c => `<button type="button" class="group-chip" ${CHIP_ACTION_ATTR[c.action]} ${dataAttrs(c.data)} aria-pressed="${escapeAttr(c.pressed ? 'true' : 'false')}">${escapeHtml(c.label)} <span class="group-chip-count">${Number(c.count)}</span></button>`).join('')}</div>`;
}

/** A table drawn somewhere other than the centre (the dock's Saved tab): `headless` leaves out its title row, the chips and the rows are the same. */
export function tableMarkup(t) { return tableHtml(t); }

function tableHtml(t, n = 0, lead = '', bar = false) {
    const tid = n ? `group-table-title-${n + 1}` : 'group-table-title'; // a page with several tables (the landing's groups, #7722): one title id each
    const count = t.count === undefined ? t.rows.length : t.count;
    // An Inbox folder page (t.noun, with its component toolbar): the title and the count are the first thing of the toolbar's one row (folderHead), not a row of their own (#8700)
    const inRow = !!(t.noun && bar && !n);
    const top = (t.headless || inRow ? lead : `<div class="group-table-head">${lead}<h2 id="${escapeAttr(tid)}" tabindex="-1">${escapeHtml(t.title)}</h2>${count == null ? '' : `<span class="session-group-count">${count}</span>`}${bar ? '' : extraHtml(t.extra)}</div>`) + (bar && !n ? '' : chipsHtml(t)); // the page's toolbar line has the first table's chips and the create actions
    const status = t.status ? `<p class="item-meta group-table-status" role="status">${escapeHtml(t.status)}</p>` : ''; // one line under the title for what just happened (a job deleted: the page it returns to says so, #9298)
    // A group with nothing in it says so in one line (its chips, if it has them, stay: they are how the list is widened)
    if (!t.rows.length && t.empty) return top + status + `<div class="${escapeAttr(t.empty.card ? 'empty-state empty-state-card' : 'empty-state')}" data-empty-icon="${escapeAttr(t.empty.icon || '')}"><p class="empty-state-line">${escapeHtml(t.empty.line)}</p>${t.empty.hint ? `<p class="empty-state-hint">${escapeHtml(t.empty.hint)}</p>` : ''}${t.empty.go && t.empty.go.action === 'inbox-empty-go' ? `<p class="empty-state-hint"><button type="button" class="btn" data-on-click="inbox-empty-go">${escapeHtml(t.empty.go.label)}</button></p>` : ''}${t.empty.retry ? `<p class="empty-state-hint"><button type="button" class="btn" data-on-click="automations-runs-retry">${escapeHtml(t.empty.retry.label)}</button></p>` : ''}${startCardsHtml(t.empty.cards)}</div>`;
    return top + status + '<div class="group-table-node"></div>' + (t.note ? `<p class="empty-state-hint group-table-note">${escapeHtml(t.note)}</p>` : '');
}

/** An Inbox folder page's title and count, the first thing of its toolbar's one row (#8700): the h2 keeps the page's title id (the focus target when nothing else takes it). Drawn again only when its words change. */
function folderHead(node, t) {
    const row = node.querySelector('.list-bar-search-row');
    if (!row) return;
    const count = t.count === undefined ? t.rows.length : t.count, words = `${t.title}|${count}`;
    let head = row.querySelector(':scope > .inbox-folder-head');
    if (head && head.dataset.words === words) return;
    if (!head) { head = document.createElement('span'); head.className = 'inbox-folder-head'; row.prepend(head); }
    head.dataset.words = words;
    const h = document.createElement('h2'); h.id = 'group-table-title'; h.tabIndex = -1; h.textContent = t.title;
    head.replaceChildren(h);
    if (count != null) { const c = document.createElement('span'); c.className = 'session-group-count'; c.textContent = String(count); head.append(c); }
}

// The page around the rows (its toolbar's markup, the folder head, a phone's strip) the host was last drawn with: rows are patched in place only under the same frame (task #27105). Kept here,
// not in an attribute: the host carries only its drawn mark, which a page clearing the host removes.
const frames = new WeakMap();
// A list drawn again clears a selection across its rows (#11584: a desktop web view takes a click on a selection for a drag of it, and the row never opens). Drawing the rows anew dropped it with
// the old nodes; rows patched in place keep their nodes, so it is dropped here, before the rows change: reading the selection after would lay the whole page out inside the same task. A selection in the bar (its search field) stays.
const dropSelection = (host, bar) => { const s = globalThis.getSelection?.(); const at = s?.anchorNode; if (!at || (at === s.focusNode && s.anchorOffset === s.focusOffset)) return; const el = at.nodeType === 1 ? at : at.parentElement; if (el && host.contains(el) && !bar?.contains(el) && !el.closest('input, textarea, [contenteditable]')) s.removeAllRanges(); };
let drawingTable = false;
const afterDrawRefresh = new Set();
function drawTable({ onlyIfSame = false } = {}) { // onlyIfSame: draw only what is written in place (counts, status) and answer 'changed' when the rows would be drawn again
    drawingTable = true;
    try {
    const host = document.getElementById('group-table-view');
    const src = open && sources.get(open.kind);
    // Capture before source builders mutate the live toolbar and force layout (#22355).
    const scrolls = [];
    if (src && host?.dataset.group === open.kind + ':' + open.key) {
        // with each scroller its top and every shown row's key and top: keep_place.js finds the row that was read again after the draw (task #26696)
        const rows = [...host.querySelectorAll('tr[data-key],.ir-row[data-row-key]')].filter(r => r.getClientRects().length).map(r => {
            const rect = r.getBoundingClientRect();
            // Needs you can insert delayed posts between the clipped first row and the next one (#27393).
            return [r.dataset.key ?? r.dataset.rowKey, rect.top, r.classList.contains('nl-row') ? rect.bottom : undefined];
        });
        for (let e = host; e; e = e.parentElement) if (e.scrollTop > 0 || (e === host && host.dataset.pointerRests)) scrolls.push([e, e.scrollTop, e.getBoundingClientRect().top, rows]); // at the top too while a mouse rests on the list: a new row above does not slide another one under it (task #27056)
        const page = document.scrollingElement;
        if (page?.scrollTop > 0 && !scrolls.some(([e]) => e === page)) scrolls.push([page, page.scrollTop, 0, rows]);
    }
    // the landing ('*') of a tab that says so (landing: true): every group's table, one under the other, each with its own head and count, so the page and the sidebar count the same items (#7722)
    const tables = !src ? [] : open.key === LANDING ? src.keys().map(k => src.table(k)).filter(Boolean).map((x, i) => (i ? { ...x, extra: undefined } : x)) : [src.table(open.key)].filter(Boolean);
    if (!host || !tables.length) return false;
    // a phone's way back to the list is in the table's own title row, not a row of its own above it (#7722)
    // A source with a `lead` (the Inbox: its view list as one select, #7785) puts that on top of the table on a phone instead: the select is the way to the other views, so there is no way back to a list.
    const lead0 = isPhoneLayout() && src.lead?.(), lead = lead0 && !lead0.none ? lead0 : null; // lead.none (the Inbox, #13596): no strip and no way back either, the ☰ drawer lists the folders
    const back = isPhoneLayout() && !lead0 ? `<button type="button" class="back-link group-table-back" data-on-click="sgroup-list" data-kind="${escapeAttr(open.kind)}">\u2190 ${escapeHtml(TAB_NAME[open.kind] || 'List')}</button>` : '';
    const bar = src.toolbar?.(open.key);
    const html = (bar && !bar.node ? toolbarHtml(bar, tables[0]) : '') + tables.map((x, i) => tableHtml(x, i, i ? '' : back, !!bar)).join('');
    host.dataset.group = open.kind + ':' + open.key; // which table is on screen (saved.js asks for the Inbox's Saved)
    const a = document.activeElement, typing = host.contains(a) && a.id === 'gt-search' ? { start: a.selectionStart, end: a.selectionEnd } : null;
    // A component toolbar keeps its own listeners, open panel, search, and focus across table redraws.
    const toolbarFocus = bar?.node?.contains(a) ? a : null;
    const toolbarCaret = typeof toolbarFocus?.selectionStart === 'number' ? [toolbarFocus.selectionStart, toolbarFocus.selectionEnd] : null;
    const folderPage = bar?.node && tables[0].noun ? tables[0] : null;
    // The count in a toolbar page's head (folderHead) and the status line under it are written in place (below), not part of what decides a redraw (#14877): a count that lands late (the review pages' total from null to 0, a completeness flag) changes only those words,
    // and drawing the table again for it replaced a link the person might be clicking.
    const compare = html.replace(/(class="item-meta group-table-status" role="status">)[^<]*/g, '$1');
    const frame = compare + (src.signature?.() || '') + (folderPage ? `|head:${folderPage.title}` : '') + (lead ? `|${lead.signature}` : ''), drawn = frame + (bar?.signature || '') + tables.map(x => (x.node ? `|${x.signature || ''}` : '')).join(''); // a table with its own rows says what they are (signature): the same rows are not drawn again
    // A row the keyboard is on keeps it across a redraw (the Inbox's "waiting 4 min" moves on every 30 seconds while the table is the only list, #7004): it is found again by its class and data attributes
    const focusTargets = '.group-chip, .dt-primary, .dt-quiet, .inbox-answer, .inbox-ask-subject-link, .nl-row, .nl-meta a'; // (#22262) a Needs you row's meta link (its task, goal or team) too
    const held = host.contains(a) && a.matches(focusTargets) ? { cls: a.className, data: JSON.stringify(a.dataset), href: a.getAttribute('href'), row: [...(a.closest('tbody')?.rows || [])].indexOf(a.closest('tr')) } : null;
    if (onlyIfSame && host.dataset.drawn !== drawn) return 'changed';
    // only the rows of a table that draws its own changed (a new question on a long Needs you): it puts them in place, patch(), and the page around them stays (task #27105); a toolbar on the page keeps its own counts, so its signature is not part of the frame; no signature (a failed build, a forced redraw) draws it all
    if (host.dataset.drawn && host.dataset.drawn !== drawn && frames.get(host) === frame && (!bar?.node || host.contains(bar.node)) && tables.some(x => x.patch) && (dropSelection(host, bar?.node), tables.every(x => !x.node || x.patch?.()))) host.dataset.drawn = drawn;
    else if (host.dataset.drawn !== drawn) {
        delete host.dataset.drawn; frames.delete(host); // kept only once every row is built: a builder that throws leaves no signature, so the next refresh draws again (task #25658)
        hooks.wipe(host, html);
        if (bar?.node) host.prepend(bar.node);
        if (folderPage) folderHead(bar.node, folderPage);
        if (lead) { // a phone: the strip is a tab list and everything under it is its panel (#11281); the panel adds no box (display: contents)
            const strip = lead.node(), panel = document.createElement('div'); panel.className = 'vl-panel'; panel.id = `${strip.dataset.viewList}-panel`; panel.setAttribute('role', 'tabpanel');
            const tab = strip.querySelector('[role="tab"][aria-selected="true"]'); tab && panel.setAttribute('aria-labelledby', tab.id);
            panel.append(...host.querySelectorAll(':scope > :not(iframe)')); host.prepend(strip, panel);
        }
        const slots = host.querySelectorAll('.group-table-node'); // one per table that draws its own rows (and has some), in order
        let k = 0;
        for (const x of tables) if (x.node && (x.rows.length || !x.empty)) slots[k++]?.replaceWith(x.node());
        for (const x of tables) { const supplement = x.supplement?.(); if (supplement) (host.querySelector('.vl-panel') || host).append(supplement); }
        for (const x of tables) { const b = x.banner?.(); if (b) host.querySelector('.gt-toolbar')?.after(b); }
        for (const x of tables) { const f = x.foot?.(); if (f) (host.querySelector('.vl-panel') || host).append(f); } // a line under the page that is not part of the table (Needs you's alerts offer, #11837); a phone's panel holds the page
        host.dataset.drawn = drawn; frames.set(host, frame);
    }
    // The draw above established the signature; update counts and status in place.
    if (folderPage && bar?.node && host.contains(bar.node)) { // the head's count span only: drawing the head again would replace the h2 the keyboard may be on
        const head = bar.node.querySelector(':scope .inbox-folder-head'), n = folderPage.count === undefined ? folderPage.rows.length : folderPage.count, c = head && head.querySelector('.session-group-count');
        if (!head) folderHead(bar.node, folderPage);
        else if (n != null) {
            if (!c) { const s = document.createElement('span'); s.className = 'session-group-count'; s.textContent = String(n); head.append(s); } // the count arrived after the head was drawn (a page that reads its count first, #15834)
            else if (c.textContent !== String(n)) c.textContent = String(n);
            head.dataset.words = `${folderPage.title}|${n}`;
        }
    }
    host.querySelectorAll('.group-table-status').forEach((p, i) => { const t = tables[i]?.status; if (t && p.textContent !== t) p.textContent = t; });
    // Replacing rows temporarily empties the scroller and clamps its position.
    // Keep the current folder's place through every refresh, including count-only updates.
    for (const [element, top] of scrolls) element.scrollTop = top;
    if (scrolls.length) { const g = placeGen; importOnce('./keep_place.js').then(m => g === placeGen && m.follow(host, scrolls)); } // a fresh open's top since this draw wins (task #26848)
    if (toolbarFocus?.isConnected && document.activeElement !== toolbarFocus) {
        toolbarFocus.focus({ preventScroll: true });
        if (toolbarCaret) toolbarFocus.setSelectionRange(...toolbarCaret);
    }
    if (held && !host.contains(document.activeElement)) [...host.querySelectorAll(focusTargets)].find(e => e.className === held.cls && JSON.stringify(e.dataset) === held.data && e.getAttribute('href') === held.href)?.focus({ preventScroll: true });
    // the row the keyboard was on is gone (answered, or the agent stopped waiting): the keyboard goes to the row that took its place, or the last one, not to the page (#10560)
    if (held && !host.contains(document.activeElement)) { const rows = [...host.querySelectorAll('tbody tr')]; rows[Math.min(held.row, rows.length - 1)]?.querySelector('.dt-primary')?.focus({ preventScroll: true }); }
    if (typing) { const again = document.getElementById('gt-search'); if (again && again !== a) { again.focus({ preventScroll: true }); try { again.setSelectionRange(typing.start, typing.end); } catch { /* a search field has a caret */ } } } // the person is typing in the page's search: the redraw keeps their caret
    return true;
    } finally {
        drawingTable = false;
        // A source builder can start a read and synchronously announce loading.
        // Refresh after the caller has made this table visible, preserving its group.
        for (const kind of afterDrawRefresh) queueMicrotask(() => refreshGroupTable(kind));
        afterDrawRefresh.clear();
    }
}

let placeGen = 0;
/** A fresh folder starts at its top: a place a draw kept before this is not followed (task #26848). */
export const dropPlace = () => placeGen++;
/** Opens a group as a table in the centre. */
export function openGroupTable(kind, key, { focus = false } = {}) {
    open = open?.kind === kind && open.key === key ? open : { kind, key };
    importOnce('./keep_place.js'); // loaded before the first redraw that keeps a place
    if (kind === 'hub-inbox') clearPhonePageName(key); // the phone bar's Tasks page ends when the Inbox's own tab is anything else (#11401)
    if (!drawTable()) { open = null; return false; }
    showView('group-table-view');
    // a group opened by the person: the keyboard starts at the first row, else the heading, as on Needs you, not in the search box (task #24555)
    // On a phone the search box is not where the keyboard starts: focusing a text field raises the screen keyboard over the page that just opened (Mobile tester, #9985); the first row, else the heading, takes it there.
    if (focus) (document.querySelector('#group-table-view .inbox-frame') || document.querySelector('#group-table-view .ir-row, #group-table-view .dt-primary') || document.getElementById('group-table-title'))?.focus({ preventScroll: true }); // a Hub page in a frame (the native Inbox): the keyboard starts in the frame
    document.querySelectorAll('.sidebar-pane .session-list > li.active').forEach(li => { li.classList.remove('active'); li.querySelector('[aria-current]')?.removeAttribute('aria-current'); });
    return true;
}

/** The list was drawn: the table on screen follows it (a group that has gone leaves it for the first group, or for the tab's empty page when there is none); and a tab that shows its
 *  empty page (no item open) opens on its first group's table. A phone's list is the page itself, so it keeps it. */
// A table that asks for it (a source with holdRedraw) is not redrawn while a pointer is held down on it (#12636): a row answered elsewhere, or one that arrived, would move the row under the finger before it lets go.
// The redraw waits for the pointer to go up (or be cancelled, or the window to lose focus; a hold older than 10 s is taken as lost) and then happens once. A press only holds while the pressed element is still on screen:
// a click that opens an item page (an artifact viewer is an iframe, so its pointerup never reaches this document) leaves the row hidden, and the redraws that follow must not wait for a release that is not coming.
let heldAt = null, heldEl = null, deferredKind = null, flushTimer = null;
const holding = () => heldAt !== null && Date.now() - heldAt < 10000 && !!heldEl && heldEl.isConnected && heldEl.getClientRects().length > 0;
function flushLater() { if (flushTimer !== null) return; flushTimer = setTimeout(() => { flushTimer = null; if (deferredKind === null) return; if (holding()) { flushLater(); return; } const k = deferredKind; deferredKind = null; redrawDeferred(k); }, 300); } // a deferred redraw is not lost if the release never arrives
function releasePointer() { if (heldAt === null) return; heldAt = null; heldEl = null; const k = deferredKind; deferredKind = null; if (k) setTimeout(() => { if (!holding()) redrawDeferred(k); }, 0); } // after the mouseup and the click of this very press have reached the button that was pressed (a redraw inside pointerup would take it out of the page first)
if (typeof document !== 'undefined') {
    // Touch scrolling cancels the pointer while the finger is still down (#27393).
    const hold = e => { if (e.target.closest?.('#group-table-view')) { heldAt = Date.now(); heldEl = e.target; } };
    document.addEventListener('pointerdown', hold, true);
    document.addEventListener('touchstart', hold, { capture: true, passive: true });
    document.addEventListener('pointercancel', e => { if (e.pointerType !== 'touch') releasePointer(); }, true);
    for (const type of ['pointerup', 'touchend', 'touchcancel']) document.addEventListener(type, releasePointer, true);
    window.addEventListener('blur', releasePointer);
}

// The same for a pointer that only RESTS over the list (#14173, the Beta Tester: a new permission row arrived, the rows moved and a click opened the wrong item): while a mouse pointer is over the table of a source with
// holdRedraw, a redraw waits and the table says so in one line ("2 new waiting. Show", #15339): the rows stay put until the person presses Show or the pointer leaves the list. Only a fine, hovering pointer: a touch screen has no hover (its press is held above).
const canHover = () => typeof matchMedia === 'function' && matchMedia('(hover: hover)').matches; // a touch screen has no hover: only a pointer that can rest on the list holds it
let hoverOver = false, hoverHeldSince = null;
// A row the person just acted on (Ignore, Dismiss, Done, Answer) leaves at once (#14373, saved_files_actions): the hold is for rows that change on their own while the pointer rests, not for the result of the person's own completed action.
// The action's handler dispatches 'coral:action-result' AFTER the server accepted it and the list it changed has been read again (an event, so no module imports the table). The table then makes ONE redraw, not held, scoped to the table on screen:
// the token lives only for that call. No click, menu or refused action does it, and there is no time window: a later arrival is held as before.
let actedRefresh = false, actedDeferred = false;
const redrawDeferred = k => { const acted = actedDeferred; actedDeferred = false; actedRefresh = acted; try { refreshGroupTable(k); } finally { actedRefresh = false; } }; // the redraw the press hold kept back, drawn as what it was: the person's own result, or an arrival
if (typeof document !== 'undefined') {
    document.addEventListener('coral:action-start', e => { if (e.detail) e.detail.table = open; }); // the table on screen when the action began
    document.addEventListener('coral:action-result', e => { const t = e.detail && e.detail.table; if (!t || t !== open) return; actedRefresh = true; try { refreshGroupTable(t.kind); } finally { actedRefresh = false; } }); // only that table, still on screen
}
function showHeldNote(n) { // its drawing is lazy (group_held_note.js): it is only needed while a redraw is held
    importOnce('./group_held_note.js').then(m => { if (deferredKind !== null) m.drawHeldNote(n, p => { const k = deferredKind; deferredKind = null; hoverHeldSince = null; p.remove(); actedRefresh = true; try { refreshGroupTable(k); } finally { actedRefresh = false; } }); }, () => {});
}
function leaveList() { hoverOver = false; const k = deferredKind, had = hoverHeldSince !== null; hoverHeldSince = null; document.querySelectorAll('.group-table-held').forEach(n => n.remove()); if (k && had && !holding()) { deferredKind = null; setTimeout(() => refreshGroupTable(k), 0); } }
if (typeof document !== 'undefined') {
    // Every mouse move says where the pointer is now: a button that was pressed and then replaced (an answered row's choices) sends no pointerout, so the way out is seen on the first move outside the list.
    const inList = e => !!e.target.closest?.('#group-table-view :is(tbody,ul,.ir-list)');
    document.addEventListener('pointermove', e => { if (!canHover()) return; if (inList(e)) hoverOver = true; else if (hoverOver) leaveList(); }, true);
    document.addEventListener('pointerout', e => { if (hoverOver && !e.relatedTarget) leaveList(); }, true); // the pointer left the window
    document.addEventListener('click', e => { if (hoverOver && e.target.closest?.('#group-table-view') && !inList(e)) leaveList(); }, true); // a filter picked in the list's toolbar by the keyboard, the pointer still on the rows: the person's own pick is drawn at once (a toast closed elsewhere is not a pick)
    // (#22206) the Needs you ledger's rows are in div.nl-list, not a table body: a pointer resting on them holds a redraw too, as walk 23 M9 asked of the table
    window.addEventListener('blur', leaveList);
}

export function refreshGroupTable(kind) {
    if (drawingTable) { afterDrawRefresh.add(kind); return; }
    const src = sources.get(kind);
    if (open?.kind === kind) {
        if (src?.holdRedraw && holding()) { deferredKind = kind; if (actedRefresh) actedDeferred = true; flushLater(); return; } // the person's own result keeps being theirs while the press hold lets go of it (#14483)
        // A refresh that would draw the same rows (a status poll, a count) is not held and says nothing, and one with no new row (newCount 0: a flag that settled as the data loaded) is held for its 2 s without the line: "Some new waiting" with nothing new grew the list under the pointer, and the held line went at the next real draw (task #23247).
        const host = document.getElementById('group-table-view');
        if (src?.holdRedraw && hoverOver && !actedRefresh && deferredKind === null && host?.style.display !== 'none' && drawTable({ onlyIfSame: true }) === true) return;
        if (src?.holdRedraw && hoverOver && !actedRefresh) { if (hoverHeldSince === null) hoverHeldSince = Date.now(); const n = src.newCount?.(), cap = n == null ? 1e4 : 2e3; if (n || Date.now() - hoverHeldSince < cap) { deferredKind = kind; if (n !== 0) showHeldNote(n); if (!n) setTimeout(() => { const k = deferredKind; if (k && !holding()) { deferredKind = null; refreshGroupTable(k); } }, cap + 100); return; } hoverHeldSince = null; }
        if (host?.style.display === 'none' || !host) { open = null; return; }
        if (drawTable()) return;
        open = null;
        if (!openFirstGroupTable(kind)) src?.empty?.();
        return;
    }
    if (!open && src?.isEmpty?.() && !isPhoneLayout()) openFirstGroupTable(kind);
}

/** The tab opens on its first group's table, when it has one. */
export function openFirstGroupTable(kind) {
    const src = sources.get(kind);
    if (src && src.landing) return src.keys().length ? openGroupTable(kind, LANDING) : false;
    const first = src?.keys()[0];
    return first != null ? openGroupTable(kind, first) : false;
}

// The view on screen is not the table: it is not open any more.
onViewShown(id => { if (id !== 'group-table-view') open = null; });

/** Sets an item page's static back link (history_session.html's #history-back) to a group, or hides it for an item that has none. */
export function setBackLink(id, kind, group) {
    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = !group;
    if (!group) return;
    el.setAttribute('data-on-click', 'sgroup-open'); // a caller (a job's run) may have pointed it somewhere else for one visit
    el.dataset.kind = kind; el.dataset.group = group.key;
    el.textContent = `\u2190 ${group.label}`;
}

registerActions({
    'sgroup-open': el => {
        const kind = textOf(el.dataset.kind), key = textOf(el.dataset.group); if (!kind || !key) return;
        const open = () => { if (!openGroupTable(kind, key, { focus: true })) sources.get(kind)?.showList?.(); };
        // A chat opened by a link or a reload says "<- folder" before the Inbox module that registers its source has loaded (#8817): the press waits for it, not for a second press.
        if (!sources.has(kind) && LAZY_SOURCES[kind]) importOnce(LAZY_SOURCES[kind]).then(open, () => {}); else open();
    }, // a group that has gone (a filter, a fold of the list) leaves for the tab's own page
    'sgroup-chevron': (el, event) => { event.stopPropagation(); const kind = textOf(el.dataset.kind), key = textOf(el.dataset.group); if (kind && key) toggleGroupFold(kind, key); },
    'sgroup-key': (el, event) => {
        if (event.target !== el || (event.key !== 'Enter' && event.key !== ' ')) return;
        event.preventDefault();
        const kind = textOf(el.dataset.kind), key = textOf(el.dataset.group);
        if (kind && key) openGroupTable(kind, key, { focus: true });
    },
    // The page's search is the sidebar's: its text goes into the sidebar's field and that field's own handler runs (the list and the table follow).
    'sgroup-search': el => { const target = document.getElementById(textOf(el.dataset.search)); if (!target || target.value === el.value) return; target.value = el.value; target.dispatchEvent(new Event('input', { bubbles: true })); },
    'gt-menu-toggle': async el => { (await importOnce('./menu_button.js')).toggleMenu(el); },
    'sgroup-list': el => { const kind = textOf(el.dataset.kind); open = null; sources.get(kind)?.showList?.(); },
});

// A choice in the page toolbar's More menu closes the menu (the action itself runs from its own attribute).
document.addEventListener('click', e => { if (e.target instanceof Element && e.target.closest('.gt-menu [role="menuitem"]')) importOnce('./menu_button.js').then(m => m.closeMenus(), () => {}); });
