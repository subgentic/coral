/* A list in Calendar mode (task #25870, the Operator's mock v2 on goal #415): while a list's Calendar is open or a date is on, its rows are the mock's day list, the same on every list. A heading per
 * day ("Today", "Yesterday", "Tuesday, 8 December") with that day's count at its right ("7 chats"), then one line per item: the title (the room that is left), who (the agent), one more fact (the
 * team, the decision, the version) and the time of day, 24-hour as the mock writes it ("08:52"). In a narrow list (a phone) the title and the time are the first line and who · fact the second.
 * Loaded by the lists only once a Calendar is used (lazy, with calendar_filter.css, which holds its styles); a list draws its own rows until then.
 *
 *   dayList(items, { noun, plural, when(item) -> ms | Date | ISO, title(item), who(item), fact(item), open(item, row), key(item), label })
 *   -> the list's node: a <section> per day, each row a button that opens the item (its click, Enter and Space); the first row takes the keyboard when the Calendar hands it on */
import { importOnce } from './import_once.js';
import { tipIf } from './data_table.js';
const { dayKey } = await importOnce('./cal_days.js');

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = n => String(n).padStart(2, '0');
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const dateOf = v => { const d = v instanceof Date ? v : new Date(typeof v === 'number' ? v : Date.parse(v)); return Number.isFinite(d.getTime()) ? d : null; };

/** A day's heading words: Today, Yesterday, else "Tuesday, 8 December" (the year too when it is not this year's). */
export function dayWords(day, now = new Date()) {
    const [y, m, d] = day.split('-').map(Number), at = new Date(y, m - 1, d, 12);
    const todayKey = dayKey(now), yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12));
    if (day === todayKey) return 'Today';
    if (day === yesterday) return 'Yesterday';
    return `${WEEKDAYS[at.getDay()]}, ${d} ${MONTHS[m - 1]}${y === now.getFullYear() ? '' : ` ${y}`}`;
}
/** The time of day as the mock writes it: 24-hour, "08:52". */
export const timeWords = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function dayList(items, opts) {
    const now = new Date(), box = el('div', 'cal-days');
    if (opts.label) { box.setAttribute('role', 'region'); box.setAttribute('aria-label', opts.label); }
    const days = new Map(); // in the list's own order: a day's rows stay together under its first row's day
    for (const it of items) {
        const at = dateOf(opts.when(it)), day = at ? dayKey(at) : '';
        if (!days.has(day)) days.set(day, []);
        days.get(day).push([it, at]);
    }
    for (const [day, rows] of days) {
        const sec = el('section', 'cal-day-group');
        const head = el('h3', 'cal-day-head'), words = day ? dayWords(day, now) : 'No date', count = `${rows.length} ${rows.length === 1 ? opts.noun : opts.plural || `${opts.noun}s`}`;
        head.append(el('span', 'cal-day-name', words), el('span', 'cal-day-count', count));
        const ul = el('ul', 'cal-day-rows'); ul.setAttribute('aria-label', `${words}, ${count}`);
        for (const [it, at] of rows) {
            const li = el('li'), b = el('button', 'cal-row list-row'); b.type = 'button';
            const key = opts.key?.(it); if (key != null) b.dataset.key = String(key);
            const title = String(opts.title(it) || ''), who = String(opts.who?.(it) || ''), fact = String(opts.fact?.(it) || '');
            const t = el('span', 'cal-row-title', title); tipIf(t, title, () => t.scrollWidth > t.clientWidth); // whole on hover only while cut (#11566)
            const w = el('span', 'cal-row-who', who), f = el('span', 'cal-row-note', fact);
            const time = el('time', 'cal-row-time', at ? timeWords(at) : ''); if (at) time.dateTime = at.toISOString();
            const sub = el('span', 'cal-row-sub', [who, fact].filter(Boolean).join(' · ')); sub.setAttribute('aria-hidden', 'true'); // the phone's second line: the same words as the two cells
            b.append(t, w, f, time, sub);
            b.addEventListener('click', () => opts.open?.(it, b));
            li.append(b); ul.append(li);
        }
        sec.append(head, ul); box.append(sec);
    }
    return box;
}
