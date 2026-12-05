/* The Analytics Tasks view (#17206, the Operator's "how many tasks is each agent completing"): tasks completed in the period, counted the way usage is: a line a group over the days (hours for a day), above a table that is
 * the chart's legend under it and a table in its own card (task #24410): one row a group, tasks completed, failed, the median time from claim to done, and tokens and cost per task where the board kept them. Reads GET /api/analytics/tasks (counts and
 * names only); analytics_tabs.js loads this module when the tab is opened, so the start's bytes do not change. Everything is built with the DOM and textContent: names are written by agents. */
import { importOnce } from './import_once.js';
const V = await importOnce('./analytics_viz.js');
const D = await importOnce('./analytics_tabs_data.js');
const { el } = V;
const SHOWN = 7; // the lines drawn one by one; the rest are summed into one "Other"
const BY = { agent: 'agent', team: 'team', provider: 'agent type', model: 'model' };

export const GROUPS = [['agent', 'Agent'], ['team', 'Team'], ['provider', 'Agent type'], ['model', 'Model']];
export const durWords = (s) => {
    if (s == null) return '—';
    const m = Math.round(s / 60);
    if (m < 1) return 'under a minute';
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60), r = m % 60;
    return h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : r ? `${h} h ${r} min` : `${h} h`;
};

/** The groups as drawn: the first SHOWN, then the rest as one "Other" (its time and per-task figures are not a sum, so they are left blank). */
export function shownGroups(groups) {
    if (groups.length <= SHOWN + 1) return groups;
    const rest = groups.slice(SHOWN), n = rest[0].series.length;
    const other = { key: '__other', label: `Other (${rest.length})`, completed: 0, failed: 0, series: Array(n).fill(0) };
    for (const g of rest) { other.completed += g.completed; other.failed += g.failed; g.series.forEach((v, i) => { other.series[i] += v; }); }
    return [...groups.slice(0, SHOWN), other];
}

const bucketLabel = (iso, bucket) => (bucket === 'hour' ? iso.slice(11, 13) + ':00' : D.dayLabel(iso.slice(0, 10)));

/** The page's content for one read: an array of nodes. `opts.group` names the grouping, `opts.reviews` is the review-tasks switch's state. */
export function drawTasks(data, { phone = false, group = 'agent', onReviews = null } = {}) {
    const out = [], c = data.total || { completed: 0, failed: 0 }, buckets = data.buckets || [];
    const perDay = buckets.length ? c.completed / (data.bucket === 'hour' ? 1 : buckets.length) : 0;
    out.push(V.kpiStrip([
        { label: 'Tasks completed', value: D.fmtCount(c.completed), note: data.include_reviews ? 'reviews included' : 'reviews left out', info: true },
        { label: 'Failed', value: D.fmtCount(c.failed), info: true },
        { label: data.bucket === 'hour' ? 'In the last 24 hours' : 'A day, on average', value: data.bucket === 'hour' ? D.fmtCount(c.completed) : (perDay >= 10 ? String(Math.round(perDay)) : perDay.toFixed(1)), note: data.bucket === 'hour' ? 'tasks completed' : `over ${buckets.length} days` },
    ]));
    const groups = shownGroups(data.groups || []);
    if (!groups.length) {
        out.push(V.card('Tasks completed over time', { info: null }, el('p', 'atab-say', 'No task was completed in this period. A task counts when an agent completes it on a board; a cancelled one does not.')));
        return out;
    }
    const series = groups.map((g, i) => ({ key: 'g' + i, name: g.label })); // bars stacked by group, one a day (task #24410: the approved mock draws bars here)
    const chart = V.stackedBars(buckets.map((b, d) => ({ label: bucketLabel(b, data.bucket), values: Object.fromEntries(groups.map((g, i) => ['g' + i, (g.series || [])[d] || 0])) })), series, { fmt: D.fmtCount, phone, w: 880, label: 'Tasks completed over time' });
    const rows = groups.map(g => [g.label, D.fmtCount(g.completed), D.fmtCount(g.failed), durWords(g.median_seconds),
        g.tokens_per_task == null ? '\u2014' : D.fmtCount(Math.round(g.tokens_per_task)), g.cost_per_task == null ? '\u2014' : D.fmtMoney(g.cost_per_task)]);
    const name = GROUPS.find(x => x[0] === group)[1];
    const table = V.plainTable([name, 'Completed', 'Failed', 'Median time', 'Tokens per task', 'Cost per task'], rows, { right: [1, 2, 3, 4, 5], label: `Tasks completed, by ${BY[group]}` });
    out.push(V.card('Tasks completed over time', { info: null }, chart, V.legend(groups.map(g => ({ name: g.label })))), V.card(`By ${BY[group]}`, { info: 'By agent' }, table)); // the chart, its legend, then the table in its own card (task #24410)
    return out;
}
