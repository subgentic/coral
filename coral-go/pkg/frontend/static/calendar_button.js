/* The Calendar button of a list's search and filter bar (task #25813, the Operator's mock v2 on goal #415): one button beside Filters that opens a month next to the list (above it on a phone). The
 * calendar is a filter, not a second view: a picked day or range is the list's own date filter (its chip reads "Date: Tue 8 Dec"), the rows, search, Filters and Sort stay as they are. Coral remembers
 * per list whether the calendar was left open. This module is the button and the open/closed state only, loaded with the list's toolbar; the month itself (calendar_panel.js) loads on the first open.
 *
 *   const cal = attachCalendar(bar, { key, noun, plural, range: () => ({ from, to }) | null, pick: range => ..., read: (month, tz) => Promise<{ days }>, container: () => the list's box,
 *                                     after: () => the bar's node when it is in that box, focusList: () => the first row takes the focus })
 *   opts.toggled(open)  optional: the month was shown or put away (a list that lays its columns out for the narrower width beside it draws again)
 *   cal.sync()     after the owner drew its list: the button's mark, the panel's picked days, the panel put back beside the list
 *   cal.refresh()  the list's other filters changed: the month's dots are read again */
import { importOnce } from './import_once.js';
import { browserLocal } from './safe_storage.js';
import { DESKTOP_QUERY } from './phone_layout.js';
const { dateChip } = await importOnce('./cal_days.js');
const { loadStyles } = await importOnce('./lazy_styles.js');
await loadStyles('calendar_filter.css');

const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
const openKey = key => `coral-calendar-open:${key}`;

/** A list's date filter ({ from, to }, days, either end may be open) as the Calendar's range, or null when no date is on. */
export function rangeOf(f) { return f && (f.from || f.to) ? { from: f.from || '', to: f.to || '' } : null; }

/** The one quiet line of a list that has nothing on the picked days, with Clear the date (the mock's empty day): "No chats on this day." */
export function emptyNote(opts) {
    const r = opts.range(), one = r && r.from === r.to;
    const box = document.createElement('p'); box.className = 'cal-empty';
    box.append(`No ${opts.plural || opts.noun + 's'} on ${one ? 'this day' : 'these days'}. `);
    const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'btn-link cal-empty-clear'; clear.textContent = 'Clear the date';
    clear.addEventListener('click', () => opts.pick(null));
    box.append(clear);
    return box;
}

export function attachCalendar(bar, opts) {
    const row = bar.node.querySelector('.list-bar-search-row');
    const btn = document.createElement('button'); btn.type = 'button';
    btn.className = 'btn btn-quiet btn-small sidebar-collapse-btn list-bar-calendar';
    btn.innerHTML = ICON; // fixed markup; the words below are text
    const text = document.createElement('span'); text.className = 'list-bar-calendar-text'; text.textContent = 'Calendar';
    const mark = document.createElement('span'); mark.className = 'list-bar-calendar-mark'; mark.hidden = true; mark.setAttribute('aria-hidden', 'true');
    btn.append(text, mark);
    // the date as a line of its own under the bar, where the bar has no room for its chips (a phone: the mock's "Date: Tue 8 Dec ✕  Clear" above the month); the wide bar has the chip in its row
    const line = document.createElement('div'); line.className = 'list-bar-calendar-line'; line.hidden = true;
    const lineChip = document.createElement('button'); lineChip.type = 'button'; lineChip.className = 'list-bar-calendar-chip'; // its own classes: a list's chips (.list-bar-chip) are the filters' row
    const lineText = document.createElement('span'); lineText.className = 'list-bar-calendar-chip-text'; const lineX = document.createElement('span'); lineX.className = 'list-bar-calendar-chip-x'; lineX.textContent = '×';
    lineChip.append(lineText, lineX);
    const lineClear = document.createElement('button'); lineClear.type = 'button'; lineClear.className = 'cal-empty-clear list-bar-calendar-clear'; lineClear.textContent = 'Clear';
    lineChip.addEventListener('click', () => pickNow(null)); lineClear.addEventListener('click', () => pickNow(null));
    line.append(lineChip, lineClear);
    btn.setAttribute('aria-expanded', 'false');
    // beside Filters, as the mock draws it: after the Filters button, before the folder's own pills and icons
    const putButton = () => { const after = row.querySelector(':scope > .list-bar-toggle'); if (after) after.after(btn); else row.append(btn); if (line.previousElementSibling !== row) row.after(line); };
    const misplaced = () => { const after = row.querySelector(':scope > .list-bar-toggle'); return after ? after.nextElementSibling !== btn : btn.parentNode !== row; };
    putButton();
    let panel = null, loading = null, open = false, box = null;
    // the month goes first in the list's box, which lays the two out side by side while it is open (a class, not a :has() rule: #7671)
    const place = () => {
        const c = opts.container();
        if (box && box !== c) box.classList.remove('cal-split');
        box = c; if (!c) return;
        c.classList.toggle('cal-split', open && !!panel);
        if (!panel) return; // shut, the month stays in the box, hidden: the button's aria-controls names it, and a list drawn again under it must not drop it
        const lead = opts.after?.(); // the bar, where it is in the same box: the month goes under it, the bar spans both columns
        if (lead && lead.parentNode === c) { if (lead.nextSibling !== panel.node) lead.after(panel.node); } else if (c.firstChild !== panel.node) c.prepend(panel.node);
        float();
    };
    // a desktop: the month floats under the button (under the date line when one shows), over the list; a phone keeps it above the rows
    const win = typeof window !== 'undefined' && typeof window.addEventListener === 'function' ? window : null; // a page; a test's bare document has no window
    const wide = typeof globalThis.matchMedia === 'function' ? globalThis.matchMedia(DESKTOP_QUERY) : { matches: false, addEventListener() {}, removeEventListener() {} };
    // a desktop: the month floats over the left sidebar (the Inbox's folders, a team page's team list), its width, level with the Calendar's row, so the
    // list stays in view (the Operator on the side-by-side v4); with the sidebar shut or too narrow, under the button. A phone: in the list's box (place()).
    const float = () => {
        if (!panel) return;
        const on = open && wide.matches, s = panel.node.style; panel.node.classList.toggle('cal-floating', on);
        if (!on) { s.top = s.left = s.maxHeight = s.width = ''; return; }
        const b = btn.getBoundingClientRect();
        const side = [...document.querySelectorAll('aside.sidebar')].map(e => e.getBoundingClientRect()).find(r => r.width >= 260 && r.height > 0 && r.left >= 0 && r.right <= b.left);
        let top, left;
        if (side) { s.width = Math.round(side.width - 16) + 'px'; top = Math.round(Math.max(side.top + 8, b.top)); left = Math.round(side.left + 8); }
        else {
            s.width = '';
            const under = line.hidden ? b.bottom : Math.max(b.bottom, line.getBoundingClientRect().bottom), w = panel.node.offsetWidth;
            top = Math.round(under + 6); left = b.left; if (left + w > innerWidth - 16) left = b.right - w; left = Math.round(Math.max(16, Math.min(left, innerWidth - w - 16)));
        }
        s.top = top + 'px'; s.left = left + 'px'; s.maxHeight = Math.max(200, innerHeight - top - 8) + 'px';
        // an ancestor with a transform or a filter (Activity's pane) is the fixed panel's box, not the window: move it by what it landed off by
        const r = panel.node.getBoundingClientRect(), dx = left - Math.round(r.left), dy = top - Math.round(r.top);
        if (dx || dy) { s.left = left + dx + 'px'; s.top = top + dy + 'px'; }
    };
    let floatFrame = 0;
    const refloat = () => { if (!open || !panel || floatFrame || !win) return; floatFrame = requestAnimationFrame(() => { floatFrame = 0; float(); }); };
    // a click outside the floating month, its button and its date line puts it away (Esc and its × do too)
    const outside = e => {
        if (!open || !panel || !wide.matches) return;
        const t = e.target; if (!(t instanceof Node) || panel.node.contains(t) || btn.contains(t) || line.contains(t) || !t.isConnected) return;
        setOpen(false);
    };
    win?.addEventListener('resize', refloat); win?.addEventListener('scroll', refloat, true); wide.addEventListener('change', refloat); document.addEventListener('pointerdown', outside, true);
    // the sidebar shut or opened (its rail button) moves the month's spot without a window resize
    const sideWatch = win && typeof ResizeObserver === 'function' ? new ResizeObserver(refloat) : null; document.querySelectorAll('aside.sidebar').forEach(e => sideWatch?.observe(e));
    // every pick (a day, the chip, Clear) goes to the list's own filter, and the button, the date line and the month say it at once, before the list is drawn again
    const pickNow = r => { opts.pick(r); words(); panel?.sync(); refloat(); };
    const words = () => {
        const r = opts.range(), on = !!r;
        line.hidden = !on; row.classList.toggle('cal-date-on', on); lineText.textContent = on ? dateChip(r.from, r.to) : ''; lineChip.setAttribute('aria-label', `Remove filter: ${lineText.textContent}`);
        mark.hidden = !on || open;
        btn.classList.toggle('active', open);
        const name = on && !open ? 'Calendar, a date is on' : 'Calendar';
        btn.setAttribute('aria-label', name); btn.title = name;
        btn.setAttribute('aria-expanded', String(open));
    };
    // Enter on a day: the list is read and drawn again for the new days, so its first row takes the keyboard once that drawing has settled (a row focused before it would be replaced)
    let settleWatch = null;
    const focusAfterDraw = () => {
        settleWatch?.(); const c = opts.container(); if (!c) return;
        let quiet = 0;
        const stop = () => { mo.disconnect(); clearTimeout(quiet); clearTimeout(cap); settleWatch = null; };
        const mo = new MutationObserver(list => { if (list.every(r => panel?.node.contains(r.target))) return; clearTimeout(quiet); quiet = setTimeout(() => { if (opts.focusList?.()) stop(); }, 150); });
        mo.observe(c, { childList: true, subtree: true });
        const cap = setTimeout(() => { opts.focusList?.(); stop(); }, 3000);
        settleWatch = stop;
    };
    const load = () => loading || (loading = importOnce('./calendar_panel.js').then(m => {
        panel = m.calendarPanel({ ...opts, pick: pickNow, focusList: focusAfterDraw, close: () => setOpen(false, { focusButton: true }) });
        btn.setAttribute('aria-controls', panel.node.id);
        return panel;
    }));
    async function setOpen(next, { focusButton = false, focusGrid = false, remember = true } = {}) {
        open = next;
        if (remember) { if (open) browserLocal.set(openKey(opts.key), '1'); else browserLocal.remove(openKey(opts.key)); }
        words();
        if (open) { const p = await load(); if (!open) return; place(); p.show(); opts.toggled?.(true); if (focusGrid) p.focusDay(); }
        else if (panel) { panel.hide(); place(); opts.toggled?.(false); if (focusButton) btn.focus(); }
    }
    btn.addEventListener('click', () => setOpen(!open, { focusGrid: !open }));
    // the list's rows: Esc goes back to the day in the grid (the mock's keyboard: "Esc from the list back to the day in the grid")
    // (capture: the page's own Esc, back to the tabs, must not take it first; only a key on the list's rows, not in a field, a menu or a dialog)
    const back = e => {
        if (e.key !== 'Escape' || !open || !panel || e.defaultPrevented) return;
        const t = e.target, c = opts.container();
        if (!c || !c.contains(t) || panel.node.contains(t) || bar.node.contains(t) || t.closest('input, textarea, select, [role=dialog], .menu')) return;
        e.preventDefault(); e.stopPropagation(); panel.focusDay();
    };
    document.addEventListener('keydown', back, true);
    if (browserLocal.get(openKey(opts.key)) === '1') setOpen(true, { remember: false });
    words();
    return {
        button: btn,
        isOpen: () => open,
        setOpen,
        /** After the owner drew: the button where the bar put its controls again, the mark, and the panel beside the list with the days the filter holds. */
        sync() { if (misplaced() || line.previousElementSibling !== row) putButton(); words(); place(); if (open && panel) panel.sync(); refloat(); }, // the list drew: the bar may have moved under the month
        /** The list's other filters changed: the dots follow them. */
        refresh() { panel?.refresh(); },
        /** The one quiet line of a list that has nothing on the picked days, with Clear the date (the mock's empty day). */
        emptyNote: () => emptyNote({ ...opts, pick: pickNow }),
        dispose() { document.removeEventListener('keydown', back, true); win?.removeEventListener('resize', refloat); win?.removeEventListener('scroll', refloat, true); wide.removeEventListener('change', refloat); document.removeEventListener('pointerdown', outside, true); if (floatFrame) cancelAnimationFrame(floatFrame); sideWatch?.disconnect(); panel?.dispose(); btn.remove(); line.remove(); },
    };
}
