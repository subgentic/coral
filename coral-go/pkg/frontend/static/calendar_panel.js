/* The month of a list's Calendar (task #25813, the Operator's mock v2 on goal #415), loaded on the first open (calendar_button.js). A grid of six weeks, Monday first: each day has its number and up to
 * three dots for how many of the list's items it holds ("+4" beyond three, a number from ten), today a ring, the picked day filled; days with nothing are quiet. Pick a day, drag across days, Shift and
 * click the last day, or press Today, This week, This month: the list is cut to those days (opts.pick), the dots follow the list's other filters (opts.read, one request per month).
 * Keyboard (the mock's section 6): arrows move a day or a week (the grid turns to the next month at its edge), Shift and arrows stretch the pick, PageUp/PageDown the month, Home today, Enter picks and goes
 * to the list's first row, Esc closes the calendar (the date stays). The grid is one Tab stop; a day is heard as "Tuesday 8 December, 7 chats". */
import { importOnce } from './import_once.js';
const D = await importOnce('./cal_days.js');

let seq = 0;
const WEEK = [['Mon', 'M'], ['Tue', 'T'], ['Wed', 'W'], ['Thu', 'T'], ['Fri', 'F'], ['Sat', 'S'], ['Sun', 'S']];
const COMMIT_MS = 250; // Shift and arrows: the stretched pick is sent when the keys rest, not at every step

function make(tag, className, text) { const n = document.createElement(tag); if (className) n.className = className; if (text != null) n.textContent = text; return n; }
function iconButton(className, label, glyph) { const b = make('button', `btn btn-quiet btn-icon ${className}`, glyph); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label; return b; }

export function calendarPanel(opts) {
    const id = `cal-panel-${++seq}`, plural = opts.plural || `${opts.noun}s`;
    const today = () => D.dayKey(new Date());
    let range = opts.range(), month = D.monthOf(range?.from || range?.to || today()), focus = range?.from || range?.to || today();
    let anchor = null, preview = null, commitTimer = 0, dragging = false, moved = false, readSeq = 0;
    const counts = new Map(); // month -> { day: n }; emptied by refresh()

    const node = make('section', 'cal-panel'); node.id = id; node.hidden = true;
    node.setAttribute('aria-label', `Calendar of ${plural}`);
    const head = make('div', 'cal-head');
    const prev = iconButton('cal-prev', 'Previous month', '‹'), next = iconButton('cal-next', 'Next month', '›'), close = iconButton('cal-close', 'Close the calendar', '✕');
    const title = make('h3', 'cal-title'); title.id = `${id}-title`; title.setAttribute('aria-live', 'polite');
    head.append(prev, title, next, close);
    const weekdays = make('div', 'cal-weekdays'); weekdays.setAttribute('aria-hidden', 'true');
    for (const [long, short] of WEEK) { const w = make('span', 'cal-weekday'); w.append(make('span', 'cal-weekday-long', long), make('span', 'cal-weekday-short', short)); weekdays.append(w); }
    const grid = make('div', 'cal-grid'); grid.setAttribute('role', 'grid'); grid.setAttribute('aria-labelledby', title.id);
    const quick = make('div', 'cal-quick');
    const quickBtn = (label, run) => { const b = make('button', 'btn btn-small cal-quick-btn', label); b.type = 'button'; b.addEventListener('click', run); quick.append(b); return b; };
    quickBtn('Today', () => pickRange(D.rangeOf(today()), today()));
    quickBtn('This week', () => { const s = D.weekStart(today()); pickRange(D.rangeOf(s, D.addDays(s, 6)), today()); });
    quickBtn('This month', () => { const m = D.monthOf(today()); pickRange(D.rangeOf(D.monthStart(m), D.monthEnd(m)), today()); });
    const legend = make('div', 'cal-legend');
    const dotLine = make('span', 'cal-legend-item'); dotLine.append(make('span', 'cal-dot'), ` one dot = one ${opts.noun}`);
    const moreLine = make('span', 'cal-legend-item'); moreLine.append(make('span', 'cal-more', '+4'), ' more than three');
    const countLine = make('span', 'cal-legend-item cal-legend-count'); countLine.append(make('span', 'cal-count', '58'), ' a count when there are ten or more'); countLine.hidden = true;
    legend.append(dotLine, moreLine, countLine);
    node.append(head, weekdays, grid, quick, legend);

    const cellOf = day => grid.querySelector(`[data-day="${day}"]`);
    const shown = () => preview || range;
    function paintDay(btn, n) {
        const day = btn.dataset.day, r = shown(), m = D.marks(n);
        const marksEl = btn.querySelector('.cal-marks'); marksEl.replaceChildren();
        for (let i = 0; i < m.dots; i++) marksEl.append(make('span', 'cal-dot'));
        if (m.more) marksEl.append(make('span', 'cal-more', `+${m.more}`));
        if (m.count) marksEl.append(make('span', 'cal-count', String(m.count)));
        btn.classList.toggle('is-empty', !n);
        btn.classList.toggle('is-today', day === today());
        btn.classList.toggle('in-range', D.inRange(day, r) && r.from !== r.to);
        btn.classList.toggle('is-picked', !!r && !!day && (day === r.from || day === r.to));
        btn.parentNode.setAttribute('aria-selected', String(D.inRange(day, r)));
        if (day === today()) btn.setAttribute('aria-current', 'date'); else btn.removeAttribute('aria-current');
        btn.setAttribute('aria-label', `${D.longDay(day)}, ${D.counted(n, opts.noun, plural)}`);
        btn.tabIndex = day === focus ? 0 : -1;
    }
    function paint() {
        const days = counts.get(month) || {};
        for (const btn of grid.querySelectorAll('.cal-day')) paintDay(btn, Number(days[btn.dataset.day]) || 0);
        countLine.hidden = !Object.values(days).some(n => n >= 10);
    }
    function build() {
        title.textContent = D.monthWords(month);
        if (D.monthOf(focus) !== month) focus = D.monthOf(today()) === month ? today() : D.monthStart(month);
        grid.replaceChildren(...D.monthGrid(month).map(week => {
            const row = make('div', 'cal-week'); row.setAttribute('role', 'row');
            for (const { day, inMonth } of week) {
                const cell = make('div', 'cal-cell'); cell.setAttribute('role', 'gridcell');
                const b = make('button', `cal-day${inMonth ? '' : ' is-out'}`); b.type = 'button'; b.dataset.day = day;
                b.append(make('span', 'cal-num', String(D.dateOf(day).getDate())), make('span', 'cal-marks'));
                cell.append(b); row.append(cell);
            }
            return row;
        }));
        paint();
        read();
    }
    async function read(force = false) {
        if (counts.has(month) && !force) return;
        const m = month, mine = ++readSeq;
        let days = {};
        try { const got = await opts.read(m, D.browserZone()); days = (got && got.days) || {}; } catch { /* no dots: the list itself still works */ }
        if (mine !== readSeq) return;
        counts.set(m, days);
        if (m === month) paint();
    }
    function show(m) { if (m !== month) { month = m; build(); } }
    function moveFocus(day, { take = true } = {}) {
        focus = day;
        if (D.monthOf(day) !== month) show(D.monthOf(day)); else paint();
        if (take) cellOf(day)?.focus();
    }
    function pickRange(r, focusDay = r?.from) {
        clearTimeout(commitTimer); commitTimer = 0;
        preview = null; range = r;
        if (focusDay) { focus = focusDay; if (D.monthOf(focusDay) !== month) { month = D.monthOf(focusDay); build(); } }
        paint();
        opts.pick(r);
    }
    const stretchTo = day => { anchor = anchor || focus; /* the day the keyboard was on when Shift began */ preview = D.rangeOf(anchor, day); moveFocus(day); clearTimeout(commitTimer); commitTimer = setTimeout(() => pickRange(preview, day), COMMIT_MS); };

    grid.addEventListener('keydown', e => {
        const day = e.target.closest?.('.cal-day')?.dataset.day; if (!day) return;
        const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
        if (step) { e.preventDefault(); const to = D.addDays(day, step); if (e.shiftKey) stretchTo(to); else { anchor = null; moveFocus(to); } return; }
        if (e.key === 'PageUp' || e.key === 'PageDown') {
            e.preventDefault(); const m = D.addMonths(D.monthOf(day), e.key === 'PageUp' ? -1 : 1), d = Math.min(D.dateOf(day).getDate(), D.dateOf(D.monthEnd(m)).getDate());
            moveFocus(`${m}-${String(d).padStart(2, '0')}`); return;
        }
        if (e.key === 'Home') { e.preventDefault(); moveFocus(today()); return; }
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault(); if (e.repeat) return;
            pickRange(commitTimer ? preview : D.rangeOf(day), day); anchor = null;
            if (e.key === 'Enter') opts.focusList?.();
            return;
        }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); opts.close(); }
    });
    grid.addEventListener('focusin', e => { const d = e.target.closest?.('.cal-day')?.dataset.day; if (d && d !== focus) { focus = d; paint(); } });
    // the mouse: press on a day and drag across days, or Shift and click the last day
    grid.addEventListener('pointerdown', e => {
        const day = e.target.closest?.('.cal-day')?.dataset.day; if (!day || e.button !== 0) return;
        if (e.shiftKey && range) { e.preventDefault(); pickRange(D.rangeOf(range.from === range.to ? range.from : anchor || range.from, day), day); return; }
        anchor = day; dragging = true; moved = false; preview = D.rangeOf(day); focus = day; paint();
    });
    grid.addEventListener('pointerover', e => {
        if (!dragging) return; const day = e.target.closest?.('.cal-day')?.dataset.day; if (!day || (preview && preview.from === D.rangeOf(anchor, day).from && preview.to === D.rangeOf(anchor, day).to)) return;
        moved = true; preview = D.rangeOf(anchor, day); paint();
    });
    const up = () => { if (!dragging) return; dragging = false; const r = preview; anchor = moved ? null : anchor; if (r) pickRange(r, focus); };
    document.addEventListener('pointerup', up);
    grid.addEventListener('click', e => { if (e.detail === 0) { const day = e.target.closest?.('.cal-day')?.dataset.day; if (day) pickRange(D.rangeOf(day), day); } }); // a click with no pointer (a screen reader's): pick the day
    prev.addEventListener('click', () => show(D.addMonths(month, -1)));
    next.addEventListener('click', () => show(D.addMonths(month, 1)));
    close.addEventListener('click', () => opts.close());

    build();
    return {
        node,
        show() { node.hidden = false; this.sync(); },
        hide() { node.hidden = true; },
        /** The days the list's filter holds now (a chip removed, Clear): the grid follows; the month stays where the person left it unless the pick is elsewhere. */
        sync() {
            const r = opts.range();
            if (!preview && JSON.stringify(r) !== JSON.stringify(range)) { range = r; const at = r && (r.from || r.to); if (at && D.monthOf(r.from || at) !== month && D.monthOf(r.to || at) !== month) { month = D.monthOf(at); focus = at; build(); return; } }
            paint();
        },
        refresh() { counts.clear(); read(true); },
        focusDay() { (cellOf(focus) || grid.querySelector('.cal-day[tabindex="0"]'))?.focus(); },
        dispose() { document.removeEventListener('pointerup', up); clearTimeout(commitTimer); node.remove(); },
    };
}
