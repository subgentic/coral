// formatDuration and formatCost (format.js, #4638): the views each wrote their own duration and cost text, and now share these with explicit options. Every old body is kept here verbatim
// as the reference, and each caller's option set must print exactly what its old function printed, over every kind of input (none, text, negative, fractions, edges of each unit).
import assert from 'node:assert';
import { installDom, importUi } from './helpers/jsdom_env.mjs';

installDom({ mode: 'local' });
const { formatDuration, formatCost } = await importUi('format');

// ── the old bodies, verbatim ──
const oldEvent = ms => {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1000) return `${Math.round(n)}ms`;
    if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
    const totalSec = Math.round(n / 1000);
    if (totalSec < 3600) return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`;
    return `${Math.floor(totalSec / 3600)}h ${Math.floor((totalSec % 3600) / 60)}m`;
};
const oldScheduler = ms => {
    const s = Math.floor(ms / 1000);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m ${s % 60}s`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
};
const oldWorkflows = sec => {
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m < 60) return s > 0 ? `${m}m ${s}s` : `${m}m`;
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
};
const oldCostDashboardDuration = diffMs => { // the part of cost_dashboard's _formatDuration after the date arithmetic
    const secs = Math.floor(diffMs / 1000);
    if (secs < 60) return secs + 's';
    const mins = Math.floor(secs / 60);
    const remSecs = secs % 60;
    if (mins < 60) return mins + 'm ' + remSecs + 's';
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return hrs + 'h ' + remMins + 'm';
};
const oldSubagents = ms => { // subagents' _formatDuration after its date checks: whole seconds rounded from the difference
    const secs = Math.round(ms / 1000);
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m ${secs % 60}s`;
    return `${Math.floor(mins / 60)}h ${mins % 60}m`;
};
const oldCostDashboard = c => { if (c === 0) return '$0.00'; if (c < 0.01) return '$' + c.toFixed(4); return '$' + c.toFixed(2); };
const oldTask = (usd, precise) => {
    if (usd == null) return '$0.00';
    if (usd === 0) return '$0.00';
    if (precise) { const s = usd.toFixed(4); return '$' + s.replace(/0{1,2}$/, ''); }
    if (usd > 0 && usd < 0.01) return '<$0.01';
    return '$' + usd.toFixed(2);
};
const oldSession = c => { if (c < 0.01) return '$' + c.toFixed(4); return '$' + c.toFixed(2); };

// ── inputs: every edge of every unit ──
const num = [];
for (const base of [0, 1, 2, 9, 59, 60, 61, 89, 90, 119, 120, 3599, 3600, 3601, 3659, 3660, 3569, 3570, 7199, 7200, 86399, 86400, 250000]) for (const d of [-1, -0.5, 0, 0.4, 0.5, 0.6, 1]) num.push(base + d, base * 1000 + d * 1000, base * 1000 + d);
for (let i = 0; i < 4000; i++) num.push(i * 37, i * 1013 + 0.5, i * 7919);
const weird = [null, undefined, NaN, Infinity, -Infinity, 'abc', '', '90', '1.5', [], {}, true, -5, -0.001, 5e9];
const durations = [...new Set([...num, ...weird])];
const same = (name, got, want, x) => assert.strictEqual(got, want, `${name}(${JSON.stringify(x)}): ${got} != ${want}`);
const tryCall = (f, ...a) => { try { return f(...a); } catch (e) { return 'THROWS ' + e.constructor.name; } };

for (const x of durations) {
    same('event', tryCall(formatDuration, x, { shape: 'precise' }), tryCall(oldEvent, x), x);
    same('scheduler', tryCall(formatDuration, x), tryCall(oldScheduler, x), x);
    same('workflows', tryCall(formatDuration, x, { unit: 's', dropZeroSeconds: true }), tryCall(oldWorkflows, x), x);
    same('cost dashboard', tryCall(formatDuration, x), tryCall(oldCostDashboardDuration, x), x);
    same('subagents', tryCall(formatDuration, Math.round(x / 1000), { unit: 's' }), tryCall(oldSubagents, x), x);
}

const costs = [];
for (const base of [0, 0.00001, 0.001, 0.0049, 0.005, 0.0099, 0.01, 0.0101, 0.5, 1, 1.5, 1.505, 1.9999, 9.995, 10, 99.999, 1234.5678, 1e6]) costs.push(base, -base);
for (let i = 0; i < 3000; i++) costs.push(i / 997, i * 1.37);
const costInputs = [...costs, null, undefined, NaN, Infinity, '0.5', '', {}, true];
for (const x of costInputs) {
    same('cost dashboard cost', tryCall(formatCost, x, { zeroAsTwo: true }), tryCall(oldCostDashboard, x), x);
    for (const precise of [false, true, undefined]) {
        same('task cost', tryCall(formatCost, x, { nullAsZero: true, zeroAsTwo: true, subCent: 'lt', precise }), tryCall(oldTask, x, precise), x);
    }
    same('session cost', tryCall(formatCost, x), tryCall(oldSession, x), x);
}
console.log(`format_unify.test.mjs: ok (${durations.length} durations across all option sets, ${costInputs.length} costs across all option sets, byte-identical)`);

// Shared artifact/board binary byte format keeps the old labels and precision.
const { formatBytes } = await importUi('format');
for (const [n, text] of [[0, '0 B'], [1023, '1023 B'], [1024, '1.0 KB'], [1536, '1.5 KB'], [1048576, '1.0 MB'], [null, ''], ['bad', '']]) assert.equal(formatBytes(n), text);
const isStringArray = value => Array.isArray(value) && value.every(x => typeof x === 'string');
const { browserLocal, isPlainObject } = await importUi('safe_storage');
browserLocal.set('json-test', '{broken');
assert.deepStrictEqual(browserLocal.getJson('json-test', []), []);
browserLocal.setJson('json-test', { wrong: true });
assert.deepStrictEqual(browserLocal.getJson('json-test', [], isStringArray), []);
assert.deepStrictEqual(browserLocal.getJson('json-test', {}, isPlainObject), { wrong: true });
browserLocal.setJson('json-test', ['a', 'b']);
assert.deepStrictEqual(browserLocal.getJson('json-test', [], isStringArray), ['a', 'b']);
browserLocal.remove('json-test');
const { secondsAgo } = await importUi('when_text');
for (const [n, text] of [[0, 'less than a minute ago'], [60, '1 minute ago'], [120, '2 minutes ago'], [7199, '119 minutes ago'], [7200, '2 hours ago'], [-1, ''], [1.5, '']]) assert.equal(secondsAgo(n), text);

const oldBytes = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;
for (const n of [0, 1, 1023, 1024, 1535, 1536, 1048575, 1048576, 1073741824]) {
    assert.equal(formatBytes(n, { decimals: n >= 1048576 ? 1 : 0 }), oldBytes(n));
}
// Preserve each view's rounding and words at every relative-time boundary.
const { agoText } = await importUi('when_text');
const now = 1800000000000;
const oldAge = (then, words = false, round = false, floor = 'now') => {
    const s = Math.max(0, (now - then) / 1000), min = Math[round ? 'round' : 'floor'](s / 60);
    if (min < 1) return floor;
    const say = (n, unit, short) => words ? `${n} ${unit}${n === 1 ? '' : 's'} ago` : `${n} ${short} ago`;
    if (min < 60) return say(min, 'minute', 'min');
    const h = round ? Math.round(min / 60) : Math.floor(s / 3600);
    if (h < 24) return say(h, 'hour', 'h');
    const d = round ? Math.round(h / 24) : Math.floor(s / 86400);
    return d === 1 ? 'yesterday' : `${d} days ago`;
};
for (const seconds of [-1000, 0, 29, 30, 59, 60, 119, 120, 3599, 3600, 86369, 86399, 86400, 172799, 172800, 1209600]) {
    const then = now - seconds * 1000;
    for (const words of [false, true]) for (const round of [false, true]) {
        assert.equal(agoText(then, { now, style: words ? 'words' : 'long', whole: round ? 'round' : 'floor', floor: 'now' }), oldAge(then, words, round));
    }
}
assert.equal(agoText(NaN, { fallback: '—' }), '—');
assert.equal(agoText(now - 86400000, { now, dateAfterDays: 1, date: () => 'old date' }), 'old date');
assert.equal(formatBytes(512, { minUnit: 2, maxUnit: 2, decimals: 0 }), '0 MB');
assert.equal(formatBytes(1024 ** 3 / 10, { units: 'KiB', minUnit: 3, maxUnit: 3 }), '0.1 GiB');
const circular = {}; circular.self = circular;
assert.equal(browserLocal.setJson('json-circular', circular), false);
console.log('shared bytes, JSON storage and Live age boundary checks passed');
process.exit(0); // the pages the modules were loaded into keep timers running
