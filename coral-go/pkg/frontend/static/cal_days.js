/* The calendar filter's day arithmetic and words (task #25813, the Operator's mock v2 on goal #415), pure: no DOM, no clock of its own (today is passed in). A day is 'YYYY-MM-DD' in the
 * browser's time zone, a month 'YYYY-MM'; a range is { from, to } with from <= to, both days included, as the lists' from/to/tz query takes it (task #25812). */

const pad = n => String(n).padStart(2, '0');
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A Date's day in local time. */
export const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** A day's local-noon Date (noon: adding days never lands on the wrong side of a summer-time change). Null for anything that is not a real day. */
export function dateOf(day) {
    const m = DAY_RE.exec(String(day || '')); if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3], 12);
    return dayKey(d) === day ? d : null;
}
export const isDay = day => !!dateOf(day);
export const addDays = (day, n) => { const d = dateOf(day); d.setDate(d.getDate() + n); return dayKey(d); };
export const monthOf = day => String(day).slice(0, 7);
export function addMonths(month, n) { const [y, m] = month.split('-').map(Number); const d = new Date(y, m - 1 + n, 1, 12); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
/** Monday of the day's week (the weeks start on Monday, as the mock draws them). */
export const weekStart = day => addDays(day, -((dateOf(day).getDay() + 6) % 7));
export const monthStart = month => `${month}-01`;
export const monthEnd = month => addDays(monthStart(addMonths(month, 1)), -1);

/** The weeks of 7 days the month's grid shows, Monday first, as many as the month needs (four to six, as the mock draws December's five): each { day, inMonth }. */
export function monthGrid(month) {
    let day = weekStart(monthStart(month));
    const weeks = [], last = monthEnd(month);
    while (day <= last) { const week = []; for (let i = 0; i < 7; i++) { week.push({ day, inMonth: monthOf(day) === month }); day = addDays(day, 1); } weeks.push(week); }
    return weeks;
}

/** A clean range from two days in any order, or null. */
export function rangeOf(a, b = a) {
    if (!isDay(a) || !isDay(b)) return null;
    return a <= b ? { from: a, to: b } : { from: b, to: a };
}
/** Whether a day is in the range; an end left empty (a From field without a To) is open. */
export const inRange = (day, r) => !!r && (!!r.from || !!r.to) && (!r.from || day >= r.from) && (!r.to || day <= r.to);

/** How a day's count is drawn: up to three dots, three and "+N" beyond, a number from ten (the Activity frame of the mock: "a count when there are ten or more"). */
export function marks(n) {
    n = Math.max(0, Math.floor(Number(n) || 0));
    if (n >= 10) return { dots: 0, more: 0, count: n };
    return { dots: Math.min(n, 3), more: Math.max(0, n - 3), count: 0 };
}

/** "Tue 8 Dec": the chip's words for a day. */
export function shortDay(day) { const d = dateOf(day); return d ? `${WEEKDAYS[d.getDay()].slice(0, 3)} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}` : ''; }
/** "Tuesday 8 December": what a screen reader hears for a day, and the list's day heading words. */
export function longDay(day) { const d = dateOf(day); return d ? `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}` : ''; }
/** "December 2026". */
export function monthWords(month) { const [y, m] = month.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; }
/** The chip: "Date: Tue 8 Dec" or "Date: Mon 7 Dec to Sun 13 Dec"; an open end reads "from" or "until". */
export function dateChip(from, to) {
    if (from && to) return from === to ? `Date: ${shortDay(from)}` : `Date: ${shortDay(from)} to ${shortDay(to)}`;
    if (from) return `Date: from ${shortDay(from)}`;
    return to ? `Date: until ${shortDay(to)}` : '';
}
/** The word for n items: "1 chat", "7 chats". */
export const counted = (n, noun, plural = `${noun}s`) => `${n} ${n === 1 ? noun : plural}`;

/** The browser's time zone, sent as tz with every calendar read (UTC where the browser has none). */
export function browserZone() { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } }
