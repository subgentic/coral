/* How long an agent has waited for input, for a Needs you row (#7004, from the live row's waiting_since, #6981): "waiting 4 min", "waiting 2 h 05 min", "waiting 3 d 4 h" (the app's one duration format, format.js). Text, never a hover title.
 * '' when the start is unknown (null: nothing is said, no guess) or not a date. A start in the future (a clock a little behind the server's) reads as just begun. */
import { compactDuration } from './format.js';

export function waitingText(since, now = Date.now()) {
    if (!since) return '';
    const t = new Date(since).getTime();
    if (isNaN(t)) return '';
    const mins = Math.max(0, Math.floor((now - t) / 60000));
    if (mins < 1) return 'waiting under 1 min';
    return `waiting ${compactDuration(mins * 60, { days: true })}`;
}

/** The short form for a Needs you row (#17451, N7; guidelines 4.14 rule 7): "<1 min", "12 min", "2 h", "3 d", no word "waiting" (the cell says it to a screen reader). '' when unknown. */
export function shortWait(since, now = Date.now()) {
    const t = since ? new Date(since).getTime() : NaN;
    if (isNaN(t)) return '';
    const m = Math.max(0, Math.floor((now - t) / 60000));
    return m < 1 ? '<1 min' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
}
/** Past the limit (a day, the age pill's old red, #16576) a wait takes the amber triangle: colour alone never marks it. */
export const WAIT_LIMIT_MS = 864e5;

/** The phone rows' compact elapsed time ("12m", "2h", "<1m") from the waitingText words. */
export const elapsedMark = text => text.replace(/^waiting /, '').replace('under 1 min', '<1m').replace(/ min/g, 'm').replace(/ (h|d)/g, '$1').split(' ')[0];
/** A row's age is drawn once and kept up to date in place (task #26717): the element carries data-wait-since and data-wait-form ('short', 'long' or 'mark'), and a tick rewrites only the words that changed, so the age moving on does not rebuild a row. */
export function refreshWaitAges(root, now = Date.now()) {
    if (!root) return;
    for (const node of root.querySelectorAll('[data-wait-since]')) {
        const since = node.dataset.waitSince, form = node.dataset.waitForm;
        if (form === 'short') { const t = shortWait(since, now); if (t && node.textContent !== t) node.textContent = t; }
        else if (form === 'long') { const t = waitingText(since, now); if (t && node.textContent !== t) node.textContent = t; }
        else if (form === 'mark') {
            const t = waitingText(since, now); if (!t) continue;
            if (node.title !== t) node.title = t;
            const sr = node.querySelector('.sr-only'), vis = node.querySelector('.inbox-review-elapsed');
            if (sr && sr.textContent !== t) sr.textContent = t;
            if (vis && vis.dataset.elapsed !== elapsedMark(t)) vis.dataset.elapsed = elapsedMark(t);
        }
    }
}
