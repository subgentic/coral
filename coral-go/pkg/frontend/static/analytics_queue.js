/* The Analytics view "Resource queue" (#13671, the Operator's ask): how much the queue that shares the Mac and the mini between agents is used, and whether it improves coordination. It reads
 * GET /api/analytics/resource-queue (numbers only, the Operator's alone, on this computer: a Hub guest or an agent is refused and the page says so in one line). The before side of the
 * before/after is the board's HEAVY RUN posts (an estimate, said so on the page); the since side is the queue's own record. Everything is built with the DOM and textContent: agent names are written by agents. */
import { importOnce } from './import_once.js';
const V = await importOnce('./analytics_viz.js');
const D = await importOnce('./analytics_tabs_data.js');
const { el } = V;

export const QUEUE_GUEST_LINE = 'The resource queue’s numbers are for the person at this computer only: they come from this computer’s queue and board.';

/** "45 s", "3 min", "1 h 5 min": a length of time said the way a person says it. */
export function durWords(seconds) {
    const s = Math.round(Number(seconds) || 0);
    if (s < 60) return `${s} s`;
    if (s < 3600) return `${Math.round(s / 60)} min`;
    const h = Math.floor(s / 3600), m = Math.round((s - h * 3600) / 60);
    return m ? `${h} h ${m} min` : `${h} h`;
}
const minWords = (m) => (m < 0 ? 'no samples' : durWords(m * 60));
const perDay = (n, unit) => `${String(Math.round(n * 10) / 10).replace(/\.0$/, '')} ${unit === 'posts' || unit === 'post' ? '' : unit + ' '}a day`; // posts are "12 a day": the row or tile names them (task #24410)
/** A side's number: a rate once the side spans a day, else its total "so far" (twenty minutes of data says nothing about a day). */
const unitFor = (n, unit) => (unit === 'posts' && Number(n) === 1 ? 'post' : unit);
const rateWords = (sp, total, perDayValue, unit) => (sp.days >= 1 ? perDay(perDayValue || 0, unitFor(perDayValue, unit)) : `${total || 0} ${unitFor(total, unit)} so far`);
const pctWords = (p) => `${String(Math.round(p * 10) / 10).replace(/\.0$/, '')}%`;
const say = (text, status = false) => { const p = el('p', 'atab-say', text); if (status) p.setAttribute('role', 'status'); return p; }; // role=status only on the lines that appear when something is empty or went wrong: the explanations stay quiet when the period changes

/** What the read becomes for the page: the before/after rows, the days (the go-live day marked) and the resource rows. */
export function queueModel(data) {
    const ba = data.before_after || {}, before = ba.before || {}, since = ba.since || {};
    const cutDay = String(data.go_live || '').slice(0, 10), cutTime = String(data.go_live || '').slice(11, 16);
    const days = (data.per_day || []).map(d => ({ ...d, label: D.dayLabel(d.day) + (d.day === cutDay ? ' · queue live' : '') }));
    const live = since.days > 0;
    const waitUnavailable = !!since.wait_unavailable || data.history === false || data.queue === false; // the queue's own record is not there: its wait is not "no samples", it is unavailable
    const rows = [
        ['Heavy runs overlapping on one computer', rateWords(before, before.overlap_min, before.overlap_min_per_day, 'min'), live ? rateWords(since, since.overlap_min, since.overlap_min_per_day, 'min') : 'Not yet'],
        ['Slot-request posts on the board', rateWords(before, before.slot_posts, before.slot_posts_per_day, 'posts'), live ? rateWords(since, since.slot_posts, since.slot_posts_per_day, 'posts') : 'Not yet'],
        ['Median wait for a slot', before.wait_samples ? `about ${minWords(before.wait_median_min)}` : 'no samples', live ? (waitUnavailable ? 'Unavailable' : since.wait_samples ? minWords(since.wait_median_min) : 'no samples') : 'Not yet'],
        ['Heavy runs started', String(before.runs || 0), live ? String(since.runs || 0) : 'Not yet'],
    ];
    return { before, since, live, waitUnavailable, days, rows, cutDay, cutWhen: `${cutDay} ${cutTime}`, resources: data.resources || [], agents: data.by_agent || [], patterns: data.by_pattern || [], hasHistory: !!data.history, hasQueue: data.queue !== false };
}

/** The Spread panel's content (task #24213): the same numbers as `coral-board resource spread`, from the `spread` part of the read. Null when the read has none (the queue's own record is not open). */
export function spreadModel(sp) {
    if (!sp) return null;
    const boxes = sp.boxes || [], waits = sp.long_waits || [], falls = sp.fallbacks || [];
    const kinds = b => Object.entries(b.by_kind || {}).sort(([a], [c]) => a.localeCompare(c)).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
    const rows = boxes.map(b => [b.box, `${b.held} of ${b.slots}`, D.fmtCount(b.runs), kinds(b)]);
    const lines = [
        { ok: !!sp.accepted_boxes, text: `Test commands ran on ${sp.boxes_used || 0} computer${sp.boxes_used === 1 ? '' : 's'} (the goal is 3 or more).` },
        { ok: !!sp.accepted_waits, text: waits.length ? `${waits.length} ${waits.length === 1 ? 'wait' : 'waits'} over 5 minutes while a capable, healthy computer had a free slot: ${waits.slice(0, 3).map(w => `${w.resource} ${Math.round(w.waited_s / 60)} min, ${w.free_box} was free`).join('; ')}.` : 'No wait over 5 minutes while a capable, healthy computer had a free slot.' },
        { ok: !!sp.accepted_falls, text: falls.length ? `${falls.length} ${falls.length === 1 ? 'run' : 'runs'} fell back to a heavier queue after a setup fault.` : `No run fell back to a heavier queue after a setup fault (${sp.setup_faults || 0} ${sp.setup_faults === 1 ? 'fault' : 'faults'}).` },
    ];
    return { rows, lines };
}

/** The three results as a list of words ("Met:" / "Not met:", never colour alone). */
export function spreadLines(sm) {
    const lines = el('ul', 'atab-spread-lines');
    lines.setAttribute('aria-label', 'Spread results');
    for (const l of sm.lines) lines.append(el('li', l.ok ? 'atab-good' : 'atab-bad', (l.ok ? 'Met: ' : 'Not met: ') + l.text));
    return lines;
}

function pending(text) { const n = el('p', 'atab-pending'); n.append(el('b', null, 'Collecting. '), document.createTextNode(text)); return n; }

/** How long the queue has been live: "2 days", "5 h". */
const liveWords = (days) => (days >= 1 ? `${Math.round(days)} ${Math.round(days) === 1 ? 'day' : 'days'}` : durWords(days * 86400));
/** "4:00 PM" for "16:00". */
const clockWords = (hhmm) => { const [h, m] = String(hhmm || '').split(':').map(Number); if (!Number.isFinite(h)) return ''; return `${(h % 12) || 12}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

/** The page's content for one read: an array of nodes. The layout of the approved mock (task #24410): four tiles, the before/after table, then the charts two by two and the tables. */
export function drawQueue(data, phone) {
    const q = queueModel(data), out = [];
    const rated = q.live && q.since.days >= 1 && q.before.days >= 1;
    const from = (cur, prev, words) => { const c = rated ? V.arrowChange(cur, prev) : ''; return c ? `${c} from ${words}` : ''; };
    const beforeOverlap = rateWords(q.before, q.before.overlap_min, q.before.overlap_min_per_day, 'min'), beforePosts = rateWords(q.before, q.before.slot_posts, q.before.slot_posts_per_day, 'posts');
    out.push(V.kpiStrip([
        { label: 'Overlapping heavy runs', value: q.live ? rateWords(q.since, q.since.overlap_min, q.since.overlap_min_per_day, 'min') : 'Not yet', delta: from(q.since.overlap_min_per_day, q.before.overlap_min_per_day, beforeOverlap), good: q.since.overlap_min_per_day < q.before.overlap_min_per_day ? true : null, note: q.live ? '' : `before: ${beforeOverlap}`, info: 'Heavy runs overlapping' },
        { label: 'Slot-request posts', value: q.live ? rateWords(q.since, q.since.slot_posts, q.since.slot_posts_per_day, 'posts') : 'Not yet', delta: from(q.since.slot_posts_per_day, q.before.slot_posts_per_day, beforePosts), good: q.since.slot_posts_per_day < q.before.slot_posts_per_day ? true : null, note: q.live ? '' : `before: ${beforePosts}`, info: true },
        { label: 'Median wait for a slot', value: q.waitUnavailable ? 'Unavailable' : q.live && q.since.wait_samples ? minWords(q.since.wait_median_min) : 'No samples', note: q.waitUnavailable ? 'the queue\u2019s record is not available' : q.before.wait_samples ? `before: about ${minWords(q.before.wait_median_min)}` : 'before: no samples', info: 'Before and after the queue' },
        { label: 'Queue live for', value: q.live ? liveWords(q.since.days) : 'Not yet', note: q.cutDay ? `since ${D.dayLabel(q.cutDay)}, ${clockWords(q.cutWhen.slice(11))} UTC` : '' },
    ]));
    out.push(V.card('Before and after the queue', {},
        V.plainTable(['Measure', `Before (${q.before.days || 0} days)`, q.live ? `Since (${q.since.days} days)` : 'Since'], q.rows, { right: [1, 2], label: 'Before and after the resource queue' })));
    const sm = spreadModel(data.spread);
    if (sm) out.push(V.card('Spread across computers', {}, sm.rows.length ? V.plainTable(['Computer', 'Slots held now', 'Runs, 4 h', 'Test commands'], sm.rows, { right: [1, 2], label: 'Spread across computers' }) : say('No computer is defined on this computer.', true), spreadLines(sm)));
    const pair = (a, b) => { if (phone) return [a, b]; const r = el('div', 'atab-row2 an-row'); r.append(a, b); return [r]; };
    const overlap = [{ key: 'overlap_mac_min', name: 'Mac' }, { key: 'overlap_mini_min', name: 'mini' }];
    const posts = [{ key: 'slot_posts', name: 'Slot-request posts' }];
    out.push(...pair(
        V.card('Heavy runs overlapping', {}, V.stackedBars(q.days.map(d => ({ day: d.day, label: d.label, values: { overlap_mac_min: d.overlap_mac_min, overlap_mini_min: d.overlap_mini_min } })), overlap, { fmt: D.fmtCount, phone, label: 'Minutes of overlapping heavy runs per day' }), V.legend(overlap)),
        V.card('Slot-request posts', {}, V.stackedBars(q.days.map(d => ({ day: d.day, label: d.label, values: { slot_posts: d.slot_posts } })), posts, { fmt: D.fmtCount, phone, label: 'Slot-request posts per day' }))));
    if (!q.hasQueue) { out.push(pending('The resource queue is off on this computer, so only the board\u2019s posts are counted.')); return out; }
    if (!q.hasHistory) { out.push(pending('The queue\u2019s own record could not be opened on this computer, so its usage is not kept.')); return out; }
    const names = q.resources.map(r => r.resource), series = names.map(n => ({ key: n, name: n }));
    const claimsDay = q.days.map(d => ({ day: d.day, label: d.label, values: Object.fromEntries(names.map(n => [n, (d.by_resource || {})[n] || 0])) }));
    const claimsHour = (data.by_hour || []).map(h => ({ day: String(h.hour), label: String(h.hour).padStart(2, '0'), values: Object.fromEntries(names.map(n => [n, (h.by_resource || {})[n] || 0])) }));
    out.push(...pair(
        V.card('Claims per day', {}, names.length ? V.stackedBars(claimsDay, series, { fmt: D.fmtCount, phone, label: 'Claims per day, by resource' }) : say('No resource is defined on this computer.', true), V.legend(series)),
        V.card('Claims by hour of the day', {}, claimsHour.length && names.length ? V.stackedBars(claimsHour, series, { fmt: D.fmtCount, phone, label: 'Claims by hour of the day, by resource' }) : say('No claims by hour yet.', true), V.legend(series))));
    out.push(V.card('Use of each resource', {}, q.resources.length // one number per cell (task #24410)
        ? V.plainTable(['Resource', 'Claims', 'Busy', 'Median wait', 'Slowest 1 in 10', 'At once', 'By hook', 'By hand', 'Refused', 'Kicked', 'Lease ran out'],
            q.resources.map(r => [r.resource, D.fmtCount(r.claims), pctWords(r.busy_pct), durWords(r.wait_median_s), durWords(r.wait_p90_s), pctWords(r.at_once_pct), D.fmtCount(r.auto), D.fmtCount(r.hand), D.fmtCount(r.refused), D.fmtCount(r.kicked), D.fmtCount(r.expired)]),
            { right: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], label: 'Use of each resource' })
        : pending('Nothing has been claimed in this period. The queue\u2019s own numbers appear as agents claim.')));
    const byAgent = q.agents.slice(0, 8).map((a, i) => ({ name: a.agent, value: a.holds, i, text: `${D.fmtCount(a.holds)} ${a.holds === 1 ? 'hold' : 'holds'} \u00b7 ${a.hours} h` }));
    const byPattern = q.patterns.slice(0, 8).map((p, i) => ({ name: p.pattern, value: p.holds, i, text: `${D.fmtCount(p.holds)} ${p.holds === 1 ? 'hold' : 'holds'}` }));
    out.push(...pair(V.card('Holds by agent', {}, byAgent.length ? V.rankedBars(byAgent) : say('No agent has held a computer in this period.', true)),
        V.card('Holds by command', {}, byPattern.length ? V.rankedBars(byPattern) : say('The hook has claimed nothing in this period.', true))));
    if (data.dropped > 0) out.push(say(`${D.fmtCount(data.dropped)} ${data.dropped === 1 ? 'change was' : 'changes were'} not recorded (the record was busy or full).`, true));
    return out;
}
