/* The Analytics page's one Period and Team (task #24395): the page bar's Period (Last 24 hours, 7, 14, 30 or 90 days, or a Custom range of days) and its Team drive every tab, and both are
 * remembered in this browser, so a tab switch or a reload keeps them. A Custom range is the person's own days: from is the first day's local midnight and to the midnight after the last day, sent as
 * RFC 3339 times with the person's offset, so the server names days in their zone. A stored value that is no longer valid falls back to Last 30 days. Pure apart from browserLocal: a node test pins it
 * (analytics_period.test.mjs). Lazy: cost_dashboard.js and the tabs load it with the page. */
import { browserLocal } from './safe_storage.js';

export const PERIODS = [['day', 'Last 24 hours'], ['week', 'Last 7 days'], ['fortnight', 'Last 14 days'], ['month', 'Last 30 days'], ['quarter', 'Last 90 days'], ['custom', 'Custom range']];
const DAYS = { day: 1, week: 7, fortnight: 14, month: 30, quarter: 90 };
export const PERIOD_KEY = 'coral-analytics-period';
export const TEAM_KEY = 'coral-analytics-team';
export const MAX_DAYS = 366; // the server takes a year and a day (analytics_window.go)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400000;
const pad = n => String(n).padStart(2, '0');

/** A local day as "2026-12-04". */
export const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parts = s => s.split('-').map(Number);
/** The local midnight that starts a day ("2026-12-04"), in ms. */
export const dayStart = s => { const [y, m, d] = parts(s); return new Date(y, m - 1, d).getTime(); };
/** The day after a day. */
export const nextDay = s => { const [y, m, d] = parts(s); return localDay(new Date(y, m - 1, d + 1)); };
const isDay = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && localDay(new Date(dayStart(s))) === s;
/** How many days a custom range covers, both ends counted. */
export const spanDays = (from, to) => Math.round((dayStart(nextDay(to)) - dayStart(from)) / DAY_MS);

/** Why a custom range cannot be used, in words for the page, or '' when it can: both days given, from on or before to, no day after today, at most a year. */
export function customProblem(from, to, today = localDay()) {
    if (!isDay(from) || !isDay(to)) return 'Choose a From and a To day.';
    if (from > to) return 'From must be on or before To.';
    if (to > today) return 'To cannot be after today.';
    if (spanDays(from, to) > MAX_DAYS) return 'A range is at most a year.';
    return '';
}

/** A period as stored or chosen, or null when it is not one: a preset's key, or custom with its two days. */
export function validPeriod(p, today = localDay()) {
    if (!p || typeof p !== 'object') return null;
    if (Object.hasOwn(DAYS, p.key)) return { key: p.key };
    if (p.key === 'custom' && !customProblem(p.from, p.to, today)) return { key: 'custom', from: p.from, to: p.to };
    return null;
}

let mem = null; // the choice when this browser keeps nothing (storage refused): it lasts until the page closes
/** The page's period: the one stored (every tab of the page and a reload read the same), else Last 24 hours. A stored value that is not valid any more (a removed choice, a day that is now wrong)
 *  is Last 30 days. */
export function period() {
    const raw = browserLocal.get(PERIOD_KEY);
    if (raw == null) return mem || { key: 'day' };
    let p = null;
    try { p = JSON.parse(raw); } catch { /* not ours: the fallback below */ }
    return validPeriod(p) || { key: 'month' };
}
/** Chooses a period and remembers it. False (nothing changes) when it is not a valid one. */
export function setPeriod(p) {
    const v = validPeriod(p);
    if (!v) return false;
    mem = v;
    browserLocal.set(PERIOD_KEY, JSON.stringify(v));
    return true;
}
/** A name for a period that changes when it does: the key, or custom with its days. */
export const periodSig = (p = period()) => (p.key === 'custom' ? `custom:${p.from}:${p.to}` : p.key);
/** The period a name stands for (periodSig's inverse): an unknown name is the page's own period. */
export function fromSig(sig) {
    if (typeof sig !== 'string') return period();
    const [key, from, to] = sig.split(':');
    return validPeriod(key === 'custom' ? { key, from, to } : { key }) || period();
}

const shortDay = (s, year) => { const [y, m, d] = parts(s); return `${MONTHS[m - 1]} ${d}${year ? `, ${y}` : ''}`; };
/** A custom range in words: "Nov 3 to Dec 4", one day alone, the year said when it is not this one or the two differ. */
export function rangeWords(from, to, today = localDay()) {
    const fy = from.slice(0, 4), ty = to.slice(0, 4), thisYear = today.slice(0, 4);
    if (from === to) return shortDay(from, fy !== thisYear);
    if (fy !== ty) return `${shortDay(from, true)} to ${shortDay(to, true)}`;
    return `${shortDay(from, false)} to ${shortDay(to, ty !== thisYear)}`;
}
/** The label of a period, as the range line says it: "Last 7 days" or "Nov 3 to Dec 4". */
export const periodLabel = (p = period(), today = localDay()) => (p.key === 'custom' ? rangeWords(p.from, p.to, today) : PERIODS.find(x => x[0] === p.key)[1]);

/** A time with the person's own offset ("2026-12-04T00:00:00-08:00"): the server names days in from's zone. */
export function localStamp(ms) {
    const d = new Date(ms), off = -d.getTimezoneOffset(), sign = off < 0 ? '-' : '+', a = Math.abs(off);
    return `${localDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** What a period reads: from and to in ms (to exclusive; a preset ends at the next whole minute, so a minute's reads are the same), how many days, the hours up to now, the chart's step and the words. */
export function periodWindow(p = period(), nowMs = Date.now(), today = localDay(new Date(nowMs))) {
    if (p.key === 'custom') {
        const fromMs = dayStart(p.from), toMs = dayStart(nextDay(p.to)), days = spanDays(p.from, p.to);
        return { key: 'custom', custom: true, fromMs, toMs, days, hours: Math.max(1, (Math.min(toMs, nowMs) - fromMs) / 3600000), interval: days <= 1 ? '1h' : days <= 92 ? '1d' : '1w', label: rangeWords(p.from, p.to, today), sig: periodSig(p) };
    }
    const days = DAYS[p.key], toMs = Math.ceil(nowMs / 60000) * 60000;
    return { key: p.key, custom: false, fromMs: toMs - days * DAY_MS, toMs, days, hours: days * 24, interval: days <= 7 ? '1h' : '1d', label: periodLabel(p), sig: p.key };
}
/** The from and to of a window as a query ("from=…&to=…"). */
export const fromTo = w => `from=${encodeURIComponent(localStamp(w.fromMs))}&to=${encodeURIComponent(localStamp(w.toMs))}`;
/** A read's range: `preset(days, key)` gives the route's own old parameter for a preset it knows ("range=7d"), or null; a custom range, or a preset the route has no word for, is from and to. */
export function rangeQuery(preset, p = period(), nowMs = Date.now()) {
    const w = periodWindow(p, nowMs);
    return (!w.custom && preset && preset(w.days, w.key)) || fromTo(w);
}

/** The Team remembered with the period ("" is All teams). */
export const storedTeam = () => browserLocal.get(TEAM_KEY) || '';
export const saveTeam = team => browserLocal.set(TEAM_KEY, team || '');
