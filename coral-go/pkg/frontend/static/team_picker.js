/* One team picker for every place a person chooses a team (task #26578, the Operator: "all of our select team views get very hard to use very quickly. We should show the most recent and active as well as have some
 * search feature"). A search box on top (focused when it opens; words in any order), then Active (a team with an awake agent or a message in the last day, newest first), Recent (the teams this person picked or opened
 * lately) and All (A-Z; asleep teams are labelled there). The current team is marked; a row shows the team's name, never a raw board id, and a small state dot. Keyboard: type to filter, the arrows, Enter, Esc (Esc closes
 * only the picker: it stops there, task #26573). A phone gets a sheet with the search on top.
 * enhanceTeamSelect(select) puts this on a native <select> that stays in the page, hidden, as the one value holder: every handler, form read and test that reads or sets the select keeps working. Loaded lazily by the
 * pages that pick a team, so the start path carries none of it. */
import { loadStyles } from './lazy_styles.js';
import { browserLocal } from './safe_storage.js';
import { state } from './state.js';
import { keyLabel, sessionTeamKey } from './server_base.js';
import { importOnce, loadedModule } from './import_once.js';

await loadStyles('team_picker.css');
// The Agents list's own Active/Asleep rule (task #26576). Its module comes through the loader once a picker is on a page (enhanceTeamSelect); until then the same two lines stand in, so importing this file starts nothing.
let AT = loadedModule('./active_teams.js');
const newest = list => (AT?.newest || (l => Math.max(0, ...l.map(s => Date.parse(s.last_message?.at) || 0))))(list);
const asleepOnly = list => (AT?.asleepOnly || (l => l.every(s => s.sleeping) && !l.some(s => Number(s.board_unread) > 0)))(list);

const RECENT_KEY = 'coral-team-picks', RECENT_MAX = 5, DAY = 24 * 3600 * 1000;
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const words = q => q.toLowerCase().split(/\s+/).filter(Boolean);
const isPhone = () => innerWidth < 640;

const recentKeys = () => { try { const v = JSON.parse(browserLocal.get(RECENT_KEY) || '[]'); return Array.isArray(v) ? v.filter(k => typeof k === 'string') : []; } catch { return []; } };
export function rememberTeam(key) { if (key) browserLocal.set(RECENT_KEY, JSON.stringify([key, ...recentKeys().filter(k => k !== key)].slice(0, 20))); }

const liveSessions = () => { try { return (window._coralGetLiveSessions || window.parent?._coralGetLiveSessions)?.() || state.liveSessions || []; } catch { return state.liveSessions || []; } };

/** What the list knows of a team: its agents (none: the team has no agent in the live list), whether any is awake, and its newest message. */
function teamFacts(key, sessions) {
    const mine = sessions.filter(s => s && s.board_project && (s.board_project === key || sessionTeamKey(s) === key));
    return { known: mine.length > 0, awake: mine.some(s => !s.sleeping), newest: newest(mine), asleepOnly: mine.length > 0 && asleepOnly(mine) };
}

/** Rows to draw: {key, label, kind: awake | asleep | idle, section}; items are {key, label, placeholder?}. Pure: the sections and their order. */
export function arrange(items, query = '', now = Date.now(), sessions = liveSessions(), recent = recentKeys(), current = null) {
    const ws = words(query);
    const rows = items.map(it => {
        const f = teamFacts(it.key, sessions);
        const active = f.known && (f.awake || (f.newest && now - f.newest < DAY));
        return { ...it, kind: !f.known ? 'idle' : f.awake ? 'awake' : 'asleep', active, newest: f.newest, current: it.key === current };
    });
    const place = rows.filter(r => r.placeholder), teams = rows.filter(r => !r.placeholder);
    const match = r => ws.every(w => r.label.toLowerCase().includes(w) || r.key.toLowerCase().includes(w));
    const found = teams.filter(match);
    const byNewest = (a, b) => (b.newest - a.newest) || a.label.localeCompare(b.label);
    if (ws.length) { // a search is one list: the active ones first, then the rest A-Z
        return [{ section: '', rows: [...place.filter(match), ...found.filter(r => r.active).sort(byNewest), ...found.filter(r => !r.active).sort((a, b) => a.label.localeCompare(b.label))] }].filter(g => g.rows.length);
    }
    const active = teams.filter(r => r.active).sort(byNewest);
    const taken = new Set(active.map(r => r.key));
    const recents = recent.map(k => teams.find(r => r.key === k)).filter(r => r && !taken.has(r.key)).slice(0, RECENT_MAX);
    recents.forEach(r => taken.add(r.key));
    const all = teams.filter(r => !taken.has(r.key)).sort((a, b) => a.label.localeCompare(b.label));
    return [{ section: '', rows: place }, { section: 'Active', rows: active }, { section: 'Recent', rows: recents }, { section: 'All', rows: all }].filter(g => g.rows.length);
}

let open = null; // the picker on screen: { close }

/** Open the picker under (or, on a phone, as a sheet over) the anchor element. items: [{key, label, placeholder?}]; onPick(key) when a row is chosen. */
export function openTeamPicker({ anchor, items, current = null, onPick, title = 'Team' }) {
    if (open) open.close();
    const scrim = make('div', 'team-picker-scrim'), box = make('div', 'team-picker');
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', `Choose a ${title.toLowerCase()}`);
    const search = make('input', 'team-picker-find field'); search.type = 'search'; search.placeholder = 'Search teams'; search.autocomplete = 'off'; search.setAttribute('aria-label', 'Search teams');
    const list = make('div', 'team-picker-list'); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Teams');
    box.append(search, list);
    const host = anchor?.closest('dialog, [role="dialog"]') || document.body; // a modal <dialog> is in the top layer: the picker opens inside it, or it would be behind it
    host.append(scrim, box);
    const rowEls = () => [...list.querySelectorAll('.team-picker-row')];
    let closed = false;
    const close = (refocus = true) => {
        if (closed) return; closed = true; open = null;
        document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onOutside, true);
        scrim.remove(); box.remove(); if (refocus && anchor?.isConnected) anchor.focus({ preventScroll: true });
    };
    const pick = key => { rememberTeam(key); close(); onPick(key); };
    const draw = () => {
        list.replaceChildren();
        const groups = arrange(items, search.value, Date.now(), liveSessions(), recentKeys(), current);
        if (!groups.length) list.append(make('div', 'team-picker-nomatch', 'No team matches'));
        for (const g of groups) {
            if (g.section) { const h = make('div', 'team-picker-section', g.section); h.setAttribute('role', 'presentation'); list.append(h); }
            for (const r of g.rows) {
                const b = make('button', `list-row team-picker-row${r.current ? ' is-current' : ''}`); b.type = 'button'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(!!r.current)); b.dataset.key = r.key; b.tabIndex = -1;
                if (!r.placeholder) b.append(make('span', `team-picker-dot ${r.kind}`));
                b.append(make('span', 'team-picker-name', r.label));
                if (!r.placeholder && r.kind === 'asleep' && !r.active) b.append(make('span', 'team-picker-tag chip chip-tag', 'Asleep'));
                if (r.current) { const c = make('span', 'team-picker-check material-icons', 'check'); c.setAttribute('aria-hidden', 'true'); b.append(c); }
                b.addEventListener('click', () => pick(r.key));
                list.append(b);
            }
        }
    };
    const move = d => { const r = rowEls(), i = r.indexOf(document.activeElement); r[Math.max(0, i + d)]?.focus(); };
    function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; } // Esc closes the picker only (task #26573)
        if (!box.contains(document.activeElement)) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); const r = rowEls(), i = r.indexOf(document.activeElement); (i < 0 ? r[0] : r[Math.min(i + 1, r.length - 1)])?.focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); const r = rowEls(); if (document.activeElement === r[0]) search.focus(); else move(-1); }
        else if (e.key === 'Enter' && document.activeElement === search) { e.preventDefault(); const first = rowEls()[0]; if (first) pick(first.dataset.key); }
        else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && document.activeElement !== search) search.focus(); // typing from a row goes to the search
    }
    const onOutside = e => { if (!box.contains(e.target) && e.target !== anchor && !anchor?.contains(e.target)) close(false); };
    search.addEventListener('input', draw);
    document.addEventListener('keydown', onKey, true); document.addEventListener('pointerdown', onOutside, true);
    scrim.addEventListener('click', () => close());
    draw();
    // placement: under the anchor, flipped above when there is no room; a phone's CSS makes it a bottom sheet
    if (!isPhone() && anchor) {
        const a = anchor.getBoundingClientRect(), w = Math.max(a.width, 280);
        box.style.minWidth = `${w}px`; box.style.left = `${Math.max(8, Math.min(a.left, innerWidth - w - 8))}px`;
        const room = innerHeight - a.bottom - 12, above = a.top - 12;
        if (room < 240 && above > room) { box.style.bottom = `${innerHeight - a.top + 4}px`; box.style.maxHeight = `${Math.min(420, above)}px`; } else { box.style.top = `${a.bottom + 4}px`; box.style.maxHeight = `${Math.min(420, room)}px`; }
    }
    search.focus();
    open = { close };
    return { close };
}

/** Put the picker on a native team <select>: it stays in the page, hidden, as the value holder (its options, value and change event are what every caller already uses); a button shows the chosen team and opens the picker. */
export function enhanceTeamSelect(select, { title = 'Team' } = {}) {
    if (!select || select.dataset.teamPicker) return select?.nextElementSibling;
    if (/jsdom/i.test(globalThis.navigator?.userAgent || '')) return null; // the node tests' DOM has no layout or real select: the plain select stays (as lazy_styles.js leaves out its sheets there)
    select.dataset.teamPicker = '1';
    if (!AT) importOnce('./active_teams.js').then(m => { AT = m; }, () => {});
    const btn = make('button', `team-picker-trigger field ${select.className}`.trim()); btn.type = 'button'; btn.setAttribute('aria-haspopup', 'dialog');
    const caret = make('span', 'team-picker-caret material-icons', 'expand_more'); caret.setAttribute('aria-hidden', 'true');
    const text = make('span', 'team-picker-trigger-text');
    btn.append(text, caret);
    select.classList.add('team-picker-native'); select.tabIndex = -1; select.setAttribute('aria-hidden', 'true'); select.inert = true; // the value holder only: out of the Tab order and the accessibility tree for good (the censuses skip an inert control)
    select.after(btn);
    const names = () => [...select.options].map(o => ({ key: o.value, label: o.value && (!o.textContent.trim() || o.textContent.trim() === o.value) ? keyLabel(o.value) : o.textContent.trim(), placeholder: !o.value || o.value.startsWith('__'), disabled: o.disabled }));
    const sync = () => {
        const o = select.selectedOptions[0], label = o ? (o.value && (!o.textContent.trim() || o.textContent.trim() === o.value) ? keyLabel(o.value) : o.textContent.trim()) : '';
        // Live refreshes reapply the same selection. Keep the existing text node (#26757).
        const caption = label || `Choose a ${title.toLowerCase()}`;
        if (text.textContent !== caption) text.textContent = caption;
        btn.disabled = select.disabled;
        const lab = select.labels?.[0]?.textContent.trim() || select.getAttribute('aria-label') || title;
        btn.setAttribute('aria-label', `${lab}: ${label || 'none chosen'}`);
        btn.classList.toggle('is-empty', !select.value);
    };
    // a script that sets .value (the pages restore a saved team that way) does not fire a change event: the button follows it
    try {
        const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
        Object.defineProperty(select, 'value', { configurable: true, get() { return desc.get.call(this); }, set(v) { desc.set.call(this, v); sync(); } });
        select.focus = (...a) => btn.focus(...a);
    } catch { /* a DOM without the real element (a node test's) keeps the button following the change event */ }
    new MutationObserver(sync).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'label'], characterData: true });
    select.addEventListener('change', sync);
    btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const items = names().filter(i => !i.disabled || i.key === select.value);
        openTeamPicker({ anchor: btn, items, current: select.value, title, onPick: key => { if (select.value !== key) { select.value = key; select.dispatchEvent(new Event('change', { bubbles: true })); } } });
    });
    sync();
    return btn;
}

/** The team selects of a list bar (list_bar.js; their ids end in -team): each gets the picker. Called by the page that draws the bar, so the picker stays out of the start path. */
export function enhanceTeamSelects(root) { for (const s of root?.querySelectorAll?.('select[id$="-team"]') || []) enhanceTeamSelect(s); }
